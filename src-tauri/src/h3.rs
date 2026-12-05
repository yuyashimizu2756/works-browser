//! #123: H3（MiniMax H3 ref2v）の生成ジョブ。
//!
//! 工房から ComfyUI へプロンプトを投入し、`GET /history/<id>` / `GET /queue` を
//! ポーリングして進捗を `h3://progress` / `h3://done` で UI へ流す。中止は
//! `/queue` の delete と `/interrupt` を使う。
//!
//! - #179: ステップ進捗（`ステップ x/y`）は `/ws` の `progress` を別スレッドで
//!   購読して補う。`/ws` が使えない環境でもポーリングだけで状態は出す。
//! - #190: `/ws` の `executing` / `execution_cached` / `execution_error` /
//!   `status` とバイナリのプレビューも読み、工程名・再利用・失敗ノード・
//!   残件数を出す。ノード ID は送信したワークフローの `class_type` に直す。
//!
//! - 出力は `config.json` の `comfy_output_dir/<job id>/` に保存し、
//!   `plmedia://`（[`crate::h3::respond_media`]）で Range 配信する。
//! - H3 の ref2v グラフにはネガティブ入力が無いため、プロンプト末尾に
//!   `Avoid: …` として付加する。
//! - GPU が無い環境向けに DEMO（進捗だけ動く）を持つ。DEMO は ComfyUI に触らない。
//! - ComfyUI に接続できないときは黙って待たず、その場で `error` にして UI に理由を出す。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::http::{Request, Response, StatusCode};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::comfy::{self, HttpFailure, POLL_TIMEOUT};
use crate::commands::AppState;
use crate::config::{self, AppConfig};
use crate::index::db;
use crate::promptlab::history::{self, HistoryEntry, HistoryParams, NewHistoryEntry};

/// 進捗（ステージ・経過・中止可否）を UI に流すイベント。
pub const PROGRESS_EVENT: &str = "h3://progress";
/// ジョブが終わった（done / cancelled / error）ことを伝えるイベント。
pub const DONE_EVENT: &str = "h3://done";
/// #190: 生成中のプレビュー（`b_preview`）を小さく出すイベント。
pub const PREVIEW_EVENT: &str = "h3://preview";
/// 結果の動画を配信するカスタム URI スキーム。
pub const MEDIA_SCHEME: &str = "plmedia";

/// DEMO の所要時間（プロトタイプと同じ約 26 秒）。
const DEMO_SECONDS: f64 = 26.0;
/// ポーリング間隔。ComfyUI の負荷にならない程度に 1 秒。
const POLL_INTERVAL: Duration = Duration::from_millis(1_000);
/// REAL ジョブの上限。固まったまま無限に待たない。
const JOB_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// 履歴・キューの日本語エラーに載せる本文の上限。
const MAX_DETAIL_CHARS: usize = 600;

/// 生成結果（テイク）。UI は `rel_path` を `plmedia://` に渡す。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct H3Result {
    pub id: String,
    pub job_id: String,
    pub file_name: String,
    /// 出力フォルダからの相対パス（`job_x/file.mp4`、区切りは `/`）。
    pub rel_path: String,
    /// 表示用の絶対パス。
    pub path: String,
    pub bytes: u64,
    pub label: String,
    /// 作成日時（ミリ秒）。
    pub at: u64,
    /// #155: 保存したバッチフォルダの名前（旧形式は `None`）。
    pub batch: Option<String>,
    /// #155: 対応する `prompts/<id>.txt` の絶対パス（旧形式は `None`）。
    pub prompt_path: Option<String>,
    /// #165: 生成時の seed（`index.json` から読む。分からない形式は `None`）。
    pub seed: Option<u64>,
}

/// UI に返すジョブの状態。
#[derive(Debug, Clone, Serialize)]
pub struct H3Job {
    pub id: String,
    pub prompt_id: Option<String>,
    /// `queued` | `running` | `done` | `cancelled` | `error`。
    pub state: String,
    /// #179: 常設ステータス行の段階。
    /// `submitting` | `queued` | `running` | `saving` | `done` | `error` | `cancelled`。
    pub phase: String,
    /// 0–100。
    pub progress: u8,
    pub stage: String,
    /// #179: キュー待ちのときに前へ並んでいる件数（実行中・不明は `None`）。
    pub queue_ahead: Option<u32>,
    /// #179: 生成中のステップ（`/ws` の progress。分からなければ `None`）。
    pub step: Option<u32>,
    /// #179: 総ステップ数（`/ws` から。分からなければ `None`）。
    pub step_total: Option<u32>,
    /// #190: 実行中のノード ID（`/ws` の executing。分からなければ `None`）。
    pub node: Option<String>,
    /// #190: 実行中のノード名（送信したワークフローの `class_type`）。
    pub node_name: Option<String>,
    /// #190: 工程の位置（1 始まり。再利用ノードも済みに数える）。
    pub node_index: Option<u32>,
    /// #190: ワークフローのノード数（工程の分母）。
    pub node_total: Option<u32>,
    /// #190: 再利用（`execution_cached`）されたノード数。
    pub cached_count: u32,
    /// #190: `/ws` の status が持つキュー残件数。
    pub queue_remaining: Option<u32>,
    /// #190: `/queue` の合計件数（実行中 + 待機）。
    pub queue_total: Option<u32>,
    pub elapsed_secs: u64,
    pub eta_secs: Option<u64>,
    pub error: Option<String>,
    pub demo: bool,
    /// #203: 生成に使った本文のモード（`chips` | `manual`）。
    pub prompt_mode: String,
    pub positive: String,
    pub negative: String,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub steps: u32,
    pub seed: u64,
    pub results: Vec<H3Result>,
    pub created_at: u64,
    pub finished_at: Option<u64>,
}

/// #190: 生成中のプレビュー（`h3://preview` のペイロード）。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct H3Preview {
    /// どのジョブのフレームか（古いフレームを混ぜない）。
    pub job_id: String,
    /// `data:image/jpeg;base64,…`（ComfyUI の `b_preview` そのまま）。
    pub data_url: String,
}

/// `h3_start` の入力。値の範囲は Rust 側で丸める。
#[derive(Debug, Clone, Deserialize)]
pub struct H3JobRequest {
    #[serde(default)]
    pub positive: String,
    #[serde(default)]
    pub negative: String,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub frames: Option<u32>,
    #[serde(default)]
    pub steps: Option<u32>,
    #[serde(default)]
    pub seed: Option<u64>,
    /// `Some(true)` で DEMO。省略時は設定の `comfy_demo`。
    #[serde(default)]
    pub demo: Option<bool>,
    /// #203: `chips` | `manual`。省略時は `chips`。
    #[serde(default)]
    pub prompt_mode: Option<String>,
}

/// 検証済みの生成パラメータ。
#[derive(Debug, Clone)]
pub struct H3Params {
    pub positive: String,
    pub negative: String,
    /// #203: `chips` | `manual`。
    pub prompt_mode: String,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub steps: u32,
    pub seed: u64,
    pub demo: bool,
}

/// 実行中・直近のジョブを 1 本だけ持つ状態。
#[derive(Default)]
pub struct H3State {
    inner: Mutex<H3Inner>,
}

#[derive(Default)]
struct H3Inner {
    job: Option<H3Job>,
    cancel: Option<Arc<AtomicBool>>,
}

impl H3State {
    pub fn new() -> Self {
        Self::default()
    }
}

// ---------------------------------------------------------------------------
// パラメータとテンプレート
// ---------------------------------------------------------------------------

impl H3Params {
    /// 入力を検証し、DEMO 以外では設定とテンプレートもここで確認する。
    pub fn from_request(config: &AppConfig, request: &H3JobRequest) -> Result<Self, String> {
        let positive = request.positive.trim();
        if positive.is_empty() {
            return Err(
                "プロンプトが空です（採用プロンプトを 1 文以上入れてください）".to_string(),
            );
        }
        Ok(Self {
            positive: positive.to_string(),
            negative: request.negative.trim().to_string(),
            prompt_mode: history::normalize_prompt_mode(
                request.prompt_mode.as_deref().unwrap_or(""),
            ),
            width: clamp_dimension(request.width.unwrap_or(576), "幅")?,
            height: clamp_dimension(request.height.unwrap_or(864), "高さ")?,
            frames: clamp_range(request.frames.unwrap_or(124), 1, 1_000, "フレーム数")?,
            steps: clamp_range(request.steps.unwrap_or(4), 1, 100, "steps")?,
            seed: request
                .seed
                .filter(|value| *value > 0)
                .map(|value| value & 0x7fff_ffff_ffff_ffff)
                .unwrap_or_else(random_seed),
            demo: request.demo.unwrap_or(config.comfy_demo),
        })
    }
}

fn clamp_dimension(value: u32, label: &str) -> Result<u32, String> {
    clamp_range(value, 64, 4_096, label)
}

fn clamp_range(value: u32, min: u32, max: u32, label: &str) -> Result<u32, String> {
    if value < min || value > max {
        return Err(format!("{label}は {min}–{max} の範囲で指定してください"));
    }
    Ok(value)
}

/// ネガティブを H3 用にプロンプト末尾へ付加する。空なら付けない。
pub fn prompt_with_negative(positive: &str, negative: &str) -> String {
    let positive = positive.trim();
    let negative = negative.trim();
    if negative.is_empty() {
        positive.to_string()
    } else {
        format!("{positive}\nAvoid: {negative}")
    }
}

fn node_ids(object: &serde_json::Map<String, Value>, class_type: &str) -> Vec<String> {
    let mut ids: Vec<String> = object
        .iter()
        .filter(|(_, node)| node.get("class_type").and_then(Value::as_str) == Some(class_type))
        .map(|(id, _)| id.clone())
        .collect();
    ids.sort();
    ids
}

fn node_ids_with_input(object: &serde_json::Map<String, Value>, key: &str) -> Vec<String> {
    let mut ids: Vec<String> = object
        .iter()
        .filter(|(_, node)| {
            node.get("inputs")
                .and_then(Value::as_object)
                .is_some_and(|inputs| inputs.contains_key(key))
        })
        .map(|(id, _)| id.clone())
        .collect();
    ids.sort();
    ids
}

fn inputs_object(node: &mut Value) -> Option<&mut serde_json::Map<String, Value>> {
    node.get_mut("inputs").and_then(Value::as_object_mut)
}

/// API 形式の workflow にプロンプト・サイズ・steps・seed・保存先を差し込む。
///
/// ノード ID はテンプレート依存なので、`class_type` と入力名で探す。
pub fn apply_template(template: &mut Value, params: &H3Params, job_id: &str) -> Result<(), String> {
    let object = template.as_object_mut().ok_or_else(|| {
        "H3 の workflow テンプレートが API 形式の JSON ではありません".to_string()
    })?;

    let h3_nodes = node_ids(object, "MiniMaxH3ReferenceToVideo");
    let h3_id = match h3_nodes.as_slice() {
        [id] => id.clone(),
        [] => {
            return Err(
                "H3 の workflow テンプレートに MiniMaxH3ReferenceToVideo ノードがありません"
                    .to_string(),
            )
        }
        _ => {
            return Err(
                "H3 の workflow テンプレートに MiniMaxH3ReferenceToVideo ノードが複数あります"
                    .to_string(),
            )
        }
    };

    let save_id = node_ids(object, "SaveVideo")
        .into_iter()
        .next()
        .or_else(|| {
            node_ids_with_input(object, "filename_prefix")
                .into_iter()
                .next()
        })
        .ok_or_else(|| {
            "H3 の workflow テンプレートに保存ノード（SaveVideo）がありません".to_string()
        })?;

    let steps_id = node_ids(object, "HyperFlowSigmas")
        .into_iter()
        .next()
        .or_else(|| node_ids_with_input(object, "steps").into_iter().next());
    let seed_id = node_ids(object, "RandomNoise")
        .into_iter()
        .next()
        .or_else(|| node_ids_with_input(object, "noise_seed").into_iter().next());

    {
        let node = object
            .get_mut(&h3_id)
            .ok_or_else(|| "H3 ノードを読み取れません".to_string())?;
        let inputs =
            inputs_object(node).ok_or_else(|| "H3 ノードに入力がありません".to_string())?;
        inputs.insert(
            "prompt".to_string(),
            json!(prompt_with_negative(&params.positive, &params.negative)),
        );
        inputs.insert("width".to_string(), json!(params.width));
        inputs.insert("height".to_string(), json!(params.height));
        inputs.insert("length".to_string(), json!(params.frames));
    }

    if let Some(id) = steps_id {
        if let Some(inputs) = object.get_mut(&id).and_then(inputs_object) {
            inputs.insert("steps".to_string(), json!(params.steps));
        }
    }
    if let Some(id) = seed_id {
        if let Some(inputs) = object.get_mut(&id).and_then(inputs_object) {
            inputs.insert("noise_seed".to_string(), json!(params.seed));
        }
    }
    {
        let node = object
            .get_mut(&save_id)
            .ok_or_else(|| "保存ノードを読み取れません".to_string())?;
        let inputs =
            inputs_object(node).ok_or_else(|| "保存ノードに入力がありません".to_string())?;
        inputs.insert(
            "filename_prefix".to_string(),
            json!(format!("prompt-lab/{job_id}")),
        );
    }

    // 参照画像は `apply_refs` で差し込む（設定が空ならテンプレートの値を使う）。
    Ok(())
}

/// 参照画像を差し込む版。`apply_template` の後に呼ぶ。
pub fn apply_refs(template: &mut Value, ref_image: &str, ref_image2: &str) -> Result<(), String> {
    if ref_image.trim().is_empty() {
        return Ok(());
    }
    let object = template.as_object_mut().ok_or_else(|| {
        "H3 の workflow テンプレートが API 形式の JSON ではありません".to_string()
    })?;
    let load_ids = node_ids(object, "LoadImage");
    if load_ids.is_empty() {
        return Err(
            "H3 の workflow テンプレートに参照画像の LoadImage ノードがありません".to_string(),
        );
    }
    if let Some(inputs) = object.get_mut(&load_ids[0]).and_then(inputs_object) {
        inputs.insert("image".to_string(), json!(ref_image.trim()));
    }
    if !ref_image2.trim().is_empty() {
        if let Some(id) = load_ids.get(1) {
            if let Some(inputs) = object.get_mut(id).and_then(inputs_object) {
                inputs.insert("image".to_string(), json!(ref_image2.trim()));
            }
        }
    }
    Ok(())
}

/// #168: テンプレートの参照スロット 1 件（`LoadImage` ノード 1 つ）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefSlotInfo {
    /// テンプレート上のノード id。
    pub node_id: String,
    /// テンプレートが持っている画像名（未設定は `None`）。
    pub image: Option<String>,
    /// アプリから差し替えられるか（先頭 2 枚だけ）。
    pub editable: bool,
}

/// #168: 選択中テンプレートの参照スロット。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TemplateRefInfo {
    /// テンプレートのパス（未設定なら空文字）。
    pub template: String,
    /// 拡張子なしの名前（表示用）。
    pub template_name: String,
    /// `LoadImage` の順（ノード id 昇順）。
    pub slots: Vec<RefSlotInfo>,
    /// 読めない・`LoadImage` が無いなどの注意。
    pub warning: Option<String>,
}

/// #168: テンプレートの `LoadImage` を数え、参照スロットとして返す。
///
/// アプリが差し替えられるのは先頭 2 枚（`comfy_ref_image` /
/// `comfy_ref_image2`）。3 枚目以降はテンプレート側の値のまま使われるので
/// `editable = false` にする。
pub fn template_ref_info(path: &str) -> TemplateRefInfo {
    let trimmed = path.trim();
    let template_name = Path::new(trimmed)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_string();
    let mut info = TemplateRefInfo {
        template: trimmed.to_string(),
        template_name,
        slots: Vec::new(),
        warning: None,
    };
    if trimmed.is_empty() {
        info.warning =
            Some("H3 テンプレートが未設定です（設定 → ComfyUI の H3 テンプレート）".to_string());
        return info;
    }
    let text = match fs::read_to_string(trimmed) {
        Ok(text) => text,
        Err(error) => {
            info.warning = Some(format!("テンプレートを読めません: {error}"));
            return info;
        }
    };
    let value: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(error) => {
            info.warning = Some(format!("テンプレートが JSON ではありません: {error}"));
            return info;
        }
    };
    let Some(object) = value.as_object() else {
        info.warning = Some("テンプレートが API 形式の JSON ではありません".to_string());
        return info;
    };
    let ids = node_ids(object, "LoadImage");
    info.slots = ids
        .iter()
        .enumerate()
        .map(|(index, id)| {
            let image = object
                .get(id)
                .and_then(|node| node.get("inputs"))
                .and_then(|inputs| inputs.get("image"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            RefSlotInfo {
                node_id: id.clone(),
                image,
                editable: index < 2,
            }
        })
        .collect();
    if info.slots.is_empty() {
        info.warning = Some("テンプレートに参照画像（LoadImage）のノードがありません".to_string());
    }
    info
}

/// 設定とテンプレートを読み、REAL 生成の準備をする。
fn prepare_template(config: &AppConfig, params: &H3Params, job_id: &str) -> Result<Value, String> {
    let path = config.comfy_template_path.trim();
    if path.is_empty() {
        return Err(
            "H3 の workflow テンプレートが未設定です（設定 → ComfyUI の「H3 テンプレート」に API 形式の JSON を指定してください）"
                .to_string(),
        );
    }
    let text = fs::read_to_string(path)
        .map_err(|error| format!("H3 の workflow テンプレートを読めません（{path}）: {error}"))?;
    let mut template: Value = serde_json::from_str(&text)
        .map_err(|error| format!("H3 の workflow テンプレートが JSON ではありません: {error}"))?;
    apply_template(&mut template, params, job_id)?;
    apply_refs(
        &mut template,
        &config.comfy_ref_image,
        &config.comfy_ref_image2,
    )?;
    Ok(template)
}

// ---------------------------------------------------------------------------
// DEMO / ポーリングの純粋な部分（テスト対象）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DemoStep {
    pub percent: u8,
    pub stage: &'static str,
    pub eta_secs: u64,
}

/// DEMO の経過秒数から進捗・ステージを決める（プロトタイプと同じ段階）。
pub(crate) fn demo_step(elapsed_secs: f64) -> DemoStep {
    let elapsed = elapsed_secs.max(0.0);
    let raw = (elapsed / DEMO_SECONDS).min(1.0);
    let percent = if raw < 0.98 {
        (raw * 100.0).round() as u8
    } else {
        100
    };
    let stage = if percent >= 100 {
        "完了（DEMO）"
    } else if percent < 8 {
        "プロンプトを符号化"
    } else if percent < 14 {
        "参照画像を読み込み"
    } else if percent < 82 {
        "サンプリング"
    } else if percent < 94 {
        "VAE デコード / 音声"
    } else {
        "仕上げ"
    };
    DemoStep {
        percent,
        stage,
        eta_secs: (DEMO_SECONDS - elapsed).max(0.0).round() as u64,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct OutputFile {
    pub filename: String,
    pub subfolder: String,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum HistoryOutcome {
    Pending,
    Done(Vec<OutputFile>),
    Failed(String),
}

fn push_output(files: &mut Vec<OutputFile>, value: &Value) {
    let Some(filename) = value
        .get("filename")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
    else {
        return;
    };
    let file = OutputFile {
        filename: filename.to_string(),
        subfolder: value
            .get("subfolder")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        kind: value
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("output")
            .to_string(),
    };
    if !files.contains(&file) {
        files.push(file);
    }
}

/// `GET /history/<id>` の JSON を解釈する。
pub(crate) fn parse_history(prompt_id: &str, value: &Value) -> HistoryOutcome {
    let Some(entry) = value.get(prompt_id) else {
        return HistoryOutcome::Pending;
    };
    let status = entry.get("status");
    if status
        .and_then(|status| status.get("status_str"))
        .and_then(Value::as_str)
        .is_some_and(|value| value.eq_ignore_ascii_case("error"))
    {
        return HistoryOutcome::Failed(history_error(status.unwrap_or(&Value::Null)));
    }

    let mut files = Vec::new();
    if let Some(outputs) = entry.get("outputs").and_then(Value::as_object) {
        for output in outputs.values() {
            for key in ["images", "gifs", "videos", "video"] {
                if let Some(list) = output.get(key).and_then(Value::as_array) {
                    for file in list {
                        push_output(&mut files, file);
                    }
                }
            }
        }
    }
    if !files.is_empty() {
        return HistoryOutcome::Done(files);
    }

    let completed = status
        .and_then(|status| status.get("completed"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if completed {
        HistoryOutcome::Failed(
            "生成は完了しましたが、出力ファイルが見つかりません（SaveVideo の設定を確認してください）"
                .to_string(),
        )
    } else {
        HistoryOutcome::Pending
    }
}

fn history_error(status: &Value) -> String {
    if let Some(messages) = status.get("messages").and_then(Value::as_array) {
        for message in messages {
            let Some(parts) = message.as_array() else {
                continue;
            };
            if parts.first().and_then(Value::as_str) != Some("execution_error") {
                continue;
            }
            if let Some(data) = parts.get(1) {
                for key in ["exception_message", "message"] {
                    if let Some(text) = data.get(key).and_then(Value::as_str) {
                        let text = text.trim();
                        if !text.is_empty() {
                            return format!("ComfyUI で生成に失敗しました: {}", summarize(text));
                        }
                    }
                }
            }
        }
    }
    "ComfyUI で生成に失敗しました（履歴の status が error）".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QueueStatus {
    Running,
    Pending,
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct QueuePlace {
    pub status: QueueStatus,
    /// 待機中なら前に並んでいる件数。
    pub ahead: usize,
    /// #190: キュー全体の件数（実行中 + 待機）。
    pub total: usize,
}

/// #190: `/queue` の `queue_running` + `queue_pending` の件数。
fn queue_total(value: &Value) -> usize {
    let count = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0)
    };
    count("queue_running") + count("queue_pending")
}

fn queue_contains(list: Option<&Value>, prompt_id: &str) -> Option<usize> {
    list.and_then(Value::as_array)?
        .iter()
        .position(|item| item.get(1).and_then(Value::as_str) == Some(prompt_id))
}

/// `GET /queue` の JSON から、このプロンプトの位置を求める。
pub(crate) fn parse_queue(prompt_id: &str, value: &Value) -> QueuePlace {
    let total = queue_total(value);
    if queue_contains(value.get("queue_running"), prompt_id).is_some() {
        return QueuePlace {
            status: QueueStatus::Running,
            ahead: 0,
            total,
        };
    }
    if let Some(ahead) = queue_contains(value.get("queue_pending"), prompt_id) {
        return QueuePlace {
            status: QueueStatus::Pending,
            ahead,
            total,
        };
    }
    QueuePlace {
        status: QueueStatus::Missing,
        ahead: 0,
        total,
    }
}

fn parse_json(endpoint: &str, body: &str) -> Result<Value, String> {
    serde_json::from_str(body).map_err(|_| {
        format!(
            "ComfyUI の応答を読み取れませんでした（JSON ではありません: {endpoint}）: {}",
            summarize(body)
        )
    })
}

fn summarize(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "（応答なし）".to_string();
    }
    let mut out: String = trimmed.chars().take(MAX_DETAIL_CHARS).collect();
    if trimmed.chars().count() > MAX_DETAIL_CHARS {
        out.push('…');
    }
    out
}

fn http_failure_message(error: &HttpFailure) -> String {
    error.message().to_string()
}

// ---------------------------------------------------------------------------
// ComfyUI との通信
// ---------------------------------------------------------------------------

fn history_url(base: &str, prompt_id: &str) -> String {
    format!("{base}/history/{}", comfy::encode_query(prompt_id))
}

fn queue_url(base: &str) -> String {
    format!("{base}/queue")
}

fn interrupt_url(base: &str) -> String {
    format!("{base}/interrupt")
}

fn view_url(base: &str, file: &OutputFile) -> String {
    format!(
        "{base}/view?filename={}&subfolder={}&type={}",
        comfy::encode_query(&file.filename),
        comfy::encode_query(&file.subfolder),
        comfy::encode_query(&file.kind)
    )
}

fn checked_json(endpoint: &str, response: comfy::HttpResponse) -> Result<Value, String> {
    if comfy::is_http_error(response.status) {
        return Err(comfy::status_message(response.status, &response.body));
    }
    parse_json(endpoint, &response.body)
}

#[derive(Debug)]
enum Poll {
    /// #190: `total` はキュー全体の件数（実行中 + 待機）。
    Running {
        total: usize,
    },
    Pending {
        ahead: usize,
        total: usize,
    },
    /// 履歴にもキューにも無い（ComfyUI の再起動など）。すぐにはエラーにせず、
    /// 30 秒続いたら止める（履歴の書き込み待ちのことがある）。
    Missing,
    Done(Vec<OutputFile>),
}

fn poll_once(config: &AppConfig, prompt_id: &str) -> Result<Poll, String> {
    let base = comfy::normalize_base(&config.comfy_url)?;

    let history_endpoint = history_url(&base, prompt_id);
    let response = comfy::http_get_with_timeout(&history_endpoint, POLL_TIMEOUT)
        .map_err(|error| http_failure_message(&error))?;
    let value = checked_json(&history_endpoint, response)?;
    match parse_history(prompt_id, &value) {
        HistoryOutcome::Done(files) => return Ok(Poll::Done(files)),
        HistoryOutcome::Failed(message) => return Err(message),
        HistoryOutcome::Pending => {}
    }

    let queue_endpoint = queue_url(&base);
    let response = comfy::http_get_with_timeout(&queue_endpoint, POLL_TIMEOUT)
        .map_err(|error| http_failure_message(&error))?;
    let value = checked_json(&queue_endpoint, response)?;
    let place = parse_queue(prompt_id, &value);
    Ok(match place.status {
        QueueStatus::Running => Poll::Running { total: place.total },
        QueueStatus::Pending => Poll::Pending {
            ahead: place.ahead,
            total: place.total,
        },
        QueueStatus::Missing => Poll::Missing,
    })
}

fn cancel_remote(config: &AppConfig, prompt_id: &str) {
    let Ok(base) = comfy::normalize_base(&config.comfy_url) else {
        return;
    };
    // 実行中かどうかを先に確認する。終わった直後に interrupt を送ると、
    // 次に走り始めた別のジョブまで止めてしまうため。
    let running = comfy::http_get_with_timeout(&queue_url(&base), POLL_TIMEOUT)
        .ok()
        .and_then(|response| serde_json::from_str::<Value>(&response.body).ok())
        .is_some_and(|value| parse_queue(prompt_id, &value).status == QueueStatus::Running);

    // 待機中ならキューから削除。実行中なら interrupt も送る。
    let body = json!({ "delete": [prompt_id] }).to_string();
    let _ = comfy::http_post_json(&queue_url(&base), &body);
    if running {
        let _ = comfy::http_post_json(&interrupt_url(&base), "{}");
    }
}

// ---------------------------------------------------------------------------
// 出力ファイル
// ---------------------------------------------------------------------------

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn output_root(config: &AppConfig) -> Result<PathBuf, String> {
    let dir = config.comfy_output_dir.trim();
    if dir.is_empty() {
        return Err(
            "生成結果の保存先が未設定です（設定 → ComfyUI の「生成結果のフォルダ」を指定してください）"
                .to_string(),
        );
    }
    let path = PathBuf::from(dir);
    fs::create_dir_all(&path).map_err(|error| {
        format!(
            "生成結果の保存先を作成できません（{}）: {error}",
            path.display()
        )
    })?;
    Ok(path)
}

fn safe_file_name(name: &str) -> Option<String> {
    // `Path::file_name` は Windows で `a:b.mp4` の `a:` をドライブ扱いして落とすため、
    // ComfyUI が返すファイル名は区切りだけで切ってから禁止文字を置き換える。
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name).trim();
    if base.is_empty() || base == "." || base == ".." {
        return None;
    }
    let mut out = String::new();
    for ch in base.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let out = out.trim().trim_end_matches('.').trim().to_string();
    if out.is_empty() {
        None
    } else {
        Some(out.chars().take(160).collect())
    }
}

/// #155: プロンプトから作る slug の最大長。
const MAX_SLUG_LEN: usize = 48;
/// #155: 固定バッチ名の最大長（Windows のパス長を圧迫しない範囲）。
const MAX_BATCH_NAME_LEN: usize = 64;

/// #155: バッチ名の連番部分（0 → `a`、25 → `z`、26 → `aa`）。
pub(crate) fn batch_letters(index: usize) -> String {
    let mut value = index + 1;
    let mut out = Vec::new();
    while value > 0 {
        value -= 1;
        out.push(b'a' + (value % 26) as u8);
        value /= 26;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// 1970-01-01 からの日数（UTC）を西暦の年月日へ直す（Howard Hinnant の式）。
fn civil_from_days(days: i64) -> (i32, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (
        if month <= 2 { year + 1 } else { year } as i32,
        month as u32,
        day as u32,
    )
}

/// UNIX 秒を `YYYYMMDD` にする（テスト対象の純関数。UTC）。
pub(crate) fn date_stamp_from_unix(seconds: i64) -> String {
    let (year, month, day) = civil_from_days(seconds.div_euclid(86_400));
    format!("{year:04}{month:02}{day:02}")
}

/// #155: バッチ名に使う今日の日付。Windows ではローカル時刻で作る
/// （深夜の生成が前日扱いにならないように）。
#[cfg(windows)]
fn local_date_stamp() -> String {
    use windows_sys::Win32::Foundation::SYSTEMTIME;
    use windows_sys::Win32::System::SystemInformation::GetLocalTime;

    let mut time = SYSTEMTIME {
        wYear: 0,
        wMonth: 0,
        wDayOfWeek: 0,
        wDay: 0,
        wHour: 0,
        wMinute: 0,
        wSecond: 0,
        wMilliseconds: 0,
    };
    // SAFETY: `GetLocalTime` は有効な SYSTEMTIME へのポインタだけを書く。
    unsafe { GetLocalTime(&mut time) };
    if time.wYear == 0 {
        return utc_date_stamp();
    }
    format!("{:04}{:02}{:02}", time.wYear, time.wMonth, time.wDay)
}

#[cfg(not(windows))]
fn local_date_stamp() -> String {
    utc_date_stamp()
}

fn utc_date_stamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    date_stamp_from_unix(seconds)
}

/// #155: 設定の固定バッチ名をフォルダ名として安全な形へ寄せる。
/// 空・`.`・`..` は `None`（自動名に落とす）。
pub(crate) fn sanitize_batch_name(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut out = String::new();
    for ch in trimmed.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let out = out.trim().trim_end_matches(['.', ' ']).trim();
    if out.is_empty() || out == "." || out == ".." {
        return None;
    }
    Some(out.chars().take(MAX_BATCH_NAME_LEN).collect())
}

/// #155: 同じ日に複数バッチを作るときの自動名（`YYYYMMDD_a` → `_b` …）。
fn auto_batch_name(root: &Path, date: &str) -> String {
    for index in 0..10_000 {
        let name = format!("{date}_{}", batch_letters(index));
        if !root.join(&name).exists() {
            return name;
        }
    }
    format!("{date}_overflow")
}

fn batch_name_for(config: &AppConfig, root: &Path) -> String {
    sanitize_batch_name(&config.comfy_batch_name)
        .unwrap_or_else(|| auto_batch_name(root, &local_date_stamp()))
}

/// #155: プロンプト先頭から作る英数字 slug。日本語だけなら `None`（`take_<n>` に落とす）。
pub(crate) fn slug_from_prompt(prompt: &str) -> Option<String> {
    let mut out = String::new();
    let mut separator = false;
    for ch in prompt.chars() {
        if ch.is_ascii_alphanumeric() {
            if separator && !out.is_empty() {
                out.push('_');
            }
            separator = false;
            out.push(ch.to_ascii_lowercase());
            if out.len() >= MAX_SLUG_LEN {
                break;
            }
        } else {
            separator = true;
        }
    }
    let out = out.trim_matches('_').to_string();
    (!out.is_empty()).then_some(out)
}

fn clip_dir_has_prefix(dir: &Path, id: &str) -> bool {
    let prefix = format!("{}_", id.to_lowercase());
    fs::read_dir(dir).is_ok_and(|read| {
        read.flatten().any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .to_lowercase()
                .starts_with(&prefix)
        })
    })
}

fn id_in_use(batch_dir: &Path, id: &str) -> bool {
    batch_dir.join("prompts").join(format!("{id}.txt")).exists()
        || clip_dir_has_prefix(&batch_dir.join("clips"), id)
}

/// バッチ内で重ならない id を返す（重複は `_2`, `_3` …）。
fn unique_id(batch_dir: &Path, base: &str) -> String {
    let mut candidate = base.to_string();
    let mut counter = 2;
    while id_in_use(batch_dir, &candidate) {
        candidate = format!("{base}_{counter}");
        counter += 1;
    }
    candidate
}

/// 日本語だけのプロンプト用の `take_<n>`。既存と重ならない最小の n を選ぶ。
fn fallback_take_id(batch_dir: &Path) -> String {
    for number in 1.. {
        let id = format!("take_{number}");
        if !id_in_use(batch_dir, &id) {
            return id;
        }
    }
    "take".to_string()
}

/// `index.json` を読む。壊れていたら上書きせず、退避してから空で作り直す。
fn read_index(batch_dir: &Path) -> Vec<Value> {
    let path = batch_dir.join("index.json");
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    match serde_json::from_slice::<Vec<Value>>(&bytes) {
        Ok(entries) => entries,
        Err(_) => {
            let backup = batch_dir.join(format!("index.json.broken-{}", now_millis()));
            let _ = fs::rename(&path, backup);
            Vec::new()
        }
    }
}

fn write_index(batch_dir: &Path, entries: &[Value]) -> Result<(), String> {
    let path = batch_dir.join("index.json");
    let temp = batch_dir.join("index.json.part");
    let text = serde_json::to_string_pretty(entries)
        .map_err(|error| format!("index.json を作れません: {error}"))?;
    fs::write(&temp, text)
        .map_err(|error| format!("index.json を保存できません（{}）: {error}", temp.display()))?;
    if path.exists() {
        fs::remove_file(&path)
            .map_err(|error| format!("古い index.json を置き換えられません: {error}"))?;
    }
    fs::rename(&temp, &path)
        .map_err(|error| format!("index.json を保存できません（{}）: {error}", path.display()))
}

/// #155: 生成結果の保存形式。設定 `output_layout` で切り替える。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OutputLayout {
    /// `<出力フォルダ>/<batch>/{prompts,clips,index.json}`。
    Batch,
    /// 従来形式の `<出力フォルダ>/<job id>/<file>`。
    Flat,
}

fn output_layout(config: &AppConfig) -> OutputLayout {
    if config
        .output_layout
        .trim()
        .eq_ignore_ascii_case(config::OUTPUT_LAYOUT_FLAT)
    {
        OutputLayout::Flat
    } else {
        OutputLayout::Batch
    }
}

fn download_results(
    config: &AppConfig,
    params: &H3Params,
    job_id: &str,
    files: &[OutputFile],
) -> Result<Vec<H3Result>, String> {
    match output_layout(config) {
        OutputLayout::Batch => download_batch(config, params, job_id, files),
        OutputLayout::Flat => download_flat(config, job_id, files),
    }
}

/// #155: 従来の保存（`<出力フォルダ>/<job id>/<file>`）。既存環境との互換用。
fn download_flat(
    config: &AppConfig,
    job_id: &str,
    files: &[OutputFile],
) -> Result<Vec<H3Result>, String> {
    let root = output_root(config)?;
    let dir = root.join(job_id);
    fs::create_dir_all(&dir)
        .map_err(|error| format!("結果フォルダを作成できません（{}）: {error}", dir.display()))?;
    let base = comfy::normalize_base(&config.comfy_url)?;
    let at = now_millis();
    let mut results = Vec::new();

    for (index, file) in files.iter().enumerate() {
        let Some(name) = safe_file_name(&file.filename) else {
            return Err(format!(
                "ComfyUI の出力ファイル名が不正です: {}",
                file.filename
            ));
        };
        let mut dest = dir.join(&name);
        if dest.exists() {
            let stem = Path::new(&name)
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("take");
            let ext = Path::new(&name)
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or("mp4");
            dest = dir.join(format!("{stem}-{index}.{ext}"));
        }

        let endpoint = view_url(&base, file);
        let response =
            comfy::http_get_bytes(&endpoint).map_err(|error| http_failure_message(&error))?;
        if comfy::is_http_error(response.status) {
            return Err(comfy::status_message(
                response.status,
                &String::from_utf8_lossy(&response.body),
            ));
        }
        if response.body.is_empty() {
            return Err(format!(
                "ComfyUI から空のファイルが返りました: {}",
                file.filename
            ));
        }

        let temp = dir.join(format!("{name}.part"));
        fs::write(&temp, &response.body)
            .map_err(|error| format!("結果を保存できません（{}）: {error}", temp.display()))?;
        if dest.exists() {
            fs::remove_file(&dest)
                .map_err(|error| format!("古い結果を置き換えられません: {error}"))?;
        }
        fs::rename(&temp, &dest)
            .map_err(|error| format!("結果を保存できません（{}）: {error}", dest.display()))?;

        let file_name = dest
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or(&name)
            .to_string();
        results.push(H3Result {
            id: format!("{job_id}-{index}"),
            job_id: job_id.to_string(),
            rel_path: format!("{job_id}/{file_name}"),
            file_name,
            path: dest.display().to_string(),
            bytes: response.body.len() as u64,
            label: format!("take {}", index + 1),
            at,
            // フラット形式にはプロンプトファイルが無い（従来どおり）。
            batch: None,
            prompt_path: None,
            // フラット形式は `index.json` を作らない。
            seed: None,
        });
    }

    if results.is_empty() {
        return Err("ComfyUI の履歴に出力ファイルがありません".to_string());
    }
    Ok(results)
}

/// #155: バッチ形式の保存（`<batch>/prompts` + `clips` + `index.json`）。
fn download_batch(
    config: &AppConfig,
    params: &H3Params,
    job_id: &str,
    files: &[OutputFile],
) -> Result<Vec<H3Result>, String> {
    let root = output_root(config)?;
    // #155: `<出力フォルダ>/<batch>/prompts` と `clips` に分けて保存する。
    // 工房の走査（`promptlab::library`）はこの形だけをクリップとして拾う。
    let batch = batch_name_for(config, &root);
    let batch_dir = root.join(&batch);
    let clips_dir = batch_dir.join("clips");
    let prompts_dir = batch_dir.join("prompts");
    for dir in [&clips_dir, &prompts_dir] {
        fs::create_dir_all(dir).map_err(|error| {
            format!("結果フォルダを作成できません（{}）: {error}", dir.display())
        })?;
    }

    let mut index = read_index(&batch_dir);
    let base = comfy::normalize_base(&config.comfy_url)?;
    let refs: Vec<String> = [&config.comfy_ref_image, &config.comfy_ref_image2]
        .into_iter()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect();
    let at = now_millis();
    let mut results = Vec::new();

    for (file_index, file) in files.iter().enumerate() {
        let Some(name) = safe_file_name(&file.filename) else {
            return Err(format!(
                "ComfyUI の出力ファイル名が不正です: {}",
                file.filename
            ));
        };
        let extension = Path::new(&name)
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "mp4".to_string());
        let id = match slug_from_prompt(&params.positive) {
            Some(slug) => unique_id(&batch_dir, &slug),
            None => fallback_take_id(&batch_dir),
        };
        // ComfyUI の連番に合わせた `<id>_00001_.mp4`。走査は `<id>_` 前方一致で対応づける。
        let file_name = format!("{id}_{:05}_.{extension}", file_index + 1);

        let endpoint = view_url(&base, file);
        let response =
            comfy::http_get_bytes(&endpoint).map_err(|error| http_failure_message(&error))?;
        if comfy::is_http_error(response.status) {
            return Err(comfy::status_message(
                response.status,
                &String::from_utf8_lossy(&response.body),
            ));
        }
        if response.body.is_empty() {
            return Err(format!(
                "ComfyUI から空のファイルが返りました: {}",
                file.filename
            ));
        }

        let dest = clips_dir.join(&file_name);
        let temp = clips_dir.join(format!("{file_name}.part"));
        fs::write(&temp, &response.body)
            .map_err(|error| format!("結果を保存できません（{}）: {error}", temp.display()))?;
        if dest.exists() {
            fs::remove_file(&dest)
                .map_err(|error| format!("古い結果を置き換えられません: {error}"))?;
        }
        fs::rename(&temp, &dest)
            .map_err(|error| format!("結果を保存できません（{}）: {error}", dest.display()))?;

        // アプリ側は `prompts/<id>.txt` を正とする（生成時と同じプロンプト）。
        let prompt_path = prompts_dir.join(format!("{id}.txt"));
        fs::write(&prompt_path, params.positive.trim()).map_err(|error| {
            format!(
                "プロンプトを保存できません（{}）: {error}",
                prompt_path.display()
            )
        })?;

        index.push(json!({
            "id": id,
            "file": format!("clips/{file_name}"),
            "seed": params.seed,
            "steps": params.steps,
            "width": params.width,
            "height": params.height,
            "frames": params.frames,
            "refs": refs,
            // 工房の走査（#116）は先頭の参照画像を `ref` として読む。
            "ref": refs.first(),
            "created_at": at,
        }));

        results.push(H3Result {
            id,
            job_id: job_id.to_string(),
            file_name: file_name.clone(),
            rel_path: format!("{batch}/clips/{file_name}"),
            path: dest.display().to_string(),
            bytes: response.body.len() as u64,
            label: format!("take {}", file_index + 1),
            at,
            batch: Some(batch.clone()),
            prompt_path: Some(prompt_path.display().to_string()),
            seed: Some(params.seed),
        });
    }

    if results.is_empty() {
        return Err("ComfyUI の履歴に出力ファイルがありません".to_string());
    }
    write_index(&batch_dir, &index)?;
    Ok(results)
}

fn is_video_name(name: &str) -> bool {
    matches!(
        Path::new(name)
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "mp4" | "webm" | "mov" | "mkv"
    )
}

/// `clips/<id>_00001_.mp4` から id を戻す（末尾の `_00001_` を外す）。
fn clip_id_from_name(name: &str) -> String {
    let stem = Path::new(name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(name)
        .trim_end_matches('_');
    if let Some(position) = stem.rfind('_') {
        let tail = &stem[position + 1..];
        if tail.len() == 5 && tail.chars().all(|ch| ch.is_ascii_digit()) {
            return stem[..position].to_string();
        }
    }
    stem.to_string()
}

/// #165: バッチの `index.json` から id → seed を読む（壊れていれば空）。
fn read_index_seeds(batch: &Path) -> std::collections::HashMap<String, u64> {
    let mut seeds = std::collections::HashMap::new();
    let Ok(bytes) = fs::read(batch.join("index.json")) else {
        return seeds;
    };
    let Ok(entries) = serde_json::from_slice::<Vec<Value>>(&bytes) else {
        return seeds;
    };
    for entry in entries {
        let Some(id) = entry
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        if let Some(seed) = entry.get("seed").and_then(Value::as_u64) {
            seeds.insert(id.to_string(), seed);
        }
    }
    seeds
}

/// 保存済みのテイクを新しい順に返す（再起動後も結果ペインに出せる）。
///
/// #155: バッチ形式（`<batch>/clips/*.mp4` + `prompts/<id>.txt`）と、
/// 旧形式（`<job>/a.mp4`）の両方を読む。
pub fn list_results(config: &AppConfig) -> Vec<H3Result> {
    let dir = config.comfy_output_dir.trim();
    if dir.is_empty() {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    dirs.sort_by_key(|path| {
        std::cmp::Reverse(
            fs::metadata(path)
                .and_then(|meta| meta.modified())
                .unwrap_or(UNIX_EPOCH),
        )
    });

    let mut results = Vec::new();
    for dir_path in dirs {
        let Some(job_id) = dir_path
            .file_name()
            .and_then(|value| value.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        let clips_dir = dir_path.join("clips");
        let is_batch = clips_dir.is_dir();
        // #165: 比較タイルに seed を出すため、バッチの `index.json` を読む。
        let seeds = if is_batch {
            read_index_seeds(&dir_path)
        } else {
            std::collections::HashMap::new()
        };
        let files_dir = if is_batch { &clips_dir } else { &dir_path };
        let Ok(entries) = fs::read_dir(files_dir) else {
            continue;
        };
        let mut files: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_file())
            .filter(|path| {
                path.file_name()
                    .and_then(|value| value.to_str())
                    .is_some_and(is_video_name)
            })
            .collect();
        files.sort();
        for (index, path) in files.iter().enumerate() {
            let Some(file_name) = path
                .file_name()
                .and_then(|value| value.to_str())
                .map(str::to_string)
            else {
                continue;
            };
            let at = fs::metadata(path)
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            let bytes = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
            let (id, rel_path, prompt_path, seed) = if is_batch {
                let id = clip_id_from_name(&file_name);
                let prompt = dir_path.join("prompts").join(format!("{id}.txt"));
                let seed = seeds.get(&id).copied();
                (
                    format!("{job_id}/{id}"),
                    format!("{job_id}/clips/{file_name}"),
                    prompt.is_file().then(|| prompt.display().to_string()),
                    seed,
                )
            } else {
                (
                    format!("{job_id}-{index}"),
                    format!("{job_id}/{file_name}"),
                    None,
                    None,
                )
            };
            results.push(H3Result {
                id,
                job_id: job_id.clone(),
                file_name,
                rel_path,
                path: path.display().to_string(),
                bytes,
                label: format!("take {}", index + 1),
                at,
                batch: is_batch.then(|| job_id.clone()),
                prompt_path,
                seed,
            });
        }
    }

    // #155: 出力フォルダ直下に置かれたフラットな動画も読む
    // （他ツールが `comfy_output_dir` をファイル置き場として使っている場合）。
    if let Ok(entries) = fs::read_dir(dir) {
        let mut files: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_file())
            .filter(|path| {
                path.file_name()
                    .and_then(|value| value.to_str())
                    .is_some_and(is_video_name)
            })
            .collect();
        files.sort();
        for (index, path) in files.iter().enumerate() {
            let Some(file_name) = path
                .file_name()
                .and_then(|value| value.to_str())
                .map(str::to_string)
            else {
                continue;
            };
            let at = fs::metadata(path)
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            let bytes = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
            results.push(H3Result {
                id: format!("root-{index}"),
                job_id: String::new(),
                rel_path: file_name.clone(),
                file_name,
                path: path.display().to_string(),
                bytes,
                label: format!("take {}", index + 1),
                at,
                batch: None,
                prompt_path: None,
                seed: None,
            });
        }
    }

    // どの形式・階層でも「新しい順」にそろえる。
    results.sort_by_key(|take| std::cmp::Reverse(take.at));
    results
}

// ---------------------------------------------------------------------------
// ジョブの実行
// ---------------------------------------------------------------------------

fn new_job_id() -> String {
    format!(
        "job_{:x}{:08x}",
        now_millis(),
        (random_u64() & 0xffff_ffff) as u32
    )
}

fn random_u64() -> u64 {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hash, Hasher};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut hasher = RandomState::new().build_hasher();
    nanos.hash(&mut hasher);
    std::process::id().hash(&mut hasher);
    hasher.finish()
}

fn random_seed() -> u64 {
    random_u64() % 2_147_483_647
}

fn new_job(params: &H3Params, id: String) -> H3Job {
    let state = if params.demo { "running" } else { "queued" };
    H3Job {
        id,
        prompt_id: None,
        state: state.to_string(),
        phase: if params.demo {
            "running".to_string()
        } else {
            "submitting".to_string()
        },
        progress: 0,
        stage: if params.demo {
            "プロンプトを符号化".to_string()
        } else {
            "キュー投入".to_string()
        },
        queue_ahead: None,
        step: None,
        step_total: None,
        node: None,
        node_name: None,
        node_index: None,
        node_total: None,
        cached_count: 0,
        queue_remaining: None,
        queue_total: None,
        elapsed_secs: 0,
        eta_secs: params.demo.then_some(DEMO_SECONDS as u64),
        error: None,
        demo: params.demo,
        prompt_mode: params.prompt_mode.clone(),
        positive: params.positive.clone(),
        negative: params.negative.clone(),
        width: params.width,
        height: params.height,
        frames: params.frames,
        steps: params.steps,
        seed: params.seed,
        results: Vec::new(),
        created_at: now_millis(),
        finished_at: None,
    }
}

fn with_job(app: &AppHandle, job_id: &str, update: impl FnOnce(&mut H3Job)) -> Option<H3Job> {
    let state = app.state::<H3State>();
    let mut inner = state.inner.lock().ok()?;
    let job = inner.job.as_mut()?;
    if job.id != job_id {
        return None;
    }
    update(job);
    Some(job.clone())
}

fn emit_job(app: &AppHandle, event: &str, job: &H3Job) {
    let _ = app.emit(event, job);
}

fn finish_with(
    app: &AppHandle,
    job_id: &str,
    update: impl FnOnce(&mut H3Job),
    stage_event: bool,
) -> Option<H3Job> {
    let mut newly_finished = false;
    let finished = with_job(app, job_id, |job| {
        if job.finished_at.is_none() {
            newly_finished = true;
            job.finished_at = Some(now_millis());
        }
        update(job);
    });
    if let Some(job) = &finished {
        emit_job(app, PROGRESS_EVENT, job);
        if stage_event {
            emit_job(app, DONE_EVENT, job);
        }
        // #169: 終わった瞬間に 1 回だけ追記する（中止の直後にワーカーが
        // もう一度 finish_with を呼んでも二重に記録しない）。
        if newly_finished {
            record_history(app, job);
        }
    }
    let state = app.state::<H3State>();
    if let Ok(mut inner) = state.inner.lock() {
        inner.cancel = None;
    };
    finished
}

/// #169: 終わったジョブを履歴へ追記する。DB の失敗でジョブ自体は失敗させない。
fn record_history(app: &AppHandle, job: &H3Job) {
    let Some(status) = NewHistoryEntry::status_for(&job.state) else {
        return;
    };
    let state = app.state::<AppState>();
    let finished_at = job.finished_at.unwrap_or_else(now_millis) as i64;
    let started_at = job.created_at as i64;
    let entry = NewHistoryEntry {
        job_id: job.id.clone(),
        started_at,
        finished_at,
        status: status.to_string(),
        duration_ms: finished_at.saturating_sub(started_at),
        prompt: job.positive.clone(),
        negative: job.negative.clone(),
        params: HistoryParams {
            width: job.width,
            height: job.height,
            frames: job.frames,
            steps: job.steps,
            seed: job.seed,
            demo: job.demo,
            prompt_mode: job.prompt_mode.clone(),
        },
        // 複数テイクは先頭だけを持つ（出力フォルダからの相対パス）。
        output_path: job.results.first().map(|result| result.rel_path.clone()),
        error: job.error.clone(),
    };
    if let Ok(conn) = db::open(&state.db_path) {
        let _ = history::insert(&conn, &entry);
    }
}

fn fail(app: &AppHandle, job_id: &str, message: String) {
    // #190: `/ws` の失敗とポーリングの失敗が同時に来ても、終わったジョブを
    // 上書きしない（先に done / cancelled になっていたら何もしない）。
    if !job_is_active(app, job_id) {
        return;
    }
    finish_with(
        app,
        job_id,
        |job| {
            job.state = "error".to_string();
            job.phase = "error".to_string();
            job.stage = "エラー".to_string();
            job.eta_secs = Some(0);
            job.error = Some(message);
        },
        true,
    );
}

fn run_demo(app: &AppHandle, job_id: &str, cancel: &AtomicBool) {
    let started = Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            finish_with(
                app,
                job_id,
                |job| {
                    job.state = "cancelled".to_string();
                    job.phase = "cancelled".to_string();
                    job.stage = "キャンセル".to_string();
                    job.eta_secs = Some(0);
                },
                true,
            );
            return;
        }

        let elapsed = started.elapsed().as_secs_f64();
        let step = demo_step(elapsed);
        if step.percent >= 100 {
            finish_with(
                app,
                job_id,
                |job| {
                    job.state = "done".to_string();
                    job.phase = "done".to_string();
                    job.progress = 100;
                    job.stage = step.stage.to_string();
                    job.elapsed_secs = elapsed as u64;
                    job.eta_secs = Some(0);
                },
                true,
            );
            return;
        }
        if let Some(job) = with_job(app, job_id, |job| {
            job.state = "running".to_string();
            job.phase = "running".to_string();
            job.progress = step.percent;
            job.stage = step.stage.to_string();
            job.elapsed_secs = elapsed as u64;
            job.eta_secs = Some(step.eta_secs);
        }) {
            emit_job(app, PROGRESS_EVENT, &job);
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

fn run_real(
    app: &AppHandle,
    config: &AppConfig,
    params: &H3Params,
    job_id: &str,
    template: &Value,
    cancel: &AtomicBool,
) {
    let started = Instant::now();
    let prompt_id = match comfy::queue(config, &template.to_string()) {
        Ok(result) => result.prompt_id,
        Err(message) => {
            fail(app, job_id, message);
            return;
        }
    };
    // 投入待ちの間に中止されたら、キューへ入った直後に消す。
    if cancel.load(Ordering::SeqCst) {
        cancel_remote(config, &prompt_id);
        finish_with(
            app,
            job_id,
            |job| {
                job.prompt_id = Some(prompt_id.clone());
                job.state = "cancelled".to_string();
                job.phase = "cancelled".to_string();
                job.stage = "キャンセル".to_string();
                job.eta_secs = Some(0);
            },
            true,
        );
        return;
    }
    if let Some(job) = with_job(app, job_id, |job| {
        job.prompt_id = Some(prompt_id.clone());
        // #179: 投入直後はまだ実行されていないことがある。`/queue` で
        // 「待機中（前 N 件）」か「実行中」かを次のポーリングで分ける。
        job.state = "queued".to_string();
        job.phase = "queued".to_string();
        job.progress = 4;
        job.stage = "キュー待ち".to_string();
        job.queue_ahead = None;
        job.elapsed_secs = 0;
        job.eta_secs = None;
    }) {
        emit_job(app, PROGRESS_EVENT, &job);
    } else {
        return;
    }

    // #179 / #190: 工程・ステップ・プレビューは `/ws` から。繋がらなくても
    // ポーリングはそのまま続く（工程は不明表示になる）。
    if let Ok(base) = comfy::normalize_base(&config.comfy_url) {
        let watcher = app.clone();
        let watcher_job = job_id.to_string();
        let watcher_prompt = prompt_id.clone();
        // ノード ID → class_type は送信したワークフローから作る（サーバーへ
        // 問い合わせない）。テンプレートはこの後使わないのでここで移す。
        let nodes = crate::h3_ws::workflow_nodes(template);
        std::thread::spawn(move || ws_watch(watcher, base, watcher_job, watcher_prompt, nodes));
    }

    let mut missing_since: Option<Instant> = None;

    loop {
        if cancel.load(Ordering::SeqCst) {
            cancel_remote(config, &prompt_id);
            finish_with(
                app,
                job_id,
                |job| {
                    job.state = "cancelled".to_string();
                    job.phase = "cancelled".to_string();
                    job.stage = "キャンセル".to_string();
                    job.eta_secs = Some(0);
                },
                true,
            );
            return;
        }
        // #190: `/ws` が失敗・中断を先に検知したら、こちらのポーリングで
        // メッセージを上書きしない。
        if !job_is_active(app, job_id) {
            return;
        }

        let elapsed = started.elapsed();
        if elapsed > JOB_TIMEOUT {
            fail(
                app,
                job_id,
                "ComfyUI の生成が 20 分を超えました。キューが詰まっていないか確認してください"
                    .to_string(),
            );
            return;
        }

        match poll_once(config, &prompt_id) {
            Ok(Poll::Done(files)) => {
                if let Some(job) = with_job(app, job_id, |job| {
                    job.phase = "saving".to_string();
                    job.progress = 96;
                    job.stage = "書き出し中".to_string();
                    job.elapsed_secs = elapsed.as_secs();
                }) {
                    emit_job(app, PROGRESS_EVENT, &job);
                }
                match download_results(config, params, job_id, &files) {
                    Ok(results) => {
                        let count = results.len();
                        finish_with(
                            app,
                            job_id,
                            |job| {
                                job.state = "done".to_string();
                                job.phase = "done".to_string();
                                job.progress = 100;
                                job.stage = format!("完了（{count} テイク）");
                                job.eta_secs = Some(0);
                                job.elapsed_secs = elapsed.as_secs();
                                job.results = results;
                            },
                            true,
                        );
                    }
                    Err(message) => fail(app, job_id, message),
                }
                return;
            }
            Ok(Poll::Running { total }) => {
                missing_since = None;
                let progress = (8.0 + elapsed.as_secs_f64() * 0.6).min(94.0) as u8;
                if let Some(job) = with_job(app, job_id, |job| {
                    job.state = "running".to_string();
                    job.phase = "running".to_string();
                    job.progress = progress;
                    job.queue_ahead = None;
                    job.queue_total = Some(total as u32);
                    job.stage = job
                        .node_name
                        .clone()
                        .map(|name| format!("いま: {name}"))
                        .unwrap_or_else(|| "サンプリング".to_string());
                    job.elapsed_secs = elapsed.as_secs();
                }) {
                    emit_job(app, PROGRESS_EVENT, &job);
                }
            }
            Ok(Poll::Pending { ahead, total }) => {
                missing_since = None;
                let stage = if ahead == 0 {
                    "キュー待ち（先頭）".to_string()
                } else {
                    format!("キュー待ち（前 {ahead} 件）")
                };
                if let Some(job) = with_job(app, job_id, |job| {
                    job.state = "queued".to_string();
                    job.phase = "queued".to_string();
                    job.progress = 4;
                    job.queue_ahead = Some(ahead as u32);
                    job.queue_total = Some(total as u32);
                    job.stage = stage;
                    job.elapsed_secs = elapsed.as_secs();
                }) {
                    emit_job(app, PROGRESS_EVENT, &job);
                }
            }
            Ok(Poll::Missing) => {
                let since = missing_since.get_or_insert_with(Instant::now);
                if since.elapsed() > Duration::from_secs(30) {
                    fail(
                        app,
                        job_id,
                        "ComfyUI のキューからジョブが消えました（ComfyUI が再起動した可能性があります）"
                            .to_string(),
                    );
                    return;
                }
                if let Some(job) = with_job(app, job_id, |job| {
                    job.progress = 4;
                    job.queue_ahead = None;
                    job.stage = "結果を待機中".to_string();
                    job.elapsed_secs = elapsed.as_secs();
                }) {
                    emit_job(app, PROGRESS_EVENT, &job);
                }
            }
            Err(message) => {
                fail(app, job_id, message);
                return;
            }
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

/// #179: ジョブがまだ実行中か（`/ws` の読み取りを続けるか）。
fn job_is_active(app: &AppHandle, job_id: &str) -> bool {
    let state = app.state::<H3State>();
    let Ok(inner) = state.inner.lock() else {
        return false;
    };
    inner
        .job
        .as_ref()
        .is_some_and(|job| job.id == job_id && matches!(job.state.as_str(), "queued" | "running"))
}

/// #179 / #190: `/ws` の進捗をジョブへ反映する。失敗しても黙って終わる。
fn ws_watch(
    app: AppHandle,
    base: String,
    job_id: String,
    prompt_id: String,
    nodes: crate::h3_ws::WorkflowNodes,
) {
    let Ok(mut socket) = crate::h3_ws::connect(&base) else {
        return;
    };
    let mut state = crate::h3_ws::WsState::new(nodes);
    let mut eta = crate::h3_ws::StepEta::new();
    // 1 ステップ目の実測は「最初のノードが動き始めてから」数える
    // （キューの待ち時間を含めない）。
    let mut first_node_at: Option<Instant> = None;
    loop {
        if !job_is_active(&app, &job_id) {
            break;
        }
        match crate::h3_ws::read_event(&mut socket, &prompt_id) {
            Ok(Some(event)) => {
                // プレビューはジョブ本体とは別のイベントで流す（画像は大きい）。
                if let crate::h3_ws::WsEvent::Preview { data_url } = &event {
                    let _ = app.emit(
                        PREVIEW_EVENT,
                        H3Preview {
                            job_id: job_id.clone(),
                            data_url: data_url.clone(),
                        },
                    );
                    continue;
                }
                if matches!(event, crate::h3_ws::WsEvent::Executing { node: Some(_) })
                    && first_node_at.is_none()
                {
                    first_node_at = Some(Instant::now());
                }
                let changed = state.apply(&event);

                if let Some(failure) = state.failure().cloned() {
                    fail(&app, &job_id, crate::h3_ws::failure_message(&failure));
                    break;
                }
                if matches!(event, crate::h3_ws::WsEvent::Interrupted) {
                    finish_with(
                        &app,
                        &job_id,
                        |job| {
                            job.state = "cancelled".to_string();
                            job.phase = "cancelled".to_string();
                            job.stage = "ComfyUI で中断されました".to_string();
                            job.eta_secs = Some(0);
                        },
                        true,
                    );
                    break;
                }

                // #190: 実測の 1 ステップ秒数から残りを出す（移動平均）。
                let eta_secs = if let crate::h3_ws::WsEvent::Progress { step, total, .. } = &event {
                    let elapsed = first_node_at
                        .map(|started| started.elapsed().as_secs_f64())
                        .unwrap_or(0.0);
                    eta.observe(*step, *total, elapsed)
                } else {
                    None
                };

                if changed || eta_secs.is_some() {
                    let updated = with_job(&app, &job_id, |job| {
                        job.node = state.node_id().map(str::to_string);
                        job.node_name = state.node_name();
                        job.node_index = state.node_index();
                        job.node_total = state.node_total();
                        job.cached_count = state.cached_count();
                        job.queue_remaining = state.queue_remaining();
                        if let Some(step) = state.step() {
                            job.step = Some(step);
                        }
                        if let Some(total) = state.step_total() {
                            job.step_total = Some(total);
                        }
                        if let Some(secs) = eta_secs {
                            job.eta_secs = Some(secs);
                        }
                        job.stage = match (&job.node_name, job.step, job.step_total) {
                            (Some(name), Some(step), Some(total)) => {
                                format!("いま: {name}（{step}/{total} step）")
                            }
                            (Some(name), _, _) => format!("いま: {name}"),
                            _ => job.stage.clone(),
                        };
                    });
                    if let Some(job) = updated {
                        emit_job(&app, PROGRESS_EVENT, &job);
                    }
                }
            }
            Ok(None) => {}
            Err(_) => break,
        }
    }
    let _ = socket.close(None);
}

fn spawn_worker(
    app: AppHandle,
    config: AppConfig,
    params: H3Params,
    template: Option<Value>,
    job_id: String,
    cancel: Arc<AtomicBool>,
) {
    std::thread::spawn(move || {
        if params.demo {
            run_demo(&app, &job_id, &cancel);
        } else if let Some(template) = template {
            run_real(&app, &config, &params, &job_id, &template, &cancel);
        } else {
            fail(
                &app,
                &job_id,
                "H3 の workflow テンプレートを準備できませんでした".to_string(),
            );
        }
    });
}

// ---------------------------------------------------------------------------
// Tauri コマンド
// ---------------------------------------------------------------------------

/// 生成を開始する。REAL の設定不備は同期的に返して UI に出す。
#[tauri::command]
pub fn h3_start(
    app: AppHandle,
    state: State<'_, AppState>,
    h3: State<'_, H3State>,
    request: H3JobRequest,
) -> Result<H3Job, String> {
    start_job(&app, &state, &h3, request)
}

/// `h3_start` と `h3_retry` の共通処理。
fn start_job(
    app: &AppHandle,
    state: &AppState,
    h3: &H3State,
    request: H3JobRequest,
) -> Result<H3Job, String> {
    let config = config::load(&state.config_path);
    let params = H3Params::from_request(&config, &request)?;
    let job_id = new_job_id();
    let template = if params.demo {
        None
    } else {
        output_root(&config)?;
        Some(prepare_template(&config, &params, &job_id)?)
    };

    let cancel = Arc::new(AtomicBool::new(false));
    let job = new_job(&params, job_id.clone());
    {
        let mut inner = h3
            .inner
            .lock()
            .map_err(|_| "生成ジョブの状態を読めません".to_string())?;
        if let Some(current) = inner.job.as_ref() {
            if matches!(current.state.as_str(), "queued" | "running") {
                return Err(
                    "生成中です。終わるのを待つか、中止してから開始してください".to_string()
                );
            }
        }
        inner.job = Some(job.clone());
        inner.cancel = Some(cancel.clone());
    }

    emit_job(app, PROGRESS_EVENT, &job);
    spawn_worker(app.clone(), config, params, template, job_id, cancel);
    Ok(job)
}

/// 実行中のジョブを中止する。実際の削除 / interrupt はワーカーが送る。
#[tauri::command]
pub fn h3_cancel(
    app: AppHandle,
    _state: State<'_, AppState>,
    h3: State<'_, H3State>,
) -> Result<H3Job, String> {
    let job_id = {
        let inner = h3
            .inner
            .lock()
            .map_err(|_| "生成ジョブの状態を読めません".to_string())?;
        let flag = inner.cancel.clone();
        let Some(job) = inner.job.as_ref() else {
            return Err("中止できる生成ジョブがありません".to_string());
        };
        if !matches!(job.state.as_str(), "queued" | "running") {
            return Ok(job.clone());
        }
        if let Some(flag) = flag {
            flag.store(true, Ordering::SeqCst);
        }
        job.id.clone()
    };
    // #169: ここで終了扱いにして履歴へ残す（ワーカーが後から同じ状態で
    // finish_with を呼んでも二重記録しない）。
    finish_with(
        &app,
        &job_id,
        |job| {
            job.state = "cancelled".to_string();
            job.phase = "cancelled".to_string();
            job.stage = "キャンセル".to_string();
            job.eta_secs = Some(0);
        },
        true,
    )
    .ok_or_else(|| "中止できる生成ジョブがありません".to_string())
}

/// #169: 履歴から同じプロンプト・パラメータのジョブを新しく始める。
#[tauri::command]
pub fn h3_retry(
    app: AppHandle,
    state: State<'_, AppState>,
    h3: State<'_, H3State>,
    id: i64,
) -> Result<H3Job, String> {
    let conn = db::open(&state.db_path).map_err(|error| error.to_string())?;
    let entry = history::get(&conn, id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("履歴 {id} が見つかりません"))?;
    drop(conn);
    start_job(&app, &state, &h3, retry_request(&entry))
}

/// 履歴 1 行を `h3_start` の入力へ戻す。
fn retry_request(entry: &HistoryEntry) -> H3JobRequest {
    H3JobRequest {
        positive: entry.prompt.clone(),
        negative: entry.negative.clone(),
        width: Some(entry.params.width),
        height: Some(entry.params.height),
        frames: Some(entry.params.frames),
        steps: Some(entry.params.steps),
        seed: Some(entry.params.seed),
        demo: Some(entry.params.demo),
        prompt_mode: Some(entry.params.prompt_mode.clone()),
    }
}

/// #169: 生成履歴の一覧（新しい順）。
#[tauri::command]
pub fn h3_history(
    state: State<'_, AppState>,
    filter: Option<String>,
    query: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<HistoryEntry>, String> {
    let conn = db::open(&state.db_path).map_err(|error| error.to_string())?;
    let status = match filter.as_deref() {
        None | Some("") | Some("all") => None,
        Some(value) => Some(value),
    };
    history::list(
        &conn,
        status,
        query.as_deref(),
        limit
            .map(|value| value as usize)
            .unwrap_or(history::DEFAULT_LIMIT),
    )
    .map_err(|error| error.to_string())
}

/// 直近のジョブ（なければ `None`）。UI の再接続用。
#[tauri::command]
pub fn h3_status(h3: State<'_, H3State>) -> Option<H3Job> {
    h3.inner.lock().ok()?.job.clone()
}

/// 保存済みのテイク一覧（新しい順）。
#[tauri::command]
pub fn h3_results(state: State<'_, AppState>) -> Vec<H3Result> {
    let config = config::load(&state.config_path);
    list_results(&config)
}

/// #168: 選択中テンプレートの参照スロット（`LoadImage` の順）。
#[tauri::command]
pub fn comfy_template_refs(state: State<'_, AppState>) -> TemplateRefInfo {
    let config = config::load(&state.config_path);
    template_ref_info(&config.comfy_template_path)
}

// ---------------------------------------------------------------------------
// plmedia:// （結果の Range 配信）
// ---------------------------------------------------------------------------

fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                let high = *bytes.get(index + 1)?;
                let low = *bytes.get(index + 2)?;
                let hex = |byte: u8| -> Option<u8> {
                    match byte {
                        b'0'..=b'9' => Some(byte - b'0'),
                        b'a'..=b'f' => Some(byte - b'a' + 10),
                        b'A'..=b'F' => Some(byte - b'A' + 10),
                        _ => None,
                    }
                };
                out.push((hex(high)? << 4) | hex(low)?);
                index += 3;
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

fn safe_rel_path(token: &str) -> Option<PathBuf> {
    let mut decoded = percent_decode(token.trim_start_matches('/'))?;
    // `convertFileSrc` はパスを丸ごとエンコードするので、`%2F` が残ることがある。
    for _ in 0..2 {
        if decoded.contains("%2F") || decoded.contains("%2f") || decoded.contains("%5C") {
            decoded = percent_decode(&decoded)?;
        } else {
            break;
        }
    }
    let normalized = decoded.replace('\\', "/");
    if normalized.starts_with('/') || normalized.contains('\0') {
        return None;
    }
    let mut path = PathBuf::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." || segment.contains(':') {
            return None;
        }
        path.push(segment);
    }
    (!path.as_os_str().is_empty()).then_some(path)
}

fn output_contains(root: &Path, candidate: &Path) -> bool {
    let Ok(root) = root.canonicalize() else {
        return false;
    };
    let Ok(candidate) = candidate.canonicalize() else {
        return false;
    };
    let root_text = root.to_string_lossy().to_ascii_lowercase();
    let candidate_text = candidate.to_string_lossy().to_ascii_lowercase();
    candidate_text == root_text
        || candidate_text.starts_with(&format!("{root_text}\\"))
        || candidate_text.starts_with(&format!("{root_text}/"))
}

/// `plmedia://<relative path>` を設定の出力フォルダ内に限定して配信する。
pub fn respond_media(config_path: &Path, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let config = config::load(config_path);
    let root_text = config.comfy_output_dir.trim();
    if root_text.is_empty() {
        return crate::media::respond_error(
            request,
            StatusCode::SERVICE_UNAVAILABLE,
            "生成結果の保存先が未設定です",
        );
    }
    let root = PathBuf::from(root_text);
    let Some(relative) = safe_rel_path(request.uri().path()) else {
        return crate::media::respond_error(
            request,
            StatusCode::BAD_REQUEST,
            "結果のパスが不正です",
        );
    };
    let candidate = root.join(relative);
    if !candidate.is_file() {
        return crate::media::respond_error(
            request,
            StatusCode::NOT_FOUND,
            "結果ファイルが見つかりません",
        );
    }
    if !output_contains(&root, &candidate) {
        return crate::media::respond_error(
            request,
            StatusCode::FORBIDDEN,
            "出力フォルダの外は配信できません",
        );
    }
    crate::media::respond_path(request, &candidate)
}

// ---------------------------------------------------------------------------
// テスト
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> H3Params {
        H3Params {
            positive: "a woman walks".to_string(),
            negative: "blurry".to_string(),
            prompt_mode: history::PROMPT_MODE_CHIPS.to_string(),
            width: 576,
            height: 864,
            frames: 124,
            steps: 4,
            seed: 42,
            demo: false,
        }
    }

    fn template() -> Value {
        json!({
            "5": {
                "class_type": "MiniMaxH3ReferenceToVideo",
                "inputs": { "prompt": "old", "width": 1, "height": 1, "length": 1 }
            },
            "6": { "class_type": "HyperFlowSigmas", "inputs": { "steps": 6 } },
            "8": { "class_type": "RandomNoise", "inputs": { "noise_seed": 1 } },
            "14": { "class_type": "SaveVideo", "inputs": { "filename_prefix": "x" } },
            "20": { "class_type": "LoadImage", "inputs": { "image": "a.png" } },
            "21": { "class_type": "LoadImage", "inputs": { "image": "b.png" } }
        })
    }

    #[test]
    fn negative_is_appended_as_avoid() {
        assert_eq!(prompt_with_negative("a", "b"), "a\nAvoid: b");
        assert_eq!(prompt_with_negative(" a ", "  "), "a");
        assert_eq!(prompt_with_negative("a", "  b\nc "), "a\nAvoid: b\nc");
    }

    #[test]
    fn template_gets_prompt_size_seed_and_prefix() {
        let mut value = template();
        apply_template(&mut value, &params(), "job_1").unwrap();
        assert_eq!(
            value["5"]["inputs"]["prompt"],
            json!("a woman walks\nAvoid: blurry")
        );
        assert_eq!(value["5"]["inputs"]["width"], json!(576));
        assert_eq!(value["5"]["inputs"]["height"], json!(864));
        assert_eq!(value["5"]["inputs"]["length"], json!(124));
        assert_eq!(value["6"]["inputs"]["steps"], json!(4));
        assert_eq!(value["8"]["inputs"]["noise_seed"], json!(42));
        assert_eq!(
            value["14"]["inputs"]["filename_prefix"],
            json!("prompt-lab/job_1")
        );
    }

    #[test]
    fn refs_are_assigned_in_load_image_order() {
        let mut value = template();
        apply_refs(&mut value, "one.png", "two.png").unwrap();
        assert_eq!(value["20"]["inputs"]["image"], json!("one.png"));
        assert_eq!(value["21"]["inputs"]["image"], json!("two.png"));
        // 空ならテンプレートの値を触らない
        let mut value = template();
        apply_refs(&mut value, "", "").unwrap();
        assert_eq!(value["20"]["inputs"]["image"], json!("a.png"));
    }

    #[test]
    fn template_ref_info_lists_load_image_nodes_and_marks_fixed_slots() {
        let dir = tempfile::TempDir::new().unwrap();
        let path = dir.path().join("two_refs.json");
        fs::write(&path, template().to_string()).unwrap();

        let info = template_ref_info(path.to_str().unwrap());
        assert_eq!(info.template_name, "two_refs");
        assert!(info.warning.is_none());
        assert_eq!(
            info.slots
                .iter()
                .map(|slot| (slot.node_id.as_str(), slot.image.as_deref(), slot.editable))
                .collect::<Vec<_>>(),
            vec![("20", Some("a.png"), true), ("21", Some("b.png"), true)]
        );

        // 3 枚目はテンプレート側の固定（アプリからは差し替えない）。
        let mut three = template();
        three.as_object_mut().unwrap().insert(
            "22".to_string(),
            json!({ "class_type": "LoadImage", "inputs": { "image": "c.png" } }),
        );
        fs::write(&path, three.to_string()).unwrap();
        let info = template_ref_info(path.to_str().unwrap());
        assert_eq!(info.slots.len(), 3);
        assert!(info.slots[0].editable);
        assert!(info.slots[1].editable);
        assert!(!info.slots[2].editable);
        assert_eq!(info.slots[2].image.as_deref(), Some("c.png"));
    }

    #[test]
    fn template_ref_info_does_not_fail_on_missing_or_broken_templates() {
        let missing = template_ref_info("");
        assert!(missing.slots.is_empty());
        assert!(missing.warning.is_some());

        let dir = tempfile::TempDir::new().unwrap();
        let broken = dir.path().join("broken.json");
        fs::write(&broken, "{ not json").unwrap();
        let info = template_ref_info(broken.to_str().unwrap());
        assert!(info.slots.is_empty());
        assert!(info.warning.is_some());

        // LoadImage が無いテンプレートも一覧は返す（警告だけ）。
        let no_refs = dir.path().join("no_refs.json");
        fs::write(&no_refs, r#"{"5":{"class_type":"SaveVideo","inputs":{}}}"#).unwrap();
        let info = template_ref_info(no_refs.to_str().unwrap());
        assert!(info.slots.is_empty());
        assert!(info.warning.is_some());
    }

    #[test]
    fn template_requires_the_h3_node_and_save_node() {
        let mut value = template();
        value.as_object_mut().unwrap().remove("5");
        let error = apply_template(&mut value, &params(), "job_1").unwrap_err();
        assert!(error.contains("MiniMaxH3ReferenceToVideo"), "{error}");

        let mut value = template();
        value.as_object_mut().unwrap().remove("14");
        let error = apply_template(&mut value, &params(), "job_1").unwrap_err();
        assert!(error.contains("SaveVideo"), "{error}");
    }

    #[test]
    fn demo_progress_matches_the_prototype_stages() {
        assert_eq!(demo_step(0.0).percent, 0);
        assert_eq!(demo_step(0.0).stage, "プロンプトを符号化");
        assert_eq!(demo_step(3.0).stage, "参照画像を読み込み");
        assert_eq!(demo_step(10.0).stage, "サンプリング");
        assert_eq!(demo_step(23.0).stage, "VAE デコード / 音声");
        assert_eq!(demo_step(25.0).stage, "仕上げ");
        let done = demo_step(30.0);
        assert_eq!(done.percent, 100);
        assert_eq!(done.stage, "完了（DEMO）");
        assert_eq!(done.eta_secs, 0);
    }

    #[test]
    fn new_jobs_expose_the_status_row_phase() {
        // #179: REAL は投入中 → キュー待ち → 生成中 → 書き出し中 → 完了。
        let mut real = params();
        real.demo = false;
        let job = new_job(&real, "job_real".to_string());
        assert_eq!(job.phase, "submitting");
        assert_eq!(job.state, "queued");
        assert_eq!(job.queue_ahead, None);
        assert_eq!(job.step, None);
        assert_eq!(job.step_total, None);

        let mut demo = params();
        demo.demo = true;
        let job = new_job(&demo, "job_demo".to_string());
        assert_eq!(job.phase, "running");
        assert_eq!(job.state, "running");
    }

    #[test]
    fn history_reports_outputs_and_errors() {
        let value = json!({
            "abc": {
                "status": { "completed": true, "status_str": "success" },
                "outputs": {
                    "14": { "images": [
                        { "filename": "a.mp4", "subfolder": "prompt-lab", "type": "output" },
                        { "filename": "a.mp4", "subfolder": "prompt-lab", "type": "output" }
                    ] }
                }
            }
        });
        assert_eq!(
            parse_history("abc", &value),
            HistoryOutcome::Done(vec![OutputFile {
                filename: "a.mp4".to_string(),
                subfolder: "prompt-lab".to_string(),
                kind: "output".to_string(),
            }])
        );

        assert_eq!(parse_history("other", &value), HistoryOutcome::Pending);

        let failed = json!({
            "abc": {
                "status": {
                    "completed": false,
                    "status_str": "error",
                    "messages": [["execution_error", { "exception_message": "CUDA out of memory" }]]
                },
                "outputs": {}
            }
        });
        let HistoryOutcome::Failed(message) = parse_history("abc", &failed) else {
            panic!("error になるはず");
        };
        assert!(message.contains("CUDA out of memory"), "{message}");

        let empty = json!({
            "abc": { "status": { "completed": true, "status_str": "success" }, "outputs": {} }
        });
        let HistoryOutcome::Failed(message) = parse_history("abc", &empty) else {
            panic!("出力なしはエラー");
        };
        assert!(message.contains("出力ファイル"), "{message}");
    }

    #[test]
    fn retry_reuses_the_history_prompt_and_params() {
        // #169: 「同じ設定で再試行」は履歴 1 行から元の入力を組み立てる。
        let entry = HistoryEntry {
            id: 7,
            job_id: "job_old".to_string(),
            started_at: 1_000,
            finished_at: 2_000,
            status: "error".to_string(),
            duration_ms: 1_000,
            prompt: "a woman walks".to_string(),
            negative: "blurry".to_string(),
            params: HistoryParams {
                width: 720,
                height: 1_280,
                frames: 64,
                steps: 6,
                seed: 123,
                demo: false,
                prompt_mode: history::PROMPT_MODE_MANUAL.to_string(),
            },
            output_path: None,
            error: Some("ComfyUI に接続できません".to_string()),
        };

        let request = retry_request(&entry);
        assert_eq!(request.positive, "a woman walks");
        assert_eq!(request.negative, "blurry");
        assert_eq!(request.width, Some(720));
        assert_eq!(request.height, Some(1_280));
        assert_eq!(request.frames, Some(64));
        assert_eq!(request.steps, Some(6));
        assert_eq!(request.seed, Some(123));
        assert_eq!(request.demo, Some(false));
        assert_eq!(request.prompt_mode.as_deref(), Some("manual"));
    }

    #[test]
    fn queue_positions_are_read_from_running_and_pending() {
        let value = json!({
            "queue_running": [[0, "run", {}, {}, []]],
            "queue_pending": [[1, "p1", {}, {}, []], [2, "p2", {}, {}, []]]
        });
        assert_eq!(parse_queue("run", &value).status, QueueStatus::Running);
        assert_eq!(parse_queue("run", &value).total, 3);
        assert_eq!(
            parse_queue("p2", &value),
            QueuePlace {
                status: QueueStatus::Pending,
                ahead: 1,
                total: 3,
            }
        );
        assert_eq!(parse_queue("missing", &value).status, QueueStatus::Missing);
    }

    #[test]
    fn safe_names_and_paths_stay_inside_the_output_folder() {
        assert_eq!(safe_file_name(r"X:\tmp\a.mp4").unwrap(), "a.mp4");
        assert_eq!(safe_file_name("a:b?.mp4").unwrap(), "a_b_.mp4");
        assert!(safe_file_name("..").is_none());

        let dir = tempfile::TempDir::new().unwrap();
        let root = dir.path();
        let inside = root.join("job_1").join("a.mp4");
        fs::create_dir_all(inside.parent().unwrap()).unwrap();
        fs::write(&inside, b"x").unwrap();
        assert!(output_contains(root, &inside));
        assert!(!output_contains(
            root,
            &dir.path().parent().unwrap().join("outside.mp4")
        ));

        assert_eq!(
            safe_rel_path("job_1%2Fa.mp4").unwrap(),
            PathBuf::from("job_1").join("a.mp4")
        );
        // #155: バッチ形式の入れ子（`<batch>/clips/...`）も配信できる。
        assert_eq!(
            safe_rel_path("20261205_a%2Fclips%2Fa_00001_.mp4").unwrap(),
            PathBuf::from("20261205_a")
                .join("clips")
                .join("a_00001_.mp4")
        );
        assert!(safe_rel_path("..%2Foutside.mp4").is_none());
        assert!(safe_rel_path("C%3A%5CWindows%5Cwin.ini").is_none());
    }

    #[test]
    fn list_results_finds_saved_takes_newest_first() {
        let dir = tempfile::TempDir::new().unwrap();
        let job = dir.path().join("job_1");
        fs::create_dir_all(&job).unwrap();
        fs::write(job.join("take.mp4"), b"video").unwrap();
        fs::write(job.join("ignore.txt"), b"x").unwrap();

        let config = AppConfig {
            comfy_output_dir: dir.path().display().to_string(),
            ..Default::default()
        };
        let results = list_results(&config);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].rel_path, "job_1/take.mp4");
        assert_eq!(results[0].label, "take 1");
        assert_eq!(results[0].bytes, 5);
    }

    #[test]
    fn params_validate_and_fall_back_to_demo_setting() {
        let config = AppConfig {
            comfy_demo: true,
            ..Default::default()
        };
        let request = H3JobRequest {
            positive: "  hello  ".to_string(),
            negative: " bad ".to_string(),
            width: None,
            height: None,
            frames: None,
            steps: None,
            seed: None,
            demo: None,
            prompt_mode: None,
        };
        let params = H3Params::from_request(&config, &request).unwrap();
        assert_eq!(params.positive, "hello");
        assert_eq!(params.negative, "bad");
        assert_eq!(params.prompt_mode, history::PROMPT_MODE_CHIPS);
        assert!(params.demo);
        assert!(params.seed > 0);

        let empty = H3JobRequest {
            positive: "  ".to_string(),
            ..request.clone()
        };
        assert!(H3Params::from_request(&config, &empty)
            .unwrap_err()
            .contains("プロンプトが空"));

        // #203: 直接編集の本文で生成したことを履歴へ残せる。
        let manual = H3JobRequest {
            prompt_mode: Some("manual".to_string()),
            ..request.clone()
        };
        assert_eq!(
            H3Params::from_request(&config, &manual)
                .unwrap()
                .prompt_mode,
            history::PROMPT_MODE_MANUAL
        );

        let too_wide = H3JobRequest {
            width: Some(9_999),
            ..request
        };
        assert!(H3Params::from_request(&config, &too_wide)
            .unwrap_err()
            .contains("幅"));
    }

    /// 決まった順に 1 回ずつ応答する最小の HTTP サーバ（モック用）。
    fn mock_server(
        responses: Vec<(u16, &'static str, Vec<u8>)>,
    ) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            for (status, content_type, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = Vec::new();
                let mut chunk = [0_u8; 1024];
                // ヘッダ終端まで読み、本文は Content-Length 分だけ捨てる。
                let mut header_end = None;
                while header_end.is_none() {
                    let read = stream.read(&mut chunk).unwrap();
                    if read == 0 {
                        break;
                    }
                    buffer.extend_from_slice(&chunk[..read]);
                    header_end = buffer.windows(4).position(|window| window == b"\r\n\r\n");
                }
                let length = String::from_utf8_lossy(&buffer)
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("Content-Length:")
                            .and_then(|value| value.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                let already = buffer.len().saturating_sub(header_end.unwrap_or(0) + 4);
                let mut remaining = length.saturating_sub(already);
                while remaining > 0 {
                    let read = stream.read(&mut chunk).unwrap();
                    if read == 0 {
                        break;
                    }
                    remaining = remaining.saturating_sub(read);
                }
                let response = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                stream.write_all(response.as_bytes()).unwrap();
                stream.write_all(&body).unwrap();
            }
        });
        (base, handle)
    }

    #[test]
    fn polls_a_mock_comfyui_and_downloads_the_take() {
        let history = json!({
            "p1": {
                "status": { "completed": true, "status_str": "success" },
                "outputs": {
                    "14": { "images": [
                        { "filename": "take.mp4", "subfolder": "prompt-lab", "type": "output" }
                    ] }
                }
            }
        })
        .to_string()
        .into_bytes();
        let (base, handle) = mock_server(vec![
            (200, "application/json", history),
            (200, "video/mp4", b"fake-mp4".to_vec()),
        ]);

        let dir = tempfile::TempDir::new().unwrap();
        let config = AppConfig {
            comfy_url: base,
            comfy_output_dir: dir.path().display().to_string(),
            ..Default::default()
        };

        let files = match poll_once(&config, "p1").unwrap() {
            Poll::Done(files) => files,
            _ => panic!("Done になるはず"),
        };
        assert_eq!(files.len(), 1);
        let results = download_results(&config, &params(), "job_1", &files).unwrap();
        assert_eq!(results.len(), 1);
        let batch = results[0].batch.clone().expect("batch が入る");
        assert_eq!(results[0].file_name, "a_woman_walks_00001_.mp4");
        assert_eq!(
            fs::read(
                dir.path()
                    .join(&batch)
                    .join("clips")
                    .join("a_woman_walks_00001_.mp4")
            )
            .unwrap(),
            b"fake-mp4"
        );
        assert_eq!(
            results[0].rel_path,
            format!("{batch}/clips/a_woman_walks_00001_.mp4")
        );
        assert_eq!(
            fs::read_to_string(
                dir.path()
                    .join(&batch)
                    .join("prompts")
                    .join("a_woman_walks.txt")
            )
            .unwrap(),
            "a woman walks"
        );
        assert!(results[0].prompt_path.is_some());
        handle.join().unwrap();
    }

    #[test]
    fn stopped_comfyui_returns_a_visible_error_instead_of_hanging() {
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);

        let config = AppConfig {
            comfy_url: base,
            ..Default::default()
        };
        let error = poll_once(&config, "p1").unwrap_err();
        assert!(error.contains("ComfyUI に接続できません"), "{error}");
    }

    #[test]
    fn cancel_remote_deletes_the_prompt_and_interrupts_when_running() {
        let queue = json!({
            "queue_running": [[0, "p1", {}, {}, []]],
            "queue_pending": []
        })
        .to_string()
        .into_bytes();
        let (base, handle) = mock_server(vec![
            (200, "application/json", queue),
            (200, "application/json", b"{}".to_vec()),
            (200, "application/json", b"{}".to_vec()),
        ]);
        let config = AppConfig {
            comfy_url: base,
            ..Default::default()
        };
        cancel_remote(&config, "p1");
        handle.join().unwrap();
    }

    #[test]
    fn cancel_remote_skips_interrupt_when_the_job_is_pending() {
        let queue = json!({
            "queue_running": [],
            "queue_pending": [[1, "p1", {}, {}, []]]
        })
        .to_string()
        .into_bytes();
        // GET queue + delete の 2 回だけ。interrupt は送らない。
        let (base, handle) = mock_server(vec![
            (200, "application/json", queue),
            (200, "application/json", b"{}".to_vec()),
        ]);
        let config = AppConfig {
            comfy_url: base,
            ..Default::default()
        };
        cancel_remote(&config, "p1");
        handle.join().unwrap();
    }

    // -----------------------------------------------------------------------
    // #155: バッチ保存
    // -----------------------------------------------------------------------

    #[test]
    fn slugs_come_from_ascii_prompt_text() {
        assert_eq!(
            slug_from_prompt("A woman walks, slowly!").as_deref(),
            Some("a_woman_walks_slowly")
        );
        assert_eq!(slug_from_prompt("  "), None);
        assert_eq!(slug_from_prompt("日本語だけのプロンプト"), None);
        assert_eq!(slug_from_prompt("！！！"), None);
        assert_eq!(
            slug_from_prompt("女 a woman walks").as_deref(),
            Some("a_woman_walks")
        );

        let long = "word ".repeat(40);
        let slug = slug_from_prompt(&long).unwrap();
        assert_eq!(slug.len(), MAX_SLUG_LEN);
        assert!(!slug.ends_with('_'));
    }

    #[test]
    fn batch_names_use_letters_and_dates() {
        assert_eq!(batch_letters(0), "a");
        assert_eq!(batch_letters(1), "b");
        assert_eq!(batch_letters(25), "z");
        assert_eq!(batch_letters(26), "aa");
        assert_eq!(batch_letters(27), "ab");

        assert_eq!(date_stamp_from_unix(0), "19700101");
        assert_eq!(date_stamp_from_unix(1_704_067_200), "20240101");

        assert_eq!(
            sanitize_batch_name(" night/shift ").as_deref(),
            Some("night_shift")
        );
        assert_eq!(sanitize_batch_name(".."), None);
        assert_eq!(sanitize_batch_name("   "), None);
        assert_eq!(sanitize_batch_name("名前").as_deref(), Some("名前"));
        assert_eq!(
            sanitize_batch_name(&"x".repeat(100)).unwrap().len(),
            MAX_BATCH_NAME_LEN
        );

        let dir = tempfile::TempDir::new().unwrap();
        assert_eq!(auto_batch_name(dir.path(), "20261205"), "20261205_a");
        fs::create_dir_all(dir.path().join("20261205_a")).unwrap();
        assert_eq!(auto_batch_name(dir.path(), "20261205"), "20261205_b");
    }

    fn one_file() -> Vec<OutputFile> {
        vec![OutputFile {
            filename: "take.mp4".to_string(),
            subfolder: "prompt-lab".to_string(),
            kind: "output".to_string(),
        }]
    }

    #[test]
    fn saves_batch_with_prompts_clips_and_index_and_appends() {
        let dir = tempfile::TempDir::new().unwrap();
        let config = AppConfig {
            comfy_output_dir: dir.path().display().to_string(),
            comfy_batch_name: "fixed_batch".to_string(),
            ..Default::default()
        };

        let (base, handle) = mock_server(vec![(200, "video/mp4", b"first".to_vec())]);
        let mut config = config;
        config.comfy_url = base;
        let results = download_results(&config, &params(), "job_1", &one_file()).unwrap();
        handle.join().unwrap();
        assert_eq!(results[0].id, "a_woman_walks");
        assert_eq!(results[0].batch.as_deref(), Some("fixed_batch"));
        assert_eq!(
            results[0].rel_path,
            "fixed_batch/clips/a_woman_walks_00001_.mp4"
        );

        let (base, handle) = mock_server(vec![(200, "video/mp4", b"second".to_vec())]);
        config.comfy_url = base;
        let second = download_results(&config, &params(), "job_2", &one_file()).unwrap();
        handle.join().unwrap();
        // 同じプロンプトでも id は重ならない
        assert_eq!(second[0].id, "a_woman_walks_2");
        assert_eq!(second[0].file_name, "a_woman_walks_2_00001_.mp4");

        let batch = dir.path().join("fixed_batch");
        assert_eq!(
            fs::read_to_string(batch.join("prompts").join("a_woman_walks.txt")).unwrap(),
            "a woman walks"
        );
        assert_eq!(
            fs::read(batch.join("clips").join("a_woman_walks_00001_.mp4")).unwrap(),
            b"first"
        );
        assert_eq!(
            fs::read(batch.join("clips").join("a_woman_walks_2_00001_.mp4")).unwrap(),
            b"second"
        );

        let index: Vec<Value> =
            serde_json::from_slice(&fs::read(batch.join("index.json")).unwrap()).unwrap();
        assert_eq!(index.len(), 2);
        assert_eq!(index[0]["id"], "a_woman_walks");
        assert_eq!(index[0]["file"], "clips/a_woman_walks_00001_.mp4");
        assert_eq!(index[0]["seed"], 42);
        assert_eq!(index[0]["steps"], 4);
        assert_eq!(index[0]["width"], 576);
        assert_eq!(index[0]["height"], 864);
        assert_eq!(index[0]["frames"], 124);
        assert!(index[0]["refs"].is_array());
        assert!(index[0]["created_at"].is_u64());
        assert_eq!(index[1]["id"], "a_woman_walks_2");

        // 工房の走査にそのままクリップとして出る
        let summary = crate::promptlab::library::scan(&[dir.path().display().to_string()]);
        assert_eq!(summary.totals.items, 2);
        assert_eq!(summary.totals.prompts, 2);
        assert_eq!(summary.totals.clips, 2);
        let entry = summary
            .entries
            .iter()
            .find(|item| item.id == "a_woman_walks")
            .expect("バッチの項目が見つかる");
        assert_eq!(entry.prompt.as_deref(), Some("a woman walks"));
        assert_eq!(entry.clips.len(), 1);
        assert!(entry.clip_path.is_some());

        // 再起動後の一覧にもバッチ形式で出る
        let listed = list_results(&config);
        assert_eq!(listed.len(), 2);
        assert!(listed
            .iter()
            .all(|take| take.batch.as_deref() == Some("fixed_batch")));
        assert!(listed.iter().all(|take| take.prompt_path.is_some()));
    }

    #[test]
    fn japanese_only_prompts_fall_back_to_take_numbers() {
        let dir = tempfile::TempDir::new().unwrap();
        let config = AppConfig {
            comfy_output_dir: dir.path().display().to_string(),
            comfy_batch_name: "jp".to_string(),
            ..Default::default()
        };
        let (base, handle) = mock_server(vec![(200, "video/mp4", b"one".to_vec())]);
        let mut config = config;
        config.comfy_url = base;
        let mut jp = params();
        jp.positive = "日本語だけのプロンプト".to_string();
        let first = download_results(&config, &jp, "job_1", &one_file()).unwrap();
        handle.join().unwrap();
        assert_eq!(first[0].id, "take_1");

        let (base, handle) = mock_server(vec![(200, "video/mp4", b"two".to_vec())]);
        config.comfy_url = base;
        let second = download_results(&config, &jp, "job_2", &one_file()).unwrap();
        handle.join().unwrap();
        assert_eq!(second[0].id, "take_2");
        assert_eq!(
            fs::read_to_string(dir.path().join("jp").join("prompts").join("take_2.txt")).unwrap(),
            "日本語だけのプロンプト"
        );
    }

    #[test]
    fn batch_index_keeps_existing_entries_and_survives_broken_json() {
        let dir = tempfile::TempDir::new().unwrap();
        let batch = dir.path().join("b");
        fs::create_dir_all(batch.join("prompts")).unwrap();
        fs::create_dir_all(batch.join("clips")).unwrap();
        fs::write(
            batch.join("index.json"),
            r#"[{"id":"old","file":"clips/old_00001_.mp4","seed":1}]"#,
        )
        .unwrap();
        let mut entries = read_index(&batch);
        entries.push(json!({"id":"new"}));
        write_index(&batch, &entries).unwrap();
        let saved: Vec<Value> =
            serde_json::from_slice(&fs::read(batch.join("index.json")).unwrap()).unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!(saved[0]["id"], "old");

        fs::write(batch.join("index.json"), "{not json").unwrap();
        assert!(read_index(&batch).is_empty());
        assert!(!batch.join("index.json").exists());
        let backups = fs::read_dir(&batch)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("index.json.broken-")
            })
            .count();
        assert_eq!(backups, 1);
    }

    #[test]
    fn clip_ids_round_trip_from_file_names() {
        assert_eq!(
            clip_id_from_name("a_woman_walks_00001_.mp4"),
            "a_woman_walks"
        );
        assert_eq!(clip_id_from_name("take_12_00002_.mp4"), "take_12");
        assert_eq!(clip_id_from_name("legacy.mp4"), "legacy");
    }

    #[test]
    fn flat_layout_keeps_the_old_job_folder_and_stays_readable() {
        let dir = tempfile::TempDir::new().unwrap();
        let (base, handle) = mock_server(vec![
            (200, "video/mp4", b"flat-one".to_vec()),
            (200, "video/mp4", b"flat-two".to_vec()),
        ]);
        let config = AppConfig {
            comfy_url: base,
            comfy_output_dir: dir.path().display().to_string(),
            output_layout: config::OUTPUT_LAYOUT_FLAT.to_string(),
            ..Default::default()
        };
        let files = vec![
            OutputFile {
                filename: "take.mp4".to_string(),
                subfolder: "prompt-lab".to_string(),
                kind: "output".to_string(),
            },
            OutputFile {
                filename: "take.mp4".to_string(),
                subfolder: "prompt-lab".to_string(),
                kind: "output".to_string(),
            },
        ];
        let results = download_results(&config, &params(), "job_1", &files).unwrap();
        handle.join().unwrap();
        assert_eq!(results.len(), 2);
        assert!(results.iter().all(|take| take.batch.is_none()));
        assert!(results.iter().all(|take| take.prompt_path.is_none()));
        assert_eq!(results[0].rel_path, "job_1/take.mp4");
        assert_eq!(results[1].rel_path, "job_1/take-1.mp4");
        assert_eq!(
            fs::read(dir.path().join("job_1").join("take.mp4")).unwrap(),
            b"flat-one"
        );
        assert_eq!(
            fs::read(dir.path().join("job_1").join("take-1.mp4")).unwrap(),
            b"flat-two"
        );
        // バッチ用の prompts/ は作らない（従来どおりのフォルダだけ）。
        assert!(!dir.path().join("job_1").join("prompts").exists());
        assert!(!dir.path().join("job_1").join("index.json").exists());

        let listed = list_results(&config);
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|take| take.rel_path == "job_1/take.mp4"));
    }

    #[test]
    fn list_results_reads_batch_flat_and_root_level_files_together() {
        let dir = tempfile::TempDir::new().unwrap();
        // バッチ形式
        fs::create_dir_all(dir.path().join("20261205_a").join("prompts")).unwrap();
        fs::create_dir_all(dir.path().join("20261205_a").join("clips")).unwrap();
        fs::write(
            dir.path()
                .join("20261205_a")
                .join("prompts")
                .join("cat.txt"),
            "a cat",
        )
        .unwrap();
        fs::write(
            dir.path()
                .join("20261205_a")
                .join("clips")
                .join("cat_00001_.mp4"),
            b"batch",
        )
        .unwrap();
        // 従来のジョブフォルダ形式
        fs::create_dir_all(dir.path().join("job_old")).unwrap();
        fs::write(dir.path().join("job_old").join("take.mp4"), b"old").unwrap();
        // 出力フォルダ直下のフラットなファイル
        fs::write(dir.path().join("dump.mp4"), b"dump").unwrap();

        let config = AppConfig {
            comfy_output_dir: dir.path().display().to_string(),
            ..Default::default()
        };
        let listed = list_results(&config);
        assert_eq!(listed.len(), 3);
        assert!(listed
            .iter()
            .any(|take| take.batch.as_deref() == Some("20261205_a") && take.prompt_path.is_some()));
        assert!(listed
            .iter()
            .any(|take| take.rel_path == "job_old/take.mp4"));
        assert!(listed.iter().any(|take| take.rel_path == "dump.mp4"));
    }
}
