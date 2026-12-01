//! #21 ファイルモードのテスト。
//!
//! - `files` + `works` の JOIN（作品名が行に出る）
//! - 並び順（更新日 / 名前 / サイズ / 長さ）と絞り込み（動画 / 画像 / ルート / 検索）
//! - 65,000 件でも初回ページが予算内（ローカル 300ms / CI 600ms、#43）
//! - クエリプランに `SCAN` が出ない（索引を使っている）
//! - 作品一覧の `preview_thumbs` が先頭 4 枚になる

use std::time::Duration;

use rusqlite::{params, Connection};

use super::db::{self, FileFilter};
use super::perf;

fn seeded() -> Connection {
    let conn = db::open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
         VALUES ('r1', 'r1', 'root1', 1, 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
         VALUES ('r2', 'r2', 'root2', 1, 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO works(root_id, rel_path, title, kind, file_count, total_bytes, mtime, created_at, updated_at)
         VALUES (1, '作品A', '作品A', 'mixed', 2, 1200, 300, 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO works(root_id, rel_path, title, kind, file_count, total_bytes, mtime, created_at, updated_at)
         VALUES (2, '作品B', '作品B', 'image', 1, 50, 100, 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO files(work_id, rel_path, name, kind, bytes, duration_ms, mtime)
         VALUES (1, '作品A/b.png', 'b.png', 'image', 200, NULL, 300)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO files(work_id, rel_path, name, kind, bytes, duration_ms, mtime)
         VALUES (1, '作品A/a.mp4', 'a.mp4', 'video', 1000, 5000, 200)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO files(work_id, rel_path, name, kind, bytes, duration_ms, mtime)
         VALUES (2, '作品B/c.png', 'c.png', 'image', 50, NULL, 100)",
        [],
    )
    .unwrap();
    conn
}

fn filter(sort: &str) -> FileFilter {
    FileFilter {
        sort: sort.to_string(),
        limit: 600,
        ..FileFilter::default()
    }
}

fn names(conn: &Connection, filter: &FileFilter) -> Vec<String> {
    db::find_files(conn, filter)
        .unwrap()
        .files
        .into_iter()
        .map(|file| file.name)
        .collect()
}

/// #42: `thumb_state` は `thumb_path` / `thumb_error` / 元ファイルの変更から SQL で決まる。
#[test]
fn thumb_state_is_computed_from_path_error_and_source_change() {
    let conn = seeded();
    // a.mp4 … 生成済み / b.png … 失敗（プレースホルダ） / c.png … 未生成
    conn.execute(
        "UPDATE files SET thumb_path = 'C:/thumbs/a.webp',
            thumb_mtime = mtime, thumb_bytes = bytes
         WHERE name = 'a.mp4'",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE files SET thumb_path = 'C:/thumbs/b.webp',
            thumb_mtime = mtime, thumb_bytes = bytes, thumb_error = 'decode: broken'
         WHERE name = 'b.png'",
        [],
    )
    .unwrap();

    let page = db::find_files(&conn, &filter("name")).unwrap();
    let states: Vec<(&str, &str)> = page
        .files
        .iter()
        .map(|file| (file.name.as_str(), file.thumb_state.as_str()))
        .collect();
    assert_eq!(
        states,
        vec![
            ("a.mp4", "ready"),
            ("b.png", "failed"),
            ("c.png", "pending")
        ]
    );
    assert_eq!(page.files[1].thumb_error.as_deref(), Some("decode: broken"));
    assert!(page.files[0].thumb_error.is_none());

    // 元ファイルが変わった（サイズがずれた）ら pending に戻る
    conn.execute(
        "UPDATE files SET bytes = bytes + 1 WHERE name = 'a.mp4'",
        [],
    )
    .unwrap();
    let page = db::find_files(&conn, &filter("name")).unwrap();
    let a = page.files.iter().find(|file| file.name == "a.mp4").unwrap();
    assert_eq!(a.thumb_state, "pending");

    // 失敗理由が消えれば（成功時）ready に戻る
    conn.execute(
        "UPDATE files SET thumb_error = NULL WHERE name = 'b.png'",
        [],
    )
    .unwrap();
    let page = db::find_files(&conn, &filter("name")).unwrap();
    let b = page.files.iter().find(|file| file.name == "b.png").unwrap();
    assert_eq!(b.thumb_state, "ready");
}

/// #42: 作品一覧にカバーの状態と、作品内の未生成 / 失敗件数が載る。
#[test]
fn work_summary_reports_thumb_counts() {
    let conn = seeded();
    conn.execute(
        "UPDATE files SET thumb_path = 'C:/thumbs/c.webp',
            thumb_mtime = mtime, thumb_bytes = bytes
         WHERE name = 'c.png'",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE files SET thumb_error = 'ffmpeg: exit 1' WHERE name = 'a.mp4'",
        [],
    )
    .unwrap();
    // 作品A のカバーを b.png にする（未生成のまま）
    conn.execute(
        "UPDATE works SET cover_file_id = (SELECT id FROM files WHERE name = 'b.png')
         WHERE title = '作品A'",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE works SET cover_file_id = (SELECT id FROM files WHERE name = 'c.png')
         WHERE title = '作品B'",
        [],
    )
    .unwrap();

    let page = db::find_works(
        &conn,
        &db::WorkFilter {
            sort: "title".to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    let a = page
        .works
        .iter()
        .find(|work| work.title == "作品A")
        .unwrap();
    assert_eq!(a.cover_thumb_state, "pending");
    assert_eq!(a.thumb_pending, 1, "b.png が未生成");
    assert_eq!(a.thumb_failed, 1, "a.mp4 が失敗");

    let b = page
        .works
        .iter()
        .find(|work| work.title == "作品B")
        .unwrap();
    assert_eq!(b.cover_thumb_state, "ready");
    assert_eq!(b.thumb_pending, 0);
    assert_eq!(b.thumb_failed, 0);
}

#[test]
fn find_files_joins_work_and_pages() {
    let conn = seeded();

    let page = db::find_files(&conn, &filter("mtime")).unwrap();
    assert_eq!(page.total, 3);
    assert_eq!(
        page.files
            .iter()
            .map(|file| file.name.as_str())
            .collect::<Vec<_>>(),
        vec!["b.png", "a.mp4", "c.png"],
        "更新日の新しい順"
    );
    let b = &page.files[0];
    assert_eq!(b.work_title, "作品A");
    assert_eq!(b.work_rel_path, "作品A");
    assert_eq!(b.root_id, 1);
    assert_eq!(b.kind, "image");

    assert_eq!(
        names(&conn, &filter("name")),
        vec!["a.mp4", "b.png", "c.png"]
    );
    assert_eq!(
        names(&conn, &filter("size")),
        vec!["a.mp4", "b.png", "c.png"]
    );
    assert_eq!(
        names(&conn, &filter("duration")),
        vec!["a.mp4"],
        "#95: 長さで並べるときは画像を対象外にする（動画だけ）"
    );

    // ページング
    let mut paged = filter("mtime");
    paged.limit = 1;
    paged.offset = 1;
    let page = db::find_files(&conn, &paged).unwrap();
    assert_eq!(page.total, 3);
    assert_eq!(page.files.len(), 1);
    assert_eq!(page.files[0].name, "a.mp4");
}

#[test]
fn find_files_filters_by_kind_root_and_query() {
    let conn = seeded();

    let mut video = filter("mtime");
    video.kind = Some("video".to_string());
    assert_eq!(names(&conn, &video), vec!["a.mp4"]);

    let mut image = filter("mtime");
    image.kind = Some("image".to_string());
    assert_eq!(names(&conn, &image), vec!["b.png", "c.png"]);

    let mut root = filter("mtime");
    root.root_id = Some(2);
    assert_eq!(names(&conn, &root), vec!["c.png"]);

    let mut search = filter("mtime");
    search.search = Some("作品A".to_string());
    assert_eq!(names(&conn, &search), vec!["b.png", "a.mp4"]);

    let mut search = filter("mtime");
    search.search = Some("a.m".to_string());
    assert_eq!(names(&conn, &search), vec!["a.mp4"]);

    // `%` / `_` はワイルドカードにしない
    let mut search = filter("mtime");
    search.search = Some("%".to_string());
    assert!(names(&conn, &search).is_empty());
}

/// #95: 「長さ」で並べるときは画像を対象外にする（件数にも数えない）。
///
/// 昇順では NULL（画像）が先頭に来てしまうため、向きに関係なく動画だけを返す。
#[test]
fn find_files_duration_sort_excludes_images() {
    let conn = seeded();

    let mut expected_video = filter("duration");
    expected_video.kind = Some("video".to_string());

    for dir in ["asc", "desc"] {
        let page = db::find_files(
            &conn,
            &FileFilter {
                dir: Some(dir.to_string()),
                ..filter("duration")
            },
        )
        .unwrap();
        assert_eq!(page.total, 1, "dir={dir}: 画像を件数に数えない");
        assert_eq!(
            page.files
                .iter()
                .map(|file| file.name.as_str())
                .collect::<Vec<_>>(),
            vec!["a.mp4"],
            "dir={dir}: 動画だけが並ぶ"
        );
        assert!(
            page.files.iter().all(|file| file.kind == "video"),
            "dir={dir}: 画像が混ざらない"
        );

        // 種類を明示したときと同じ結果になる（一貫した絞り込み）
        expected_video.dir = Some(dir.to_string());
        assert_eq!(
            db::find_files(&conn, &expected_video).unwrap().total,
            page.total,
            "dir={dir}"
        );
        expected_video.dir = None;
    }
}

/// #46: 中間ファイルは既定で返さず、`include_intermediate` で含める。
#[test]
fn find_files_hides_intermediate_unless_enabled() {
    let conn = seeded();
    conn.execute(
        "UPDATE files SET is_intermediate = 1 WHERE name = 'a.mp4'",
        [],
    )
    .unwrap();

    let mut sort = filter("name");
    assert_eq!(names(&conn, &sort), vec!["b.png", "c.png"]);

    sort.include_intermediate = true;
    assert_eq!(names(&conn, &sort), vec!["a.mp4", "b.png", "c.png"]);
}

#[test]
fn find_files_rejects_unknown_sort_and_kind() {
    let conn = seeded();
    assert!(db::find_files(&conn, &filter("nope")).is_err());

    let mut bad = filter("mtime");
    bad.kind = Some("audio".to_string());
    assert!(db::find_files(&conn, &bad).is_err());
}

#[test]
fn preview_thumbs_are_the_first_four_generated_files() {
    let conn = db::open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
         VALUES ('r', 'r', 'r', 1, 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO works(root_id, rel_path, title, kind, file_count, total_bytes, mtime, created_at, updated_at)
         VALUES (1, 'w', 'w', 'image', 6, 0, 0, 0, 0)",
        [],
    )
    .unwrap();
    for index in 0..6 {
        conn.execute(
            "INSERT INTO files(work_id, rel_path, name, kind, bytes, mtime, thumb_path)
             VALUES (1, ?1, ?2, 'image', 1, 0, ?3)",
            params![
                format!("w/{index}.png"),
                format!("{index}.png"),
                if index == 5 {
                    None
                } else {
                    Some(format!(r"C:\thumbs\{index}.webp"))
                }
            ],
        )
        .unwrap();
    }

    let page = db::find_works(&conn, &db::WorkFilter::default()).unwrap();
    assert_eq!(page.works.len(), 1);
    assert_eq!(
        page.works[0].preview_thumbs,
        vec![
            r"C:\thumbs\0.webp",
            r"C:\thumbs\1.webp",
            r"C:\thumbs\2.webp",
            r"C:\thumbs\3.webp",
        ],
        "サムネイル未生成のファイルは飛ばし、名前順で先頭 4 枚"
    );
}

#[test]
fn sixty_five_thousand_files_first_page_is_under_300ms() {
    let mut conn = db::open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
         VALUES ('big', 'big', 'big', 1, 1, 0)",
        [],
    )
    .unwrap();

    let works = 500_i64;
    let per_work = 130_i64;
    let tx = conn.transaction().unwrap();
    for work in 0..works {
        tx.execute(
            "INSERT INTO works(root_id, rel_path, title, kind, file_count, total_bytes, mtime, created_at, updated_at)
             VALUES (1, ?1, ?1, 'mixed', ?2, ?3, ?4, 0, 0)",
            params![
                format!("work-{work:03}"),
                per_work,
                per_work * 1024,
                work * 1_000
            ],
        )
        .unwrap();
        let work_id = tx.last_insert_rowid();
        for index in 0..per_work {
            let kind = if index % 7 == 0 { "video" } else { "image" };
            tx.execute(
                "INSERT INTO files(work_id, rel_path, name, kind, bytes, duration_ms, mtime, thumb_path)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL)",
                params![
                    work_id,
                    format!("work-{work:03}/{index:04}.png"),
                    format!("{index:04}.png"),
                    kind,
                    (index + 1) * 1024,
                    if kind == "video" {
                        Some((index + 1) * 1_000)
                    } else {
                        None
                    },
                    work * 1_000 + index
                ],
            )
            .unwrap();
        }
    }
    tx.commit().unwrap();

    let total = works * per_work;
    assert_eq!(total, 65_000);

    // #43: コールドキャッシュの初回だけを測ると CI で flake する。
    // ウォームアップ 1 回 + 3 回の中央値で測り、予算は CI だけ 2 倍（600ms）にする。
    let elapsed = perf::median_of_three(|| {
        let page = db::find_files(
            &conn,
            &FileFilter {
                limit: 600,
                ..FileFilter::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, total);
        assert_eq!(page.files.len(), 600);
    });

    let budget = perf::budget(Duration::from_millis(300));
    assert!(
        elapsed < budget,
        "65,000 件の初回ページに {elapsed:?} かかりました（予算 {budget:?}）"
    );
}

/// #50 / #96: `after_id`（キーセット）でページを送っても `offset` と同じ順序になること。
///
/// 同値（mtime / bytes / duration が同じ）を含むデータで、最後の `id` による
/// タイブレークまで一致することを確かめる。`dir` の asc / desc 両方で、
/// 重複・取りこぼしが無い（id の集合が一致する）ことも見る。
#[test]
fn find_files_keyset_paging_matches_offset_for_every_sort() {
    let conn = db::open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
         VALUES ('r', 'r', 'r', 1, 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO works(root_id, rel_path, title, kind, file_count, total_bytes, mtime, created_at, updated_at)
         VALUES (1, 'w', 'w', 'mixed', 12, 0, 0, 0, 0)",
        [],
    )
    .unwrap();

    // mtime・bytes・duration をわざと重複させる（同値のタイブレークを検証する）。
    // #96: 尺が未計測の動画（duration = NULL）も入れて、ASC / DESC の NULL 位置を確かめる。
    let rows = [
        ("a.png", "image", 300, None, 500),
        ("B.png", "image", 100, None, 500),
        ("c.png", "image", 200, None, 500),
        ("d.mp4", "video", 500, Some(8_000), 400),
        ("e.mp4", "video", 400, Some(8_000), 400),
        ("f.png", "image", 200, None, 300),
        ("G.png", "image", 100, None, 200),
        ("h.png", "image", 300, None, 200),
        ("i.mp4", "video", 500, Some(2_000), 100),
        ("j.png", "image", 400, None, 100),
        ("k.png", "image", 200, None, 0),
        ("l.png", "image", 100, None, 0),
        ("m.mp4", "video", 300, None, 50),
    ];
    for (name, kind, bytes, duration, mtime) in rows {
        conn.execute(
            "INSERT INTO files(work_id, rel_path, name, kind, bytes, duration_ms, mtime)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)",
            params![format!("w/{name}"), name, kind, bytes, duration, mtime],
        )
        .unwrap();
    }

    // #95: `sort=duration` は画像を対象外にするので、期待件数も動画だけ。
    let expected_total = |sort: &str| {
        if sort == "duration" {
            rows.iter().filter(|(_, kind, ..)| *kind == "video").count()
        } else {
            rows.len()
        }
    };

    let collect = |sort: &str, dir: &str, use_keyset: bool| {
        let page_size = 3;
        let total = expected_total(sort) as i64;
        let mut ids = Vec::new();
        let mut after_id = None;
        loop {
            let page = db::find_files(
                &conn,
                &FileFilter {
                    sort: sort.to_string(),
                    dir: Some(dir.to_string()),
                    limit: page_size,
                    offset: if use_keyset { 0 } else { ids.len() as i64 },
                    after_id,
                    ..FileFilter::default()
                },
            )
            .unwrap();
            assert_eq!(
                page.total, total,
                "sort={sort} dir={dir}: 総数はページングで変わらない"
            );
            if page.files.is_empty() {
                break;
            }
            after_id = page.files.last().map(|file| file.id);
            ids.extend(page.files.into_iter().map(|file| file.id));
            if ids.len() >= total as usize {
                break;
            }
        }
        ids
    };

    for sort in ["mtime", "name", "size", "duration"] {
        for dir in ["asc", "desc"] {
            let by_offset = collect(sort, dir, false);
            let by_keyset = collect(sort, dir, true);
            assert_eq!(by_keyset, by_offset, "sort={sort} dir={dir}");
            assert_eq!(
                by_keyset.len(),
                expected_total(sort),
                "sort={sort} dir={dir} で全件を読める"
            );
            let unique: std::collections::HashSet<_> = by_keyset.iter().collect();
            assert_eq!(
                unique.len(),
                by_keyset.len(),
                "sort={sort} dir={dir} で重複なく読める"
            );
        }
    }
}

/// #50: 消えた `after_id` を渡したら、総数だけ返して空ページにする。
#[test]
fn find_files_keyset_with_unknown_cursor_returns_empty_page() {
    let conn = seeded();
    let page = db::find_files(
        &conn,
        &FileFilter {
            after_id: Some(999_999),
            ..FileFilter::default()
        },
    )
    .unwrap();
    assert_eq!(page.total, 3);
    assert!(page.files.is_empty());
}

/// #50 / #96: キーセットのクエリプランが並び順の索引を使い、全件ソートしないこと。
///
/// `dir` を変えても索引が使われ続け、全表 `SCAN` にならないことを確かめる。
/// `duration` だけは NULL（ASC は先頭 / DESC は末尾）を跨ぐ OR を SQLite が
/// MULTI-INDEX OR にするため、ORDER BY 用の一時ソートが残る（索引自体は使われる）。
#[test]
fn find_files_keyset_plan_uses_the_sort_index() {
    let conn = seeded();
    let cases = [
        ("mtime", "idx_files_mtime"),
        ("name", "idx_files_name"),
        ("size", "idx_files_bytes"),
        ("duration", "idx_files_duration"),
    ];
    for (sort, index) in cases {
        // #95: `sort=duration` は画像を含まないので、カーソルも動画から選ぶ。
        let cursor: i64 = if sort == "duration" {
            conn.query_row(
                "SELECT id FROM files WHERE kind = 'video' ORDER BY id LIMIT 1",
                [],
                |row| row.get(0),
            )
            .unwrap()
        } else {
            conn.query_row("SELECT id FROM files ORDER BY id LIMIT 1", [], |row| {
                row.get(0)
            })
            .unwrap()
        };
        for dir in [None, Some("asc"), Some("desc")] {
            let plan = db::explain_find_files(
                &conn,
                &FileFilter {
                    sort: sort.to_string(),
                    dir: dir.map(str::to_string),
                    after_id: Some(cursor),
                    ..FileFilter::default()
                },
            )
            .unwrap()
            .join("\n");
            assert!(
                plan.contains(index),
                "sort={sort} dir={dir:?} で {index} が使われていません:\n{plan}"
            );
            // #96: duration は NULL（ASC は先頭 / DESC は末尾）を跨ぐ条件を OR で表すため、
            // SQLite は MULTI-INDEX OR にして ORDER BY 用の一時ソートを残す。
            // 索引自体は使われ続けるので、そこでは table SCAN が無いことを担保する。
            if sort == "duration" {
                assert!(
                    !plan.contains("SCAN f"),
                    "sort={sort} dir={dir:?} で files を table scan しています:\n{plan}"
                );
            } else {
                assert!(
                    !plan.contains("USE TEMP B-TREE FOR ORDER BY"),
                    "sort={sort} dir={dir:?} で全件ソートしています:\n{plan}"
                );
            }
        }
    }
}

/// #50: 65,000 件の「50,000 件目付近」をキーセットで読んでも予算内（ローカル 50ms / CI 100ms）。
#[test]
fn sixty_five_thousand_files_deep_keyset_page_is_under_50ms() {
    let mut conn = db::open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO roots(path, real_path, label, depth, enabled, created_at)
         VALUES ('big', 'big', 'big', 1, 1, 0)",
        [],
    )
    .unwrap();

    let works = 500_i64;
    let per_work = 130_i64;
    let tx = conn.transaction().unwrap();
    for work in 0..works {
        tx.execute(
            "INSERT INTO works(root_id, rel_path, title, kind, file_count, total_bytes, mtime, created_at, updated_at)
             VALUES (1, ?1, ?1, 'mixed', ?2, ?3, ?4, 0, 0)",
            params![
                format!("work-{work:03}"),
                per_work,
                per_work * 1024,
                work * 1_000
            ],
        )
        .unwrap();
        let work_id = tx.last_insert_rowid();
        for index in 0..per_work {
            let kind = if index % 7 == 0 { "video" } else { "image" };
            tx.execute(
                "INSERT INTO files(work_id, rel_path, name, kind, bytes, duration_ms, mtime)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    work_id,
                    format!("work-{work:03}/{index:04}.png"),
                    format!("{index:04}.png"),
                    kind,
                    (index + 1) * 1024,
                    if kind == "video" {
                        Some((index + 1) * 1_000)
                    } else {
                        None
                    },
                    // 同値を作るため 1,000 件ごとに mtime を折り返す
                    (work * 1_000 + index) % 1_000
                ],
            )
            .unwrap();
        }
    }
    tx.commit().unwrap();

    // 50,000 件目（mtime 降順）の id をカーソルにする
    let cursor: i64 = conn
        .query_row(
            "SELECT id FROM files ORDER BY mtime DESC, id DESC LIMIT 1 OFFSET 50000",
            [],
            |row| row.get(0),
        )
        .unwrap();

    let elapsed = perf::median_of_three(|| {
        let page = db::find_files(
            &conn,
            &FileFilter {
                sort: "mtime".to_string(),
                limit: 600,
                after_id: Some(cursor),
                ..FileFilter::default()
            },
        )
        .unwrap();
        assert_eq!(page.total, 65_000);
        assert_eq!(page.files.len(), 600);
    });

    let budget = perf::budget(Duration::from_millis(50));
    assert!(
        elapsed < budget,
        "65,000 件の深いキーセットページに {elapsed:?} かかりました（予算 {budget:?}）"
    );
}

/// #43: `roots.enabled = 1` の絞り込みが索引で引かれ、大きな表を `SCAN` しないこと。
///
/// 計測が速くても `SCAN` していれば件数が増えたときに破綻するので、プランでも担保する。
#[test]
fn find_files_query_plan_uses_indexes_and_never_scans_tables() {
    let conn = seeded();

    let mut cases = Vec::new();
    // #96: `dir` を変えても索引で引ける（全表 `SCAN` しない）ことを見る。
    for sort in ["mtime", "name", "size", "duration"] {
        for dir in ["asc", "desc"] {
            let mut case = filter(sort);
            case.dir = Some(dir.to_string());
            cases.push(case);
        }
    }

    let mut video = filter("mtime");
    video.kind = Some("video".to_string());
    cases.push(video);

    let mut root = filter("mtime");
    root.root_id = Some(1);
    cases.push(root);

    let mut work = filter("mtime");
    work.work_id = Some(1);
    cases.push(work);

    let mut search = filter("mtime");
    search.search = Some("a".to_string());
    cases.push(search);

    for case in &cases {
        let plan = db::explain_find_files(&conn, case).unwrap();
        let joined = plan.join("\n");

        assert!(
            !joined.contains("SCAN"),
            "sort={:?} kind={:?} root={:?} work={:?} search={:?} のクエリプランに SCAN があります:\n{joined}",
            case.sort,
            case.kind,
            case.root_id,
            case.work_id,
            case.search
        );
        assert!(
            joined.contains("idx_files_work"),
            "files が索引で引かれていません:\n{joined}"
        );
    }
}

/// #43: `roots.enabled` の絞り込み自体が索引を使うこと（`SCAN roots` を出さない）。
#[test]
fn roots_enabled_filter_uses_the_index() {
    let conn = seeded();
    let plan = db::explain_find_files(&conn, &filter("mtime")).unwrap();
    let joined = plan.join("\n");

    assert!(
        joined.contains("idx_roots_enabled"),
        "roots.enabled の索引が使われていません:\n{joined}"
    );
    assert!(
        !joined.contains("SCAN roots"),
        "roots を SCAN しています:\n{joined}"
    );
}
