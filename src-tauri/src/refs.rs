//! #168: ComfyUI の `input` フォルダにある参照画像の一覧とサムネイル。
//!
//! 工房の生成パネルは、参照スロットの差し替え先として `ComfyUI/input` の
//! 画像を選ばせる。ここでは
//!
//! - 一覧（名前・バイト数・更新日時） … [`list`]
//! - 1 枚のサムネイル（data URL） … [`data_url`]
//!
//! だけを扱う。配信できるのは **設定した input フォルダの配下だけ**で、
//! `..` や絶対パスは拒否する（traversal 防止）。
//!
//! input フォルダは `comfy_input_dir` が正。空のときは
//! `comfy_workflows_dir`（`ComfyUI/user/default/workflows`）の先祖から
//! `input` を探す（ComfyUI の標準配置なら設定なしで見つかる）。

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::State;

use crate::commands::AppState;
use crate::config::{self, AppConfig};
use crate::templates::base64_encode;

/// サムネイルにできる 1 枚の上限（ローカルの jpg / png を想定）。
const MAX_REF_IMAGE_BYTES: u64 = 8 * 1024 * 1024;

/// 一覧に載せる最大件数（巨大な input フォルダでも UI が固まらないように）。
const MAX_LISTED_IMAGES: usize = 500;

/// `input` を探すときに遡る先祖の数（`workflows` → `default` → `user` → `ComfyUI`）。
const MAX_ANCESTOR_DEPTH: usize = 4;

/// 一覧の 1 件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefImage {
    /// input フォルダ直下のファイル名（例 `ref1.png`）。
    pub name: String,
    pub bytes: u64,
    /// 最終更新（UNIX エポックからのミリ秒）。読めなければ `None`。
    pub modified_ms: Option<u64>,
}

/// `comfy_ref_list` の戻り値。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefImageList {
    /// 実際に読んだフォルダ（未設定・欠損なら空文字）。
    pub dir: String,
    /// 新しい順（更新日時 → 名前）。
    pub images: Vec<RefImage>,
    /// 未設定・欠損・上限超過などの注意。
    pub warnings: Vec<String>,
}

/// `comfy_ref_thumb` の戻り値。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefImageData {
    pub mime: String,
    /// `<img src>` にそのまま渡せる data URL。
    pub data_url: String,
}

/// input フォルダを決める。
///
/// 1. `comfy_input_dir` が設定されていればそれ
/// 2. 空なら `comfy_workflows_dir` の先祖にある `input`
///
/// どちらも無ければ空文字（一覧は空 + 警告になる）。
pub fn resolve_input_dir(config: &AppConfig) -> String {
    let explicit = config.comfy_input_dir.trim();
    if !explicit.is_empty() {
        return explicit.to_string();
    }
    let workflows = config.comfy_workflows_dir.trim();
    if workflows.is_empty() {
        return String::new();
    }
    let mut current = Path::new(workflows);
    for _ in 0..=MAX_ANCESTOR_DEPTH {
        let candidate = current.join("input");
        if candidate.is_dir() {
            return candidate.display().to_string();
        }
        match current.parent() {
            Some(parent) => current = parent,
            None => break,
        }
    }
    String::new()
}

/// input フォルダを一覧する。未設定・欠損でもエラーにしない。
pub fn list(config: &AppConfig) -> RefImageList {
    let dir = resolve_input_dir(config);
    if dir.is_empty() {
        return RefImageList {
            dir: String::new(),
            images: Vec::new(),
            warnings: vec![
                "参照画像のフォルダ（ComfyUI/input）が見つかりません。設定 → ComfyUI の input フォルダを指定してください"
                    .to_string(),
            ],
        };
    }
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        return RefImageList {
            dir,
            images: Vec::new(),
            warnings: vec![format!(
                "参照画像のフォルダが見つかりません: {}",
                root.display()
            )],
        };
    }
    let root = fs::canonicalize(&root).unwrap_or(root);

    let Ok(entries) = fs::read_dir(&root) else {
        return RefImageList {
            dir: root.display().to_string(),
            images: Vec::new(),
            warnings: vec![format!(
                "参照画像のフォルダを読めません: {}",
                root.display()
            )],
        };
    };

    let mut images = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || !is_ref_image(&path) {
            continue;
        }
        let Some(name) = image_name(&root, &path) else {
            continue;
        };
        let metadata = fs::metadata(&path).ok();
        images.push(RefImage {
            name,
            bytes: metadata.as_ref().map(|meta| meta.len()).unwrap_or(0),
            modified_ms: metadata.as_ref().and_then(modified_ms),
        });
    }
    images.sort_by(|left, right| {
        right
            .modified_ms
            .cmp(&left.modified_ms)
            .then_with(|| left.name.cmp(&right.name))
    });

    let mut warnings = Vec::new();
    if images.len() > MAX_LISTED_IMAGES {
        images.truncate(MAX_LISTED_IMAGES);
        warnings.push(format!(
            "参照画像が多いため、新しい {MAX_LISTED_IMAGES} 件だけを表示しています"
        ));
    }
    RefImageList {
        dir: root.display().to_string(),
        images,
        warnings,
    }
}

/// 1 枚を data URL にする。input フォルダの外・未対応形式・大きすぎるファイルは拒否する。
pub fn data_url(config: &AppConfig, name: &str) -> Result<RefImageData, String> {
    let dir = resolve_input_dir(config);
    if dir.is_empty() {
        return Err("参照画像のフォルダ（ComfyUI/input）が設定されていません".to_string());
    }
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        return Err("参照画像のフォルダが見つかりません".to_string());
    }
    let path = resolve_ref_path(&root, name)?;
    let mime = mime_for(&path).ok_or_else(|| {
        "参照画像の形式に対応していません（jpg / png / webp / gif / bmp）".to_string()
    })?;
    let metadata = fs::metadata(&path).map_err(|error| format!("参照画像を読めません: {error}"))?;
    if metadata.len() > MAX_REF_IMAGE_BYTES {
        return Err("参照画像が大きすぎます".to_string());
    }
    let bytes = fs::read(&path).map_err(|error| format!("参照画像を読めません: {error}"))?;
    Ok(RefImageData {
        mime: mime.to_string(),
        data_url: format!("data:{mime};base64,{}", base64_encode(&bytes)),
    })
}

/// 相対名を input フォルダの配下に限定して解決する。
fn resolve_ref_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("参照画像の名前が空です".to_string());
    }
    let relative = Path::new(trimmed);
    // `..` / 絶対パス / ドライブ指定 / ルート指定をすべて拒否する。
    if !relative
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
    {
        return Err("参照画像の名前が不正です".to_string());
    }
    let joined = root.join(relative);
    let canonical_root =
        fs::canonicalize(root).map_err(|_| "参照画像のフォルダが見つかりません".to_string())?;
    let canonical =
        fs::canonicalize(&joined).map_err(|_| "参照画像が見つかりません".to_string())?;
    if !canonical.starts_with(&canonical_root) {
        return Err("参照画像のフォルダの外は配信できません".to_string());
    }
    if !canonical.is_file() {
        return Err("参照画像が見つかりません".to_string());
    }
    Ok(canonical)
}

/// input フォルダからの相対名（区切りは `/`）。読めない名前は `None`。
fn image_name(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for component in relative.components() {
        match component {
            Component::Normal(value) => parts.push(value.to_str()?.to_string()),
            _ => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn is_ref_image(path: &Path) -> bool {
    mime_for(path).is_some()
}

/// 拡張子から MIME を決める（対応外は None）。
fn mime_for(path: &Path) -> Option<&'static str> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

fn modified_ms(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|elapsed| elapsed.as_millis() as u64)
}

// ---------------------------------------------------------------------------
// Tauri コマンド
// ---------------------------------------------------------------------------

/// 設定の input フォルダを一覧する。メタデータだけなので短時間で終わる。
#[tauri::command]
pub fn comfy_ref_list(state: State<'_, AppState>) -> RefImageList {
    let config = config::load(&state.config_path);
    list(&config)
}

/// 参照画像 1 枚を data URL で返す。UI は非表示の間これを呼ばない。
#[tauri::command]
pub async fn comfy_ref_thumb(
    state: State<'_, AppState>,
    name: String,
) -> Result<RefImageData, String> {
    let config_path = state.config_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = config::load(&config_path);
        data_url(&config, &name)
    })
    .await
    .map_err(|error| format!("参照画像の読み込みが異常終了しました: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn config(input_dir: &str, workflows_dir: &str) -> AppConfig {
        AppConfig {
            comfy_input_dir: input_dir.to_string(),
            comfy_workflows_dir: workflows_dir.to_string(),
            ..Default::default()
        }
    }

    fn write(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, bytes).unwrap();
    }

    /// 1x1 の PNG（テスト用のダミー）。
    const PNG: &[u8] = &[
        0x89u8, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    #[test]
    fn input_dir_is_explicit_setting_first() {
        let temp = TempDir::new().unwrap();
        let input = temp.path().join("ComfyUI").join("input");
        fs::create_dir_all(&input).unwrap();
        assert_eq!(
            resolve_input_dir(&config(input.to_str().unwrap(), "")),
            input.display().to_string()
        );
    }

    #[test]
    fn input_dir_falls_back_to_the_workflows_ancestor() {
        let temp = TempDir::new().unwrap();
        let comfy = temp.path().join("ComfyUI");
        let input = comfy.join("input");
        let workflows = comfy.join("user").join("default").join("workflows");
        fs::create_dir_all(&input).unwrap();
        fs::create_dir_all(&workflows).unwrap();

        let resolved = resolve_input_dir(&config("", workflows.to_str().unwrap()));
        assert_eq!(resolved, input.display().to_string());

        // 見つからなければ空（エラーにしない）。
        assert!(resolve_input_dir(&config("", "")).is_empty());
        assert!(
            resolve_input_dir(&config("", temp.path().join("nope").to_str().unwrap())).is_empty()
        );
    }

    #[test]
    fn list_returns_image_metadata_newest_first_and_skips_non_images() {
        let temp = TempDir::new().unwrap();
        let input = temp.path().join("input");
        write(&input.join("a.png"), PNG);
        write(&input.join("b.JPG"), b"jpeg");
        // 参照は input 直下だけを対象にする（サブフォルダは一覧しない）。
        write(&input.join("sub").join("c.webp"), b"webp");
        write(&input.join("notes.txt"), b"not an image");

        let listed = list(&config(input.to_str().unwrap(), ""));
        assert!(listed.warnings.is_empty());
        let names: Vec<&str> = listed
            .images
            .iter()
            .map(|image| image.name.as_str())
            .collect();
        assert_eq!(names.len(), 2);
        assert!(names.contains(&"a.png"));
        assert!(names.contains(&"b.JPG"));
        assert!(listed.images.iter().all(|image| image.bytes > 0));
        assert!(listed
            .images
            .iter()
            .all(|image| image.modified_ms.is_some()));
    }

    #[test]
    fn missing_input_dir_returns_a_warning_instead_of_failing() {
        let empty = list(&config("", ""));
        assert!(empty.images.is_empty());
        assert_eq!(empty.warnings.len(), 1);

        let missing = list(&config("Z:/definitely/not/here", ""));
        assert!(missing.images.is_empty());
        assert_eq!(missing.warnings.len(), 1);
        assert!(missing.warnings[0].contains("見つかりません"));
    }

    #[test]
    fn thumb_serves_images_only_from_inside_the_input_dir() {
        let temp = TempDir::new().unwrap();
        let input = temp.path().join("input");
        write(&input.join("ref.png"), PNG);
        let config = config(input.to_str().unwrap(), "");

        let data = data_url(&config, "ref.png").unwrap();
        assert_eq!(data.mime, "image/png");
        assert!(data
            .data_url
            .starts_with("data:image/png;base64,iVBORw0KGgo"));

        // フォルダの外・`..`・絶対パスは拒否する。
        let outside = temp.path().join("outside.png");
        write(&outside, PNG);
        assert!(data_url(&config, "../outside.png").is_err());
        assert!(data_url(&config, outside.to_str().unwrap()).is_err());
        assert!(data_url(&config, "").is_err());
        // 未対応形式・存在しないファイルも拒否する。
        write(&input.join("notes.txt"), b"x");
        assert!(data_url(&config, "notes.txt").is_err());
        assert!(data_url(&config, "missing.png").is_err());
    }

    #[test]
    fn thumb_requires_a_configured_input_dir() {
        assert!(data_url(&config("", ""), "ref.png").is_err());
        assert!(data_url(&config("Z:/definitely/not/here", ""), "ref.png").is_err());
    }
}
