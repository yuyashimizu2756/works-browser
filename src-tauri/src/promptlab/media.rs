//! #154: プロンプト工房のクリップ配信（カスタム URI スキーム `plclip`）。
//!
//! 工房のクリップは索引（`wbm://<file_id>`）にも設定の出力フォルダ
//! （`plmedia://<relative path>`）にも属さない、`prompt_roots` 配下の任意の
//! パスにある。選択したクリップをその場で再生できるよう、配信先を
//! `prompt_roots` の中だけに限定した専用スキームを用意する。
//!
//! - URL は `convertFileSrc("<absolute path>", "plclip")`
//! - `convertFileSrc` はパスを丸ごと URL エンコードするので、ここで戻す
//! - 実際の配信（`Range` / CORS）は [`crate::media::respond_path`] に任せる
//! - 許可ルートの外・存在しないファイルは 403 / 404。画像の配信は `thumb` のまま

use std::path::{Path, PathBuf};

use tauri::http::{Request, Response, StatusCode};

use crate::config;

/// カスタムスキーム名。`convertFileSrc(path, "plclip")` と一致させる。
pub const SCHEME: &str = "plclip";

/// `%XX` を戻す。不正なエンコードは `None`。
fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                let high = *bytes.get(index + 1)?;
                let low = *bytes.get(index + 2)?;
                let hex = |byte: u8| -> Option<u8> {
                    match byte {
                        b'0'..=b'9' => Some(byte - b'0'),
                        b'a'..=b'f' => Some(byte - b'a' + 10),
                        b'A'..=b'F' => Some(byte - b'A' + 10),
                        _ => None,
                    }
                };
                out.push((hex(high)? << 4) | hex(low)?);
                index += 3;
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// リクエストのパスを絶対パスへ戻す。相対パス・`..`・NUL は受け付けない。
///
/// 許可ルートの中かどうかは呼び出し側（[`within_roots`]）が判定する。
fn decode_request_path(token: &str) -> Option<PathBuf> {
    let mut decoded = percent_decode(token.trim_start_matches('/'))?;
    // `convertFileSrc` はパスを丸ごとエンコードするので、`%2F` / `%5C` が残ることがある。
    for _ in 0..2 {
        let lower = decoded.to_ascii_lowercase();
        if lower.contains("%2f") || lower.contains("%5c") {
            decoded = percent_decode(&decoded)?;
        } else {
            break;
        }
    }
    if decoded.is_empty() || decoded.contains('\0') {
        return None;
    }
    let normalized = decoded.replace('\\', "/");
    let path = PathBuf::from(normalized);
    if !path.is_absolute() {
        return None;
    }
    if path
        .components()
        .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return None;
    }
    Some(path)
}

/// `candidate` が `roots` のどれかの下（または同じ場所）にあるか。
///
/// 実体を `canonicalize` してから比較する（シンボリックリンク・`..` を解決済み）。
pub(crate) fn within_roots(roots: &[String], candidate: &Path) -> bool {
    let Ok(candidate) = candidate.canonicalize() else {
        return false;
    };
    let candidate_text = candidate.to_string_lossy().to_ascii_lowercase();
    roots.iter().any(|root| {
        let Ok(root) = Path::new(root).canonicalize() else {
            return false;
        };
        let root_text = root.to_string_lossy().to_ascii_lowercase();
        candidate_text == root_text
            || candidate_text.starts_with(&format!("{root_text}\\"))
            || candidate_text.starts_with(&format!("{root_text}/"))
    })
}

/// `plclip://<absolute path>` を `prompt_roots` の中だけに限定して配信する。
pub fn respond(config_path: &Path, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let config = config::load(config_path);
    if config.prompt_roots.is_empty() {
        return crate::media::respond_error(
            request,
            StatusCode::SERVICE_UNAVAILABLE,
            "プロンプトのフォルダが未設定です",
        );
    }
    let Some(candidate) = decode_request_path(request.uri().path()) else {
        return crate::media::respond_error(
            request,
            StatusCode::BAD_REQUEST,
            "クリップのパスが不正です",
        );
    };
    if !candidate.is_file() {
        return crate::media::respond_error(
            request,
            StatusCode::NOT_FOUND,
            "クリップが見つかりません",
        );
    }
    if !within_roots(&config.prompt_roots, &candidate) {
        return crate::media::respond_error(
            request,
            StatusCode::FORBIDDEN,
            "プロンプトのフォルダの外は配信できません",
        );
    }
    crate::media::respond_path(request, &candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(path: &str) -> Request<Vec<u8>> {
        Request::builder()
            .uri(format!("http://plclip.localhost{path}"))
            .body(Vec::new())
            .unwrap()
    }

    #[test]
    fn decodes_a_percent_encoded_absolute_path() {
        // `convertFileSrc` は丸ごとエンコードする（`/` も `%2F` になる）
        let raw = r"D:\prompts\batch-01\clips\p01_a.mp4";
        let encoded = "D%3A%5Cprompts%5Cbatch-01%5Cclips%5Cp01_a.mp4";
        let decoded = decode_request_path(&format!("/{encoded}")).unwrap();
        assert_eq!(decoded, PathBuf::from(raw.replace('\\', "/")));

        // 二重エンコードでも戻せる
        let double = "D%253A%255Cprompts%255Cclip.mp4";
        let decoded = decode_request_path(&format!("/{double}")).unwrap();
        assert_eq!(decoded, PathBuf::from("D:/prompts/clip.mp4"));
    }

    #[test]
    fn rejects_relative_and_traversal_paths() {
        for token in [
            "relative/clip.mp4",
            "/..%2Fsecret.mp4",
            "/%2e%2e/secret.mp4",
        ] {
            assert!(decode_request_path(token).is_none(), "{token} は拒否する");
        }
    }

    #[test]
    fn allows_only_paths_inside_the_prompt_roots() {
        let root = tempfile::tempdir().unwrap();
        let inside = root.path().join("batch-01").join("clip.mp4");
        std::fs::create_dir_all(inside.parent().unwrap()).unwrap();
        std::fs::write(&inside, b"video").unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_file = outside.path().join("clip.mp4");
        std::fs::write(&outside_file, b"video").unwrap();

        let roots = vec![root.path().to_string_lossy().to_string()];
        assert!(within_roots(&roots, &inside));
        assert!(!within_roots(&roots, &outside_file));
        assert!(!within_roots(&[], &inside));
        assert!(!within_roots(&roots, &root.path().join("missing.mp4")));
    }

    #[test]
    fn responds_with_status_codes_for_bad_paths() {
        let root = tempfile::tempdir().unwrap();
        let inside = root.path().join("clip.mp4");
        std::fs::write(&inside, b"video").unwrap();

        // ルート未設定
        let config_dir = tempfile::tempdir().unwrap();
        let config_path = config_dir.path().join("config.json");
        let response = respond(&config_path, &request("/inside.mp4"));
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 許可ルート内の実在ファイルは配信できる
        let roots = vec![root.path().to_string_lossy().to_string()];
        crate::config::save(
            &config_path,
            &crate::config::AppConfig {
                prompt_roots: roots,
                ..crate::config::AppConfig::default()
            },
        )
        .unwrap();
        let encoded = percent_encode(&inside.to_string_lossy());
        let response = respond(&config_path, &request(&format!("/{encoded}")));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.body(), b"video");

        // 存在しないファイル
        let missing = root.path().join("missing.mp4");
        let encoded = percent_encode(&missing.to_string_lossy());
        let response = respond(&config_path, &request(&format!("/{encoded}")));
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        // ルート外
        let outside = tempfile::tempdir().unwrap();
        let outside_file = outside.path().join("clip.mp4");
        std::fs::write(&outside_file, b"video").unwrap();
        let encoded = percent_encode(&outside_file.to_string_lossy());
        let response = respond(&config_path, &request(&format!("/{encoded}")));
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    /// `convertFileSrc` と同じエンコード（テスト用の最小実装）。
    fn percent_encode(value: &str) -> String {
        let mut out = String::new();
        for byte in value.bytes() {
            match byte {
                b'A'..=b'Z'
                | b'a'..=b'z'
                | b'0'..=b'9'
                | b'-'
                | b'_'
                | b'.'
                | b'!'
                | b'~'
                | b'*'
                | b'\''
                | b'('
                | b')' => out.push(byte as char),
                other => out.push_str(&format!("%{other:02X}")),
            }
        }
        out
    }
}
