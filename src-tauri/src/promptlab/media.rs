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
//! - #178: 再生に失敗したとき UI が理由を出せるよう、可否の判定を
//!   [`inspect`] に切り出し、コマンド `clip_media_status` からも使う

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

/// 比較用にパスを正規化する（区切りは `/`、小文字、verbatim 接頭辞と末尾 `/` を落とす）。
///
/// `canonicalize` は Windows で `\\?\D:\...` を返し、8.3 短縮名も解決する。
/// 存在しないパスでも比較できるよう、生の値と canonicalize した値の両方を使う。
fn normalize_text(path: &Path) -> String {
    let mut text = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = text.strip_prefix("//?/") {
        text = rest.to_string();
    }
    while text.len() > 3 && text.ends_with('/') {
        text.pop();
    }
    text.to_ascii_lowercase()
}

/// 生のパスと（可能なら）canonicalize したパスの比較用表現。
fn path_variants(path: &Path) -> Vec<String> {
    let mut variants = vec![normalize_text(path)];
    if let Ok(resolved) = path.canonicalize() {
        let resolved = normalize_text(&resolved);
        if !variants.contains(&resolved) {
            variants.push(resolved);
        }
    }
    variants
}

/// `child` が `root` と同じか、その下にあるか（どちらも [`normalize_text`] 済み）。
fn under(child: &str, root: &str) -> bool {
    child == root
        || child
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// `candidate` が `roots` のどれかの下（または同じ場所）にあるか。
///
/// 実体があれば `canonicalize` で比較し（シンボリックリンク・8.3 短縮名を解決）、
/// 実体が無くても生のパスで比較する（存在しないファイルを「ルート外」と
/// 誤って案内しないため）。
pub(crate) fn within_roots(roots: &[String], candidate: &Path) -> bool {
    let candidates = path_variants(candidate);
    roots.iter().any(|root| {
        let root_variants = path_variants(Path::new(root));
        root_variants
            .iter()
            .any(|root| candidates.iter().any(|child| under(child, root)))
    })
}

/// `plclip` の配信可否。UI は再生に失敗したとき、これをそのまま理由として出す。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipInspection {
    /// 配信したときに返す HTTP ステータス（200 なら配信できる）。
    pub status: u16,
    /// そのまま UI に出せる日本語の理由。
    pub message: String,
    /// ファイルサイズ（不明なら 0）。
    pub bytes: u64,
    /// 配信時の Content-Type。
    pub mime: &'static str,
}

impl ClipInspection {
    fn new(status: u16, message: &str) -> Self {
        Self {
            status,
            message: message.to_string(),
            bytes: 0,
            mime: "application/octet-stream",
        }
    }

    /// 配信できるか。
    pub fn playable(&self) -> bool {
        self.status == 200
    }
}

/// クリップを配信できるか判定する（実ファイルは読まない）。
///
/// - ルート未設定: 503
/// - ルート外: 403
/// - 存在しない / ファイルでない: 404
///
/// ルート判定を existence より先に行うのは、「ルート外だから拒否」と
/// 「ファイルが無い」を取り違えないため。
pub fn inspect(config_path: &Path, candidate: &Path) -> ClipInspection {
    let config = config::load(config_path);
    if config.prompt_roots.is_empty() {
        return ClipInspection::new(503, "プロンプトのフォルダが未設定です");
    }
    if !within_roots(&config.prompt_roots, candidate) {
        return ClipInspection::new(403, "プロンプトのフォルダの外は配信できません");
    }
    let Ok(meta) = std::fs::metadata(candidate) else {
        return ClipInspection::new(404, "クリップが見つかりません");
    };
    if !meta.is_file() {
        return ClipInspection::new(404, "クリップが見つかりません");
    }
    ClipInspection {
        status: 200,
        message: "再生できます".to_string(),
        bytes: meta.len(),
        mime: crate::media::mime_for(candidate),
    }
}

/// `plclip://<absolute path>` を `prompt_roots` の中だけに限定して配信する。
pub fn respond(config_path: &Path, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(candidate) = decode_request_path(request.uri().path()) else {
        return crate::media::respond_error(
            request,
            StatusCode::BAD_REQUEST,
            "クリップのパスが不正です",
        );
    };
    let inspection = inspect(config_path, &candidate);
    if !inspection.playable() {
        let status =
            StatusCode::from_u16(inspection.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        return crate::media::respond_error(request, status, &inspection.message);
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
        // 存在しないファイルでも、ルートの中なら「ルート内」と判定する
        // （存在しないことを 403「ルート外」と取り違えない）。
        assert!(within_roots(&roots, &root.path().join("missing.mp4")));
        assert!(!within_roots(&roots, &outside.path().join("missing.mp4")));
    }

    #[test]
    fn responds_with_status_codes_for_bad_paths() {
        let root = tempfile::tempdir().unwrap();
        let inside = root.path().join("clip.mp4");
        std::fs::write(&inside, b"video").unwrap();

        // ルート未設定
        let config_dir = tempfile::tempdir().unwrap();
        let config_path = config_dir.path().join("config.json");
        let encoded = percent_encode(&inside.to_string_lossy());
        let response = respond(&config_path, &request(&format!("/{encoded}")));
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
        assert!(
            String::from_utf8_lossy(response.body()).contains("プロンプトのフォルダの外"),
            "ルート外は理由を返す"
        );
    }

    #[test]
    fn responds_to_range_requests_with_partial_content_and_video_mime() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("clip.mp4");
        std::fs::write(&path, (0..100_u8).collect::<Vec<_>>()).unwrap();

        let config_dir = tempfile::tempdir().unwrap();
        let config_path = config_dir.path().join("config.json");
        crate::config::save(
            &config_path,
            &crate::config::AppConfig {
                prompt_roots: vec![root.path().to_string_lossy().to_string()],
                ..crate::config::AppConfig::default()
            },
        )
        .unwrap();

        let encoded = percent_encode(&path.to_string_lossy());
        let mut range_request = request(&format!("/{encoded}"));
        range_request
            .headers_mut()
            .insert("range", "bytes=10-19".parse().unwrap());
        let response = respond(&config_path, &range_request);
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.body().as_slice(), &(10..20_u8).collect::<Vec<_>>());
        assert_eq!(
            response.headers().get("content-range").unwrap(),
            "bytes 10-19/100"
        );
        assert_eq!(response.headers().get("content-type").unwrap(), "video/mp4");
        assert_eq!(response.headers().get("accept-ranges").unwrap(), "bytes");

        // シーク（中間から末尾まで）
        let mut range_request = request(&format!("/{encoded}"));
        range_request
            .headers_mut()
            .insert("range", "bytes=50-".parse().unwrap());
        let response = respond(&config_path, &range_request);
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.body().len(), 50);
        assert_eq!(
            response.headers().get("content-range").unwrap(),
            "bytes 50-99/100"
        );
    }

    #[test]
    fn reports_playback_blockers_with_status_and_reason() {
        let root = tempfile::tempdir().unwrap();
        let inside = root.path().join("clip.mp4");
        std::fs::write(&inside, b"video").unwrap();

        let config_dir = tempfile::tempdir().unwrap();
        let config_path = config_dir.path().join("config.json");

        // ルート未設定
        let inspection = inspect(&config_path, &inside);
        assert_eq!(inspection.status, 503);
        assert_eq!(inspection.message, "プロンプトのフォルダが未設定です");
        assert!(!inspection.playable());

        crate::config::save(
            &config_path,
            &crate::config::AppConfig {
                prompt_roots: vec![root.path().to_string_lossy().to_string()],
                ..crate::config::AppConfig::default()
            },
        )
        .unwrap();

        // 配信できる
        let inspection = inspect(&config_path, &inside);
        assert_eq!(inspection.status, 200);
        assert_eq!(inspection.bytes, 5);
        assert_eq!(inspection.mime, "video/mp4");
        assert!(inspection.playable());

        // ルート内だが存在しない → 404（ルート外と取り違えない）
        let missing = root.path().join("missing.mp4");
        let inspection = inspect(&config_path, &missing);
        assert_eq!(inspection.status, 404);
        assert_eq!(inspection.message, "クリップが見つかりません");

        // ルート外 → 403
        let outside = tempfile::tempdir().unwrap();
        let outside_file = outside.path().join("clip.mp4");
        std::fs::write(&outside_file, b"video").unwrap();
        let inspection = inspect(&config_path, &outside_file);
        assert_eq!(inspection.status, 403);
        assert!(inspection.message.contains("プロンプトのフォルダの外"));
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
