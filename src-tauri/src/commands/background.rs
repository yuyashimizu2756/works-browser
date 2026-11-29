//! #45: 表示 OFF のままサムネイルを裏で生成する（バックグラウンド生成）。
//!
//! 表示（#22 / #41）には一切触らない。生成のきっかけだけを増やし、
//! - 起動後（初回の走査が終わってから）
//! - 走査が完了したとき
//! - 監視で新規ファイルを検知したとき
//!
//! に、遅延を置いて 1 回だけ走らせる。走査中・手動生成中・設定 OFF のときは
//! 始めない（[`should_start`]）。並列数は `min(2, settings.parallelism)`、
//! 1 回の上限は手動と同じ 500 件で、続きは次のきっかけに回す。
//!
//! 失敗済み（`thumb_error` あり）は対象にしない（[`crate::thumbs`] の
//! `AUTO_PENDING_FILTER`）。自動実行で壊れたファイルを毎回再試行しないため。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::{run_thumbs, AppState};
use crate::config;
use crate::thumbs::GenerateOptions;

/// 走査完了・監視の新規検知から生成を始めるまでの遅延。
pub const START_DELAY: Duration = Duration::from_secs(3);
/// 監視の新規検知から生成を始めるまでの遅延（書き込みが落ち着くのを待つ）。
pub const WATCH_DELAY: Duration = Duration::from_secs(5);
/// 起動後、初回の走査が終わったころに始めるための遅延。
pub const STARTUP_DELAY: Duration = Duration::from_secs(10);
/// バックグラウンドの最大並列数（`min(2, settings.parallelism)`）。
pub const MAX_PARALLELISM: usize = 2;
/// 1 回で処理する上限（手動の `generate_thumbs` と同じ）。
pub const LIMIT: usize = 500;

/// 自動生成を始めてよいかの条件。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Gate {
    /// 設定 `thumb_background`（既定 ON）。
    pub enabled: bool,
    /// 走査中は始めない（I/O の取り合いを避ける）。
    pub scanning: bool,
    /// 手動生成が実行中なら始めない（二重実行しない）。
    pub generating: bool,
}

/// いま自動生成を始めてよいか。
pub fn should_start(gate: Gate) -> bool {
    gate.enabled && !gate.scanning && !gate.generating
}

/// バックグラウンドの並列数。`min(2, settings.parallelism)`（最低 1）。
pub fn background_parallelism(configured: usize) -> usize {
    configured.clamp(1, MAX_PARALLELISM)
}

/// 走査完了から予約する。
pub fn kick_after_scan(app: &AppHandle) {
    kick(app, START_DELAY);
}

/// 監視の新規検知から予約する。
pub fn kick_after_watch(app: &AppHandle) {
    kick(app, WATCH_DELAY);
}

/// 起動から予約する（走査中なら [`should_start`] が弾き、走査完了側が拾う）。
pub fn kick_on_startup(app: &AppHandle) {
    kick(app, STARTUP_DELAY);
}

/// 遅延後に 1 回だけ実行する。
///
/// 遅延中に別のきっかけが来ても 1 本にまとめる（`background_scheduled`）。
fn kick(app: &AppHandle, delay: Duration) {
    let state = app.state::<AppState>();
    if state.background_scheduled.swap(true, Ordering::SeqCst) {
        return;
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        run_once(&handle);
        let state = handle.state::<AppState>();
        state.background_scheduled.store(false, Ordering::SeqCst);
    });
}

/// 条件を満たしていれば 1 回分（最大 [`LIMIT`] 件）を生成する。
fn run_once(app: &AppHandle) {
    let state = app.state::<AppState>();
    let app_config = config::load(&state.config_path);
    let gate = Gate {
        enabled: app_config.thumb_background,
        scanning: state.scanning.load(Ordering::SeqCst),
        generating: state.generating.load(Ordering::SeqCst),
    };
    if !should_start(gate) {
        return;
    }

    // 手動生成と同じフラグを使い、二重実行を防ぐ。
    if state.generating.swap(true, Ordering::SeqCst) {
        return;
    }
    state.background_running.store(true, Ordering::SeqCst);

    let cancel = Arc::new(AtomicBool::new(false));
    match state.thumb_cancel.lock() {
        Ok(mut slot) => *slot = Some(Arc::clone(&cancel)),
        Err(_) => {
            // ロックできなくても生成自体は続ける（キャンセルできないだけ）。
            eprintln!("サムネイル状態のロックに失敗しました");
        }
    }

    let db_path = state.db_path.clone();
    let config_path = state.config_path.clone();
    let in_flight = Arc::clone(&state.thumb_in_flight);
    let options = GenerateOptions {
        limit: LIMIT,
        force: false,
        file_id: None,
        // #45: `thumb_error` のあるファイルは自動では再試行しない。
        automatic: true,
    };

    // 表示は OFF のままでよい。ここで渡す `true` は「生成してよい」の意味だけ。
    let result = run_thumbs(
        app,
        &db_path,
        &config_path,
        &options,
        true,
        &cancel,
        &in_flight,
    );

    let state = app.state::<AppState>();
    state.background_running.store(false, Ordering::SeqCst);
    state.generating.store(false, Ordering::SeqCst);
    if let Ok(mut slot) = state.thumb_cancel.lock() {
        *slot = None;
    }

    match result {
        Ok(summary) if summary.total > 0 => {
            eprintln!(
                "バックグラウンドでサムネイルを生成しました（{} 枚 / 失敗 {} 枚{}）",
                summary.generated,
                summary.failed,
                if summary.cancelled { " / 中断" } else { "" }
            );
        }
        Ok(_) => {}
        Err(error) => eprintln!("バックグラウンドのサムネイル生成に失敗しました: {error}"),
    }
}

/// 実行中の生成にキャンセルを出す（設定 OFF / アプリ終了）。
pub fn cancel_running(state: &AppState) {
    if let Ok(slot) = state.thumb_cancel.lock() {
        if let Some(flag) = slot.as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

/// バックグラウンド生成が走っているときだけキャンセルする（手動生成は止めない）。
pub fn cancel_if_background(state: &AppState) {
    if state.background_running.load(Ordering::SeqCst) {
        cancel_running(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gate(enabled: bool, scanning: bool, generating: bool) -> Gate {
        Gate {
            enabled,
            scanning,
            generating,
        }
    }

    #[test]
    fn background_waits_until_scan_finishes() {
        // 走査中は始めない（I/O の取り合いを避ける）
        assert!(!should_start(gate(true, true, false)));

        // 走査が終われば始まる
        assert!(should_start(gate(true, false, false)));
    }

    #[test]
    fn background_is_off_when_setting_is_off() {
        // 設定 `thumb_background` が OFF なら、走査が終わっていても始めない
        assert!(!should_start(gate(false, false, false)));
        assert!(!should_start(gate(false, true, false)));
    }

    #[test]
    fn background_never_double_runs() {
        // 手動生成（表示 ON の `generate_thumbs`）が走っている間は始めない
        assert!(!should_start(gate(true, false, true)));
    }

    #[test]
    fn parallelism_is_min_of_two_and_setting() {
        assert_eq!(background_parallelism(8), 2);
        assert_eq!(background_parallelism(2), 2);
        assert_eq!(background_parallelism(1), 1);
        // 0 以下でも 1 本は走らせる（設定は 1 以上に丸められるが念のため）
        assert_eq!(background_parallelism(0), 1);
        assert_eq!(LIMIT, 500, "1 回の上限は手動と同じ 500 件");
    }
}
