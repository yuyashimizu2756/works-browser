//! お気に入りフォルダ（#57、スキーマ v15）。
//!
//! ブラウザのブックマークと同じ親子構造を返す。この Issue は**データと保存操作**
//! までで、ツリー＋一覧の管理画面は第 2 段階。UI は `list_favorite_folders` の
//! フラットな配列を受け取り、`parent_id` でツリーを組み立てる。
//!
//! 削除はファイルを消さない。フォルダの中身（と子孫フォルダの中身）は
//! **未分類**（`favorite = 1` かつ `favorite_folder_id IS NULL`）へ移す。

use tauri::State;

use crate::config;
use crate::index::db::{self, FavoriteFolder};
use crate::AppState;

use super::open;

/// フォルダの一覧（並び順 → id 順）。`count` は直下のお気に入り数。
#[tauri::command]
pub fn list_favorite_folders(state: State<'_, AppState>) -> Result<Vec<FavoriteFolder>, String> {
    let conn = open(&state)?;
    db::list_favorite_folders(&conn).map_err(|error| error.to_string())
}

/// フォルダを作る。同じ親に同名があるとエラー（UI はトーストで知らせる）。
#[tauri::command]
pub fn create_favorite_folder(
    state: State<'_, AppState>,
    parent_id: Option<i64>,
    name: String,
) -> Result<FavoriteFolder, String> {
    let conn = open(&state)?;
    db::create_favorite_folder(&conn, parent_id, &name).map_err(|error| error.to_string())
}

/// 名前を変える。同じ親に同名があるとエラー（所属・並び順は変えない）。
#[tauri::command]
pub fn rename_favorite_folder(
    state: State<'_, AppState>,
    id: i64,
    name: String,
) -> Result<FavoriteFolder, String> {
    let conn = open(&state)?;
    db::rename_favorite_folder(&conn, id, &name).map_err(|error| error.to_string())
}

/// フォルダを消す。**中身は未分類へ移し、ファイルは消さない。**
///
/// 子孫フォルダも一緒に消える。消したフォルダが「最後に使ったフォルダ」なら
/// `config.json` も未分類へ戻す（存在しないフォルダを既定にしない）。
#[tauri::command]
pub fn delete_favorite_folder(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let conn = open(&state)?;
    let removed = db::delete_favorite_folder(&conn, id).map_err(|error| error.to_string())?;

    let mut config = config::load(&state.config_path);
    if let Some(last) = config.last_favorite_folder {
        if removed.contains(&last) {
            config.last_favorite_folder = None;
            if let Err(error) = config::save(&state.config_path, &config) {
                eprintln!("最後のお気に入りフォルダを戻せませんでした: {error}");
            }
        }
    }
    Ok(())
}
