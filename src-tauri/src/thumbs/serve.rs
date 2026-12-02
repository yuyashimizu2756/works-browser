//! サムネイル配信（カスタム URI スキーム `thumb`）。
//!
//! `asset` protocol のスコープ設定に依存すると、Tauri のバージョンやパス変数の
//! 解釈で `<img>` が空になる事故が起きる（実測: `$LOCALAPPDATA` は v2 では無効）。
//! そのため、キャッシュディレクトリ配下の `.webp` だけを返す専用スキームを使う。
//!
//! - URL は `convertFileSrc("<hash>.webp", "thumb")`
//!   （Windows では `http://thumb.localhost/<hash>.webp`）
//! - 返すのは `%LOCALAPPDATA%\works-browser\thumbs` 直下の `*.webp` のみ
//! - ディレクトリ区切りや `..` を含むパスは拒否する
//!
//! #113: 登録は `register_asynchronous_uri_scheme_protocol`（`wbm` と同じ形）で
//! 行い、`std::fs::read` はメインスレッドではなくワーカースレッドで実行する。

use std::path::{Path, PathBuf};

use tauri::http::{header, Request, Response, StatusCode};

/// カスタムスキーム名。`convertFileSrc(name, "thumb")` と一致させる。
pub const SCHEME: &str = "thumb";

/// サムネイルキャッシュのディレクトリ。
pub fn cache_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("works-browser").join("thumbs")
}

fn not_found() -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(b"not found".to_vec())
        .expect("静的ヘッダのため失敗しない")
}

/// 直下の `<hex>.webp` だけを許可する（トラバーサル・別ディレクトリを拒否）。
fn thumb_name(request: &Request<Vec<u8>>) -> Option<&str> {
    let path = request.uri().path();
    let name = path.trim_start_matches('/');

    if name.is_empty()
        || name.len() > 96
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || !name.ends_with(".webp")
        || !name
            .trim_end_matches(".webp")
            .chars()
            .all(|c| c.is_ascii_hexdigit())
    {
        return None;
    }
    Some(name)
}

/// 指定ディレクトリからサムネイルを返す（`respond` の実体）。
///
/// キャッシュ先を引数にすることで、テストが実ユーザーのキャッシュに触れずに済む。
fn respond_in(dir: &Path, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let Some(name) = thumb_name(request) else {
        return not_found();
    };

    match std::fs::read(dir.join(name)) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "image/webp")
            .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
            .body(bytes)
            .unwrap_or_else(|_| not_found()),
        Err(_) => not_found(),
    }
}

/// リクエストされたサムネイルを返す。
pub fn respond(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    respond_in(&cache_dir(), request)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(path: &str) -> Request<Vec<u8>> {
        Request::builder()
            .uri(format!("http://thumb.localhost{path}"))
            .body(Vec::new())
            .unwrap()
    }

    #[test]
    fn serves_a_webp_from_the_cache_directory() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = b"RIFF....WEBP".to_vec();
        std::fs::write(dir.path().join("a1b2c3.webp"), &bytes).unwrap();

        let response = respond_in(dir.path(), &request("/a1b2c3.webp"));
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/webp"
        );
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "max-age=31536000, immutable"
        );
        assert_eq!(response.body(), &bytes);
    }

    #[test]
    fn rejects_parent_directory_traversal() {
        let dir = tempfile::tempdir().unwrap();
        // キャッシュ直下に `..` で抜けられる場所へ実体を置いても返さない
        std::fs::write(dir.path().join("secret.webp"), b"secret").unwrap();

        for path in [
            "/../secret.webp",
            "/%2e%2e/secret.webp",
            "//secret.webp",
            "/..",
        ] {
            let response = respond_in(dir.path(), &request(path));
            assert_eq!(
                response.status(),
                StatusCode::NOT_FOUND,
                "{path} は拒否する"
            );
        }
    }

    #[test]
    fn rejects_subdirectories() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("sub").join("abc.webp"), b"x").unwrap();

        for path in ["/sub/abc.webp", "/sub%5Cabc.webp", "/\\sub\\abc.webp"] {
            let response = respond_in(dir.path(), &request(path));
            assert_eq!(
                response.status(),
                StatusCode::NOT_FOUND,
                "{path} は拒否する"
            );
        }
    }

    #[test]
    fn rejects_other_extensions_and_non_hex_names() {
        for path in [
            "/abc.png",
            "/abc.webp.exe",
            "/abc",
            "/abc.webp/",
            "/not-hex.webp",
        ] {
            // 検証だけで完結し、ディスクは読まない（実在しないディレクトリでも 404）
            let response = respond(&request(path));
            assert_eq!(
                response.status(),
                StatusCode::NOT_FOUND,
                "{path} は拒否する"
            );
        }
    }

    #[test]
    fn returns_not_found_for_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let response = respond_in(dir.path(), &request("/deadbeef.webp"));
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/plain; charset=utf-8"
        );
        assert_eq!(response.body(), b"not found");
    }
}
