pub mod comfy;
mod commands;
pub mod config;
pub mod delete;
pub mod dupes;
pub mod exclude;
pub mod h3;
mod h3_ws;
pub mod index;
pub mod media;
pub mod media_probe;
pub mod meta;
mod move_work;
pub mod playback_log;
pub mod promptlab;
pub mod refs;
pub mod roots;
pub mod settings;
pub mod shield;
pub mod tagsuggest;
pub mod templates;
pub mod thumbs;

use commands::AppState;
use tauri::Manager;

/// UI から IPC の疎通を確認するための最小コマンド。
#[tauri::command]
fn ping() -> String {
    "pong from Rust".to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db_path = index::db::default_db_path();
    // 起動時に一度だけ開いてスキーマを作る（失敗しても各コマンドで再試行される）
    if let Err(error) = index::db::open(&db_path) {
        eprintln!("索引 DB を初期化できませんでした: {error}");
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // #22: グローバルホットキー。押下 / 離上を `shield://hotkey` で UI に流す。
        // 登録そのものは setup で config.json を読んで行う（設定変更時はコマンドで再登録）。
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    shield::handle_shortcut_event(app, event.state());
                })
                .build(),
        )
        // #5: 10GB の動画でも Range で必要な部分だけ返すメディア配信。
        // UI は `convertFileSrc(String(files.id), "wbm")` で参照する。
        // #113: 1 枚ごとの `std::fs::read` をメインスレッドで行うとスクロールが
        // 引っかかるため、`wbm` と同じく非同期ハンドラ＋ワーカースレッドにする。
        .register_asynchronous_uri_scheme_protocol(
            thumbs::serve::SCHEME,
            |_ctx, request, responder| {
                std::thread::spawn(move || {
                    responder.respond(thumbs::serve::respond(&request));
                });
            },
        )
        .register_asynchronous_uri_scheme_protocol(media::SCHEME, {
            let db_path = db_path.clone();
            move |_ctx, request, responder| {
                let db_path = db_path.clone();
                std::thread::spawn(move || {
                    responder.respond(media::respond(&db_path, &request));
                });
            }
        })
        // #123: 工房の生成結果（設定の出力フォルダ内だけ）を Range で配信する。
        .register_asynchronous_uri_scheme_protocol(h3::MEDIA_SCHEME, {
            let config_path = config::default_config_path();
            move |_ctx, request, responder| {
                let config_path = config_path.clone();
                std::thread::spawn(move || {
                    responder.respond(h3::respond_media(&config_path, &request));
                });
            }
        })
        // #154: 工房のクリップ（設定の prompt_roots 内だけ）を Range で配信する。
        // 選択したクリップを `<video controls>` でそのまま再生するために使う。
        .register_asynchronous_uri_scheme_protocol(promptlab::media::SCHEME, {
            let config_path = config::default_config_path();
            move |_ctx, request, responder| {
                let config_path = config_path.clone();
                std::thread::spawn(move || {
                    responder.respond(promptlab::media::respond(&config_path, &request));
                });
            }
        })
        .manage(AppState::new(db_path, config::default_config_path()))
        // #123: H3 の生成ジョブは 1 本だけ。進捗は `h3://progress` / `h3://done`。
        .manage(h3::H3State::new())
        // #67: 重複・類似の解析は 1 本だけ走らせる（キャンセルは `cancel_dupes`）。
        .manage(dupes::DupesState::default())
        // #181: アプリから起動した ComfyUI の PID を保持する（「停止」用）。
        .manage(comfy::ComfyLaunchState::new())
        // 起動時に config.json のホットキーを登録する（他アプリと衝突したら既定で再試行）
        .setup(|app| {
            let config_path = app.state::<AppState>().config_path.clone();
            let config = config::load(&config_path);
            shield::register_from_config(app.handle(), &config.shield_hotkey);
            // #7: 有効ルートのフォルダ監視を常駐させる（設定で無効化できる）
            commands::restart_watcher(app.handle());
            // #54: 起動後、索引と実体を突き合わせて実体なしの行を掃除する。
            commands::reconcile_on_startup(app.handle());
            // #45: 起動後、走査が終わっていれば表示 OFF のまま裏で生成を始める。
            commands::background::kick_on_startup(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ping,
            shield::set_shield_active,
            shield::apply_shield_hotkey,
            commands::add_root,
            commands::inspect_root_paths,
            commands::root_suggestions,
            commands::list_roots,
            commands::scan_root,
            commands::cancel_scan,
            commands::list_works,
            commands::find_works,
            commands::list_tags,
            commands::create_tag,
            commands::delete_tag,
            commands::get_work_tags,
            commands::set_work_tags,
            commands::tag_suggestions,
            commands::get_work_mark,
            commands::set_work_mark,
            commands::set_file_favorite,
            commands::record_open,
            commands::list_files,
            commands::get_work,
            commands::get_work_summary,
            commands::get_work_files,
            commands::save_file_position,
            commands::get_file_position,
            commands::clear_file_position,
            // #32: 再生診断の追記（`%APPDATA%\works-browser\playback.log`）
            commands::playback_log,
            commands::reveal_file,
            commands::reveal_work,
            commands::file_path,
            commands::open_file,
            // #54: 実体が無いファイルを開けなかったときに索引から外す
            commands::drop_missing_file,
            commands::library_stats,
            commands::search_files,
            commands::load_config,
            commands::save_config,
            // #116: プロンプト工房のライブラリ走査（config.json の prompt_roots）
            commands::scan_prompt_roots,
            commands::get_settings,
            commands::update_settings,
            commands::clear_thumb_cache,
            commands::ffmpeg_probe,
            // #82: 再生できない動画のコーデック判定と H.264 変換
            commands::probe_media,
            commands::convert_to_h264,
            commands::update_root,
            commands::delete_root,
            commands::generate_thumbs,
            commands::meta::get_generation_meta,
            commands::meta::search_meta,
            commands::meta::meta_report,
            commands::meta::index_meta,
            // #69: スマートフォルダ（保存検索）
            commands::smart::list_smart_folders,
            commands::smart::save_smart_folder,
            commands::smart::rename_smart_folder,
            commands::smart::delete_smart_folder,
            // #132: プロンプト候補のデータ層（4 粒度 CRUD + FTS5 検索）
            commands::prompt::list_prompt_units,
            commands::prompt::search_prompt_units,
            commands::prompt::get_prompt_unit,
            commands::prompt::create_prompt_unit,
            commands::prompt::import_prompt_units,
            commands::prompt::update_prompt_unit,
            commands::prompt::delete_prompt_unit,
            commands::prompt::restore_prompt_unit,
            commands::prompt::record_prompt_unit_use,
            commands::prompt::list_prompt_unit_versions,
            commands::prompt::list_collections,
            commands::prompt::create_collection,
            commands::prompt::rename_collection,
            commands::prompt::delete_collection,
            commands::prompt::restore_collection,
            commands::prompt::list_collection_units,
            commands::prompt::add_collection_item,
            commands::prompt::remove_collection_item,
            commands::prompt::reorder_collection_items,
            // #121: 同一バッチの候補抽出（#117 のチャンク分割）
            commands::prompt::chunk_prompt,
            // #205: 候補カテゴリの再分類（role のみ更新・冪等）
            commands::prompt::reclassify_units,
            // #166: テイクの採用 / 却下と、却下クリップの一括退避・取り消し
            commands::prompt::set_take_status,
            commands::prompt::retreat_rejected_takes,
            commands::prompt::undo_retreat,
            // #57: お気に入りフォルダ（データと保存操作）
            commands::favorite::list_favorite_folders,
            commands::favorite::favorite_file_counts,
            commands::favorite::list_missing_favorite_paths,
            commands::favorite::create_favorite_folder,
            commands::favorite::rename_favorite_folder,
            commands::favorite::move_favorite_folder,
            commands::favorite::delete_favorite_folder,
            commands::favorite::list_file_folders,
            commands::favorite::set_file_folders,
            commands::favorite::add_file_to_folders,
            commands::favorite::remove_file_from_folders,
            // #73: ComfyUI 連携
            comfy::comfy_status,
            // #181: 自動検出・起動・再接続
            comfy::comfy_detect,
            comfy::comfy_launch,
            comfy::comfy_stop,
            comfy::comfy_launch_pid,
            comfy::comfy_open,
            comfy::comfy_queue_prompt,
            // #123: H3 の生成ジョブ（投入・進捗・中止・結果）
            h3::h3_start,
            h3::h3_cancel,
            h3::h3_status,
            h3::h3_results,
            // #169: 生成履歴の一覧と、同じ設定での再試行
            h3::h3_history,
            h3::h3_retry,
            // #139: テンプレート一覧とサンプル（テンプレ置き場配下のみ）
            templates::comfy_template_list,
            templates::comfy_template_sample,
            // #168: テンプレートの参照スロット（LoadImage の枚数と現在値）
            h3::comfy_template_refs,
            // #168: 参照スロット（ComfyUI/input の一覧とサムネイル）
            refs::comfy_ref_list,
            refs::comfy_ref_thumb,
            commands::thumb_queue_size,
            commands::thumb_status,
            // #154: 工房のクリップ用（索引外も可）のサムネイルと尺・解像度
            commands::thumb_for_path,
            commands::probe_clip,
            commands::clip_media_status,
            commands::retry_thumb,
            commands::cancel_thumbs,
            commands::update_thumb_settings,
            commands::reset_thumbs,
            commands::work_file_ids,
            commands::delete_files,
            commands::cancel_delete,
            commands::undo_delete,
            move_work::inspect_move,
            move_work::move_work,
            move_work::cancel_move,
            move_work::undo_move,
            commands::watch_status,
            commands::watch_pending,
            commands::clear_watch_pending,
            // #67: 重複・類似画像の検出
            dupes::dupes_stats,
            dupes::dupes_groups,
            dupes::dupes_analyze,
            dupes::cancel_dupes,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        // #45: アプリ終了時は既存のキャンセル経路（`thumb_cancel`）で生成を止める。
        if let tauri::RunEvent::ExitRequested { .. } = event {
            let state = handle.state::<AppState>();
            commands::background::cancel_running(&state);
        }
    });
}
