//! #193: プロンプト候補の一括インポート。
//!
//! `{version, units: [{kind, text, role, lang, tags, favorite, usage_count, source}]}`
//! の JSON を読み、`prompt_units` へ「追記のみ」で入れる。
//!
//! - 正規化テキスト（NFKC = 全角 / 半角の統一、小文字化、空白の畳み込み）が
//!   既存と同じ行は **スキップ** する。ファイル内の重複も先勝ちでスキップ。
//! - 論理削除済みの本文も重複判定に含める（削除した候補を復活させない）。
//! - 1 件ずつ `prompt_unit_versions` へ初版を残す。
//! - 不正な行（未知の `kind`、空の本文など）はその行だけ `failed` に数え、
//!   残りの行は取り込む（1 行のせいで全体を捨てない）。
//! - `source` は JSON にはあるが、いまのスキーマに列が無いので保存しない。
//!
//! 同じ処理を Tauri コマンド（`import_prompt_units`）と CLI
//! （`cargo run --bin import_units -- <path>`）の両方から使う。

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::index::db::{self, ImportedPromptUnit};
use crate::promptlab::category::{classify, Category};

/// 対応している JSON の `version`。
pub const IMPORT_VERSION: u32 = 1;

/// 読み込むファイルの上限（壊れた / 巨大なファイルで固まらないように）。
const MAX_IMPORT_BYTES: u64 = 64 * 1024 * 1024;

/// `errors` に残す最大件数（画面 / 端末が巨大にならないように）。
const MAX_ERRORS: usize = 20;

/// インポートの結果件数。Tauri コマンドの戻り値そのもの。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct ImportSummary {
    /// 新しく入れた件数。
    pub added: u64,
    /// 正規化テキストが同じで飛ばした件数。
    pub skipped: u64,
    /// 不正な行として飛ばした件数。
    pub failed: u64,
}

/// 結果本体と、失敗した行の理由（CLI の表示用。コマンドは件数だけ返す）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImportOutcome {
    pub summary: ImportSummary,
    /// 失敗した行の理由（先頭 [`MAX_ERRORS`] 件）。
    pub errors: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct ImportFile {
    /// 省略は 0 として扱い、[`IMPORT_VERSION`] 以外はエラーにする。
    #[serde(default)]
    version: u32,
    #[serde(default)]
    units: Vec<ImportUnit>,
}

#[derive(Debug, Deserialize)]
struct ImportUnit {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    role: Option<String>,
    #[serde(default)]
    lang: Option<String>,
    #[serde(default)]
    tags: Option<Vec<String>>,
    #[serde(default)]
    favorite: bool,
    /// 生成に使った回数。負の値は 0 に丸める。
    #[serde(default)]
    usage_count: i64,
    // `source` など未知のキーは無視する（スキーマに列が無い）。
}

/// 重複判定に使うキー。表示用の本文は変えない。
///
/// NFKC で全角英数・記号を半角にそろえ、小文字化し、空白（全角空白を含む）を
/// 1 個の半角空白へ畳む。UI の `normalizeForSearch` と同じ考え方。
pub fn normalize_text_key(text: &str) -> String {
    let folded: String = text.nfkc().collect::<String>().to_lowercase();
    folded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 候補にしない断片か（#205）。
///
/// - 括弧だけで囲まれたメタ情報: `(still 149858861 left)`
/// - 5 語未満で動詞句の途中から始まる断片: `defines her face`,
///   `and define her face`
///
/// 「cinematic lighting」のような短いフレーズは残す（語数だけでは捨てない）。
pub fn is_noise_text(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }

    let lower = trimmed.to_ascii_lowercase();
    let wrapped = (trimmed.starts_with('(') && trimmed.ends_with(')'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'));
    if wrapped && lower.chars().any(|ch| ch.is_ascii_digit()) {
        return true;
    }

    let words: Vec<&str> = lower.split_whitespace().collect();
    if words.len() < 5 {
        let first = words.first().copied().unwrap_or_default();
        // 動詞句の途中から始まる断片（目的語や主語が欠けている）。
        if matches!(
            first,
            "and"
                | "define"
                | "defines"
                | "give"
                | "gives"
                | "keep"
                | "keeps"
                | "show"
                | "shows"
                | "make"
                | "makes"
                | "take"
                | "takes"
        ) {
            return true;
        }
    }

    false
}

/// ファイルを読んで取り込む。
pub fn import_file(conn: &Connection, path: &Path) -> Result<ImportOutcome, String> {
    let meta = fs::metadata(path)
        .map_err(|error| format!("インポートするファイルを読めません: {error}"))?;
    if !meta.is_file() {
        return Err("インポートするファイルではありません".to_string());
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return Err(format!(
            "ファイルが大きすぎます（上限 {} MB）",
            MAX_IMPORT_BYTES / (1024 * 1024)
        ));
    }
    let bytes =
        fs::read(path).map_err(|error| format!("インポートするファイルを読めません: {error}"))?;
    let json = String::from_utf8_lossy(&bytes);
    // Windows のメモ帳などが付ける BOM は JSON の外なので落とす。
    import_json(conn, json.trim_start_matches('\u{feff}'))
}

/// JSON 文字列を取り込む（テストと CLI から共用）。
pub fn import_json(conn: &Connection, json: &str) -> Result<ImportOutcome, String> {
    let file: ImportFile =
        serde_json::from_str(json).map_err(|error| format!("JSON を解析できません: {error}"))?;
    if file.version != IMPORT_VERSION {
        return Err(format!(
            "対応していない version です: {}（対応: {IMPORT_VERSION}）",
            file.version
        ));
    }
    import_units(conn, &file.units)
}

fn import_units(conn: &Connection, units: &[ImportUnit]) -> Result<ImportOutcome, String> {
    let mut outcome = ImportOutcome::default();

    // 既存（論理削除済みを含む）の本文をキーにしておく。
    let mut seen: HashSet<String> = db::prompt_unit_texts(conn)
        .map_err(|error| format!("既存の候補を読めません: {error}"))?
        .iter()
        .map(|text| normalize_text_key(text))
        .collect();

    let mut rows: Vec<ImportedPromptUnit> = Vec::new();
    for (index, unit) in units.iter().enumerate() {
        let number = index + 1;
        let kind = match db::normalize_kind(&unit.kind) {
            Ok(kind) => kind,
            Err(error) => {
                push_error(&mut outcome, format!("{number} 件目: {error}"));
                outcome.summary.failed += 1;
                continue;
            }
        };
        let text = match db::normalize_text(&unit.text) {
            Ok(text) => text,
            Err(error) => {
                push_error(&mut outcome, format!("{number} 件目: {error}"));
                outcome.summary.failed += 1;
                continue;
            }
        };
        let tags = match db::normalize_tags(unit.tags.as_deref()) {
            Ok(tags) => tags,
            Err(error) => {
                push_error(&mut outcome, format!("{number} 件目: {error}"));
                outcome.summary.failed += 1;
                continue;
            }
        };

        // メタ情報や不完全な断片は候補にしない。
        if is_noise_text(&text) {
            outcome.summary.skipped += 1;
            continue;
        }

        // ファイル内の重複も、既存と同じ本文も、先勝ちでスキップする。
        if !seen.insert(normalize_text_key(&text)) {
            outcome.summary.skipped += 1;
            continue;
        }

        // #205: `role` が既知のカテゴリなら尊重し、無い / 未知なら本文を分類する。
        // 旧 `light` / `audio` も `Category::parse` が新しい名前に寄せる。
        let role = unit
            .role
            .as_deref()
            .and_then(Category::parse)
            .unwrap_or_else(|| classify(&text));

        rows.push(ImportedPromptUnit {
            kind,
            text,
            lang: unit.lang.as_deref().unwrap_or_default().trim().to_string(),
            role: role.as_str().to_string(),
            tags,
            favorite: unit.favorite,
            usage_count: unit.usage_count.max(0),
        });
    }

    let added = db::insert_imported_prompt_units(conn, &rows)
        .map_err(|error| format!("候補を保存できません: {error}"))?;
    outcome.summary.added = added as u64;
    Ok(outcome)
}

fn push_error(outcome: &mut ImportOutcome, message: String) {
    if outcome.errors.len() < MAX_ERRORS {
        outcome.errors.push(message);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::db::PromptUnitFilter;
    use tempfile::TempDir;

    fn unit(text: &str, kind: &str) -> serde_json::Value {
        serde_json::json!({
            "kind": kind,
            "text": text,
            "role": "camera",
            "lang": "en",
            "tags": [],
            "favorite": false,
            "usage_count": 1,
            "source": "test/source.txt"
        })
    }

    fn json(units: &[serde_json::Value]) -> String {
        serde_json::json!({ "version": 1, "units": units }).to_string()
    }

    fn import(conn: &Connection, units: &[serde_json::Value]) -> ImportOutcome {
        import_json(conn, &json(units)).unwrap()
    }

    #[test]
    fn imports_units_and_writes_the_first_version() {
        let conn = db::open_in_memory().unwrap();
        let outcome = import(
            &conn,
            &[
                unit("soft rim light", "phrase"),
                unit("ネオンに滲む雨の路地", "sentence"),
            ],
        );

        assert_eq!(
            outcome.summary,
            ImportSummary {
                added: 2,
                skipped: 0,
                failed: 0
            }
        );
        let page = db::list_prompt_units(&conn, &PromptUnitFilter::default()).unwrap();
        assert_eq!(page.total, 2);

        let first = page
            .units
            .iter()
            .find(|row| row.text == "soft rim light")
            .unwrap();
        assert_eq!(first.kind, "phrase");
        assert_eq!(first.role, "camera");
        assert_eq!(first.lang, "en");
        assert_eq!(first.usage_count, 1);
        let versions = db::list_prompt_unit_versions(&conn, first.id).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].text, "soft rim light");
    }

    #[test]
    fn import_uses_the_shared_classifier_for_missing_roles() {
        let conn = db::open_in_memory().unwrap();
        let units = [
            serde_json::json!({
                "kind": "phrase",
                "text": "wearing a black coat",
                "role": null
            }),
            serde_json::json!({
                "kind": "phrase",
                "text": "soft rim light",
                "role": "light"
            }),
            serde_json::json!({
                "kind": "phrase",
                "text": "unknown role text",
                "role": "のど"
            }),
        ];
        let outcome = import(&conn, &units);
        assert_eq!(outcome.summary.added, 3);

        let page = db::list_prompt_units(&conn, &PromptUnitFilter::default()).unwrap();
        let role = |text: &str| {
            page.units
                .iter()
                .find(|unit| unit.text == text)
                .unwrap()
                .role
                .clone()
        };
        assert_eq!(role("wearing a black coat"), "outfit");
        // 旧 `light` は新しい `lighting` へ寄せる。
        assert_eq!(role("soft rim light"), "lighting");
        // 未知の値は本文を分類する（この文はどの規則にも当たらず style）。
        assert_eq!(role("unknown role text"), "style");
    }

    #[test]
    fn noise_fragments_are_not_imported() {
        assert!(is_noise_text("(still 149858861 left)"));
        assert!(is_noise_text("(still 149213987)"));
        assert!(is_noise_text("defines her face"));
        assert!(is_noise_text("and define her face"));
        assert!(is_noise_text("gives the exact body"));
        // 短くても意味のあるフレーズは残す。
        assert!(!is_noise_text("cinematic lighting"));
        assert!(!is_noise_text("short black bob with bangs"));

        let conn = db::open_in_memory().unwrap();
        let outcome = import(
            &conn,
            &[
                unit("(still 149858861 left)", "phrase"),
                unit("defines her face", "phrase"),
                unit("cinematic lighting", "phrase"),
            ],
        );
        assert_eq!(
            outcome.summary,
            ImportSummary {
                added: 1,
                skipped: 2,
                failed: 0
            }
        );
        let page = db::list_prompt_units(&conn, &PromptUnitFilter::default()).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.units[0].text, "cinematic lighting");
    }

    #[test]
    fn skips_duplicates_by_normalized_text() {
        let conn = db::open_in_memory().unwrap();
        import(&conn, &[unit("Neon Light", "phrase")]);

        // 全角 / 半角、大文字小文字、空白の違いは同じ本文として扱う。
        let outcome = import(
            &conn,
            &[
                unit("ＮＥＯＮ　ＬＩＧＨＴ", "phrase"),
                unit("neon   light", "word"),
                unit("soft rim light", "phrase"),
            ],
        );

        assert_eq!(
            outcome.summary,
            ImportSummary {
                added: 1,
                skipped: 2,
                failed: 0
            }
        );
        assert_eq!(
            db::list_prompt_units(&conn, &PromptUnitFilter::default())
                .unwrap()
                .total,
            2
        );
    }

    #[test]
    fn running_twice_does_not_add_anything() {
        let conn = db::open_in_memory().unwrap();
        let payload = json(&[
            unit("first prompt", "sentence"),
            unit("second prompt", "sentence"),
        ]);

        let first = import_json(&conn, &payload).unwrap();
        let second = import_json(&conn, &payload).unwrap();

        assert_eq!(first.summary.added, 2);
        assert_eq!(
            second.summary,
            ImportSummary {
                added: 0,
                skipped: 2,
                failed: 0
            }
        );
        assert_eq!(
            db::list_prompt_units(&conn, &PromptUnitFilter::default())
                .unwrap()
                .total,
            2
        );
    }

    #[test]
    fn broken_json_is_rejected() {
        let conn = db::open_in_memory().unwrap();
        let error = import_json(&conn, "{ not json").unwrap_err();
        assert!(error.contains("JSON を解析できません"), "{error}");
        assert_eq!(
            db::list_prompt_units(&conn, &PromptUnitFilter::default())
                .unwrap()
                .total,
            0
        );
    }

    #[test]
    fn missing_or_unknown_version_is_rejected() {
        let conn = db::open_in_memory().unwrap();
        assert!(import_json(&conn, r#"{"units":[]}"#)
            .unwrap_err()
            .contains("version"));
        assert!(import_json(&conn, r#"{"version":2,"units":[]}"#)
            .unwrap_err()
            .contains("version"));
    }

    #[test]
    fn empty_units_is_a_no_op() {
        let conn = db::open_in_memory().unwrap();
        let outcome = import_json(&conn, r#"{"version":1,"units":[]}"#).unwrap();
        assert_eq!(outcome.summary, ImportSummary::default());
        assert!(outcome.errors.is_empty());
    }

    #[test]
    fn file_with_bom_is_imported() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("seed.json");
        fs::write(
            &path,
            format!("\u{feff}{}", json(&[unit("bom prompt", "word")])),
        )
        .unwrap();

        let conn = db::open_in_memory().unwrap();
        let outcome = import_file(&conn, &path).unwrap();
        assert_eq!(outcome.summary.added, 1);
        assert_eq!(
            db::list_prompt_units(&conn, &PromptUnitFilter::default())
                .unwrap()
                .total,
            1
        );
    }

    #[test]
    fn invalid_kind_is_counted_as_failed_without_stopping() {
        let conn = db::open_in_memory().unwrap();
        let outcome = import(
            &conn,
            &[
                unit("valid prompt", "sentence"),
                unit("broken kind", "paragraph"),
                unit("   ", "sentence"),
            ],
        );

        assert_eq!(
            outcome.summary,
            ImportSummary {
                added: 1,
                skipped: 0,
                failed: 2
            }
        );
        assert_eq!(outcome.errors.len(), 2);
        assert!(outcome.errors[0].contains("kind"));
        assert_eq!(
            db::list_prompt_units(&conn, &PromptUnitFilter::default())
                .unwrap()
                .total,
            1
        );
    }

    #[test]
    fn deleted_unit_is_not_revived() {
        let conn = db::open_in_memory().unwrap();
        import(&conn, &[unit("deleted prompt", "sentence")]);
        let page = db::list_prompt_units(&conn, &PromptUnitFilter::default()).unwrap();
        let id = page.units[0].id;
        db::delete_prompt_unit(&conn, id).unwrap();

        let outcome = import(&conn, &[unit("ＤＥＬＥＴＥＤ　ＰＲＯＭＰＴ", "sentence")]);
        assert_eq!(outcome.summary.added, 0);
        assert_eq!(outcome.summary.skipped, 1);

        // 生きている候補は 0 のまま、削除の印も残る。
        assert_eq!(
            db::list_prompt_units(&conn, &PromptUnitFilter::default())
                .unwrap()
                .total,
            0
        );
        let deleted = db::get_prompt_unit(&conn, id).unwrap();
        assert!(deleted.deleted_at.is_some());
        assert_eq!(db::list_prompt_unit_versions(&conn, id).unwrap().len(), 1);
    }

    #[test]
    fn thousand_units_are_imported_and_search_still_works() {
        let conn = db::open_in_memory().unwrap();
        let units: Vec<serde_json::Value> = (0..1000)
            .map(|index| unit(&format!("ポニーテールの候補 {index:04}"), "phrase"))
            .collect();

        let outcome = import(&conn, &units);
        assert_eq!(outcome.summary.added, 1000);

        let filter = PromptUnitFilter {
            limit: 1000,
            ..Default::default()
        };
        assert_eq!(db::list_prompt_units(&conn, &filter).unwrap().total, 1000);
        let found = db::search_prompt_units(&conn, "ポニー", &PromptUnitFilter::default()).unwrap();
        assert!(found.total >= 3, "FTS trigram で部分一致できる");
    }
}
