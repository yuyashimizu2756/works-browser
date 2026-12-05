//! お気に入りフォルダ（#57 / #88、スキーマ v15 / v16）。
//!
//! ブラウザのブックマークと同じ親子構造を返す。所属は `favorite_folder_items`
//! （多対多）だけが正で、1 ファイルを複数のフォルダに入れられる。UI は
//! `list_file_folders` で ★ポップオーバーの初期チェックを作る。
//!
//! 削除はファイルを消さない。フォルダの中身（と子孫フォルダの中身）は所属行
//! だけが消え、**未分類**（`favorite = 1` かつ所属行なし）へ移る。

use tauri::State;

use crate::config;
use crate::index::db::{self, FavoriteCounts, FavoriteFolder, MissingFavoritePath};
use crate::AppState;

use super::open;

/// フォルダの一覧（並び順 → id 順）。`count` は直下のお気に入り数。
#[tauri::command]
pub fn list_favorite_folders(state: State<'_, AppState>) -> Result<Vec<FavoriteFolder>, String> {
    let conn = open(&state)?;
    db::list_favorite_folders(&conn).map_err(|error| error.to_string())
}

/// #59: 「すべて」「未分類」の件数（管理画面のツリー見出し）。
#[tauri::command]
pub fn favorite_file_counts(state: State<'_, AppState>) -> Result<FavoriteCounts, String> {
    let conn = open(&state)?;
    db::favorite_file_counts(&conn).map_err(|error| error.to_string())
}

/// #149: 索引から見つからないお気に入り（ルート削除・移動で一時的に消えたもの）。
///
/// 記録は消さず、同じパスが戻ったら走査で自動的に再リンクする。
#[tauri::command]
pub fn list_missing_favorite_paths(
    state: State<'_, AppState>,
) -> Result<Vec<MissingFavoritePath>, String> {
    let conn = open(&state)?;
    db::list_missing_favorite_paths(&conn).map_err(|error| error.to_string())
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

/// #59: フォルダを別の親へ移す（D&D）。`index` は移動先の兄弟の中での位置。
///
/// 自分自身の子孫へは移せない。移動先に同名があればエラー。
#[tauri::command]
pub fn move_favorite_folder(
    state: State<'_, AppState>,
    id: i64,
    parent_id: Option<i64>,
    index: Option<i64>,
) -> Result<FavoriteFolder, String> {
    let conn = open(&state)?;
    db::move_favorite_folder(&conn, id, parent_id, index).map_err(|error| error.to_string())
}

/// #88: ファイルの所属フォルダ（id の昇順）。★ポップオーバーの初期チェックに使う。
#[tauri::command]
pub fn list_file_folders(state: State<'_, AppState>, file_id: i64) -> Result<Vec<i64>, String> {
    let conn = open(&state)?;
    db::list_file_folders(&conn, file_id).map_err(|error| error.to_string())
}

/// #88: 所属フォルダをまとめて置き換える（空配列 = 未分類）。
#[tauri::command]
pub fn set_file_folders(
    state: State<'_, AppState>,
    file_id: i64,
    folder_ids: Vec<i64>,
) -> Result<Vec<i64>, String> {
    let conn = open(&state)?;
    db::set_file_folders(&conn, file_id, &folder_ids).map_err(|error| error.to_string())
}

/// #88: ファイルをフォルダへ追加する（既にある所属はそのまま）。
#[tauri::command]
pub fn add_file_to_folders(
    state: State<'_, AppState>,
    file_id: i64,
    folder_ids: Vec<i64>,
) -> Result<Vec<i64>, String> {
    let conn = open(&state)?;
    db::add_file_to_folders(&conn, file_id, &folder_ids).map_err(|error| error.to_string())
}

/// #88: ファイルを指定フォルダから外す（他の所属は残る。最後の 1 つなら未分類）。
#[tauri::command]
pub fn remove_file_from_folders(
    state: State<'_, AppState>,
    file_id: i64,
    folder_ids: Vec<i64>,
) -> Result<Vec<i64>, String> {
    let conn = open(&state)?;
    db::remove_file_from_folders(&conn, file_id, &folder_ids).map_err(|error| error.to_string())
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
