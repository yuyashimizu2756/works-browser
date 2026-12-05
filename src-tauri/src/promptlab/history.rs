//! 生成ジョブの履歴（#169）。
//!
//! 終わった H3 ジョブを `pl_generation_history` へ 1 行ずつ **追記** する。
//! テーブルは v20 で追加したもので、既存の索引（`roots` / `works` / `files`）と
//! 工房のデータには触らない。`UPDATE` / `DELETE` はスキーマ側のトリガで拒否する。
//!
//! - `status` は `success`（完了）/ `error`（失敗）/ `canceled`（中止）。
//! - `prompt` / `negative` は生成時に ComfyUI へ渡した本文そのもの。
//! - `params_json` には [`HistoryParams`]（サイズ・フレーム数・steps・seed・DEMO）を
//!   保存する。失敗ジョブの「同じ設定で再試行」はこの行から組み立てる。
//! - `output_path` は出力フォルダからの相対パス（`job_x/file.mp4`）。DEMO は `None`。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

/// 完了。
pub const STATUS_SUCCESS: &str = "success";
/// 失敗。
pub const STATUS_ERROR: &str = "error";
/// 中止。
pub const STATUS_CANCELED: &str = "canceled";

/// #203: チップから組み立てた本文で生成した。
pub const PROMPT_MODE_CHIPS: &str = "chips";
/// #203: 直接編集した本文で生成した。
pub const PROMPT_MODE_MANUAL: &str = "manual";

/// #203: 未知のモードはチップ扱いにする（旧データ・将来の値で壊れない）。
pub fn normalize_prompt_mode(value: &str) -> String {
    if value == PROMPT_MODE_MANUAL {
        PROMPT_MODE_MANUAL.to_string()
    } else {
        PROMPT_MODE_CHIPS.to_string()
    }
}

fn default_prompt_mode() -> String {
    PROMPT_MODE_CHIPS.to_string()
}

/// 一覧の既定件数。
pub const DEFAULT_LIMIT: usize = 200;
/// 一覧の上限。UI が巨大な履歴を一度に要求しても DB を重くしない。
pub const MAX_LIMIT: usize = 1_000;

/// 履歴のエラー。
#[derive(Debug, thiserror::Error)]
pub enum HistoryError {
    #[error("データベースエラー: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("履歴の status が不正です: {0}")]
    InvalidStatus(String),
}

pub type Result<T> = std::result::Result<T, HistoryError>;

/// 生成時のパラメータ（再試行に使う）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryParams {
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub steps: u32,
    pub seed: u64,
    #[serde(default)]
    pub demo: bool,
    /// #203: `chips` | `manual`。旧データは `chips`。
    #[serde(default = "default_prompt_mode")]
    pub prompt_mode: String,
}

impl Default for HistoryParams {
    fn default() -> Self {
        Self {
            width: 576,
            height: 864,
            frames: 124,
            steps: 4,
            seed: 1,
            demo: false,
            prompt_mode: default_prompt_mode(),
        }
    }
}

/// 履歴 1 行（UI へ返す形）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HistoryEntry {
    pub id: i64,
    pub job_id: String,
    pub started_at: i64,
    pub finished_at: i64,
    /// `success` | `error` | `canceled`。
    pub status: String,
    pub duration_ms: i64,
    pub prompt: String,
    pub negative: String,
    pub params: HistoryParams,
    /// 出力フォルダからの相対パス（DEMO・失敗は `None`）。
    pub output_path: Option<String>,
    pub error: Option<String>,
}

/// 追記する 1 行。
#[derive(Debug, Clone)]
pub struct NewHistoryEntry {
    pub job_id: String,
    pub started_at: i64,
    pub finished_at: i64,
    pub status: String,
    pub duration_ms: i64,
    pub prompt: String,
    pub negative: String,
    pub params: HistoryParams,
    pub output_path: Option<String>,
    pub error: Option<String>,
}

impl NewHistoryEntry {
    /// `H3Job` の状態名（`done` / `error` / `cancelled`）から履歴の status を作る。
    /// それ以外（実行中）は `None`。
    pub fn status_for(state: &str) -> Option<&'static str> {
        match state {
            "done" => Some(STATUS_SUCCESS),
            "error" => Some(STATUS_ERROR),
            "cancelled" => Some(STATUS_CANCELED),
            _ => None,
        }
    }
}

/// `status` として受け付ける値か。
pub fn is_valid_status(status: &str) -> bool {
    matches!(status, STATUS_SUCCESS | STATUS_ERROR | STATUS_CANCELED)
}

fn escape_like(query: &str) -> String {
    let mut escaped = String::with_capacity(query.len() + 2);
    for ch in query.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            other => escaped.push(other),
        }
    }
    escaped
}

fn row_to_entry(row: &Row<'_>) -> rusqlite::Result<HistoryEntry> {
    let params_json: String = row.get("params_json")?;
    Ok(HistoryEntry {
        id: row.get("id")?,
        job_id: row.get("job_id")?,
        started_at: row.get("started_at")?,
        finished_at: row.get("finished_at")?,
        status: row.get("status")?,
        duration_ms: row.get("duration_ms")?,
        prompt: row.get("prompt")?,
        negative: row.get("negative")?,
        params: serde_json::from_str(&params_json).unwrap_or_default(),
        output_path: row.get("output_path")?,
        error: row.get("error")?,
    })
}

/// 1 行追記する。履歴は削除・更新しないので INSERT だけを公開する。
pub fn insert(conn: &Connection, entry: &NewHistoryEntry) -> Result<i64> {
    if !is_valid_status(&entry.status) {
        return Err(HistoryError::InvalidStatus(entry.status.clone()));
    }
    let params_json = serde_json::to_string(&entry.params).unwrap_or_else(|_| "{}".to_string());
    conn.execute(
        "INSERT INTO pl_generation_history(
           job_id, started_at, finished_at, status, duration_ms,
           prompt, negative, params_json, output_path, error)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            &entry.job_id,
            entry.started_at,
            entry.finished_at,
            &entry.status,
            entry.duration_ms,
            &entry.prompt,
            &entry.negative,
            params_json,
            entry.output_path.as_deref(),
            entry.error.as_deref()
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// 履歴を新しい順に返す。
///
/// - `status` が `Some` ならその状態だけ（`success` / `error` / `canceled`）。
/// - `query` が空でなければプロンプト・ネガティブの部分一致で絞る。
/// - `limit` は 1–[`MAX_LIMIT`] に丸める。
pub fn list(
    conn: &Connection,
    status: Option<&str>,
    query: Option<&str>,
    limit: usize,
) -> Result<Vec<HistoryEntry>> {
    if let Some(status) = status {
        if !is_valid_status(status) {
            return Err(HistoryError::InvalidStatus(status.to_string()));
        }
    }
    let limit = limit.clamp(1, MAX_LIMIT) as i64;
    let query = query.map(str::trim).filter(|value| !value.is_empty());

    let mut sql = String::from(
        "SELECT id, job_id, started_at, finished_at, status, duration_ms,
                prompt, negative, params_json, output_path, error
           FROM pl_generation_history
          WHERE 1 = 1",
    );
    if status.is_some() {
        sql.push_str(" AND status = ?1");
    }
    if query.is_some() {
        let index = if status.is_some() { 2 } else { 1 };
        sql.push_str(&format!(
            " AND (prompt LIKE ?{index} ESCAPE '\\' OR negative LIKE ?{index} ESCAPE '\\')"
        ));
    }
    sql.push_str(" ORDER BY started_at DESC, id DESC LIMIT ");
    sql.push_str(&limit.to_string());

    let mut statement = conn.prepare(&sql)?;
    let rows = match (status, query) {
        (Some(status), Some(query)) => {
            let pattern = format!("%{}%", escape_like(query));
            statement.query_map(params![status, pattern], row_to_entry)?
        }
        (Some(status), None) => statement.query_map(params![status], row_to_entry)?,
        (None, Some(query)) => {
            let pattern = format!("%{}%", escape_like(query));
            statement.query_map(params![pattern], row_to_entry)?
        }
        (None, None) => statement.query_map([], row_to_entry)?,
    };
    let entries = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(entries)
}

/// 1 行を読む（再試行用）。見つからなければ `None`。
pub fn get(conn: &Connection, id: i64) -> Result<Option<HistoryEntry>> {
    let entry = conn
        .query_row(
            "SELECT id, job_id, started_at, finished_at, status, duration_ms,
                    prompt, negative, params_json, output_path, error
               FROM pl_generation_history
              WHERE id = ?1",
            [id],
            row_to_entry,
        )
        .optional()?;
    Ok(entry)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::db;

    fn conn() -> Connection {
        db::open_in_memory().unwrap()
    }

    fn entry(job_id: &str, status: &str, prompt: &str, started_at: i64) -> NewHistoryEntry {
        NewHistoryEntry {
            job_id: job_id.to_string(),
            started_at,
            finished_at: started_at + 1_500,
            status: status.to_string(),
            duration_ms: 1_500,
            prompt: prompt.to_string(),
            negative: "blurry".to_string(),
            params: HistoryParams {
                width: 576,
                height: 864,
                frames: 124,
                steps: 4,
                seed: 42,
                demo: false,
                prompt_mode: PROMPT_MODE_CHIPS.to_string(),
            },
            output_path: (status == STATUS_SUCCESS).then(|| "job_1/take.mp4".to_string()),
            error: (status == STATUS_ERROR).then(|| "ComfyUI に接続できません".to_string()),
        }
    }

    /// #169: 成功・失敗・中止の 3 経路がそのまま記録される。
    #[test]
    fn records_success_error_and_canceled() {
        let conn = conn();
        insert(&conn, &entry("job_s", STATUS_SUCCESS, "a woman walks", 1)).unwrap();
        insert(&conn, &entry("job_e", STATUS_ERROR, "a man runs", 2)).unwrap();
        insert(&conn, &entry("job_c", STATUS_CANCELED, "a dog sleeps", 3)).unwrap();

        let all = list(&conn, None, None, DEFAULT_LIMIT).unwrap();
        assert_eq!(all.len(), 3);
        // 新しい順（started_at DESC）。
        assert_eq!(
            all.iter()
                .map(|row| row.job_id.as_str())
                .collect::<Vec<_>>(),
            ["job_c", "job_e", "job_s"]
        );
        assert_eq!(all[2].status, STATUS_SUCCESS);
        assert_eq!(all[2].output_path.as_deref(), Some("job_1/take.mp4"));
        assert_eq!(all[1].status, STATUS_ERROR);
        assert_eq!(all[1].error.as_deref(), Some("ComfyUI に接続できません"));
        assert_eq!(all[0].status, STATUS_CANCELED);
        assert_eq!(all[0].params.seed, 42);
        assert_eq!(all[0].params.width, 576);
    }

    /// #169: 状態フィルタとプロンプト検索。
    #[test]
    fn filters_by_status_and_query() {
        let conn = conn();
        insert(&conn, &entry("job_s", STATUS_SUCCESS, "a woman walks", 1)).unwrap();
        insert(&conn, &entry("job_e", STATUS_ERROR, "a man runs", 2)).unwrap();
        insert(&conn, &entry("job_c", STATUS_CANCELED, "a woman smiles", 3)).unwrap();

        let errors = list(&conn, Some(STATUS_ERROR), None, DEFAULT_LIMIT).unwrap();
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].job_id, "job_e");

        let canceled = list(&conn, Some(STATUS_CANCELED), None, DEFAULT_LIMIT).unwrap();
        assert_eq!(canceled.len(), 1);
        assert_eq!(canceled[0].job_id, "job_c");

        let women = list(&conn, None, Some("woman"), DEFAULT_LIMIT).unwrap();
        assert_eq!(
            women
                .iter()
                .map(|row| row.job_id.as_str())
                .collect::<Vec<_>>(),
            ["job_c", "job_s"]
        );

        let combined = list(&conn, Some(STATUS_SUCCESS), Some("woman"), DEFAULT_LIMIT).unwrap();
        assert_eq!(combined.len(), 1);
        assert_eq!(combined[0].job_id, "job_s");

        // LIKE のワイルドカードは文字として扱う。
        assert!(list(&conn, None, Some("%"), DEFAULT_LIMIT)
            .unwrap()
            .is_empty());
        assert!(list(&conn, None, Some("_"), DEFAULT_LIMIT)
            .unwrap()
            .is_empty());

        // 不正な status はエラー。
        assert!(list(&conn, Some("running"), None, DEFAULT_LIMIT).is_err());
    }

    /// #169: 再試行は同じ行を書き換えず、新しい行を足す。
    #[test]
    fn retry_appends_a_new_row() {
        let conn = conn();
        let original = entry("job_old", STATUS_ERROR, "a woman walks", 1);
        let id = insert(&conn, &original).unwrap();

        // 再試行は元の行から同じプロンプト・パラメータを読んで新しいジョブを作る。
        let source = get(&conn, id).unwrap().expect("履歴がある");
        let retried = NewHistoryEntry {
            job_id: "job_new".to_string(),
            started_at: 10,
            finished_at: 11,
            status: STATUS_SUCCESS.to_string(),
            duration_ms: 1,
            prompt: source.prompt.clone(),
            negative: source.negative.clone(),
            params: source.params.clone(),
            output_path: None,
            error: None,
        };
        insert(&conn, &retried).unwrap();

        let all = list(&conn, None, None, DEFAULT_LIMIT).unwrap();
        assert_eq!(all.len(), 2, "元の行は残り、新しい行が増える");
        assert_eq!(all[0].job_id, "job_new");
        assert_eq!(all[0].status, STATUS_SUCCESS);
        assert_eq!(all[0].prompt, "a woman walks");
        assert_eq!(all[0].params, source.params);
        assert_eq!(all[1].job_id, "job_old");
        assert_eq!(all[1].status, STATUS_ERROR, "元の状態は変わらない");
    }

    /// #169: 再起動（接続を開き直す）しても履歴が残る。
    #[test]
    fn history_survives_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("index.db");
        {
            let conn = db::open(&path).unwrap();
            insert(&conn, &entry("job_1", STATUS_SUCCESS, "a woman walks", 1)).unwrap();
        }
        let conn = db::open(&path).unwrap();
        let all = list(&conn, None, None, DEFAULT_LIMIT).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].prompt, "a woman walks");
    }

    /// #169: 追記のみ。UPDATE / DELETE は DB が拒否する。
    #[test]
    fn history_is_append_only() {
        let conn = conn();
        insert(&conn, &entry("job_1", STATUS_SUCCESS, "a woman walks", 1)).unwrap();

        assert!(conn
            .execute("UPDATE pl_generation_history SET status = 'error'", [])
            .is_err());
        assert!(conn
            .execute("DELETE FROM pl_generation_history", [])
            .is_err());
        assert_eq!(list(&conn, None, None, DEFAULT_LIMIT).unwrap().len(), 1);
    }

    #[test]
    fn status_mapping_covers_terminal_states_only() {
        assert_eq!(NewHistoryEntry::status_for("done"), Some(STATUS_SUCCESS));
        assert_eq!(NewHistoryEntry::status_for("error"), Some(STATUS_ERROR));
        assert_eq!(
            NewHistoryEntry::status_for("cancelled"),
            Some(STATUS_CANCELED)
        );
        assert_eq!(NewHistoryEntry::status_for("running"), None);
        assert_eq!(NewHistoryEntry::status_for("queued"), None);
    }

    /// #203: 生成に使った本文のモードも履歴へ残す。旧データはチップ扱い。
    #[test]
    fn prompt_mode_roundtrips_and_old_rows_default_to_chips() {
        let conn = conn();
        let mut manual = entry("job_m", STATUS_SUCCESS, "custom body", 1);
        manual.params.prompt_mode = PROMPT_MODE_MANUAL.to_string();
        insert(&conn, &manual).unwrap();
        let all = list(&conn, None, None, DEFAULT_LIMIT).unwrap();
        assert_eq!(all[0].params.prompt_mode, PROMPT_MODE_MANUAL);
        assert_eq!(all[0].prompt, "custom body");

        // `prompt_mode` を持たない旧い `params_json` はチップモードとして読む。
        let params: HistoryParams = serde_json::from_str(
            r#"{"width":576,"height":864,"frames":124,"steps":4,"seed":1,"demo":false}"#,
        )
        .unwrap();
        assert_eq!(params.prompt_mode, PROMPT_MODE_CHIPS);
        assert_eq!(normalize_prompt_mode("manual"), PROMPT_MODE_MANUAL);
        assert_eq!(normalize_prompt_mode("unknown"), PROMPT_MODE_CHIPS);
    }
}
