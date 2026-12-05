//! プロンプト候補のデータ層（#132）。
//!
//! 「単語・句・文・ブロック」の 4 粒度を CRUD する。物理削除はせず、
//! 削除は `deleted_at`、編集は `prompt_unit_versions` への追記で表す。
//! 検索は FTS5 の trigram トークナイザ（日本語の部分一致）を使う。

use tauri::State;

use crate::index::db::{
    self, Collection, PromptUnit, PromptUnitFilter, PromptUnitInput, PromptUnitPage,
    PromptUnitPatch, PromptUnitVersion,
};
use crate::promptlab::category::{self, ReclassifySummary};
use crate::promptlab::importer::{self, ImportSummary};
use crate::promptlab::takes::{self, RetreatResult, TakeStatus};
use crate::AppState;

use super::open;

/// 一覧 / 検索で共通の絞り込み条件を組み立てる。
#[allow(clippy::too_many_arguments)]
fn filter(
    kind: Option<String>,
    role: Option<String>,
    lang: Option<String>,
    favorite: Option<bool>,
    unused: Option<bool>,
    include_deleted: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> PromptUnitFilter {
    PromptUnitFilter {
        kind,
        role,
        lang,
        favorite,
        unused: unused.unwrap_or(false),
        include_deleted: include_deleted.unwrap_or(false),
        limit: limit.unwrap_or(500).clamp(1, 1000),
        offset: offset.unwrap_or(0).max(0),
        ..Default::default()
    }
}

/// 候補の一覧（新しい順）。`query` 付きの検索は [`search_prompt_units`]。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn list_prompt_units(
    state: State<'_, AppState>,
    kind: Option<String>,
    role: Option<String>,
    lang: Option<String>,
    favorite: Option<bool>,
    unused: Option<bool>,
    include_deleted: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<PromptUnitPage, String> {
    let conn = open(&state)?;
    let filter = filter(
        kind,
        role,
        lang,
        favorite,
        unused,
        include_deleted,
        limit,
        offset,
    );
    db::list_prompt_units(&conn, &filter).map_err(|error| error.to_string())
}

/// 本文の部分一致検索。「ポニー」で「ポニーテール」がヒットする。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn search_prompt_units(
    state: State<'_, AppState>,
    query: String,
    kind: Option<String>,
    role: Option<String>,
    lang: Option<String>,
    favorite: Option<bool>,
    unused: Option<bool>,
    include_deleted: Option<bool>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<PromptUnitPage, String> {
    let conn = open(&state)?;
    let filter = filter(
        kind,
        role,
        lang,
        favorite,
        unused,
        include_deleted,
        limit,
        offset,
    );
    db::search_prompt_units(&conn, &query, &filter).map_err(|error| error.to_string())
}

/// 1 件取得（論理削除済みでも返す）。
#[tauri::command]
pub fn get_prompt_unit(state: State<'_, AppState>, id: i64) -> Result<PromptUnit, String> {
    let conn = open(&state)?;
    db::get_prompt_unit(&conn, id).map_err(|error| error.to_string())
}

/// 候補を作る。本文の初版が `prompt_unit_versions` に残る。
#[tauri::command]
pub fn create_prompt_unit(
    state: State<'_, AppState>,
    kind: String,
    text: String,
    lang: Option<String>,
    role: Option<String>,
    tags: Option<Vec<String>>,
    favorite: Option<bool>,
) -> Result<PromptUnit, String> {
    let conn = open(&state)?;
    let input = PromptUnitInput {
        kind,
        text,
        lang,
        role,
        tags,
        favorite,
    };
    db::create_prompt_unit(&conn, &input).map_err(|error| error.to_string())
}

/// #193: 候補の JSON をまとめて取り込む。
///
/// 正規化テキストが同じ行（論理削除済みを含む）はスキップする。
/// 戻り値は `{added, skipped, failed}` の件数だけ。
#[tauri::command]
pub fn import_prompt_units(
    state: State<'_, AppState>,
    path: String,
) -> Result<ImportSummary, String> {
    let conn = open(&state)?;
    let outcome = importer::import_file(&conn, std::path::Path::new(&path))?;
    Ok(outcome.summary)
}

/// 候補を更新する。本文が変わったときだけ新しい版を追記する。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn update_prompt_unit(
    state: State<'_, AppState>,
    id: i64,
    kind: Option<String>,
    text: Option<String>,
    lang: Option<String>,
    role: Option<String>,
    tags: Option<Vec<String>>,
    favorite: Option<bool>,
) -> Result<PromptUnit, String> {
    let conn = open(&state)?;
    let patch = PromptUnitPatch {
        kind,
        text,
        lang,
        role,
        tags,
        favorite,
    };
    db::update_prompt_unit(&conn, id, &patch).map_err(|error| error.to_string())
}

/// 論理削除する（本文と版は残す）。
#[tauri::command]
pub fn delete_prompt_unit(state: State<'_, AppState>, id: i64) -> Result<PromptUnit, String> {
    let conn = open(&state)?;
    db::delete_prompt_unit(&conn, id).map_err(|error| error.to_string())
}

/// 論理削除を戻す。
#[tauri::command]
pub fn restore_prompt_unit(state: State<'_, AppState>, id: i64) -> Result<PromptUnit, String> {
    let conn = open(&state)?;
    db::restore_prompt_unit(&conn, id).map_err(|error| error.to_string())
}

/// 生成に使った回数を 1 増やす。
#[tauri::command]
pub fn record_prompt_unit_use(state: State<'_, AppState>, id: i64) -> Result<PromptUnit, String> {
    let conn = open(&state)?;
    db::record_prompt_unit_use(&conn, id).map_err(|error| error.to_string())
}

/// 本文の版（古い順）。
#[tauri::command]
pub fn list_prompt_unit_versions(
    state: State<'_, AppState>,
    unit_id: i64,
) -> Result<Vec<PromptUnitVersion>, String> {
    let conn = open(&state)?;
    db::list_prompt_unit_versions(&conn, unit_id).map_err(|error| error.to_string())
}

/// コレクションの一覧。`include_deleted` で論理削除も含める。
#[tauri::command]
pub fn list_collections(
    state: State<'_, AppState>,
    include_deleted: Option<bool>,
) -> Result<Vec<Collection>, String> {
    let conn = open(&state)?;
    db::list_collections(&conn, include_deleted.unwrap_or(false)).map_err(|error| error.to_string())
}

/// コレクションを作る。
#[tauri::command]
pub fn create_collection(state: State<'_, AppState>, name: String) -> Result<Collection, String> {
    let conn = open(&state)?;
    db::create_collection(&conn, &name).map_err(|error| error.to_string())
}

/// コレクションの名前を変える。
#[tauri::command]
pub fn rename_collection(
    state: State<'_, AppState>,
    id: i64,
    name: String,
) -> Result<Collection, String> {
    let conn = open(&state)?;
    db::rename_collection(&conn, id, &name).map_err(|error| error.to_string())
}

/// コレクションを論理削除する。
#[tauri::command]
pub fn delete_collection(state: State<'_, AppState>, id: i64) -> Result<Collection, String> {
    let conn = open(&state)?;
    db::delete_collection(&conn, id).map_err(|error| error.to_string())
}

/// コレクションの論理削除を戻す。
#[tauri::command]
pub fn restore_collection(state: State<'_, AppState>, id: i64) -> Result<Collection, String> {
    let conn = open(&state)?;
    db::restore_collection(&conn, id).map_err(|error| error.to_string())
}

/// コレクションの中身（`position` 順）。
#[tauri::command]
pub fn list_collection_units(
    state: State<'_, AppState>,
    collection_id: i64,
    include_deleted: Option<bool>,
) -> Result<Vec<PromptUnit>, String> {
    let conn = open(&state)?;
    db::list_collection_units(&conn, collection_id, include_deleted.unwrap_or(false))
        .map_err(|error| error.to_string())
}

/// コレクションの末尾に候補を追加する。
#[tauri::command]
pub fn add_collection_item(
    state: State<'_, AppState>,
    collection_id: i64,
    unit_id: i64,
) -> Result<(), String> {
    let conn = open(&state)?;
    db::add_collection_item(&conn, collection_id, unit_id).map_err(|error| error.to_string())
}

/// コレクションから候補を外す（候補そのものは消さない）。
#[tauri::command]
pub fn remove_collection_item(
    state: State<'_, AppState>,
    collection_id: i64,
    unit_id: i64,
) -> Result<(), String> {
    let conn = open(&state)?;
    db::remove_collection_item(&conn, collection_id, unit_id).map_err(|error| error.to_string())
}

/// コレクション内の並び順を振り直す。
#[tauri::command]
pub fn reorder_collection_items(
    state: State<'_, AppState>,
    collection_id: i64,
    unit_ids: Vec<i64>,
) -> Result<(), String> {
    let conn = open(&state)?;
    db::reorder_collection_items(&conn, collection_id, &unit_ids).map_err(|error| error.to_string())
}

/// #121: プロンプトを #117 の規則で文単位に分け、ロールを付ける。
///
/// 工房の「このバッチから候補を追加」が、同じバッチの他クリップの本文を
/// 候補へ変換するときに使う。分割の判定は `promptlab::chunk` が唯一の実装。
#[tauri::command]
pub fn chunk_prompt(text: String) -> Vec<crate::promptlab::Chunk> {
    crate::promptlab::chunk_prompt(&text)
}

/// #205: 既存の候補を分類し直す（role だけ更新、本文は変えない）。
///
/// 何度実行しても結果は同じ（2 回目以降は `updated = 0`）。
#[tauri::command]
pub fn reclassify_units(state: State<'_, AppState>) -> Result<ReclassifySummary, String> {
    let conn = open(&state)?;
    category::reclassify_units(&conn)
}

/// #166: `batch_path` が設定済みの `prompt_roots` の中にあることを確かめる。
///
/// 採用 / 退避は実ファイルを動かすため、UI から渡された任意のパスを
/// そのまま使わない。
fn prompt_batch_path(
    state: &State<'_, AppState>,
    batch_path: &str,
) -> Result<std::path::PathBuf, String> {
    let config = crate::config::load(&state.config_path);
    let path = std::path::PathBuf::from(batch_path);
    if !path.is_dir() {
        return Err("バッチフォルダが見つかりません".to_string());
    }
    if !crate::promptlab::media::within_roots(&config.prompt_roots, &path) {
        return Err("プロンプトのフォルダの外は操作できません".to_string());
    }
    Ok(path)
}

/// #166: テイクの状態（adopted / rejected / neutral）を `index.json` へ追記する。
#[tauri::command]
pub fn set_take_status(
    state: State<'_, AppState>,
    batch_path: String,
    id: String,
    status: String,
) -> Result<TakeStatus, String> {
    let status = TakeStatus::parse(&status).ok_or_else(|| format!("不明な状態です: {status}"))?;
    let batch = prompt_batch_path(&state, &batch_path)?;
    takes::set_status(&batch, &id, status)?;
    Ok(status)
}

/// #166: 却下したテイクのクリップを `clips/_old/` へまとめて移す（削除しない）。
#[tauri::command]
pub fn retreat_rejected_takes(
    state: State<'_, AppState>,
    batch_path: String,
) -> Result<RetreatResult, String> {
    let batch = prompt_batch_path(&state, &batch_path)?;
    takes::retreat_rejected(&batch)
}

/// #166: 直前の退避を 1 回だけ取り消す。
#[tauri::command]
pub fn undo_retreat(
    state: State<'_, AppState>,
    batch_path: String,
) -> Result<RetreatResult, String> {
    let batch = prompt_batch_path(&state, &batch_path)?;
    takes::undo_retreat(&batch)
}
