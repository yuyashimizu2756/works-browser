//! #179: ComfyUI の `/ws` から生成のステップ進捗を受け取る。
//!
//! `/queue` と `/history` のポーリングだけでは「いま何ステップ目か」が分からない。
//! ComfyUI は `{"type":"progress","data":{"value":2,"max":4,"prompt_id":"…"}}`
//! を WebSocket で配るので、その 1 本だけを読む。
//!
//! - 接続は **best effort**。`/ws` が使えない環境でもポーリング（`h3.rs`）は
//!   そのまま動き、ステップは不明として不確定バーになる。
//! - TLS は使わない（設定の ComfyUI は `http://` のみ）。`ws://` にだけ繋ぐ。
//! - 読み取りは短いタイムアウト付きで、呼び出し側がジョブの終了を確認しながら回す。

use std::net::TcpStream;
use std::time::Duration;

use serde_json::Value;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

/// 読み取りの待ち時間。ジョブの終了確認を挟める程度に短くする。
pub const READ_TIMEOUT: Duration = Duration::from_millis(250);

/// `/ws` の `progress` から読んだステップ。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StepProgress {
    pub step: u32,
    pub total: u32,
}

/// `progress` メッセージを解釈する。
///
/// - `prompt_id` が入っていれば一致するものだけ（別ジョブの進捗を混ぜない）。
/// - 古い ComfyUI は `prompt_id` を付けないので、その場合は接続中の 1 本として扱う。
/// - `max` が 0 のメッセージは捨てる（0 除算・空バーを避ける）。
pub fn parse_progress(message: &str, prompt_id: &str) -> Option<StepProgress> {
    let value: Value = serde_json::from_str(message).ok()?;
    if value.get("type").and_then(Value::as_str) != Some("progress") {
        return None;
    }
    let data = value.get("data")?;
    if let Some(id) = data.get("prompt_id").and_then(Value::as_str) {
        if id != prompt_id {
            return None;
        }
    }
    let step = data.get("value").and_then(Value::as_u64)? as u32;
    let total = data.get("max").and_then(Value::as_u64)? as u32;
    if total == 0 {
        return None;
    }
    Some(StepProgress {
        step: step.min(total),
        total,
    })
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
pub fn read_step(
    socket: &mut WebSocket<MaybeTlsStream<TcpStream>>,
    prompt_id: &str,
) -> Result<Option<StepProgress>, String> {
    loop {
        match socket.read() {
            Ok(Message::Text(text)) => {
                if let Some(progress) = parse_progress(text.as_str(), prompt_id) {
                    return Ok(Some(progress));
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

    #[test]
    fn reads_progress_for_the_matching_prompt() {
        let message = r#"{"type":"progress","data":{"value":2,"max":4,"prompt_id":"p1"}}"#;
        assert_eq!(
            parse_progress(message, "p1"),
            Some(StepProgress { step: 2, total: 4 })
        );
        assert_eq!(parse_progress(message, "p2"), None);
    }

    #[test]
    fn ignores_other_messages_and_empty_totals() {
        assert_eq!(
            parse_progress(r#"{"type":"executing","data":{"node":"1"}}"#, "p1"),
            None
        );
        assert_eq!(
            parse_progress(
                r#"{"type":"progress","data":{"value":1,"max":0,"prompt_id":"p1"}}"#,
                "p1"
            ),
            None
        );
        assert_eq!(parse_progress("not json", "p1"), None);
    }

    #[test]
    fn accepts_old_messages_without_a_prompt_id_and_clamps_the_step() {
        assert_eq!(
            parse_progress(r#"{"type":"progress","data":{"value":9,"max":4}}"#, "p1"),
            Some(StepProgress { step: 4, total: 4 })
        );
    }

    #[test]
    fn builds_the_websocket_url() {
        assert_eq!(
            websocket_url("http://127.0.0.1:8188/", "abc"),
            "ws://127.0.0.1:8188/ws?clientId=abc"
        );
    }
}
