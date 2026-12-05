//! #139: H3 テンプレートの一覧とサンプル配信。
//!
//! `comfy_template_dir` の直下と `advanced/` にある `*.json` を列挙し、
//! 各テンプレートの隣の `<name>.meta.json`（label / tags / note / samples）を
//! 読んで UI に返す。meta は無くても壊れていても一覧は壊れない（警告だけ返す）。
//!
//! サンプル画像はライブラリ外（テンプレ置き場の `samples/`）にあるので、
//! Tauri コマンドで base64 の data URL にして返す。配信できるのは
//! **設定したテンプレ置き場の配下だけ**で、`..` や絶対パス、シンボリックリンクの
//! 外側を指すパスは拒否する（traversal 防止）。
//!
//! テンプレートの選択（`comfy_template_path` への保存）は `update_settings` を
//! 使う。UI から任意のパスを保存させないため、このモジュールでは一覧に載せた
//! パスだけを返す。

use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::commands::AppState;
use crate::config;

/// サンプル 1 枚の上限（ローカルの jpg / png を想定）。
const MAX_SAMPLE_BYTES: u64 = 8 * 1024 * 1024;

/// meta に載せるサンプル 1 件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TemplateSample {
    /// テンプレ置き場からの相対パス（例 `samples/03/s1.jpg`）。
    pub file: String,
    /// 元にしたクリップ名（任意）。
    pub clip: Option<String>,
}

/// 一覧の 1 件。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TemplateEntry {
    /// 拡張子なしのファイル名（例 `03_10eros_full`）。
    pub name: String,
    /// 表示名（meta の label。無ければ `name`）。
    pub label: String,
    pub tags: Vec<String>,
    pub note: String,
    pub samples: Vec<TemplateSample>,
    /// JSON のフルパス（選択すると `comfy_template_path` に保存する）。
    pub path: String,
    /// `root`（直下）| `advanced`（`advanced/` 配下）。
    pub group: String,
    /// `<name>.meta.json` があったか。
    pub meta_found: bool,
    /// meta が壊れていたときの警告（表示はするが一覧は止めない）。
    pub warning: Option<String>,
}

/// `comfy_template_list` の戻り値。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TemplateList {
    /// 設定されているテンプレ置き場（空なら未設定）。
    pub dir: String,
    pub templates: Vec<TemplateEntry>,
    /// 置き場が無い / 読めないなどの全体の警告。
    pub warnings: Vec<String>,
}

/// `comfy_template_sample` の戻り値。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TemplateSampleData {
    pub mime: String,
    /// `<img src>` にそのまま渡せる data URL。
    pub data_url: String,
}

/// meta（`<name>.meta.json`）を緩く読んだ結果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct ParsedMeta {
    label: Option<String>,
    tags: Vec<String>,
    note: String,
    samples: Vec<TemplateSample>,
}

/// テンプレ置き場を一覧する。設定が空・存在しない場合もエラーにしない。
pub fn list(dir: &str) -> TemplateList {
    let mut warnings = Vec::new();
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return TemplateList {
            dir: String::new(),
            templates: Vec::new(),
            warnings: vec![
                "テンプレ置き場が設定されていません（設定 → ComfyUI 連携で指定してください）"
                    .to_string(),
            ],
        };
    }

    let root = PathBuf::from(trimmed);
    if !root.is_dir() {
        return TemplateList {
            dir: trimmed.to_string(),
            templates: Vec::new(),
            warnings: vec![format!(
                "テンプレ置き場が見つかりません: {}",
                root.display()
            )],
        };
    }
    // 保存するパスを安定させるため、可能なら絶対パスへ直す。
    let root = fs::canonicalize(&root).unwrap_or(root);

    let mut templates = Vec::new();
    collect_dir(&root, "root", &mut templates, &mut warnings);
    collect_dir(
        &root.join("advanced"),
        "advanced",
        &mut templates,
        &mut warnings,
    );

    TemplateList {
        dir: root.display().to_string(),
        templates,
        warnings,
    }
}

/// 1 つのフォルダ直下の `*.json`（`.meta.json` を除く）を集める。
fn collect_dir(dir: &Path, group: &str, out: &mut Vec<TemplateEntry>, warnings: &mut Vec<String>) {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        // `advanced/` が無いのは普通の状態なので警告しない。
        Err(_) if group == "advanced" => return,
        Err(error) => {
            warnings.push(format!(
                "フォルダを読めません（{}）: {error}",
                dir.display()
            ));
            return;
        }
    };

    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || !is_template_json(&path) {
            continue;
        }
        let name = path
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_string();
        if name.is_empty() {
            continue;
        }
        files.push((name, path));
    }
    files.sort_by_key(|a| a.0.to_lowercase());

    for (name, path) in files {
        let meta_path = path.with_extension("meta.json");
        let mut meta_found = false;
        let mut warning = None;
        let mut parsed = ParsedMeta::default();
        match fs::read_to_string(&meta_path) {
            Ok(text) => {
                meta_found = true;
                match parse_meta(&text) {
                    Ok(value) => parsed = value,
                    Err(error) => {
                        warning = Some(format!("{name}.meta.json を読めませんでした: {error}"));
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                meta_found = true;
                warning = Some(format!("{name}.meta.json を読めませんでした: {error}"));
            }
        }

        let label = parsed
            .label
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| name.clone());
        out.push(TemplateEntry {
            name,
            label,
            tags: parsed.tags,
            note: parsed.note,
            samples: parsed.samples,
            path: path.display().to_string(),
            group: group.to_string(),
            meta_found,
            warning,
        });
    }
}

/// テンプレート本体の JSON か（`*.meta.json` は除く）。
fn is_template_json(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".json") && !lower.ends_with(".meta.json")
}

/// meta を緩く読む。型が違う項目は無視し、JSON 自体が壊れているときだけ Err。
fn parse_meta(text: &str) -> Result<ParsedMeta, String> {
    let value: Value =
        serde_json::from_str(text).map_err(|error| format!("JSON として読めません: {error}"))?;
    let Some(object) = value.as_object() else {
        return Err("JSON がオブジェクトではありません".to_string());
    };

    let label = object
        .get("label")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);

    let mut tags = Vec::new();
    if let Some(items) = object.get("tags").and_then(Value::as_array) {
        for item in items {
            let Some(tag) = item.as_str().map(str::trim) else {
                continue;
            };
            if tag.is_empty() || tags.iter().any(|existing: &String| existing == tag) {
                continue;
            }
            tags.push(tag.to_string());
        }
    }

    let note = object
        .get("note")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();

    let mut samples = Vec::new();
    if let Some(items) = object.get("samples").and_then(Value::as_array) {
        for item in items {
            let (file, clip) = match item {
                Value::String(file) => (file.trim(), None),
                Value::Object(map) => {
                    let Some(file) = map.get("file").and_then(Value::as_str) else {
                        continue;
                    };
                    let clip = map
                        .get("clip")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_string);
                    (file.trim(), clip)
                }
                _ => continue,
            };
            if file.is_empty() {
                continue;
            }
            samples.push(TemplateSample {
                file: file.to_string(),
                clip,
            });
        }
    }

    Ok(ParsedMeta {
        label,
        tags,
        note,
        samples,
    })
}

/// テンプレート本体の JSON を解決する（一覧に出た名前 + グループだけ許可）。
fn template_path(root: &Path, name: &str, group: &str) -> Result<PathBuf, String> {
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("テンプレート名が不正です".to_string());
    }
    let base = match group {
        "root" | "" => root.to_path_buf(),
        "advanced" => root.join("advanced"),
        _ => return Err("テンプレートのグループが不正です".to_string()),
    };
    let path = base.join(format!("{name}.json"));
    if !path.is_file() {
        return Err("テンプレートが見つかりません".to_string());
    }
    Ok(path)
}

/// サンプルの相対パスを、置き場の配下に限定して解決する。
fn resolve_sample(root: &Path, sample: &str) -> Result<PathBuf, String> {
    let relative = Path::new(sample);
    if relative.as_os_str().is_empty() {
        return Err("サンプルのパスが空です".to_string());
    }
    // `..` / 絶対パス / ドライブ指定 / ルート指定をすべて拒否する。
    if !relative
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
    {
        return Err("サンプルのパスが不正です".to_string());
    }

    let joined = root.join(relative);
    let canonical_root =
        fs::canonicalize(root).map_err(|_| "テンプレ置き場が見つかりません".to_string())?;
    let canonical =
        fs::canonicalize(&joined).map_err(|_| "サンプル画像が見つかりません".to_string())?;
    if !canonical.starts_with(&canonical_root) {
        return Err("テンプレ置き場の外は配信できません".to_string());
    }
    if !canonical.is_file() {
        return Err("サンプル画像が見つかりません".to_string());
    }
    Ok(canonical)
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

/// サンプル 1 枚を data URL にする。
pub fn sample_data_url(
    dir: &str,
    name: &str,
    group: &str,
    sample: &str,
) -> Result<TemplateSampleData, String> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err(
            "テンプレ置き場が設定されていません（設定 → ComfyUI 連携で指定してください）"
                .to_string(),
        );
    }
    let root = PathBuf::from(trimmed);
    if !root.is_dir() {
        return Err("テンプレ置き場が見つかりません".to_string());
    }
    let root = fs::canonicalize(&root).unwrap_or(root);

    // 一覧に載っているテンプレートのサンプルだけを配信する。
    template_path(&root, name, group)?;
    let path = resolve_sample(&root, sample)?;

    let mime = mime_for(&path).ok_or_else(|| {
        "サンプル画像の形式に対応していません（jpg / png / webp / gif / bmp）".to_string()
    })?;
    let metadata = fs::metadata(&path).map_err(|error| format!("サンプルを読めません: {error}"))?;
    if metadata.len() > MAX_SAMPLE_BYTES {
        return Err("サンプル画像が大きすぎます".to_string());
    }
    let bytes = fs::read(&path).map_err(|error| format!("サンプルを読めません: {error}"))?;
    Ok(TemplateSampleData {
        mime: mime.to_string(),
        data_url: format!("data:{mime};base64,{}", base64_encode(&bytes)),
    })
}

/// 依存を増やさないための base64 エンコード（RFC 4648・パディングあり）。
pub(crate) fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
        let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

// ---------------------------------------------------------------------------
// Tauri コマンド
// ---------------------------------------------------------------------------

/// 設定のテンプレ置き場を一覧する。ファイル読み込みだけなので短時間で終わる。
#[tauri::command]
pub fn comfy_template_list(state: State<'_, AppState>) -> TemplateList {
    let config = config::load(&state.config_path);
    list(&config.comfy_template_dir)
}

/// サンプル 1 枚を data URL で返す。UI は非表示の間これを呼ばない。
#[tauri::command]
pub async fn comfy_template_sample(
    state: State<'_, AppState>,
    name: String,
    group: String,
    sample: String,
) -> Result<TemplateSampleData, String> {
    let config_path = state.config_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = config::load(&config_path);
        sample_data_url(&config.comfy_template_dir, &name, &group, &sample)
    })
    .await
    .map_err(|error| format!("サンプルの読み込みが異常終了しました: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn write(dir: &Path, name: &str, text: &str) {
        if let Some(parent) = dir.join(name).parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(dir.join(name), text).unwrap();
    }

    #[test]
    fn empty_or_missing_dir_returns_warning_without_error() {
        let empty = list("   ");
        assert!(empty.templates.is_empty());
        assert_eq!(empty.warnings.len(), 1);

        let missing = list("Z:/definitely/not/here");
        assert!(missing.templates.is_empty());
        assert_eq!(missing.warnings.len(), 1);
    }

    #[test]
    fn list_reads_root_and_advanced_and_skips_meta_files() {
        let temp = TempDir::new().unwrap();
        let root = temp.path();
        write(root, "01_standard.json", "{}");
        write(root, "02_clothed.json", "{}");
        write(
            root,
            "02_clothed.meta.json",
            r#"{"label":"着衣","tags":["服","標準"],"note":"脱げにくい"}"#,
        );
        write(root, "advanced/05_ref.json", "{}");
        write(root, "notes.txt", "not a template");

        let listed = list(root.to_str().unwrap());
        assert!(listed.warnings.is_empty());
        let names: Vec<_> = listed
            .templates
            .iter()
            .map(|entry| (entry.group.as_str(), entry.name.as_str()))
            .collect();
        assert_eq!(
            names,
            vec![
                ("root", "01_standard"),
                ("root", "02_clothed"),
                ("advanced", "05_ref")
            ]
        );
        let clothed = &listed.templates[1];
        assert_eq!(clothed.label, "着衣");
        assert_eq!(clothed.tags, vec!["服", "標準"]);
        assert_eq!(clothed.note, "脱げにくい");
        assert!(clothed.meta_found);
        assert!(clothed.warning.is_none());
        // meta が無ければファイル名を表示名にする。
        assert_eq!(listed.templates[0].label, "01_standard");
        assert!(!listed.templates[0].meta_found);
    }

    #[test]
    fn broken_or_odd_meta_does_not_break_the_list() {
        let temp = TempDir::new().unwrap();
        let root = temp.path();
        write(root, "broken.json", "{}");
        write(root, "broken.meta.json", "{ not json");
        write(root, "array.json", "{}");
        write(root, "array.meta.json", "[]");
        write(root, "odd.json", "{}");
        write(
            root,
            "odd.meta.json",
            r#"{"label":42,"tags":[1,"ok",null,"ok"],"note":false,"samples":[{"file":3},{"file":""},"samples/a.jpg"]}"#,
        );

        let listed = list(root.to_str().unwrap());
        assert_eq!(listed.templates.len(), 3);
        let by_name = |name: &str| {
            listed
                .templates
                .iter()
                .find(|entry| entry.name == name)
                .unwrap()
        };

        let broken = by_name("broken");
        assert_eq!(broken.label, "broken");
        assert!(broken.warning.is_some());
        assert!(broken.tags.is_empty());

        let array = by_name("array");
        assert_eq!(array.label, "array");
        assert!(array.warning.is_some());

        let odd = by_name("odd");
        assert_eq!(odd.label, "odd");
        assert_eq!(odd.tags, vec!["ok"]);
        assert!(odd.note.is_empty());
        assert_eq!(
            odd.samples,
            vec![TemplateSample {
                file: "samples/a.jpg".to_string(),
                clip: None
            }]
        );
    }

    #[test]
    fn sample_is_served_only_from_inside_the_template_dir() {
        let temp = TempDir::new().unwrap();
        let root = temp.path();
        write(root, "03.json", "{}");
        // 1x1 の PNG（テスト用のダミー）。
        let png = [
            0x89u8, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        write(root, "samples/03/s1.png", "");
        fs::write(root.join("samples/03/s1.png"), png).unwrap();

        let data =
            sample_data_url(root.to_str().unwrap(), "03", "root", "samples/03/s1.png").unwrap();
        assert_eq!(data.mime, "image/png");
        assert!(data
            .data_url
            .starts_with("data:image/png;base64,iVBORw0KGgo"));

        // 置き場の外・`..`・絶対パスは拒否する。
        let outside = temp.path().parent().unwrap().join("outside.png");
        fs::write(&outside, png).unwrap();
        assert!(sample_data_url(root.to_str().unwrap(), "03", "root", "../outside.png").is_err());
        assert!(sample_data_url(
            root.to_str().unwrap(),
            "03",
            "root",
            &outside.display().to_string()
        )
        .is_err());
        // 一覧に無いテンプレート名も拒否する。
        assert!(
            sample_data_url(root.to_str().unwrap(), "99", "root", "samples/03/s1.png").is_err()
        );
        assert!(
            sample_data_url(root.to_str().unwrap(), "03", "unknown", "samples/03/s1.png").is_err()
        );
    }

    #[test]
    fn sample_rejects_unsupported_formats_and_missing_files() {
        let temp = TempDir::new().unwrap();
        let root = temp.path();
        write(root, "03.json", "{}");
        write(root, "samples/03/s1.txt", "not an image");

        assert!(
            sample_data_url(root.to_str().unwrap(), "03", "root", "samples/03/s1.txt").is_err()
        );
        assert!(
            sample_data_url(root.to_str().unwrap(), "03", "root", "samples/03/none.png").is_err()
        );
    }

    #[test]
    fn base64_encodes_with_padding() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }
}
