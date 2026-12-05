//! #179 / #190: ComfyUI の `/ws` から生成の進捗を受け取る。
//!
//! `/queue` と `/history` のポーリングだけでは「いま何の工程か」「どこまで進んだか」
//! が分からない。ComfyUI は WebSocket で次を配るので、その 1 本だけを読む。
//!
//! | メッセージ | 用途 |
//! |---|---|
//! | `executing` | 実行中のノード ID（`Prompt executed` では null） |
//! | `progress` | ステップ（`value` / `max`）とノード ID |
//! | `execution_cached` | 再利用（キャッシュ）されたノード |
//! | `executed` | 終わったノード |
//! | `execution_error` | 失敗したノードと例外 |
//! | `execution_interrupted` | 中断 |
//! | `status` | キューの残件数（`queue_remaining`） |
//! | バイナリ | `b_preview`（生成中フレーム。4+4 バイトのヘッダー付き） |
//!
//! 接続は **best effort**。`/ws` が使えない環境でもポーリング（`h3.rs`）は
//! そのまま動き、工程・ステップは不明として不確定バーになる（#179 の維持）。
//!
//! メッセージの解釈は [`WsState`] に閉じ込め、ネットワーク無しでテストする。

use std::collections::HashMap;
use std::net::TcpStream;
use std::time::Duration;

use serde_json::Value;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

/// 読み取りの待ち時間。ジョブの終了確認を挟める程度に短くする。
pub const READ_TIMEOUT: Duration = Duration::from_millis(250);

/// プレビューの上限。壊れた / 巨大なフレームで UI を固めない。
const MAX_PREVIEW_BYTES: usize = 1_500_000;

/// `/ws` の 1 メッセージを解釈したもの。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WsEvent {
    /// `executing`。`None` は「プロンプト全体が終わった」。
    Executing { node: Option<String> },
    /// `progress`。
    Progress {
        step: u32,
        total: u32,
        node: Option<String>,
    },
    /// `execution_cached`（再利用されたノード）。
    Cached { nodes: Vec<String> },
    /// `executed`（ノードの完了）。
    Executed { node: String },
    /// `execution_error`。
    Failure {
        node: Option<String>,
        node_type: Option<String>,
        message: Option<String>,
    },
    /// `execution_interrupted`。
    Interrupted,
    /// `status` の `queue_remaining`。
    QueueRemaining { remaining: u32 },
    /// 生成中のプレビュー（バイナリ）。
    Preview { data_url: String },
}

/// 送信したワークフロー（API 形式）から作るノード表。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WorkflowNodes {
    /// ノード ID → `class_type`。
    pub names: HashMap<String, String>,
    /// ワークフローに含まれるノード数（工程の分母）。
    pub total: u32,
}

/// ワークフロー JSON（`{ "<id>": { "class_type": "...", ... } }`）からノード表を作る。
///
/// サーバーへ問い合わせず、送信した JSON だけで済ませる（往復を増やさない）。
pub fn workflow_nodes(template: &Value) -> WorkflowNodes {
    let Some(object) = template.as_object() else {
        return WorkflowNodes::default();
    };
    let mut names = HashMap::new();
    for (id, node) in object {
        if let Some(class_type) = node.get("class_type").and_then(Value::as_str) {
            names.insert(id.clone(), class_type.to_string());
        }
    }
    WorkflowNodes {
        total: object.len() as u32,
        names,
    }
}

/// ノード ID を `class_type` にする。分からなければ `ノード <id>`。
pub fn node_label(nodes: &WorkflowNodes, id: &str) -> String {
    nodes
        .names
        .get(id)
        .cloned()
        .unwrap_or_else(|| format!("ノード {id}"))
}

/// `/ws` の状態機械。
///
/// 受信したイベントを順に適用するだけで、表示に必要な値がそろう。
/// `executing` のノード ID は送信済みワークフローの `class_type` に変換し、
/// `execution_cached` の件数は「再利用」として残す。
#[derive(Debug)]
pub struct WsState {
    nodes: WorkflowNodes,
    current: Option<String>,
    executed: u32,
    cached_count: u32,
    step: Option<u32>,
    step_total: Option<u32>,
    queue_remaining: Option<u32>,
    failure: Option<WsFailure>,
    finished: bool,
}

/// `execution_error` の要約。UI はそのまま出す。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsFailure {
    pub node: Option<String>,
    /// ノード ID（分かるとき）。失敗の特定に使う。
    pub node_id: Option<String>,
    pub message: String,
}

impl WsState {
    pub fn new(nodes: WorkflowNodes) -> Self {
        Self {
            nodes,
            current: None,
            executed: 0,
            cached_count: 0,
            step: None,
            step_total: None,
            queue_remaining: None,
            failure: None,
            finished: false,
        }
    }

    /// イベントを適用し、表示が変わったら `true`。
    pub fn apply(&mut self, event: &WsEvent) -> bool {
        match event {
            WsEvent::Executing { node } => {
                match node {
                    Some(id) => {
                        if self.current.as_deref() != Some(id) {
                            self.current = Some(id.clone());
                            self.executed = self.executed.saturating_add(1);
                        }
                    }
                    None => {
                        self.current = None;
                        self.finished = true;
                    }
                }
                true
            }
            WsEvent::Progress { step, total, node } => {
                if let Some(id) = node {
                    if self.current.as_deref() != Some(id) {
                        self.current = Some(id.clone());
                    }
                }
                let clamped = (*step).min(*total);
                let changed = self.step != Some(clamped) || self.step_total != Some(*total);
                self.step = Some(clamped);
                self.step_total = Some(*total);
                changed
            }
            WsEvent::Cached { nodes } => {
                let changed = self.cached_count != nodes.len() as u32;
                self.cached_count = nodes.len() as u32;
                changed
            }
            WsEvent::Executed { .. } => false,
            WsEvent::Failure {
                node,
                node_type,
                message,
            } => {
                let node_id = node.clone();
                let label = match node_type {
                    Some(class_type) => class_type.clone(),
                    None => node
                        .as_deref()
                        .map(|id| node_label(&self.nodes, id))
                        .unwrap_or_else(|| "不明なノード".to_string()),
                };
                self.failure = Some(WsFailure {
                    node: Some(label),
                    node_id,
                    message: message
                        .clone()
                        .unwrap_or_else(|| "ComfyUI が理由を返さずに失敗しました".to_string()),
                });
                self.finished = true;
                true
            }
            WsEvent::Interrupted => {
                self.finished = true;
                true
            }
            WsEvent::QueueRemaining { remaining } => {
                let changed = self.queue_remaining != Some(*remaining);
                self.queue_remaining = Some(*remaining);
                changed
            }
            WsEvent::Preview { .. } => true,
        }
    }

    pub fn failure(&self) -> Option<&WsFailure> {
        self.failure.as_ref()
    }

    pub fn step(&self) -> Option<u32> {
        self.step
    }

    pub fn step_total(&self) -> Option<u32> {
        self.step_total
    }

    pub fn node_id(&self) -> Option<&str> {
        self.current.as_deref()
    }

    pub fn node_name(&self) -> Option<String> {
        self.current
            .as_deref()
            .map(|id| node_label(&self.nodes, id))
    }

    /// 工程の位置（1 始まり）。再利用ノードも「済み」として数える。
    pub fn node_index(&self) -> Option<u32> {
        self.current.as_ref()?;
        Some(self.cached_count + self.executed)
    }

    pub fn node_total(&self) -> Option<u32> {
        (self.nodes.total > 0).then_some(self.nodes.total)
    }

    pub fn cached_count(&self) -> u32 {
        self.cached_count
    }

    pub fn queue_remaining(&self) -> Option<u32> {
        self.queue_remaining
    }
}

/// `execution_error` を UI 用の 1 文にする。
pub fn failure_message(failure: &WsFailure) -> String {
    let where_ = match (&failure.node, &failure.node_id) {
        (Some(name), Some(id)) => format!("{name} / ノード {id}"),
        (Some(name), None) => name.clone(),
        (None, Some(id)) => format!("ノード {id}"),
        (None, None) => "不明なノード".to_string(),
    };
    format!(
        "ComfyUI で生成に失敗しました（{where_}）: {}",
        summarize(&failure.message)
    )
}

/// 例外メッセージの要約（先頭 200 文字）。
pub fn summarize(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "（メッセージなし）".to_string();
    }
    const LIMIT: usize = 200;
    let mut out: String = trimmed.chars().take(LIMIT).collect();
    if trimmed.chars().count() > LIMIT {
        out.push('…');
    }
    out
}

/// テキストメッセージを解釈する。対象外・別ジョブなら `None`。
///
/// `prompt_id` が入っていれば一致するものだけ（別ジョブの進捗を混ぜない）。
/// 古い ComfyUI は付けないので、その場合は接続中の 1 本として扱う。
pub fn parse_event(message: &str, prompt_id: &str) -> Option<WsEvent> {
    let value: Value = serde_json::from_str(message).ok()?;
    let kind = value.get("type").and_then(Value::as_str)?;
    let data = value.get("data");

    // `status` は prompt_id を持たない（全体のキュー残件数）。
    if kind == "status" {
        let remaining = data
            .and_then(|data| data.get("status"))
            .and_then(|status| status.get("exec_info"))
            .and_then(|info| info.get("queue_remaining"))
            .and_then(Value::as_u64)? as u32;
        return Some(WsEvent::QueueRemaining { remaining });
    }

    if let Some(id) = data
        .and_then(|data| data.get("prompt_id"))
        .and_then(Value::as_str)
    {
        if id != prompt_id {
            return None;
        }
    }

    match kind {
        "executing" => {
            let node = data
                .and_then(|data| data.get("node"))
                .and_then(Value::as_str)
                .map(str::to_string);
            Some(WsEvent::Executing { node })
        }
        "progress" => {
            let step = data?.get("value").and_then(Value::as_u64)? as u32;
            let total = data?.get("max").and_then(Value::as_u64)? as u32;
            if total == 0 {
                return None;
            }
            let node = data
                .and_then(|data| data.get("node"))
                .and_then(Value::as_str)
                .map(str::to_string);
            Some(WsEvent::Progress {
                step: step.min(total),
                total,
                node,
            })
        }
        "execution_cached" => {
            let nodes = data
                .and_then(|data| data.get("nodes"))
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            Some(WsEvent::Cached { nodes })
        }
        "executed" => {
            let node = data?.get("node").and_then(Value::as_str)?.to_string();
            Some(WsEvent::Executed { node })
        }
        "execution_error" => {
            let data = data?;
            let node = node_id(data);
            let node_type = data
                .get("node_type")
                .and_then(Value::as_str)
                .map(str::to_string);
            let message = ["exception_message", "message"]
                .iter()
                .find_map(|key| data.get(*key).and_then(Value::as_str))
                .map(str::to_string);
            Some(WsEvent::Failure {
                node,
                node_type,
                message,
            })
        }
        "execution_interrupted" => Some(WsEvent::Interrupted),
        _ => None,
    }
}

/// `node_id` は文字列でも数値でも返る版がある。
fn node_id(data: &Value) -> Option<String> {
    let value = data.get("node_id")?;
    if let Some(text) = value.as_str() {
        (!text.is_empty()).then(|| text.to_string())
    } else {
        value.as_u64().map(|number| number.to_string())
    }
}

/// バイナリのプレビュー（先頭 4 バイト: イベント種別、次の 4 バイト: 画像種別）。
///
/// 種別 1 が JPEG、2 が PNG。プレビュー以外・壊れたフレームは `None`。
pub fn parse_preview(payload: &[u8]) -> Option<String> {
    if payload.len() < 9 || payload.len() > MAX_PREVIEW_BYTES {
        return None;
    }
    let event = u32::from_be_bytes(payload.get(..4)?.try_into().ok()?);
    // 1 = PREVIEW_IMAGE（それ以外のバイナリイベントは使わない）。
    if event != 1 {
        return None;
    }
    let format = u32::from_be_bytes(payload.get(4..8)?.try_into().ok()?);
    let mime = match format {
        1 => "image/jpeg",
        2 => "image/png",
        _ => return None,
    };
    let bytes = payload.get(8..)?;
    Some(format!(
        "data:{mime};base64,{}",
        crate::templates::base64_encode(bytes)
    ))
}

/// 1 ステップあたりの所要から残り時間を出す。
///
/// 最初の `progress` で「開始から 1 ステップ目まで」を実測し、以後は前回からの
/// 差分を **移動平均**（直近 5 ステップ）にする。値は必ず「目安」として出す。
#[derive(Debug, Default)]
pub struct StepEta {
    samples: Vec<f64>,
    last: Option<(u32, u32)>,
    last_elapsed: f64,
}

impl StepEta {
    pub fn new() -> Self {
        Self::default()
    }

    /// 進捗を記録し、残り秒の目安を返す（ステップ不明なら `None`）。
    ///
    /// `elapsed_secs` は「最初のノードの実行が始まってから」の秒数。
    pub fn observe(&mut self, step: u32, total: u32, elapsed_secs: f64) -> Option<u64> {
        if total == 0 || step == 0 {
            return None;
        }
        let step = step.min(total);
        let elapsed = elapsed_secs.max(0.0);
        if let Some((previous_step, previous_total)) = self.last {
            if previous_total == total && step > previous_step {
                let delta = elapsed - self.last_elapsed;
                let per_step = delta / f64::from(step - previous_step);
                self.push(per_step);
            }
        } else if elapsed > 0.0 {
            // 1 ステップ目の実測（開始 → 最初の progress）。
            self.push(elapsed);
        }
        self.last = Some((step, total));
        self.last_elapsed = elapsed;
        let average = self.average()?;
        let remaining = f64::from(total - step);
        Some((average * remaining).round() as u64)
    }

    fn push(&mut self, seconds: f64) {
        if !(0.05..=3_600.0).contains(&seconds) || !seconds.is_finite() {
            return;
        }
        self.samples.push(seconds);
        if self.samples.len() > 5 {
            self.samples.remove(0);
        }
    }

    pub fn average(&self) -> Option<f64> {
        (!self.samples.is_empty())
            .then(|| self.samples.iter().sum::<f64>() / self.samples.len() as f64)
    }
}

/// `http://…` の ComfyUI URL を `/ws?clientId=…` の WebSocket URL にする。
pub fn websocket_url(base: &str, client_id: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    let socket = base
        .strip_prefix("http://")
        .map(|rest| format!("ws://{rest}"))
        .unwrap_or_else(|| base.to_string());
    format!("{socket}/ws?clientId={client_id}")
}

/// `/ws` へ繋ぐ。失敗したら `Err`（呼び出し側はポーリングだけ続ける）。
pub fn connect(base: &str) -> Result<WebSocket<MaybeTlsStream<TcpStream>>, String> {
    let client_id = crate::comfy::new_client_id();
    let url = websocket_url(base, &client_id);
    let (mut socket, _) = tungstenite::connect(url.as_str())
        .map_err(|error| format!("/ws に接続できません: {error}"))?;
    // 読み取りを短く区切り、呼び出し側がジョブの終了を確認できるようにする。
    if let MaybeTlsStream::Plain(stream) = socket.get_mut() {
        let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
    }
    Ok(socket)
}

/// 1 メッセージ読む。タイムアウトなら `Ok(None)`。
///
/// ping には pong を返す（ComfyUI 側の keep-alive を切らない）。
pub fn read_event(
    socket: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    prompt_id: &str,
) -> Result<Option<WsEvent>, String> {
    loop {
        match socket.read() {
            Ok(Message::Text(text)) => {
                if let Some(event) = parse_event(text.as_str(), prompt_id) {
                    return Ok(Some(event));
                }
            }
            Ok(Message::Binary(payload)) => {
                if let Some(data_url) = parse_preview(payload.as_ref()) {
                    return Ok(Some(WsEvent::Preview { data_url }));
                }
            }
            Ok(Message::Ping(payload)) => {
                let _ = socket.send(Message::Pong(payload));
            }
            Ok(Message::Close(_)) => return Err("ComfyUI の /ws が閉じました".to_string()),
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                return Ok(None);
            }
            Err(error) => return Err(format!("ComfyUI の /ws を読めません: {error}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn workflow() -> WorkflowNodes {
        workflow_nodes(&json!({
            "1": { "class_type": "CheckpointLoaderSimple" },
            "2": { "class_type": "KSampler" },
            "3": { "class_type": "VAEDecode" },
            "4": { "class_type": "SaveVideo" }
        }))
    }

    #[test]
    fn maps_node_ids_to_class_types_from_the_submitted_workflow() {
        let nodes = workflow();
        assert_eq!(nodes.total, 4);
        assert_eq!(node_label(&nodes, "2"), "KSampler");
        assert_eq!(node_label(&nodes, "99"), "ノード 99");
        assert_eq!(workflow_nodes(&json!([])).total, 0);
    }

    #[test]
    fn runs_start_executing_progress_executed_and_done() {
        let mut state = WsState::new(workflow());
        assert_eq!(
            parse_event(
                r#"{"type":"execution_start","data":{"prompt_id":"p1"}}"#,
                "p1"
            ),
            None
        );

        assert!(state.apply(
            &parse_event(
                r#"{"type":"executing","data":{"node":"2","prompt_id":"p1"}}"#,
                "p1"
            )
            .unwrap()
        ));
        assert_eq!(state.node_name().as_deref(), Some("KSampler"));
        assert_eq!(state.node_index(), Some(1));

        assert!(state.apply(
            &parse_event(
                r#"{"type":"progress","data":{"value":2,"max":4,"node":"2","prompt_id":"p1"}}"#,
                "p1"
            )
            .unwrap()
        ));
        assert_eq!(state.step(), Some(2));
        assert_eq!(state.step_total(), Some(4));

        // 同じノードの executed では工程を進めない。
        assert!(!state.apply(
            &parse_event(
                r#"{"type":"executed","data":{"node":"2","prompt_id":"p1"}}"#,
                "p1"
            )
            .unwrap()
        ));

        state.apply(
            &parse_event(
                r#"{"type":"executing","data":{"node":"3","prompt_id":"p1"}}"#,
                "p1",
            )
            .unwrap(),
        );
        assert_eq!(state.node_name().as_deref(), Some("VAEDecode"));
        assert_eq!(state.node_index(), Some(2));

        state.apply(
            &parse_event(
                r#"{"type":"executing","data":{"node":null,"prompt_id":"p1"}}"#,
                "p1",
            )
            .unwrap(),
        );
        assert!(state.finished);
        assert_eq!(state.node_name(), None);
    }

    #[test]
    fn counts_cached_nodes_as_reused() {
        let mut state = WsState::new(workflow());
        let event = parse_event(
            r#"{"type":"execution_cached","data":{"nodes":["1","3"],"prompt_id":"p1"}}"#,
            "p1",
        )
        .unwrap();
        assert_eq!(
            event,
            WsEvent::Cached {
                nodes: vec!["1".to_string(), "3".to_string()]
            }
        );
        state.apply(&event);
        assert_eq!(state.cached_count(), 2);
        // 再利用の分も工程の位置に含める（2 済み → 次の実行は 3/4）。
        state.apply(
            &parse_event(
                r#"{"type":"executing","data":{"node":"2","prompt_id":"p1"}}"#,
                "p1",
            )
            .unwrap(),
        );
        assert_eq!(state.node_index(), Some(3));
        assert_eq!(state.node_total(), Some(4));
    }

    #[test]
    fn turns_execution_errors_into_a_node_name_and_summary() {
        let mut state = WsState::new(workflow());
        let event = parse_event(
            r#"{"type":"execution_error","data":{"node_id":2,"node_type":"KSampler","exception_message":"CUDA out of memory","prompt_id":"p1"}}"#,
            "p1",
        )
        .unwrap();
        state.apply(&event);
        let failure = state.failure().unwrap();
        assert_eq!(failure.node.as_deref(), Some("KSampler"));
        assert_eq!(failure.node_id.as_deref(), Some("2"));
        let message = failure_message(failure);
        assert!(message.contains("KSampler"));
        assert!(message.contains("ノード 2"));
        assert!(message.contains("CUDA out of memory"));
    }

    #[test]
    fn falls_back_to_the_node_id_when_the_type_is_missing() {
        let mut state = WsState::new(workflow());
        state.apply(
            &parse_event(
                r#"{"type":"execution_error","data":{"node_id":"4","exception_message":"boom","prompt_id":"p1"}}"#,
                "p1",
            )
            .unwrap(),
        );
        let message = failure_message(state.failure().unwrap());
        assert!(message.contains("SaveVideo"));
        assert!(message.contains("boom"));
    }

    #[test]
    fn filters_messages_for_other_prompts() {
        assert_eq!(
            parse_event(
                r#"{"type":"progress","data":{"value":1,"max":4,"prompt_id":"p2"}}"#,
                "p1"
            ),
            None
        );
        assert_eq!(
            parse_event(r#"{"type":"progress","data":{"value":1,"max":0}}"#, "p1"),
            None
        );
        assert_eq!(parse_event("not json", "p1"), None);
    }

    #[test]
    fn reads_queue_remaining_and_ignores_unknown_messages() {
        assert_eq!(
            parse_event(
                r#"{"type":"status","data":{"status":{"exec_info":{"queue_remaining":2}}}}"#,
                "p1"
            ),
            Some(WsEvent::QueueRemaining { remaining: 2 })
        );
        assert_eq!(parse_event(r#"{"type":"b_preview"}"#, "p1"), None);
    }

    #[test]
    fn decodes_binary_preview_frames() {
        let mut frame = Vec::new();
        frame.extend_from_slice(&1u32.to_be_bytes());
        frame.extend_from_slice(&1u32.to_be_bytes());
        frame.extend_from_slice(&[0xff, 0xd8, 0xff, 0xd9]);
        let url = parse_preview(&frame).unwrap();
        assert!(url.starts_with("data:image/jpeg;base64,"));

        // プレビュー以外・短すぎるフレーム・未知の画像種別は捨てる。
        assert_eq!(parse_preview(&frame[4..]), None);
        assert_eq!(parse_preview(&[1, 2, 3]), None);
        let mut unknown = frame.clone();
        unknown[7] = 9;
        assert_eq!(parse_preview(&unknown), None);
    }

    #[test]
    fn estimates_the_remaining_time_from_the_first_step_then_averages() {
        let mut eta = StepEta::new();
        // 1 ステップ目に 10 秒 → 残り 3 ステップで 30 秒。
        assert_eq!(eta.observe(1, 4, 10.0), Some(30));
        // 2 ステップ目は 8.5 秒 → 平均 9.25 秒 × 残り 2 = 18.5 → 19 秒。
        assert_eq!(eta.observe(2, 4, 18.5), Some(19));
        // 最後のステップは 0 秒。
        assert_eq!(eta.observe(4, 4, 36.0), Some(0));
        assert_eq!(eta.observe(0, 4, 36.0), None);
    }

    #[test]
    fn builds_the_websocket_url() {
        assert_eq!(
            websocket_url("http://127.0.0.1:8188/", "abc"),
            "ws://127.0.0.1:8188/ws?clientId=abc"
        );
    }
}
