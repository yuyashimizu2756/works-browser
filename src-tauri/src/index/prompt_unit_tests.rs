//! プロンプト候補のデータ層（#132）のテスト。
//!
//! 論理削除 → 検索から外れる → 復元で戻る、編集で旧本文が版として残る、
//! trigram で日本語の部分一致が効く、1,000 件でも検索が 100ms 以内、を固定する。

use std::time::Instant;

use rusqlite::params;

use super::db::{
    self, Collection, PromptUnitFilter, PromptUnitInput, PromptUnitPatch, PROMPT_UNIT_KINDS,
};

fn input(kind: &str, text: &str) -> PromptUnitInput {
    PromptUnitInput {
        kind: kind.to_string(),
        text: text.to_string(),
        lang: Some("ja".to_string()),
        role: Some("hair".to_string()),
        tags: Some(vec!["髪".to_string(), "黒".to_string()]),
        favorite: None,
    }
}

#[test]
fn create_and_edit_keep_version_history() {
    let conn = db::open_in_memory().unwrap();
    let unit = db::create_prompt_unit(&conn, &input("word", "ロングヘア")).unwrap();

    let versions = db::list_prompt_unit_versions(&conn, unit.id).unwrap();
    assert_eq!(versions.len(), 1, "作成時に初版が入る");
    assert_eq!(versions[0].text, "ロングヘア");

    let updated = db::update_prompt_unit(
        &conn,
        unit.id,
        &PromptUnitPatch {
            text: Some("ポニーテール".to_string()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(updated.text, "ポニーテール");
    assert_eq!(updated.kind, "word");
    assert_eq!(updated.tags, vec!["髪", "黒"], "指定しない項目は残る");

    let versions = db::list_prompt_unit_versions(&conn, unit.id).unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0].text, "ロングヘア", "旧本文が版として残る");
    assert_eq!(versions[1].text, "ポニーテール");

    // お気に入りだけの更新では版を増やさない（版は本文の履歴）。
    db::update_prompt_unit(
        &conn,
        unit.id,
        &PromptUnitPatch {
            favorite: Some(true),
            ..Default::default()
        },
    )
    .unwrap();
    let versions = db::list_prompt_unit_versions(&conn, unit.id).unwrap();
    assert_eq!(versions.len(), 2);
    assert!(db::get_prompt_unit(&conn, unit.id).unwrap().favorite);
}

#[test]
fn trigram_search_matches_partial_japanese() {
    let conn = db::open_in_memory().unwrap();
    let pony = db::create_prompt_unit(&conn, &input("phrase", "ポニーテール、長い黒髪")).unwrap();
    db::create_prompt_unit(&conn, &input("phrase", "ショートボブ")).unwrap();

    let page = db::search_prompt_units(&conn, "ポニー", &PromptUnitFilter::default()).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.units[0].id, pony.id);

    // 2 文字は trigram に載らないので LIKE フォールバックで拾う。
    let page = db::search_prompt_units(&conn, "ポニ", &PromptUnitFilter::default()).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.units[0].id, pony.id);
}

#[test]
fn soft_deleted_units_leave_search_and_restore_returns() {
    let conn = db::open_in_memory().unwrap();
    let pony = db::create_prompt_unit(&conn, &input("phrase", "ポニーテール、長い黒髪")).unwrap();

    let deleted = db::delete_prompt_unit(&conn, pony.id).unwrap();
    assert!(deleted.deleted_at.is_some());

    let filter = PromptUnitFilter::default();
    let page = db::search_prompt_units(&conn, "ポニー", &filter).unwrap();
    assert_eq!(page.total, 0, "論理削除した候補は検索から外れる");
    let listed = db::list_prompt_units(&conn, &filter).unwrap();
    assert!(listed.units.is_empty());
    assert_eq!(db::list_prompt_units(&conn, &filter).unwrap().total, 0);

    let with_deleted = PromptUnitFilter {
        include_deleted: true,
        ..Default::default()
    };
    let page = db::search_prompt_units(&conn, "ポニー", &with_deleted).unwrap();
    assert_eq!(page.total, 1, "include_deleted なら検索にも出る");

    let restored = db::restore_prompt_unit(&conn, pony.id).unwrap();
    assert!(restored.deleted_at.is_none());
    let page = db::search_prompt_units(&conn, "ポニー", &filter).unwrap();
    assert_eq!(page.total, 1, "復元すると検索に戻る");
}

#[test]
fn filters_by_role_kind_lang_favorite_and_unused() {
    let conn = db::open_in_memory().unwrap();
    let word = db::create_prompt_unit(
        &conn,
        &PromptUnitInput {
            kind: "word".to_string(),
            text: "黒髪".to_string(),
            lang: Some("ja".to_string()),
            role: Some("hair".to_string()),
            tags: None,
            favorite: Some(true),
        },
    )
    .unwrap();
    let phrase = db::create_prompt_unit(
        &conn,
        &PromptUnitInput {
            kind: "phrase".to_string(),
            text: "long black hair".to_string(),
            lang: Some("en".to_string()),
            role: Some("hair".to_string()),
            tags: None,
            favorite: None,
        },
    )
    .unwrap();
    db::create_prompt_unit(
        &conn,
        &PromptUnitInput {
            kind: "block".to_string(),
            text: "白いシャツ".to_string(),
            lang: Some("ja".to_string()),
            role: Some("outfit".to_string()),
            tags: None,
            favorite: None,
        },
    )
    .unwrap();
    db::record_prompt_unit_use(&conn, phrase.id).unwrap();

    let ids = |filter: PromptUnitFilter| {
        db::list_prompt_units(&conn, &filter)
            .unwrap()
            .units
            .into_iter()
            .map(|unit| unit.id)
            .collect::<Vec<_>>()
    };

    assert_eq!(
        ids(PromptUnitFilter {
            kind: Some("word".to_string()),
            ..Default::default()
        }),
        vec![word.id]
    );
    assert_eq!(
        ids(PromptUnitFilter {
            role: Some("hair".to_string()),
            ..Default::default()
        }),
        vec![word.id, phrase.id]
    );
    assert_eq!(
        ids(PromptUnitFilter {
            lang: Some("ja".to_string()),
            ..Default::default()
        })
        .len(),
        2
    );
    assert_eq!(
        ids(PromptUnitFilter {
            favorite: Some(true),
            ..Default::default()
        }),
        vec![word.id]
    );
    assert_eq!(
        ids(PromptUnitFilter {
            unused: true,
            ..Default::default()
        })
        .len(),
        2,
        "usage_count = 0 だけ"
    );

    let invalid = db::list_prompt_units(
        &conn,
        &PromptUnitFilter {
            kind: Some("paragraph".to_string()),
            ..Default::default()
        },
    );
    assert!(invalid.is_err(), "未知の kind はエラー");
    assert_eq!(PROMPT_UNIT_KINDS.len(), 4);
}

#[test]
fn collection_crud_and_item_order() {
    let conn = db::open_in_memory().unwrap();
    let first = db::create_prompt_unit(&conn, &input("word", "黒髪")).unwrap();
    let second = db::create_prompt_unit(&conn, &input("word", "ポニーテール")).unwrap();
    let third = db::create_prompt_unit(&conn, &input("word", "白いシャツ")).unwrap();

    let collection: Collection = db::create_collection(&conn, "髪型").unwrap();
    assert_eq!(collection.name, "髪型");
    assert_eq!(collection.item_count, 0);

    for unit in [&first, &second, &third] {
        db::add_collection_item(&conn, collection.id, unit.id).unwrap();
    }
    // 同じ候補を二重に追加しても増えない。
    db::add_collection_item(&conn, collection.id, first.id).unwrap();

    let order = |collection_id: i64| {
        db::list_collection_units(&conn, collection_id, false)
            .unwrap()
            .into_iter()
            .map(|unit| unit.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        order(collection.id),
        vec![first.id, second.id, third.id],
        "追加した順に並ぶ"
    );
    assert_eq!(db::list_collections(&conn, false).unwrap()[0].item_count, 3);

    db::reorder_collection_items(&conn, collection.id, &[third.id, first.id, second.id]).unwrap();
    assert_eq!(order(collection.id), vec![third.id, first.id, second.id]);

    db::remove_collection_item(&conn, collection.id, first.id).unwrap();
    assert_eq!(order(collection.id), vec![third.id, second.id]);

    // 論理削除した候補はコレクションの中身からも既定で外れる。
    db::delete_prompt_unit(&conn, second.id).unwrap();
    assert_eq!(order(collection.id), vec![third.id]);
    let with_deleted = db::list_collection_units(&conn, collection.id, true).unwrap();
    assert_eq!(with_deleted.len(), 2);
    assert_eq!(
        db::list_collections(&conn, false).unwrap()[0].item_count,
        1,
        "件数は生きている候補だけ"
    );

    let deleted = db::delete_collection(&conn, collection.id).unwrap();
    assert!(deleted.deleted_at.is_some());
    assert!(db::list_collections(&conn, false).unwrap().is_empty());
    assert_eq!(db::list_collections(&conn, true).unwrap().len(), 1);
    assert!(
        db::add_collection_item(&conn, collection.id, third.id).is_err(),
        "削除したコレクションには追加できない"
    );

    let restored = db::restore_collection(&conn, collection.id).unwrap();
    assert!(restored.deleted_at.is_none());
    db::add_collection_item(&conn, collection.id, first.id).unwrap();
    assert_eq!(order(collection.id), vec![third.id, first.id]);
}

#[test]
fn search_ands_words_and_handles_short_terms() {
    let conn = db::open_in_memory().unwrap();
    db::create_prompt_unit(&conn, &input("phrase", "Neon light on a wet street")).unwrap();
    db::create_prompt_unit(&conn, &input("phrase", "cinematic lighting")).unwrap();
    db::create_prompt_unit(&conn, &input("phrase", "ネオンに滲む雨の路地")).unwrap();

    let search = |query: &str| {
        db::search_prompt_units(&conn, query, &PromptUnitFilter::default())
            .unwrap()
            .total
    };

    // 空白区切りの語は OR ではなく AND。
    assert_eq!(search("NEON WET"), 1);
    assert_eq!(search("neon 存在しない語"), 0);
    // 2 文字以下（この場合は「雨」）は LIKE で補う。
    assert_eq!(search("ネオン 雨"), 1);
    assert_eq!(search("ネオン"), 1);
    // 本文に無い語は当たらない（画面側が日本語名を補う）。
    assert_eq!(search("照明"), 0);
}

#[test]
fn units_and_versions_persist_after_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("index.db");
    let id;

    {
        let conn = db::open(&path).unwrap();
        let unit = db::create_prompt_unit(&conn, &input("word", "ロングヘア")).unwrap();
        db::update_prompt_unit(
            &conn,
            unit.id,
            &PromptUnitPatch {
                text: Some("ポニーテール".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        db::delete_prompt_unit(&conn, unit.id).unwrap();
        id = unit.id;
    }

    {
        let conn = db::open(&path).unwrap();
        let unit = db::get_prompt_unit(&conn, id).unwrap();
        assert_eq!(unit.text, "ポニーテール", "本文の更新は残る");
        assert!(unit.deleted_at.is_some(), "論理削除は残る");
        assert_eq!(
            db::list_prompt_unit_versions(&conn, id).unwrap().len(),
            2,
            "版も残る"
        );
        db::restore_prompt_unit(&conn, id).unwrap();
    }

    {
        let conn = db::open(&path).unwrap();
        let unit = db::get_prompt_unit(&conn, id).unwrap();
        assert!(unit.deleted_at.is_none(), "復元も残る");
    }
}

#[test]
fn thousand_units_search_under_100ms() {
    let conn = db::open_in_memory().unwrap();
    let created_at = db::now_ms();

    let transaction = conn.unchecked_transaction().unwrap();
    for index in 0..1000 {
        let text = if index == 777 {
            "ポニーテール、長い黒髪".to_string()
        } else {
            format!("候補 {index}: long straight black hair, short bob")
        };
        transaction
            .execute(
                "INSERT INTO prompt_units(kind, text, lang, role, tags, favorite, usage_count, created_at)
                 VALUES ('word', ?1, 'ja', 'hair', '[]', 0, 0, ?2)",
                params![text, created_at],
            )
            .unwrap();
    }
    transaction.commit().unwrap();

    let filter = PromptUnitFilter::default();
    // 索引とステートメントの初回コストを測らないよう 1 回温める。
    db::search_prompt_units(&conn, "ポニー", &filter).unwrap();

    let started = Instant::now();
    let page = db::search_prompt_units(&conn, "ポニー", &filter).unwrap();
    let elapsed = started.elapsed();

    assert_eq!(page.total, 1);
    assert!(
        elapsed.as_millis() < 100,
        "1,000 件の検索に {} ms かかりました",
        elapsed.as_millis()
    );
}
