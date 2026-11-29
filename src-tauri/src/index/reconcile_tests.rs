//! #54: 索引と実体の突き合わせ。
//!
//! - 実体が無い行の除去
//! - `file_count` / `total_bytes` / カバーの再計算
//! - ルート未接続（ドライブ切断）では消さない
//! - 走査後の突き合わせと `scan_runs.missing_removed`
//! - ファイルを開いたときの除去

use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use rusqlite::Connection;
use tempfile::TempDir;

use super::db;
use super::scan::{self, ScanConfig, ScanSummary};

fn write_file(root: &Path, relative: &str, bytes: &[u8]) {
    let path = root.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, bytes).unwrap();
}

fn scan(conn: &mut Connection, root: &db::Root) -> ScanSummary {
    let config = ScanConfig {
        chunk_size: 7,
        progress_interval: Duration::from_millis(10),
        ..ScanConfig::default()
    };
    scan::scan_root(conn, root, &AtomicBool::new(false), &config, &mut |_| {}).expect("scan failed")
}

fn file_id(conn: &Connection, name: &str) -> i64 {
    conn.query_row("SELECT id FROM files WHERE name = ?1", [name], |row| {
        row.get(0)
    })
    .unwrap()
}

fn work_totals(conn: &Connection, title: &str) -> (i64, i64, i64) {
    conn.query_row(
        "SELECT file_count, total_bytes,
                COALESCE(cover_file_id, 0)
           FROM works WHERE title = ?1",
        [title],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .unwrap()
}

fn latest_missing_removed(conn: &Connection, root_id: i64) -> i64 {
    conn.query_row(
        "SELECT COALESCE(missing_removed, 0) FROM scan_runs
          WHERE root_id = ?1 ORDER BY id DESC LIMIT 1",
        [root_id],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn removes_rows_without_files_and_recomputes_totals_and_cover() {
    let temp = TempDir::new().unwrap();
    let root_dir = temp.path().join("root");
    write_file(&root_dir, "work_a/a.jpg", b"aaaaa");
    write_file(&root_dir, "work_a/b.png", b"bbbbbbbb");
    write_file(&root_dir, "work_b/c.mp4", b"ccccccc");

    let mut conn = db::open_in_memory().unwrap();
    let root = db::add_root(&conn, root_dir.to_str().unwrap(), 1).unwrap();
    let first = scan(&mut conn, &root);
    assert_eq!((first.files, first.works), (3, 2));
    let b_id = file_id(&conn, "b.png");

    // アプリ外で削除（a.jpg）と作品フォルダごとの移動（work_b）
    fs::remove_file(root_dir.join("work_a/a.jpg")).unwrap();
    fs::remove_dir_all(root_dir.join("work_b")).unwrap();

    let report = db::reconcile_missing(&mut conn, false).unwrap();
    assert!(!report.skipped);
    assert_eq!(report.checked, 3);
    assert_eq!(report.removed, 2);
    assert_eq!(report.roots.len(), 1);
    assert_eq!(report.roots[0].root_id, root.id);
    db::record_missing_removed(&conn, &report.roots).unwrap();

    // 行が消え、FTS からも引けない
    assert!(db::search_files(&conn, "a", 10).unwrap().is_empty());
    assert!(db::search_files(&conn, "c", 10).unwrap().is_empty());
    assert_eq!(db::search_files(&conn, "b", 10).unwrap().len(), 1);

    // 残った 1 件で作品の集計とカバーを計算し直す
    let (files, works, bytes) = {
        let stats = db::library_stats(&conn).unwrap();
        (stats.files, stats.works, stats.total_bytes)
    };
    assert_eq!((files, works, bytes), (1, 1, 8));
    let (file_count, total_bytes, cover_id) = work_totals(&conn, "work_a");
    assert_eq!((file_count, total_bytes, cover_id), (1, 8, b_id));

    // 起動時の突き合わせ（走査 run が無い/最新に足す）も記録される
    assert_eq!(latest_missing_removed(&conn, root.id), 2);
}

#[test]
fn missing_root_is_not_treated_as_every_file_deleted() {
    let temp = TempDir::new().unwrap();
    let root_dir = temp.path().join("root");
    write_file(&root_dir, "work_a/a.jpg", b"aaaaa");

    let mut conn = db::open_in_memory().unwrap();
    let root = db::add_root(&conn, root_dir.to_str().unwrap(), 1).unwrap();
    scan(&mut conn, &root);

    // ドライブ未接続・フォルダ移動を想定: ルート自体が読めない
    fs::rename(&root_dir, temp.path().join("detached")).unwrap();
    let report = db::reconcile_missing(&mut conn, false).unwrap();

    assert_eq!(report.checked, 0);
    assert_eq!(report.removed, 0);
    assert_eq!(db::library_stats(&conn).unwrap().files, 1);
}

#[test]
fn scan_completion_reconciles_other_roots_and_records_missing_removed() {
    let temp = TempDir::new().unwrap();
    let root_a = temp.path().join("a");
    let root_b = temp.path().join("b");
    write_file(&root_a, "work/a.jpg", b"aaaaa");
    write_file(&root_b, "work/b.jpg", b"bbbbb");

    let mut conn = db::open_in_memory().unwrap();
    let a = db::add_root(&conn, root_a.to_str().unwrap(), 1).unwrap();
    let b = db::add_root(&conn, root_b.to_str().unwrap(), 1).unwrap();
    scan(&mut conn, &a);
    scan(&mut conn, &b);

    // A のファイルだけをアプリ外で消してから B を走査する。
    // B の走査完了後の突き合わせが A の古い行も落とす。
    fs::remove_file(root_a.join("work/a.jpg")).unwrap();
    let summary = scan(&mut conn, &b);

    assert_eq!(summary.missing_removed, 1);
    assert_eq!(db::library_stats(&conn).unwrap().files, 1);
    assert_eq!(latest_missing_removed(&conn, b.id), 1);
}

#[test]
fn remove_missing_file_drops_the_row_only_when_the_file_is_gone() {
    let temp = TempDir::new().unwrap();
    let root_dir = temp.path().join("root");
    write_file(&root_dir, "work/a.jpg", b"aaaaa");
    write_file(&root_dir, "work/b.png", b"bbbbbbbb");

    let mut conn = db::open_in_memory().unwrap();
    let root = db::add_root(&conn, root_dir.to_str().unwrap(), 1).unwrap();
    scan(&mut conn, &root);
    let a_id = file_id(&conn, "a.jpg");

    // 実体があるうちは何もしない（コーデック非対応などを消さない）
    assert!(!db::remove_missing_file(&mut conn, a_id).unwrap());
    assert_eq!(db::library_stats(&conn).unwrap().files, 2);

    // 実体が無くなってから開いた → 行を外して集計を直す
    fs::remove_file(root_dir.join("work/a.jpg")).unwrap();
    assert!(db::remove_missing_file(&mut conn, a_id).unwrap());
    assert_eq!(db::library_stats(&conn).unwrap().files, 1);
    let (file_count, total_bytes, _) = work_totals(&conn, "work");
    assert_eq!((file_count, total_bytes), (1, 8));
    assert_eq!(latest_missing_removed(&conn, root.id), 1);

    // 2 回目は行が無いので false
    assert!(!db::remove_missing_file(&mut conn, a_id).unwrap());
}

#[test]
fn startup_reconcile_of_1500_files_is_under_one_second() {
    let temp = TempDir::new().unwrap();
    let root_dir = temp.path().join("root");
    for index in 0..1_513 {
        let relative = format!("work_{}/f{index:04}.png", index % 24);
        write_file(&root_dir, &relative, b"x");
    }

    let mut conn = db::open_in_memory().unwrap();
    let root = db::add_root(&conn, root_dir.to_str().unwrap(), 1).unwrap();
    let summary = scan(&mut conn, &root);
    assert_eq!(summary.files, 1_513);

    let elapsed = super::perf::median_of_three(|| {
        let report = db::reconcile_missing(&mut conn, false).unwrap();
        assert_eq!(report.checked, 1_513);
        assert_eq!(report.removed, 0);
    });
    eprintln!("1,513 件の突き合わせ: {elapsed:?}");
    assert!(
        elapsed <= super::perf::budget(Duration::from_millis(1_000)),
        "1,500 件の起動時突き合わせが 1 秒を超えました: {elapsed:?}"
    );
}
