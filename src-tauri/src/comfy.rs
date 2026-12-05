//! #73: ComfyUI 連携。
//!
//! 画像の生成情報（PNG の `workflow` / `prompt`）を使って、次の 2 つを行う。
//!
//! 1. **ComfyUI へ**: `workflow`（UI 形式）を設定の workflows フォルダへ
//!    `<name>.json` として保存し、`http://<設定URL>/?workflow=<name>` を既定の
//!    ブラウザで開く。`workflow` が無ければ API 形式の JSON を返し、UI が
//!    クリップボードへコピーする（ComfyUI に貼り付けて読み込む）。
//! 2. **この設定で再実行**: API 形式の `prompt` を `POST {url}/prompt` に送る。
//!
//! 接続先は `config.json` の `comfy_url` だけを使い、UI から任意の URL は受け取らない。
//! ローカルの ComfyUI（`http://127.0.0.1:8188`）を想定するので TLS は使わない。

use std::io::Write;
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::commands::AppState;
use crate::config::{self, AppConfig};
use crate::index::db;
use crate::meta::GenerationMeta;

/// HTTP のタイムアウト。プロンプトの送信は少し待つ。
pub(crate) const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
/// #136: 接続状態の確認（`GET /system_stats`）のタイムアウト。
/// 設定画面を開いたときに待たされないよう、プロンプト送信より短くする。
const STATUS_TIMEOUT: Duration = Duration::from_secs(2);
/// エラー本文を UI に出す長さの上限。
const MAX_DETAIL_CHARS: usize = 400;
/// workflow ファイル名の上限（拡張子を除く）。
const MAX_WORKFLOW_STEM_CHARS: usize = 120;

/// 「ComfyUI へ」の結果。
#[derive(Debug, Clone, Serialize)]
pub struct ComfyExport {
    /// `workflow`（保存してブラウザで開いた）| `api`（コピー用の JSON を返す）。
    pub mode: String,
    /// 保存した workflow のフルパス（`mode = workflow`）。
    pub path: Option<String>,
    /// 開いた / 開く URL。
    pub url: Option<String>,
    /// `mode = api` のとき、クリップボードへコピーする API JSON。
    pub api_prompt: Option<String>,
    /// 元のファイル名。
    pub file_name: String,
    /// UI に表示する案内。
    pub message: String,
}

/// 「この設定で再実行」の結果。
#[derive(Debug, Clone, Serialize)]
pub struct ComfyQueueResult {
    /// ComfyUI の `prompt_id`（履歴 / キューの識別子）。
    pub prompt_id: String,
    /// キュー番号（返らない版もある）。
    pub number: Option<i64>,
    /// 送信先（`POST /prompt`）。
    pub url: String,
}

/// 接続確認（`GET /system_stats`）の結果。
#[derive(Debug, Clone, Serialize)]
pub struct ComfyStatus {
    pub ok: bool,
    /// 失敗の種類（`ok` / `refused` / `timeout` / `dns` / `empty_url` /
    /// `invalid_url` / `http` / `error`）。UI は理由の表示に使う。
    pub kind: String,
    /// 確認した URL。
    pub url: String,
    /// `system.comfyui_version`（取れれば）。
    pub version: Option<String>,
    /// 日本語の結果メッセージ。
    pub message: String,
}

/// 「ComfyUI へ」で行う操作。
#[derive(Debug, Clone, PartialEq)]
pub enum ExportAction {
    /// workflow を保存してブラウザで開く。
    Workflow { path: PathBuf, url: String },
    /// API 形式を UI に返してコピーしてもらう。
    Api { prompt: String },
}

/// 設定の URL を検証して、末尾 `/` の無いベース URL にする。
pub fn normalize_base(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(
            "ComfyUI の URL が設定されていません（設定 → ComfyUI で指定してください）".to_string(),
        );
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(
            "ComfyUI の URL に空白や制御文字が含まれています（例: http://127.0.0.1:8188）"
                .to_string(),
        );
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") {
        return Err(
            "https の ComfyUI には未対応です。http:// の URL を設定してください".to_string(),
        );
    }
    let Some(rest) = lower.strip_prefix("http://") else {
        return Err(
            "ComfyUI の URL は http:// で始まるアドレスを設定してください（例: http://127.0.0.1:8188）"
                .to_string(),
        );
    };
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() {
        return Err(
            "ComfyUI の URL にホスト名がありません（例: http://127.0.0.1:8188）".to_string(),
        );
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

/// `GET /system_stats` の URL。
pub fn system_stats_url(base: &str) -> String {
    format!("{base}/system_stats")
}

/// `POST /prompt` の URL。
pub fn prompt_url(base: &str) -> String {
    format!("{base}/prompt")
}

/// workflow を開く URL（`?workflow=<name>`）。
pub fn workflow_url(base: &str, name: &str) -> String {
    format!("{base}/?workflow={}", encode_query(name))
}

/// workflow のファイル名（拡張子なし）。Windows の禁止文字を `_` に置き換える。
pub fn workflow_stem(file_name: &str) -> String {
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(file_name);
    let mut out = String::new();
    for ch in stem.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            out.push('_');
        } else {
            out.push(ch);
        }
        if out.chars().count() >= MAX_WORKFLOW_STEM_CHARS {
            break;
        }
    }
    let out = out.trim().trim_end_matches('.').trim().to_string();
    if out.is_empty() {
        "workflow".to_string()
    } else {
        out
    }
}

/// 設定と生成情報から「ComfyUI へ」の操作を決める（ファイル書き込みはしない）。
pub fn export_action(
    config: &AppConfig,
    file_name: &str,
    meta: &GenerationMeta,
) -> Result<ExportAction, String> {
    let base = normalize_base(&config.comfy_url)?;

    if let Some(workflow) = meta.workflow_json.as_deref() {
        let dir = config.comfy_workflows_dir.trim();
        if dir.is_empty() {
            return Err(
                "workflow の保存先が未設定です（設定 → ComfyUI の「workflows フォルダ」に ComfyUI の user/default/workflows を指定してください）"
                    .to_string(),
            );
        }
        if serde_json::from_str::<Value>(workflow)
            .ok()
            .is_none_or(|value| !value.is_object())
        {
            return Err("workflow の JSON が壊れているため保存できません".to_string());
        }
        let stem = workflow_stem(file_name);
        return Ok(ExportAction::Workflow {
            path: Path::new(dir).join(format!("{stem}.json")),
            url: workflow_url(&base, &stem),
        });
    }

    if let Some(prompt) = meta.api_prompt.as_deref() {
        return Ok(ExportAction::Api {
            prompt: prompt.to_string(),
        });
    }

    Err("この画像には ComfyUI で開ける workflow / API プロンプトがありません".to_string())
}

/// workflow の JSON を `<name>.json` として書く（一時ファイル経由）。
pub fn write_workflow_file(path: &Path, json: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            format!(
                "workflow の保存先を作成できません（{}）: {error}",
                parent.display()
            )
        })?;
    }
    let temp = path.with_extension("json.tmp");
    {
        let mut file = std::fs::File::create(&temp)
            .map_err(|error| format!("workflow を保存できません（{}）: {error}", temp.display()))?;
        file.write_all(json.as_bytes())
            .map_err(|error| format!("workflow を保存できません（{}）: {error}", temp.display()))?;
    }
    // Windows の rename は既存ファイルを置き換えられない
    if path.exists() {
        std::fs::remove_file(path)
            .map_err(|error| format!("古い workflow を置き換えられません: {error}"))?;
    }
    std::fs::rename(&temp, path)
        .map_err(|error| format!("workflow を保存できません（{}）: {error}", path.display()))
}

/// `GET /system_stats` で接続を確認する（保存済みの設定を使う）。
pub fn check(config: &AppConfig) -> ComfyStatus {
    check_url(&config.comfy_url)
}

/// `GET /system_stats` で接続を確認する。
///
/// #136: 設定画面の入力中の URL も確認できるように、URL を引数で受け取る。
/// ここでは保存はせず、接続確認だけを行う。
pub fn check_url(url: &str) -> ComfyStatus {
    let shown = url.trim().to_string();
    let base = match normalize_base(url) {
        Ok(base) => base,
        Err(message) => {
            let kind = if url.trim().is_empty() {
                "empty_url"
            } else {
                "invalid_url"
            };
            return ComfyStatus {
                ok: false,
                kind: kind.to_string(),
                url: shown,
                version: None,
                message,
            };
        }
    };
    let endpoint = system_stats_url(&base);

    match http_get_with_timeout(&endpoint, STATUS_TIMEOUT) {
        Ok(response) => {
            let status = response.status;
            let body = response.body;
            // 4xx / 5xx は http_status_as_error(false) で Ok として返るので、
            // ここで ureq 2 の Error::Status と同じ扱いにする
            if is_http_error(status) {
                return ComfyStatus {
                    ok: false,
                    kind: "http".to_string(),
                    url: endpoint,
                    version: None,
                    message: format!(
                        "ComfyUI が応答しましたがエラーです（HTTP {status}）: {}",
                        error_detail(&body)
                    ),
                };
            }
            let version = comfy_version(&body);
            let message = match &version {
                Some(version) => format!("接続できました（ComfyUI {version}）"),
                None => "接続できました（/system_stats が応答しました）".to_string(),
            };
            ComfyStatus {
                ok: true,
                kind: "ok".to_string(),
                url: endpoint,
                version,
                message,
            }
        }
        Err(error) => {
            let kind = error.kind();
            ComfyStatus {
                ok: false,
                kind: kind.to_string(),
                url: endpoint.clone(),
                version: None,
                message: status_transport_message(kind, &endpoint, error.message()),
            }
        }
    }
}

/// API 形式のプロンプトを `POST /prompt` に送る。
pub fn queue(config: &AppConfig, api_prompt: &str) -> Result<ComfyQueueResult, String> {
    let base = normalize_base(&config.comfy_url)?;
    let prompt: Value = serde_json::from_str(api_prompt)
        .map_err(|_| "API 形式のプロンプトが壊れているため送信できません".to_string())?;
    if !crate::meta::looks_like_api_prompt(&prompt) {
        return Err(
            "ComfyUI の API 形式ではないため送信できません（workflow は「ComfyUI へ」で開いてください）"
                .to_string(),
        );
    }

    let endpoint = prompt_url(&base);
    let body = serde_json::json!({
        "prompt": prompt,
        "client_id": new_client_id(),
    })
    .to_string();

    let result = http_post_json(&endpoint, &body);

    match result {
        Ok(response) => {
            let status = response.status;
            let text = response.body;
            if is_http_error(status) {
                Err(status_message(status, &text))
            } else {
                parse_prompt_response(&endpoint, &text)
            }
        }
        Err(error) => Err(error.message().to_string()),
    }
}

/// 4xx / 5xx を HTTP エラーとして扱う（ureq 2 の `Error::Status` と同じ範囲）。
pub(crate) fn is_http_error(status: u16) -> bool {
    (400..600).contains(&status)
}

/// 接続できなかったときの日本語メッセージ。ureq のエラー型をここで文字列に変換する。
fn transport_message(endpoint: &str, error: &ureq::Error) -> String {
    transport_message_text(endpoint, &error.to_string())
}

/// #136: 接続確認の失敗を UI が区別できる種類に分ける。
fn classify_error(error: &ureq::Error) -> &'static str {
    match error {
        ureq::Error::Timeout(_) => "timeout",
        ureq::Error::HostNotFound => "dns",
        ureq::Error::Io(io) => classify_io_error(io),
        _ => "error",
    }
}

fn classify_io_error(error: &std::io::Error) -> &'static str {
    use std::io::ErrorKind;

    match error.kind() {
        ErrorKind::ConnectionRefused
        | ErrorKind::ConnectionReset
        | ErrorKind::ConnectionAborted
        | ErrorKind::HostUnreachable
        | ErrorKind::NetworkUnreachable
        | ErrorKind::NetworkDown
        // ポート 0 など「接続先が存在しない」アドレスは OS が即座に拒否する
        | ErrorKind::AddrNotAvailable => return "refused",
        ErrorKind::TimedOut | ErrorKind::WouldBlock => return "timeout",
        ErrorKind::NotFound => return "dns",
        _ => {}
    }
    // Windows の getaddrinfo は WSAHOST_NOT_FOUND 等を「分類なし」の IO エラーで返す。
    if matches!(
        error.raw_os_error(),
        Some(11001) | Some(11002) | Some(11003) | Some(11004)
    ) {
        return "dns";
    }
    let text = error.to_string().to_ascii_lowercase();
    if text.contains("refused") {
        "refused"
    } else if text.contains("timed out") || text.contains("timeout") {
        "timeout"
    } else if text.contains("no such host")
        || text.contains("name or service not known")
        || text.contains("failed to lookup")
        || text.contains("nodename nor servname")
    {
        "dns"
    } else {
        "error"
    }
}

/// #136: 接続確認の失敗理由を日本語で返す。
fn status_transport_message(kind: &str, endpoint: &str, detail: &str) -> String {
    match kind {
        "refused" => format!(
            "ComfyUI に接続できません（接続拒否）。ComfyUI が起動しているか確認してください（{endpoint}）"
        ),
        "timeout" => format!(
            "ComfyUI に接続できません（タイムアウト）。{} 秒以内に応答がありませんでした（{endpoint}）",
            STATUS_TIMEOUT.as_secs()
        ),
        "dns" => format!(
            "ComfyUI に接続できません（名前解決失敗）。URL のホスト名を確認してください（{endpoint}）"
        ),
        _ => transport_message_text(endpoint, detail),
    }
}

fn transport_message_text(endpoint: &str, detail: &str) -> String {
    format!(
        "ComfyUI に接続できません（{endpoint}）。ComfyUI が起動しているか、URL が正しいか確認してください: {detail}"
    )
}

/// `/prompt` の 200 応答から `prompt_id` を取り出す。
fn parse_prompt_response(endpoint: &str, body: &str) -> Result<ComfyQueueResult, String> {
    let value: Value = serde_json::from_str(body).map_err(|_| {
        format!(
            "ComfyUI の応答を読み取れませんでした（JSON ではありません）: {}",
            summarize(body)
        )
    })?;
    let prompt_id = value
        .get("prompt_id")
        .and_then(|v| v.as_str())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            format!(
                "ComfyUI から prompt_id が返りませんでした: {}",
                error_detail(body)
            )
        })?;
    Ok(ComfyQueueResult {
        prompt_id: prompt_id.to_string(),
        number: value.get("number").and_then(|v| v.as_i64()),
        url: endpoint.to_string(),
    })
}

/// HTTP ステータスごとの日本語メッセージ。
pub(crate) fn status_message(code: u16, body: &str) -> String {
    let detail = error_detail(body);
    match code {
        400 => format!(
            "ComfyUI がリクエストを拒否しました（HTTP 400）。プロンプトの形式やモデル名を確認してください: {detail}"
        ),
        401 | 403 => format!(
            "ComfyUI に拒否されました（HTTP {code}）。認証が必要な設定になっていないか確認してください: {detail}"
        ),
        404 => format!(
            "ComfyUI の API が見つかりません（HTTP 404）。設定の URL（例: http://127.0.0.1:8188）を確認してください: {detail}"
        ),
        500..=599 => format!(
            "ComfyUI 側でエラーが発生しました（HTTP {code}）。ComfyUI のログを確認してください: {detail}"
        ),
        _ => format!("ComfyUI がリクエストを処理できませんでした（HTTP {code}）: {detail}"),
    }
}

/// #179: `node_errors` を「ノード 14: 入力がありません」の形に要約する。
///
/// ComfyUI は `/prompt` の 400 で `node_errors` にノードごとの理由を返す。
/// `error` と併存していても、どのノードが悪いかが分かるように両方載せる。
fn node_errors_summary(value: &Value) -> Option<String> {
    let nodes = value.get("node_errors")?.as_object()?;
    if nodes.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    for (node, info) in nodes {
        let mut messages = Vec::new();
        if let Some(errors) = info.get("errors").and_then(Value::as_array) {
            for error in errors {
                let Some(message) = error
                    .get("message")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|message| !message.is_empty())
                else {
                    continue;
                };
                let details = error
                    .get("details")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                messages.push(if details.is_empty() {
                    message.to_string()
                } else {
                    format!("{message}（{details}）")
                });
            }
        }
        if messages.is_empty() {
            messages.push("入力エラー".to_string());
        }
        let class_type = info
            .get("class_type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let label = if class_type.is_empty() {
            format!("ノード {node}")
        } else {
            format!("ノード {node}（{class_type}）")
        };
        parts.push(format!("{label}: {}", messages.join("、")));
    }
    Some(parts.join(" / "))
}

/// ComfyUI のエラー応答から、読める理由だけを取り出す。
///
/// #179: `error`（HTTP ステータスは呼び出し側の [`status_message`] が付ける）と
/// `node_errors` の要約を両方返す。失敗の理由を UI の同じ場所に出すため。
fn error_detail(body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        let mut parts = Vec::new();
        if let Some(error) = value.get("error") {
            if let Some(message) = error.get("message").and_then(|v| v.as_str()) {
                let details = error.get("details").and_then(|v| v.as_str()).unwrap_or("");
                parts.push(if details.is_empty() {
                    message.to_string()
                } else {
                    format!("{message}（{details}）")
                });
            } else if let Some(message) = error.as_str() {
                parts.push(message.to_string());
            }
        }
        if let Some(summary) = node_errors_summary(&value) {
            parts.push(format!("node_errors: {summary}"));
        }
        if !parts.is_empty() {
            return summarize(&parts.join(" / "));
        }
    }
    summarize(body)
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

/// クエリ用のパーセントエンコード（RFC 3986 の unreserved 以外を %XX に）。
pub(crate) fn encode_query(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// ComfyUI の `client_id`（UUID v4 形式）。WS の振り分けに使うだけなので
/// 暗号学的な乱数は要らず、時刻 + プロセス + プロセス内の乱数から作る。
pub fn new_client_id() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hash, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut first = RandomState::new().build_hasher();
    nanos.hash(&mut first);
    std::process::id().hash(&mut first);
    let a = first.finish();
    let mut second = RandomState::new().build_hasher();
    a.hash(&mut second);
    nanos.rotate_left(17).hash(&mut second);
    let b = second.finish();

    let mut bytes = [0u8; 16];
    bytes[..8].copy_from_slice(&a.to_le_bytes());
    bytes[8..].copy_from_slice(&b.to_le_bytes());
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

/// #123: `check` / `queue` と H3 のジョブが共有する HTTP の生応答。
#[derive(Debug, Clone)]
pub(crate) struct HttpResponse {
    pub status: u16,
    pub body: String,
}

/// #123: バイナリ応答（`/view` の動画ダウンロード用）。
#[derive(Debug, Clone)]
pub(crate) struct HttpBytes {
    pub status: u16,
    pub body: Vec<u8>,
}

/// #123: 接続できなかったときの失敗。日本語メッセージは [`HttpFailure::message`]。
#[derive(Debug, Clone)]
pub(crate) struct HttpFailure {
    kind: &'static str,
    message: String,
}

impl HttpFailure {
    /// #136: 接続状態の UI が使う失敗の種類（`refused` / `timeout` / `dns` / `error`）。
    pub fn kind(&self) -> &'static str {
        self.kind
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

fn failure(endpoint: &str, error: ureq::Error) -> HttpFailure {
    HttpFailure {
        kind: classify_error(&error),
        message: transport_message(endpoint, &error),
    }
}

fn read_failure(endpoint: &str, error: impl std::fmt::Display) -> HttpFailure {
    HttpFailure {
        kind: "error",
        message: format!("ComfyUI の応答を読み取れません（{endpoint}）: {error}"),
    }
}

fn read_text(response: &mut ureq::Body, endpoint: &str) -> Result<String, HttpFailure> {
    response
        .read_to_string()
        .map_err(|error| read_failure(endpoint, error))
}

/// #123: タイムアウトを指定した `GET`（ポーリング / #136 の接続確認用）。
pub(crate) fn http_get_with_timeout(
    endpoint: &str,
    timeout: Duration,
) -> Result<HttpResponse, HttpFailure> {
    match agent_with_timeout(timeout).get(endpoint).call() {
        Ok(mut response) => {
            let status = response.status().as_u16();
            let body = read_text(response.body_mut(), endpoint)?;
            Ok(HttpResponse { status, body })
        }
        Err(error) => Err(failure(endpoint, error)),
    }
}

/// #123: 共通の JSON `POST`。4xx / 5xx も本文付きで返す。
pub(crate) fn http_post_json(endpoint: &str, body: &str) -> Result<HttpResponse, HttpFailure> {
    match agent_with_timeout(HTTP_TIMEOUT)
        .post(endpoint)
        .header("Content-Type", "application/json")
        .send(body)
    {
        Ok(mut response) => {
            let status = response.status().as_u16();
            let text = read_text(response.body_mut(), endpoint)?;
            Ok(HttpResponse { status, body: text })
        }
        Err(error) => Err(failure(endpoint, error)),
    }
}

/// #123: バイナリの `GET`（`/view`）。H3 の結果をそのままファイルへ書く。
pub(crate) fn http_get_bytes(endpoint: &str) -> Result<HttpBytes, HttpFailure> {
    match agent_with_timeout(HTTP_TIMEOUT).get(endpoint).call() {
        Ok(mut response) => {
            let status = response.status().as_u16();
            let body = response
                .body_mut()
                .read_to_vec()
                .map_err(|error| read_failure(endpoint, error))?;
            Ok(HttpBytes { status, body })
        }
        Err(error) => Err(failure(endpoint, error)),
    }
}

/// #123: H3 のポーリングに使う短いタイムアウト（停止時に早く UI へ返す）。
pub(crate) const POLL_TIMEOUT: Duration = Duration::from_secs(8);

// ---------------------------------------------------------------------------
// #181: 自動検出・起動・再接続
// ---------------------------------------------------------------------------

/// #181: 自動検出で調べるホスト（ローカル限定）。
pub const DETECT_HOST: &str = "127.0.0.1";
/// #181: 自動検出で調べるポート（ComfyUI の既定 8188 から 11 個）。
pub const DETECT_PORTS: RangeInclusive<u16> = 8188..=8199;
/// #181: 1 ポートあたりのタイムアウト（設定画面を待たせない）。
pub const DETECT_TIMEOUT: Duration = Duration::from_millis(300);
/// #181: 起動後に接続できるまで待つ上限（60 秒）。
pub const LAUNCH_WAIT: Duration = Duration::from_secs(60);
/// #181: 起動後の接続確認の間隔。
pub const LAUNCH_POLL: Duration = Duration::from_millis(500);

/// #181: 自動検出で見つかった ComfyUI。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ComfyFoundPort {
    pub port: u16,
    /// `http://127.0.0.1:<port>`（設定にそのまま入れられる形）。
    pub url: String,
    /// `system.comfyui_version`（取れれば）。
    pub version: Option<String>,
}

/// #181: 自動検出の結果。
#[derive(Debug, Clone, Serialize)]
pub struct ComfyDetect {
    pub host: String,
    pub port_start: u16,
    pub port_end: u16,
    /// 見つかったポート（昇順）。
    pub ports: Vec<ComfyFoundPort>,
    /// 日本語の結果メッセージ。
    pub message: String,
}

/// #181: `GET /system_stats` の本文から ComfyUI のバージョンを取り出す。
fn comfy_version(body: &str) -> Option<String> {
    serde_json::from_str::<Value>(body).ok().and_then(|value| {
        value
            .pointer("/system/comfyui_version")
            .and_then(|v| v.as_str())
            .map(str::to_string)
    })
}

/// #181: 1 ポートだけ確認する。ComfyUI が応答しなければ `None`。
fn probe_port(host: &str, port: u16) -> Option<ComfyFoundPort> {
    let base = format!("http://{host}:{port}");
    let response = http_get_with_timeout(&system_stats_url(&base), DETECT_TIMEOUT).ok()?;
    // 4xx / 5xx は「ComfyUI ではない」とみなす（別のアプリが待ち受けている）。
    if is_http_error(response.status) {
        return None;
    }
    Some(ComfyFoundPort {
        port,
        url: base,
        version: comfy_version(&response.body),
    })
}

/// #181: `ports` を並列に調べ、応答したポートだけを昇順で返す。
///
/// 1 ポート 300ms で打ち切るので、11 ポートでも待ち時間は最大 300ms 程度。
pub fn detect_ports(host: &str, ports: RangeInclusive<u16>) -> Vec<ComfyFoundPort> {
    use rayon::prelude::*;

    let mut found: Vec<ComfyFoundPort> = ports
        .into_par_iter()
        .filter_map(|port| probe_port(host, port))
        .collect();
    found.sort_by_key(|item| item.port);
    found
}

/// #181: 自動検出の案内文。
fn detect_message(host: &str, start: u16, end: u16, ports: &[ComfyFoundPort]) -> String {
    if ports.is_empty() {
        return format!(
            "{host}:{start}〜{end} に ComfyUI は見つかりませんでした。ComfyUI が起動しているか、別のポートで動いていないか確認してください"
        );
    }
    let list = ports
        .iter()
        .map(|item| item.port.to_string())
        .collect::<Vec<_>>()
        .join(", ");
    match ports.first().and_then(|item| item.version.as_deref()) {
        Some(version) => format!(
            "{host}:{start}〜{end} で ComfyUI を見つけました（ポート {list} / ComfyUI {version}）。クリックすると URL に反映します"
        ),
        None => format!(
            "{host}:{start}〜{end} で ComfyUI を見つけました（ポート {list}）。クリックすると URL に反映します"
        ),
    }
}

/// #181: 既定の範囲（`127.0.0.1:8188`〜`8199`）を自動検出する。
pub fn detect() -> ComfyDetect {
    let ports = detect_ports(DETECT_HOST, DETECT_PORTS);
    let message = detect_message(
        DETECT_HOST,
        *DETECT_PORTS.start(),
        *DETECT_PORTS.end(),
        &ports,
    );
    ComfyDetect {
        host: DETECT_HOST.to_string(),
        port_start: *DETECT_PORTS.start(),
        port_end: *DETECT_PORTS.end(),
        ports,
        message,
    }
}

/// #181: このアプリから起動した ComfyUI のプロセス（「停止」用）。
///
/// アプリ終了時に `Child` が drop されてもプロセスは終了しない
/// （`std::process::Child` の drop は待つだけで kill しない）。PID は
/// 起動したときにだけ保持し、再起動後は「停止」できない（OS 側で止める）。
#[derive(Clone, Default)]
pub struct ComfyLaunchState {
    inner: Arc<Mutex<Option<LaunchedProcess>>>,
}

struct LaunchedProcess {
    child: Child,
    pid: u32,
}

impl ComfyLaunchState {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<LaunchedProcess>> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 起動したプロセスの PID（無ければ `None`）。
    pub fn pid(&self) -> Option<u32> {
        self.lock().as_ref().map(|launched| launched.pid)
    }
}

/// #181: 「起動」の結果。
#[derive(Debug, Clone, Serialize)]
pub struct ComfyLaunch {
    /// `already_running` / `missing_command` / `spawn_failed` / `started` / `timeout`。
    pub kind: String,
    /// この操作でプロセスを起動したか。
    pub started: bool,
    /// 既に ComfyUI が応答していた（二重起動しなかった）。
    pub already_running: bool,
    pub pid: Option<u32>,
    pub command: String,
    /// 起動後に確認した接続状態。
    pub status: ComfyStatus,
    /// 日本語の結果メッセージ。
    pub message: String,
}

/// #181: 「停止」の結果。
#[derive(Debug, Clone, Serialize)]
pub struct ComfyStop {
    pub stopped: bool,
    pub pid: Option<u32>,
    pub message: String,
}

/// #181: コマンド文字列をシェル経由で実行するための（プログラム, 引数）。
#[cfg(windows)]
fn shell_command(command: &str) -> (&'static str, Vec<String>) {
    ("cmd", vec!["/C".to_string(), command.to_string()])
}

#[cfg(not(windows))]
fn shell_command(command: &str) -> (&'static str, Vec<String>) {
    ("sh", vec!["-lc".to_string(), command.to_string()])
}

/// #181: 起動コマンドの `Command` を組み立てる（起動はしない）。
fn build_command(command: &str, dir: &str) -> Result<Command, String> {
    let (program, args) = shell_command(command);
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let dir = dir.trim();
    if !dir.is_empty() {
        let path = Path::new(dir);
        if !path.is_dir() {
            return Err(format!(
                "起動コマンドの作業ディレクトリが見つかりません（{dir}）"
            ));
        }
        cmd.current_dir(path);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // コンソール窓を出さずにバックグラウンド起動する。
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(cmd)
}

/// #181: 接続できるまで `wait` の範囲で確認する（キャンセルはできない）。
pub fn wait_for_connection(url: &str, wait: Duration, poll: Duration) -> ComfyStatus {
    let started = Instant::now();
    let mut status = check_url(url);
    while !status.ok && started.elapsed() < wait {
        std::thread::sleep(poll.max(Duration::from_millis(10)));
        status = check_url(url);
    }
    status
}

/// #181: 起動の中身（テストからも呼べるように分離）。
fn launch_impl(
    command: &str,
    dir: &str,
    url: &str,
    state: &ComfyLaunchState,
    wait: Duration,
    poll: Duration,
) -> ComfyLaunch {
    let command = command.trim();
    let status = check_url(url);

    // 1. 既に ComfyUI が応答している → 二重起動しない（検出に任せる）。
    if status.ok {
        return ComfyLaunch {
            kind: "already_running".to_string(),
            started: false,
            already_running: true,
            pid: state.pid(),
            command: command.to_string(),
            message: format!(
                "ComfyUI は既に起動しています（{}）。二重起動はしません",
                status.url
            ),
            status,
        };
    }

    // 2. 起動コマンドが未設定 → 何もせず理由を返す。
    if command.is_empty() {
        return ComfyLaunch {
            kind: "missing_command".to_string(),
            started: false,
            already_running: false,
            pid: state.pid(),
            command: String::new(),
            message:
                "ComfyUI の起動コマンドが未設定です（設定 → ComfyUI の「起動コマンド」に python main.py --port 8188 などを入力してください）"
                    .to_string(),
            status,
        };
    }

    // 3. このアプリが起動したプロセスがまだ動いている → 二重起動しない。
    let earlier_pid = {
        let mut guard = state.lock();
        match guard.as_mut() {
            Some(existing) => match existing.child.try_wait() {
                Ok(Some(_)) => {
                    *guard = None;
                    None
                }
                _ => Some(existing.pid),
            },
            None => None,
        }
    };
    if let Some(pid) = earlier_pid {
        let status = wait_for_connection(url, wait, poll);
        return ComfyLaunch {
            kind: if status.ok { "started" } else { "timeout" }.to_string(),
            started: false,
            already_running: true,
            pid: Some(pid),
            command: command.to_string(),
            message: if status.ok {
                format!("ComfyUI は起動済みです（PID {pid}）。接続できました")
            } else {
                format!(
                    "ComfyUI のプロセス（PID {pid}）は起動済みですが、{} 秒以内に接続できませんでした。起動コマンドと ComfyUI のログを確認してください",
                    wait.as_secs()
                )
            },
            status,
        };
    }

    // 4. バックグラウンドで起動する。
    let mut cmd = match build_command(command, dir) {
        Ok(cmd) => cmd,
        Err(message) => {
            return ComfyLaunch {
                kind: "spawn_failed".to_string(),
                started: false,
                already_running: false,
                pid: None,
                command: command.to_string(),
                message,
                status,
            }
        }
    };
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            return ComfyLaunch {
                kind: "spawn_failed".to_string(),
                started: false,
                already_running: false,
                pid: None,
                command: command.to_string(),
                message: format!("ComfyUI を起動できません: {error}"),
                status,
            }
        }
    };
    let pid = child.id();
    {
        let mut guard = state.lock();
        *guard = Some(LaunchedProcess { child, pid });
    }

    // 5. 接続できるまで最大 `wait` 待つ。
    let status = wait_for_connection(url, wait, poll);
    let message = if status.ok {
        format!("ComfyUI を起動して接続できました（PID {pid}）")
    } else {
        format!(
            "ComfyUI を起動しました（PID {pid}）が、{} 秒以内に接続できませんでした。起動コマンドと ComfyUI のログを確認してください",
            wait.as_secs()
        )
    };
    ComfyLaunch {
        kind: if status.ok { "started" } else { "timeout" }.to_string(),
        started: true,
        already_running: false,
        pid: Some(pid),
        command: command.to_string(),
        status,
        message,
    }
}

/// #181: アプリから起動した ComfyUI を停止する（起動していなければ何もしない）。
pub fn stop_process(state: &ComfyLaunchState) -> ComfyStop {
    let Some(mut launched) = state.lock().take() else {
        return ComfyStop {
            stopped: false,
            pid: None,
            message: "このアプリから起動した ComfyUI はありません（停止するプロセスがありません）"
                .to_string(),
        };
    };
    let pid = launched.pid;
    if matches!(launched.child.try_wait(), Ok(Some(_))) {
        return ComfyStop {
            stopped: false,
            pid: Some(pid),
            message: format!("ComfyUI のプロセス（PID {pid}）はすでに終了しています"),
        };
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // `cmd /C` の子プロセス（python）も含めて止める。
        let killed = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if killed {
            let _ = launched.child.wait();
            return ComfyStop {
                stopped: true,
                pid: Some(pid),
                message: format!("ComfyUI のプロセス（PID {pid}）を停止しました"),
            };
        }
    }

    let stopped = launched.child.kill().is_ok();
    let _ = launched.child.wait();
    ComfyStop {
        stopped,
        pid: Some(pid),
        message: if stopped {
            format!("ComfyUI のプロセス（PID {pid}）を停止しました")
        } else {
            format!("ComfyUI のプロセス（PID {pid}）を停止できませんでした（すでに終了している可能性があります）")
        },
    }
}

fn agent_with_timeout(timeout: Duration) -> ureq::Agent {
    // ureq 3 の Agent は Config から作る。
    // - timeout_global: 応答本文の読み取りまで含めた 1 回の呼び出しの上限
    //   （ureq 2 の `AgentBuilder::timeout` に相当）。#136 の接続確認は 2 秒。
    // - http_status_as_error(false): 4xx / 5xx でも本文を読んで、日本語メッセージに
    //   理由（ComfyUI の error 詳細）を載せられるようにする。
    // - max_redirects(5): ureq 2 の既定と同じ回数。
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .max_redirects(5)
        .build()
        .new_agent()
}

// ---------------------------------------------------------------------------
// Tauri コマンド
// ---------------------------------------------------------------------------

/// 設定の URL に `GET /system_stats` して接続を確認する（設定画面 / 生成ペイン）。
///
/// #136: `url` を渡すとその URL（設定画面の入力中の値）だけを確認する。
/// 省略した場合は保存済みの設定を使い、いずれの場合も保存はしない。
/// ネットワークで最大 2 秒待つので、UI を止めないよう別スレッドで実行する。
#[tauri::command]
pub async fn comfy_status(
    state: State<'_, AppState>,
    url: Option<String>,
) -> Result<ComfyStatus, String> {
    let config_path = state.config_path.clone();
    tauri::async_runtime::spawn_blocking(move || match url {
        Some(url) => check_url(&url),
        None => {
            let config = config::load(&config_path);
            check(&config)
        }
    })
    .await
    .map_err(|error| format!("接続確認が異常終了しました: {error}"))
}

/// #181: `127.0.0.1:8188`〜`8199` を 300ms で並列に調べ、見つかったポートを提示する。
/// 設定は書き換えない（UI がクリックされたときだけ反映する）。
#[tauri::command]
pub async fn comfy_detect() -> Result<ComfyDetect, String> {
    tauri::async_runtime::spawn_blocking(detect)
        .await
        .map_err(|error| format!("ComfyUI の自動検出が異常終了しました: {error}"))
}

/// #181: 設定の起動コマンドで ComfyUI をバックグラウンド起動し、最大 60 秒接続を確認する。
///
/// 既に ComfyUI が応答していれば起動しない（検出に任せる）。起動したプロセスは
/// アプリ終了時に止めず、PID を保持して [`comfy_stop`] だけで止める。
#[tauri::command]
pub async fn comfy_launch(
    state: State<'_, AppState>,
    launch: State<'_, ComfyLaunchState>,
) -> Result<ComfyLaunch, String> {
    let config_path = state.config_path.clone();
    let launch_state = launch.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let config = config::load(&config_path);
        launch_impl(
            &config.comfy_launch_command,
            &config.comfy_launch_dir,
            &config.comfy_url,
            &launch_state,
            LAUNCH_WAIT,
            LAUNCH_POLL,
        )
    })
    .await
    .map_err(|error| format!("ComfyUI の起動が異常終了しました: {error}"))
}

/// #181: このアプリから起動した ComfyUI を停止する（起動していなければ何もしない）。
#[tauri::command]
pub fn comfy_stop(launch: State<'_, ComfyLaunchState>) -> ComfyStop {
    stop_process(&launch)
}

/// #181: このアプリから起動した ComfyUI の PID（無ければ `null`）。
#[tauri::command]
pub fn comfy_launch_pid(launch: State<'_, ComfyLaunchState>) -> Option<u32> {
    launch.pid()
}

/// 「ComfyUI へ」。workflow があれば保存してブラウザで開き、無ければ API 形式を返す。
#[tauri::command]
pub async fn comfy_open(state: State<'_, AppState>, file_id: i64) -> Result<ComfyExport, String> {
    let db_path = state.db_path.clone();
    let config_path = state.config_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open(&db_path).map_err(|error| error.to_string())?;
        let meta = crate::commands::meta::load_meta(&conn, file_id)?
            .ok_or_else(|| "このファイルに生成情報が見つかりません".to_string())?;
        let path = db::file_absolute_path(&conn, file_id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("ファイル {file_id} が見つかりません"))?;
        let file_name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("workflow")
            .to_string();
        let config = config::load(&config_path);

        match export_action(&config, &file_name, &meta)? {
            ExportAction::Workflow { path, url } => {
                let workflow = meta.workflow_json.as_deref().unwrap_or_default();
                write_workflow_file(&path, workflow)?;
                crate::commands::reveal::open_url(&url)?;
                Ok(ComfyExport {
                    mode: "workflow".to_string(),
                    path: Some(path.display().to_string()),
                    url: Some(url),
                    api_prompt: None,
                    file_name,
                    message: "workflow を保存して ComfyUI をブラウザで開きました".to_string(),
                })
            }
            ExportAction::Api { prompt } => Ok(ComfyExport {
                mode: "api".to_string(),
                path: None,
                url: Some(normalize_base(&config.comfy_url)?),
                api_prompt: Some(prompt),
                file_name,
                message:
                    "API 形式のプロンプトをクリップボードにコピーしました。ComfyUI に貼り付けて読み込んでください"
                        .to_string(),
            }),
        }
    })
    .await
    .map_err(|error| format!("ComfyUI の準備が異常終了しました: {error}"))?
}

/// 「この設定で再実行」。保存済みの API 形式プロンプトを ComfyUI のキューへ送る。
///
/// UI から JSON や URL は受け取らず、ファイル ID だけを受け取る。
#[tauri::command]
pub async fn comfy_queue_prompt(
    state: State<'_, AppState>,
    file_id: i64,
) -> Result<ComfyQueueResult, String> {
    let db_path = state.db_path.clone();
    let config_path = state.config_path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db::open(&db_path).map_err(|error| error.to_string())?;
        let meta = crate::commands::meta::load_meta(&conn, file_id)?
            .ok_or_else(|| "このファイルに生成情報が見つかりません".to_string())?;
        let prompt = meta.api_prompt.ok_or_else(|| {
            "この画像には API 形式のプロンプトがありません（workflow は「ComfyUI へ」で開いてください）"
                .to_string()
        })?;
        let config = config::load(&config_path);
        queue(&config, &prompt)
    })
    .await
    .map_err(|error| format!("再実行が異常終了しました: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> AppConfig {
        AppConfig::default()
    }

    #[test]
    fn normalize_base_accepts_http_and_trims_slash() {
        assert_eq!(
            normalize_base("  http://127.0.0.1:8188/  ").unwrap(),
            "http://127.0.0.1:8188"
        );
        assert_eq!(
            normalize_base("http://comfy.local:8188").unwrap(),
            "http://comfy.local:8188"
        );
        assert_eq!(
            normalize_base("http://192.168.0.5:8188").unwrap(),
            "http://192.168.0.5:8188"
        );
    }

    #[test]
    fn normalize_base_rejects_invalid_urls_in_japanese() {
        assert!(normalize_base("")
            .unwrap_err()
            .contains("URL が設定されていません"));
        assert!(normalize_base("   ")
            .unwrap_err()
            .contains("URL が設定されていません"));
        assert!(normalize_base("127.0.0.1:8188")
            .unwrap_err()
            .contains("http:// で始まる"));
        assert!(normalize_base("https://comfy.example.com")
            .unwrap_err()
            .contains("https"));
        assert!(normalize_base("http://").unwrap_err().contains("ホスト名"));
        assert!(normalize_base("http://127.0.0.1:8188 /")
            .unwrap_err()
            .contains("空白"));
    }

    #[test]
    fn builds_endpoints_and_workflow_url() {
        let base = "http://127.0.0.1:8188";
        assert_eq!(system_stats_url(base), "http://127.0.0.1:8188/system_stats");
        assert_eq!(prompt_url(base), "http://127.0.0.1:8188/prompt");
        assert_eq!(
            workflow_url(base, "ComfyUI_00001_"),
            "http://127.0.0.1:8188/?workflow=ComfyUI_00001_"
        );
        // 日本語や空白はパーセントエンコードする
        assert_eq!(
            workflow_url(base, "絵 01"),
            "http://127.0.0.1:8188/?workflow=%E7%B5%B5%2001"
        );
    }

    #[test]
    fn workflow_stem_sanitizes_windows_characters() {
        assert_eq!(workflow_stem("ComfyUI_00001_.png"), "ComfyUI_00001_");
        assert_eq!(workflow_stem("x y:z*w?e\"f|g<h>i.png"), "x y_z_w_e_f_g_h_i");
        assert_eq!(workflow_stem("..."), "workflow");
        assert_eq!(workflow_stem(""), "workflow");
        // 末尾のドットは Windows で作れないので落とす
        assert_eq!(workflow_stem("name..png"), "name");
    }

    #[test]
    fn export_action_prefers_workflow_and_builds_file_path() {
        let dir = tempfile::TempDir::new().unwrap();
        let mut app = config();
        app.comfy_workflows_dir = dir.path().display().to_string();
        let meta = GenerationMeta {
            workflow_json: Some(r#"{"nodes":[]}"#.to_string()),
            api_prompt: Some(r#"{"3":{"class_type":"KSampler","inputs":{}}}"#.to_string()),
            ..Default::default()
        };

        let action = export_action(&app, "ComfyUI_00007_.png", &meta).unwrap();
        assert_eq!(
            action,
            ExportAction::Workflow {
                path: dir.path().join("ComfyUI_00007_.json"),
                url: "http://127.0.0.1:8188/?workflow=ComfyUI_00007_".to_string(),
            }
        );
    }

    #[test]
    fn export_action_falls_back_to_api_prompt() {
        let meta = GenerationMeta {
            api_prompt: Some(r#"{"3":{"class_type":"KSampler","inputs":{}}}"#.to_string()),
            ..Default::default()
        };
        assert_eq!(
            export_action(&config(), "a.png", &meta).unwrap(),
            ExportAction::Api {
                prompt: r#"{"3":{"class_type":"KSampler","inputs":{}}}"#.to_string()
            }
        );
    }

    #[test]
    fn export_action_reports_missing_settings_and_data() {
        let mut app = config();
        app.comfy_workflows_dir.clear();
        let workflow_only = GenerationMeta {
            workflow_json: Some(r#"{"nodes":[]}"#.to_string()),
            ..Default::default()
        };
        let error = export_action(&app, "a.png", &workflow_only).unwrap_err();
        assert!(error.contains("workflows フォルダ"), "{error}");

        let mut with_dir = config();
        with_dir.comfy_workflows_dir = tempfile::TempDir::new()
            .unwrap()
            .path()
            .display()
            .to_string();
        let broken = GenerationMeta {
            workflow_json: Some("{ not json".to_string()),
            ..Default::default()
        };
        let error = export_action(&with_dir, "a.png", &broken).unwrap_err();
        assert!(error.contains("壊れている"), "{error}");

        let error = export_action(&config(), "a.png", &GenerationMeta::default()).unwrap_err();
        assert!(error.contains("ありません"), "{error}");
    }

    #[test]
    fn write_workflow_file_replaces_existing_json() {
        let dir = tempfile::TempDir::new().unwrap();
        let path = dir.path().join("nested").join("ComfyUI_00001_.json");
        write_workflow_file(&path, r#"{"nodes":[]}"#).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"nodes":[]}"#);
        write_workflow_file(&path, r#"{"nodes":[1]}"#).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), r#"{"nodes":[1]}"#);
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn prompt_response_requires_prompt_id() {
        let result = parse_prompt_response(
            "http://127.0.0.1:8188/prompt",
            r#"{"prompt_id":"abc","number":3}"#,
        )
        .unwrap();
        assert_eq!(result.prompt_id, "abc");
        assert_eq!(result.number, Some(3));
        assert_eq!(result.url, "http://127.0.0.1:8188/prompt");

        let error = parse_prompt_response("http://x/prompt", r#"{"number":1}"#).unwrap_err();
        assert!(error.contains("prompt_id"), "{error}");
        let error = parse_prompt_response("http://x/prompt", "not json").unwrap_err();
        assert!(error.contains("JSON ではありません"), "{error}");
    }

    #[test]
    fn status_messages_are_japanese_and_include_reason() {
        let body = r#"{"error":{"message":"Prompt outputs failed validation","details":"missing model"},"node_errors":{"4":{"errors":[{"message":"Value not in list"}]}}}"#;

        let message = status_message(400, body);
        assert!(message.contains("拒否しました"), "{message}");
        assert!(message.contains("HTTP 400"), "{message}");
        assert!(
            message.contains("Prompt outputs failed validation"),
            "{message}"
        );
        assert!(message.contains("missing model"), "{message}");
        // #179: どのノードが悪いかも同じメッセージに載せる。
        assert!(message.contains("node_errors"), "{message}");
        assert!(message.contains("ノード 4"), "{message}");
        assert!(message.contains("Value not in list"), "{message}");

        assert!(status_message(404, "{}").contains("見つかりません"));
        assert!(status_message(500, "{}").contains("ComfyUI 側でエラー"));
        assert!(status_message(418, "{}").contains("HTTP 418"));

        // error が無い JSON は node_errors を出す
        let detail = error_detail(r#"{"node_errors":{"3":{"errors":[]}}}"#);
        assert!(
            detail.contains("node_errors") || detail.contains("\"3\""),
            "{detail}"
        );
        assert_eq!(error_detail(""), "（応答なし）");
    }

    #[test]
    fn transport_error_becomes_japanese_message() {
        let endpoint = "http://127.0.0.1:8188/system_stats";
        let message = transport_message(endpoint, &ureq::Error::HostNotFound);
        assert!(message.contains("ComfyUI に接続できません"), "{message}");
        assert!(message.contains(endpoint), "{message}");
        assert!(message.contains("起動しているか"), "{message}");

        // 4xx / 5xx だけをエラー扱いする（ureq 2 の Error::Status と同じ範囲）
        assert!(!is_http_error(200));
        assert!(!is_http_error(304));
        assert!(!is_http_error(399));
        assert!(is_http_error(400));
        assert!(is_http_error(500));
        assert!(is_http_error(599));
        assert!(!is_http_error(600));
    }

    #[test]
    fn classifies_transport_errors_for_the_status_ui() {
        assert_eq!(classify_error(&ureq::Error::HostNotFound), "dns");
        assert_eq!(
            classify_error(&ureq::Error::Timeout(ureq::Timeout::Global)),
            "timeout"
        );
        assert_eq!(
            classify_error(&ureq::Error::Io(std::io::Error::from(
                std::io::ErrorKind::ConnectionRefused
            ))),
            "refused"
        );
        assert_eq!(
            classify_error(&ureq::Error::Io(std::io::Error::from(
                std::io::ErrorKind::TimedOut
            ))),
            "timeout"
        );
    }

    // -----------------------------------------------------------------------
    // #136: 接続状態の確認（未起動 / タイムアウト / URL 未設定 / 成功）
    // -----------------------------------------------------------------------

    /// `/system_stats` の 1 回分だけ応答するモックサーバ。返り値はベース URL。
    fn spawn_stats_server(body: &'static str) -> String {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 1024];
                let _ = stream.read(&mut request);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{addr}")
    }

    /// 接続は受けるが応答しないモックサーバ（タイムアウト用）。
    fn spawn_hanging_server() -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((_stream, _)) = listener.accept() {
                // クライアントが 2 秒でタイムアウトするまで接続を保持する
                std::thread::sleep(Duration::from_secs(5));
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn status_reports_version_when_comfyui_responds() {
        let base = spawn_stats_server(r#"{"system":{"comfyui_version":"0.3.40"}}"#);
        let status = check_url(&base);
        assert!(status.ok, "{}", status.message);
        assert_eq!(status.kind, "ok");
        assert_eq!(status.version.as_deref(), Some("0.3.40"));
        assert!(status.message.contains("0.3.40"), "{}", status.message);
        assert_eq!(status.url, format!("{base}/system_stats"));
    }

    #[test]
    fn status_reports_refused_when_nothing_is_listening() {
        // ポート 0 には誰も待ち受けられないので、OS が即座に接続を拒否する
        // （ComfyUI が落ちているときと同じ「未起動」の扱いになる）。
        let status = check_url("http://127.0.0.1:0");
        assert!(!status.ok);
        assert_eq!(status.kind, "refused", "{}", status.message);
        assert!(status.message.contains("接続拒否"), "{}", status.message);
    }

    #[test]
    fn status_reports_timeout_within_two_seconds() {
        let base = spawn_hanging_server();
        let started = std::time::Instant::now();
        let status = check_url(&base);
        assert!(!status.ok);
        assert_eq!(status.kind, "timeout", "{}", status.message);
        assert!(
            status.message.contains("タイムアウト"),
            "{}",
            status.message
        );
        assert!(
            started.elapsed() < Duration::from_secs(4),
            "2 秒で打ち切られていません: {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn status_reports_empty_url_without_network() {
        let status = check_url("   ");
        assert!(!status.ok);
        assert_eq!(status.kind, "empty_url");
        assert!(
            status.message.contains("URL が設定されていません"),
            "{}",
            status.message
        );
        assert!(check_url("https://comfy.example.com").kind == "invalid_url");
    }

    // -----------------------------------------------------------------------
    // #181: 自動検出・起動・再接続
    // -----------------------------------------------------------------------

    fn port_of(base: &str) -> u16 {
        base.rsplit(':')
            .next()
            .and_then(|value| value.parse().ok())
            .expect("ポート付きの URL")
    }

    #[test]
    fn detect_finds_a_comfyui_listening_on_a_port() {
        let base = spawn_stats_server(r#"{"system":{"comfyui_version":"0.3.40"}}"#);
        let port = port_of(&base);
        let found = detect_ports("127.0.0.1", port..=port);
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].port, port);
        assert_eq!(found[0].url, format!("http://127.0.0.1:{port}"));
        assert_eq!(found[0].version.as_deref(), Some("0.3.40"));
    }

    #[test]
    fn detect_skips_ports_without_comfyui() {
        // 一度 bind して放したポートは、誰も待ち受けていない「空きポート」。
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let found = detect_ports("127.0.0.1", port..=port);
        assert!(found.is_empty(), "{found:?}");
    }

    #[test]
    fn detect_message_guides_the_next_step() {
        let ports = vec![ComfyFoundPort {
            port: 8188,
            url: "http://127.0.0.1:8188".to_string(),
            version: Some("0.3.40".to_string()),
        }];
        let message = detect_message("127.0.0.1", 8188, 8199, &ports);
        assert!(message.contains("見つけました"), "{message}");
        assert!(message.contains("8188"), "{message}");
        assert!(message.contains("0.3.40"), "{message}");
        assert!(message.contains("クリック"), "{message}");

        let message = detect_message("127.0.0.1", 8188, 8199, &[]);
        assert!(message.contains("見つかりませんでした"), "{message}");
        assert!(message.contains("8188〜8199"), "{message}");
    }

    #[test]
    fn launch_without_command_explains_the_setting() {
        let state = ComfyLaunchState::new();
        // URL も未設定（誰も待ち受けていない）でも、起動コマンドの確認が先。
        let result = launch_impl(
            "   ",
            "",
            "http://127.0.0.1:0",
            &state,
            Duration::ZERO,
            Duration::ZERO,
        );
        assert_eq!(result.kind, "missing_command");
        assert!(!result.started);
        assert!(!result.already_running);
        assert!(result.pid.is_none());
        assert!(
            result.message.contains("起動コマンドが未設定"),
            "{}",
            result.message
        );
        assert_eq!(result.status.kind, "refused", "{}", result.status.message);
        assert!(state.pid().is_none());
    }

    #[test]
    fn launch_does_not_start_a_second_instance() {
        let base = spawn_stats_server(r#"{"system":{"comfyui_version":"0.3.40"}}"#);
        let state = ComfyLaunchState::new();
        let result = launch_impl("exit 0", "", &base, &state, Duration::ZERO, Duration::ZERO);
        assert_eq!(result.kind, "already_running");
        assert!(result.already_running);
        assert!(!result.started, "応答があるならプロセスを起動しない");
        assert!(result.pid.is_none());
        assert!(result.status.ok);
        assert!(
            result.message.contains("二重起動はしません"),
            "{}",
            result.message
        );
    }

    #[test]
    fn launch_reports_spawn_failure_for_a_missing_directory() {
        let state = ComfyLaunchState::new();
        let result = launch_impl(
            "exit 0",
            r"Z:\works-browser-181-no-such-dir",
            "http://127.0.0.1:0",
            &state,
            Duration::ZERO,
            Duration::ZERO,
        );
        assert_eq!(result.kind, "spawn_failed");
        assert!(!result.started);
        assert!(
            result.message.contains("作業ディレクトリ"),
            "{}",
            result.message
        );
    }

    #[test]
    fn launch_times_out_but_keeps_the_process_pid() {
        let state = ComfyLaunchState::new();
        let result = launch_impl(
            "exit 0",
            "",
            "http://127.0.0.1:0",
            &state,
            Duration::ZERO,
            Duration::ZERO,
        );
        assert_eq!(result.kind, "timeout", "{}", result.message);
        assert!(result.started);
        assert_eq!(result.pid, state.pid());
        assert!(result.pid.is_some());
        assert!(
            result.message.contains("接続できませんでした"),
            "{}",
            result.message
        );
    }

    #[test]
    fn stop_without_a_launched_process_reports_nothing_to_stop() {
        let state = ComfyLaunchState::new();
        let result = stop_process(&state);
        assert!(!result.stopped);
        assert!(result.pid.is_none());
        assert!(
            result.message.contains("停止するプロセスがありません"),
            "{}",
            result.message
        );
    }

    #[test]
    fn wait_for_connection_returns_ok_once_comfyui_answers() {
        let base = spawn_stats_server(r#"{"system":{"comfyui_version":"0.3.40"}}"#);
        let status = wait_for_connection(&base, Duration::from_secs(2), Duration::from_millis(50));
        assert!(status.ok, "{}", status.message);
    }

    #[test]
    fn client_id_is_uuid_v4_shape_and_unique() {
        let first = new_client_id();
        let second = new_client_id();
        assert_eq!(first.len(), 36);
        let groups: Vec<&str> = first.split('-').collect();
        assert_eq!(
            groups.iter().map(|group| group.len()).collect::<Vec<_>>(),
            vec![8, 4, 4, 4, 12]
        );
        assert_eq!(&first[14..15], "4", "UUID v4 のバージョン");
        assert!(
            matches!(&first[19..20], "8" | "9" | "a" | "b"),
            "UUID の variant"
        );
        assert!(first.chars().all(|c| c.is_ascii_hexdigit() || c == '-'));
        assert_ne!(first, second);
    }
}
