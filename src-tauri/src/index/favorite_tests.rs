//! お気に入りフォルダ（#57 / #88）のテスト。
//!
//! - フォルダの CRUD（並び順・件数）
//! - 同じ親の同名拒否 / 別の親なら同名可
//! - 削除で中身が未分類へ移り、ファイルは消えない（子孫フォルダも）
//! - 1 ファイル複数フォルダの所属・件数・未分類・移動
//! - `set_file_favorite` の 1 クリック互換（追加 / 解除）
//! - 既存のお気に入り（v15 以前）は未分類のまま

use std::sync::atomic::AtomicBool;

use rusqlite::Connection;

use super::db;
use super::scan::{self, ScanConfig};
use super::IndexError;

/// ルート 1 件・作品 1 件・ファイル 3 件の索引。
fn seeded() -> Connection {
    let conn = db::open_in_memory().unwrap();
    seed(&conn);
    conn
}

fn seed(conn: &Connection) {
    conn.execute_batch(
        "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
         VALUES ('C:\\root', 'C:\\root', 'root', 1, 1, 0);
         INSERT INTO works(root_id, rel_path, title, kind, cover_file_id, file_count,
                           total_bytes, mtime, created_at, updated_at)
         VALUES (1, 'work', 'work', 'image', NULL, 3, 300, 0, 0, 0);
         INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
         VALUES (1, 'work/a.png', 'a.png', 'image', 100, 0);
         INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
         VALUES (1, 'work/b.png', 'b.png', 'image', 100, 0);
         INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime)
         VALUES (1, 'work/c.png', 'c.png', 'image', 100, 0);",
    )
    .unwrap();
}

fn file_folders(conn: &Connection, file_id: i64) -> Vec<i64> {
    db::list_file_folders(conn, file_id).unwrap()
}

fn favorite_flag(conn: &Connection, file_id: i64) -> bool {
    conn.query_row(
        "SELECT favorite FROM files WHERE id = ?1",
        [file_id],
        |row| row.get::<_, i64>(0),
    )
    .unwrap()
        != 0
}

fn folder_count(conn: &Connection, folder_id: i64) -> i64 {
    db::list_favorite_folders(conn)
        .unwrap()
        .into_iter()
        .find(|folder| folder.id == folder_id)
        .unwrap()
        .count
}

#[test]
fn create_list_and_rename_round_trip() {
    let conn = seeded();

    let top = db::create_favorite_folder(&conn, None, "  参考  ").unwrap();
    let other = db::create_favorite_folder(&conn, None, "素材").unwrap();
    assert_eq!(top.name, "参考", "前後の空白は落とす");
    assert_eq!(top.parent_id, None);
    assert_eq!(top.sort_order, 0);
    assert_eq!(other.sort_order, 1);
    assert_eq!(top.count, 0);

    // 子フォルダは同じ親の中ではなく、親の下に置く
    let child = db::create_favorite_folder(&conn, Some(top.id), "人物").unwrap();
    assert_eq!(child.parent_id, Some(top.id));
    assert_eq!(child.sort_order, 0, "同じ親の中での並び順");

    let listed = db::list_favorite_folders(&conn).unwrap();
    assert_eq!(
        listed
            .iter()
            .map(|folder| folder.name.as_str())
            .collect::<Vec<_>>(),
        vec!["参考", "人物", "素材"]
    );
    let child_row = listed.iter().find(|folder| folder.id == child.id).unwrap();
    assert_eq!(child_row.parent_id, Some(top.id));
    assert_eq!(child_row.sort_order, 0, "同じ親の中での並び順");

    let renamed = db::rename_favorite_folder(&conn, top.id, "あとで見る").unwrap();
    assert_eq!(renamed.name, "あとで見る");
    assert_eq!(renamed.parent_id, None, "名前変更で親は変わらない");
}

#[test]
fn same_name_is_rejected_only_in_the_same_parent() {
    let conn = seeded();
    let root = db::create_favorite_folder(&conn, None, "Root").unwrap();
    let child = db::create_favorite_folder(&conn, Some(root.id), "Child").unwrap();
    let sibling = db::create_favorite_folder(&conn, Some(root.id), "Second").unwrap();

    // 同じ親（ここでは Root の下）に同名は作れない。大文字小文字も区別しない。
    for name in ["Child", "child", " CHILD "] {
        let error = db::create_favorite_folder(&conn, Some(root.id), name).unwrap_err();
        assert!(
            matches!(error, IndexError::InvalidFavoriteFolder(_)),
            "{name} は拒否されるべき: {error}"
        );
    }

    // 別の親なら同名でよい
    let other = db::create_favorite_folder(&conn, None, "Other").unwrap();
    let same_name = db::create_favorite_folder(&conn, Some(other.id), "child").unwrap();
    assert_eq!(same_name.parent_id, Some(other.id));
    assert_ne!(same_name.id, child.id, "同名でも別の親なら別のフォルダ");

    // 名前変更も同じ親の中だけで重複を拒否する
    let error = db::rename_favorite_folder(&conn, sibling.id, "CHILD").unwrap_err();
    assert!(matches!(error, IndexError::InvalidFavoriteFolder(_)));
    assert_eq!(
        db::list_favorite_folders(&conn)
            .unwrap()
            .iter()
            .find(|folder| folder.id == sibling.id)
            .unwrap()
            .name,
        "Second",
        "失敗した名前変更は元の名前のまま"
    );
    db::rename_favorite_folder(&conn, sibling.id, "Child 2").unwrap();
}

#[test]
fn empty_and_too_long_names_are_rejected() {
    let conn = seeded();
    for name in ["", "   "] {
        let error = db::create_favorite_folder(&conn, None, name).unwrap_err();
        assert!(matches!(error, IndexError::InvalidFavoriteFolder(_)));
    }
    let long = "あ".repeat(db::FAVORITE_FOLDER_NAME_MAX + 1);
    let error = db::create_favorite_folder(&conn, None, &long).unwrap_err();
    assert!(matches!(error, IndexError::InvalidFavoriteFolder(_)));
    assert!(db::list_favorite_folders(&conn).unwrap().is_empty());
}

#[test]
fn delete_moves_files_to_uncategorized_and_keeps_children_out_of_the_way() {
    let conn = seeded();
    let parent = db::create_favorite_folder(&conn, None, "Parent").unwrap();
    let child = db::create_favorite_folder(&conn, Some(parent.id), "Child").unwrap();

    db::set_file_favorite(&conn, 1, true, Some(parent.id)).unwrap();
    db::set_file_favorite(&conn, 2, true, Some(child.id)).unwrap();
    db::set_file_favorite(&conn, 3, true, None).unwrap();

    assert_eq!(folder_count(&conn, parent.id), 1);

    let removed = db::delete_favorite_folder(&conn, parent.id).unwrap();
    assert_eq!(removed.len(), 2, "親と子の両方が消える");
    assert!(db::list_favorite_folders(&conn).unwrap().is_empty());

    // ファイルは消えず、お気に入りのまま未分類へ移る
    for id in [1, 2, 3] {
        assert!(favorite_flag(&conn, id));
        assert!(file_folders(&conn, id).is_empty());
    }
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
        .unwrap();
    assert_eq!(total, 3);

    let error = db::delete_favorite_folder(&conn, parent.id).unwrap_err();
    assert!(matches!(error, IndexError::FavoriteFolderNotFound(_)));
}

#[test]
fn set_file_favorite_moves_between_folders_and_clears_on_unfavorite() {
    let conn = seeded();
    let first = db::create_favorite_folder(&conn, None, "First").unwrap();
    let second = db::create_favorite_folder(&conn, None, "Second").unwrap();

    db::set_file_favorite(&conn, 1, true, Some(first.id)).unwrap();
    assert_eq!(file_folders(&conn, 1), vec![first.id]);
    assert_eq!(folder_count(&conn, first.id), 1);

    // 未分類へ移動（所属をすべて外す）
    db::set_file_favorite(&conn, 1, true, None).unwrap();
    assert!(file_folders(&conn, 1).is_empty());
    assert_eq!(folder_count(&conn, first.id), 0);
    // 未分類でもお気に入り
    assert!(favorite_flag(&conn, 1));
    assert_eq!(db::favorite_file_counts(&conn).unwrap().uncategorized, 1);

    // フォルダ間の移動（1 クリックは単一所属に置き換える）
    db::set_file_favorite(&conn, 1, true, Some(second.id)).unwrap();
    assert_eq!(file_folders(&conn, 1), vec![second.id]);

    // 解除すると所属も全部外れる
    db::set_file_favorite(&conn, 1, false, None).unwrap();
    assert!(!favorite_flag(&conn, 1));
    assert!(file_folders(&conn, 1).is_empty());

    // 存在しないフォルダは db 層では拒否する（Tauri コマンドは未分類へ倒す）
    let error = db::set_file_favorite(&conn, 1, true, Some(9999)).unwrap_err();
    assert!(matches!(error, IndexError::FavoriteFolderNotFound(9999)));
}

/// #88: 1 ファイルを複数フォルダに所属させ、件数・未分類・「すべて」を数える。
#[test]
fn file_can_belong_to_multiple_folders() {
    let conn = seeded();
    let first = db::create_favorite_folder(&conn, None, "First").unwrap();
    let second = db::create_favorite_folder(&conn, None, "Second").unwrap();

    let folders = db::set_file_folders(&conn, 1, &[first.id, second.id]).unwrap();
    assert_eq!(folders, vec![first.id, second.id]);
    assert!(favorite_flag(&conn, 1));
    assert_eq!(folder_count(&conn, first.id), 1);
    assert_eq!(folder_count(&conn, second.id), 1);

    // 「すべて」は重複を除いたお気に入り総数（同じファイルを 2 回数えない）
    let counts = db::favorite_file_counts(&conn).unwrap();
    assert_eq!(counts.all, 1);
    assert_eq!(counts.uncategorized, 0);

    // 片方だけ外すと、もう片方に残る（移動の「移動元の 1 つだけ外す」）
    let remaining = db::remove_file_from_folders(&conn, 1, &[first.id]).unwrap();
    assert_eq!(remaining, vec![second.id]);
    assert_eq!(folder_count(&conn, first.id), 0);
    assert_eq!(folder_count(&conn, second.id), 1);
    assert!(favorite_flag(&conn, 1));

    // 最後の所属を外すと未分類になる（お気に入りは解除しない）
    let remaining = db::remove_file_from_folders(&conn, 1, &[second.id]).unwrap();
    assert!(remaining.is_empty());
    assert!(favorite_flag(&conn, 1));
    assert_eq!(db::favorite_file_counts(&conn).unwrap().uncategorized, 1);

    // 追加は既にある所属を増やさない
    db::add_file_to_folders(&conn, 1, &[first.id, first.id]).unwrap();
    assert_eq!(file_folders(&conn, 1), vec![first.id]);
    assert_eq!(folder_count(&conn, first.id), 1);

    // 空配列の置き換えは未分類
    db::set_file_folders(&conn, 1, &[]).unwrap();
    assert!(file_folders(&conn, 1).is_empty());
    assert!(favorite_flag(&conn, 1));
}

/// #88: フォルダを消しても、他のフォルダに所属していればそこに残る。
#[test]
fn deleting_a_folder_only_removes_its_membership() {
    let conn = seeded();
    let kept = db::create_favorite_folder(&conn, None, "Kept").unwrap();
    let removed = db::create_favorite_folder(&conn, None, "Removed").unwrap();
    db::set_file_folders(&conn, 1, &[kept.id, removed.id]).unwrap();

    db::delete_favorite_folder(&conn, removed.id).unwrap();

    assert!(favorite_flag(&conn, 1));
    assert_eq!(file_folders(&conn, 1), vec![kept.id]);
    assert_eq!(folder_count(&conn, kept.id), 1);
    assert_eq!(db::favorite_file_counts(&conn).unwrap().uncategorized, 0);

    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
        .unwrap();
    assert_eq!(total, 3, "ファイルは消えない");
}

/// #88: カット＆ペーストは「追加＋移動元から削除」。複数所属なら移動元の 1 つだけ外す。
#[test]
fn moving_between_folders_adds_and_removes_only_the_source() {
    let conn = seeded();
    let source = db::create_favorite_folder(&conn, None, "Source").unwrap();
    let target = db::create_favorite_folder(&conn, None, "Target").unwrap();
    let other = db::create_favorite_folder(&conn, None, "Other").unwrap();
    db::set_file_folders(&conn, 1, &[source.id, other.id]).unwrap();

    db::add_file_to_folders(&conn, 1, &[target.id]).unwrap();
    db::remove_file_from_folders(&conn, 1, &[source.id]).unwrap();

    assert_eq!(file_folders(&conn, 1), vec![target.id, other.id]);
    assert_eq!(folder_count(&conn, source.id), 0);
    assert_eq!(folder_count(&conn, target.id), 1);
    assert_eq!(folder_count(&conn, other.id), 1);

    // 未分類からの移動は「追加」だけ
    db::set_file_folders(&conn, 2, &[]).unwrap();
    db::add_file_to_folders(&conn, 2, &[target.id]).unwrap();
    assert_eq!(file_folders(&conn, 2), vec![target.id]);
    assert_eq!(folder_count(&conn, target.id), 2);
}

#[test]
fn folders_and_membership_survive_reopen() {
    // 再起動してもフォルダと所属が残る（SQLite ファイルを開き直す）。
    let dir = tempfile::TempDir::new().unwrap();
    let path = dir.path().join("index.db");
    let folder_id = {
        let conn = db::open(&path).unwrap();
        seed(&conn);
        let folder = db::create_favorite_folder(&conn, None, "残るフォルダ").unwrap();
        db::set_file_favorite(&conn, 1, true, Some(folder.id)).unwrap();
        folder.id
    };

    let conn = db::open(&path).unwrap();
    let folders = db::list_favorite_folders(&conn).unwrap();
    assert_eq!(folders.len(), 1);
    assert_eq!(folders[0].id, folder_id);
    assert_eq!(folders[0].name, "残るフォルダ");
    assert_eq!(folders[0].count, 1);
    assert_eq!(file_folders(&conn, 1), vec![folder_id]);
}

#[test]
fn existing_favorites_are_uncategorized_after_new_schema() {
    // v15 より前の DB 相当: favorite = 1 だけを立てた行は、所属行が無いので
    // マイグレーション後も未分類になる。
    let conn = seeded();
    conn.execute("UPDATE files SET favorite = 1 WHERE id IN (1, 2)", [])
        .unwrap();

    let favorites = db::find_files(
        &conn,
        &db::FileFilter {
            favorite: Some(true),
            sort: "name".to_string(),
            ..db::FileFilter::default()
        },
    )
    .unwrap();
    assert_eq!(favorites.total, 2);
    assert!(file_folders(&conn, 1).is_empty());
    assert!(file_folders(&conn, 2).is_empty());
    assert_eq!(db::favorite_file_counts(&conn).unwrap().uncategorized, 2);

    // 未分類はどのフォルダの count にも入らない
    let folder = db::create_favorite_folder(&conn, None, "空").unwrap();
    assert_eq!(folder_count(&conn, folder.id), 0);
}

/// #59: フォルダを別の親へ移す / 兄弟の中で並び替える。
#[test]
fn move_favorite_folder_reparents_and_reorders_siblings() {
    let conn = seeded();
    let a = db::create_favorite_folder(&conn, None, "A").unwrap();
    let b = db::create_favorite_folder(&conn, None, "B").unwrap();
    let _c = db::create_favorite_folder(&conn, None, "C").unwrap();
    let child = db::create_favorite_folder(&conn, Some(a.id), "Child").unwrap();

    // B を A の子（末尾）へ移す
    let moved = db::move_favorite_folder(&conn, b.id, Some(a.id), None).unwrap();
    assert_eq!(moved.parent_id, Some(a.id));
    assert_eq!(
        db::list_favorite_folders(&conn)
            .unwrap()
            .iter()
            .filter(|folder| folder.parent_id == Some(a.id))
            .map(|folder| folder.name.as_str())
            .collect::<Vec<_>>(),
        vec!["Child", "B"]
    );

    // 兄弟の先頭へ並び替える（親は変えない）
    db::move_favorite_folder(&conn, b.id, Some(a.id), Some(0)).unwrap();
    assert_eq!(
        db::list_favorite_folders(&conn)
            .unwrap()
            .iter()
            .filter(|folder| folder.parent_id == Some(a.id))
            .map(|folder| folder.name.as_str())
            .collect::<Vec<_>>(),
        vec!["B", "Child"]
    );

    // 最上位へ戻す（C の次 = 末尾）
    let moved = db::move_favorite_folder(&conn, b.id, None, None).unwrap();
    assert_eq!(moved.parent_id, None);
    assert_eq!(
        db::list_favorite_folders(&conn)
            .unwrap()
            .iter()
            .filter(|folder| folder.parent_id.is_none())
            .map(|folder| folder.name.as_str())
            .collect::<Vec<_>>(),
        vec!["A", "C", "B"]
    );

    // 自分自身・自分の子孫へは移せない
    let error = db::move_favorite_folder(&conn, a.id, Some(a.id), None).unwrap_err();
    assert!(matches!(error, IndexError::InvalidFavoriteFolder(_)));
    let error = db::move_favorite_folder(&conn, a.id, Some(child.id), None).unwrap_err();
    assert!(matches!(error, IndexError::InvalidFavoriteFolder(_)));
    assert_eq!(child.parent_id, Some(a.id), "失敗しても親は変わらない");

    // 移動先に同名があると拒否する（大文字小文字を無視）
    let other = db::create_favorite_folder(&conn, None, "Other").unwrap();
    db::create_favorite_folder(&conn, Some(other.id), "b").unwrap();
    let error = db::move_favorite_folder(&conn, b.id, Some(other.id), None).unwrap_err();
    assert!(matches!(error, IndexError::InvalidFavoriteFolder(_)));
}

/// #59: 一覧をフォルダ / 未分類で絞れる（管理画面の右ペイン）。
#[test]
fn find_files_filters_by_favorite_folder_and_uncategorized() {
    let conn = seeded();
    let folder = db::create_favorite_folder(&conn, None, "Folder").unwrap();
    db::set_file_favorite(&conn, 1, true, Some(folder.id)).unwrap();
    db::set_file_favorite(&conn, 2, true, None).unwrap();
    // お気に入りでないファイルは、フォルダ条件でも未分類条件でも出ない
    db::set_file_favorite(&conn, 3, false, None).unwrap();

    let in_folder = db::find_files(
        &conn,
        &db::FileFilter {
            sort: "name".to_string(),
            favorite: Some(true),
            favorite_folder_id: Some(folder.id),
            ..db::FileFilter::default()
        },
    )
    .unwrap();
    assert_eq!(in_folder.total, 1);
    assert_eq!(in_folder.files[0].name, "a.png");

    let uncategorized = db::find_files(
        &conn,
        &db::FileFilter {
            sort: "name".to_string(),
            favorite_uncategorized: true,
            ..db::FileFilter::default()
        },
    )
    .unwrap();
    assert_eq!(uncategorized.total, 1);
    assert_eq!(uncategorized.files[0].name, "b.png");

    let counts = db::favorite_file_counts(&conn).unwrap();
    assert_eq!(counts.all, 2);
    assert_eq!(counts.uncategorized, 1);
}

/// #59: 検索語はフォルダ内のお気に入りにも効く。
#[test]
fn find_files_searches_inside_a_favorite_folder() {
    let conn = seeded();
    let folder = db::create_favorite_folder(&conn, None, "Folder").unwrap();
    db::set_file_favorite(&conn, 1, true, Some(folder.id)).unwrap();
    db::set_file_favorite(&conn, 2, true, Some(folder.id)).unwrap();

    let found = db::find_files(
        &conn,
        &db::FileFilter {
            search: Some("b.png".to_string()),
            sort: "name".to_string(),
            favorite_folder_id: Some(folder.id),
            ..db::FileFilter::default()
        },
    )
    .unwrap();
    assert_eq!(found.total, 1);
    assert_eq!(found.files[0].name, "b.png");
}

/// #149: パスの正規化は 1 か所（`db::normalize_path_text` / `normalize_path_key`）に
/// まとめ、区切り・大文字小文字・重複した区切りを同じキーにする。
#[test]
fn path_keys_are_normalized_for_favorite_matching() {
    let display = db::normalize_path_text(r"C:\Synthetic\Root\work\A.PNG");
    assert_eq!(display, "C:/Synthetic/Root/work/A.PNG");
    assert_eq!(
        db::normalize_path_key(&display),
        db::normalize_path_key("c:/synthetic//root/work/a.png/"),
    );
    assert_eq!(
        db::normalize_path_text(r"\\?\C:\Synthetic\Root\a.png"),
        "C:/Synthetic/Root/a.png",
    );
    assert_eq!(
        db::normalize_path_text(r"\\?\UNC\synthetic\share\a.png"),
        "//synthetic/share/a.png",
    );
}

/// #149: ルートを消して同じパスを追加し直して走査しても、お気に入り（と
/// ブックマークフォルダの所属）がパスで復元される。パスが見つからない間も
/// `favorite_paths` の記録は消えず、「見つかりません」として残る。
#[test]
fn favorites_survive_root_removal_and_rescan_by_path() {
    let dir = tempfile::TempDir::new().unwrap();
    let root_path = dir.path().join("library");
    let work_dir = root_path.join("work");
    std::fs::create_dir_all(&work_dir).unwrap();
    std::fs::write(work_dir.join("a.png"), b"synthetic").unwrap();

    let mut conn = db::open_in_memory().unwrap();
    let root = db::add_root(&conn, root_path.to_str().unwrap(), 1).unwrap();
    scan::scan_root(
        &mut conn,
        &root,
        &AtomicBool::new(false),
        &ScanConfig::default(),
        &mut |_| {},
    )
    .unwrap();

    let file_id: i64 = conn
        .query_row("SELECT id FROM files WHERE name = 'a.png'", [], |row| {
            row.get(0)
        })
        .unwrap();
    let folder = db::create_favorite_folder(&conn, None, "mio").unwrap();
    db::set_file_favorite(&conn, file_id, true, Some(folder.id)).unwrap();

    // ルート削除 = `files` 行は消えるが、パス基準のお気に入りは残る。
    db::delete_root(&conn, root.id).unwrap();
    let (paths, linked): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*), COUNT(file_id) FROM favorite_paths",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(paths, 1, "お気に入りの記録はルート削除で消えない");
    assert_eq!(linked, 0, "索引から消えたので「見つかりません」になる");

    let missing = db::list_missing_favorite_paths(&conn).unwrap();
    assert_eq!(missing.len(), 1);

    // 同じパスを追加し直して走査すると、ファイル行が作り直されても復元される。
    let root = db::add_root(&conn, root_path.to_str().unwrap(), 1).unwrap();
    scan::scan_root(
        &mut conn,
        &root,
        &AtomicBool::new(false),
        &ScanConfig::default(),
        &mut |_| {},
    )
    .unwrap();

    let new_file_id: i64 = conn
        .query_row("SELECT id FROM files WHERE name = 'a.png'", [], |row| {
            row.get(0)
        })
        .unwrap();
    let (favorite, mirror): (i64, Option<i64>) = conn
        .query_row(
            "SELECT favorite, favorite_folder_id FROM files WHERE id = ?1",
            [new_file_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(favorite, 1, "★が復元される");
    assert_eq!(mirror, Some(folder.id), "旧列にも代表フォルダを復元する");
    assert_eq!(
        db::list_file_folders(&conn, new_file_id).unwrap(),
        vec![folder.id],
        "ブックマークフォルダの所属も復元される"
    );
    assert!(db::list_missing_favorite_paths(&conn).unwrap().is_empty());
}
