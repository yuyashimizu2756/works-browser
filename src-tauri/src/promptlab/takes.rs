//! テイクの採用 / 却下と一括退避（#166）。
//!
//! - 状態はバッチの `index.json` の該当項目に `status` として**追記**する。
//!   ファイル全体を書き直さず、対象のオブジェクトだけを差し替える。
//! - 却下したテイクのクリップは削除せず `clips/_old/` へ移動する。
//!   移動は `clips/_old/_moves.json` に追記し、直前の 1 回だけ取り消せる。
//! - 退避ログにはバッチからの相対パスだけを残す（絶対パスは書かない）。
//!
//! `index.json` の読み書きはテキストの部分更新で行う。既存の項目・キーの順序・
//! インデントをそのまま残すため、`serde_json::Value` への往復はしない。

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// 退避先のフォルダ名（`clips/_old`）。
pub const OLD_DIR: &str = "_old";
/// 移動ログのファイル名（`clips/_old/_moves.json`）。
pub const MOVES_LOG: &str = "_moves.json";

/// テイクの状態。採用は複数あってよい（排他にしない）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TakeStatus {
    Adopted,
    Rejected,
    #[default]
    Neutral,
}

impl TakeStatus {
    /// JSON / IPC の文字列から読む。知らない値は `None`。
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "adopted" => Some(Self::Adopted),
            "rejected" => Some(Self::Rejected),
            "neutral" => Some(Self::Neutral),
            _ => None,
        }
    }

    /// JSON / IPC に書く文字列。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Adopted => "adopted",
            Self::Rejected => "rejected",
            Self::Neutral => "neutral",
        }
    }

    fn quoted(self) -> String {
        serde_json::to_string(self.as_str()).unwrap_or_else(|_| "\"neutral\"".to_string())
    }
}

/// 移動した 1 ファイル（バッチからの相対パス）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoveEdge {
    pub id: String,
    pub from: String,
    pub to: String,
}

/// 退避 / 取り消しの結果。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct RetreatResult {
    /// 実行した操作の id。移動が無かったときは `None`。
    pub op: Option<String>,
    /// 実際に移動したファイル。
    pub moved: Vec<MoveEdge>,
    /// 移動できずに残したファイル（理由付き）。
    pub skipped: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct MoveRecord {
    #[serde(default)]
    op: String,
    #[serde(default)]
    action: String,
    #[serde(default)]
    at: u64,
    #[serde(default)]
    moves: Vec<MoveEdge>,
}

#[derive(Debug, Deserialize)]
struct RawIndexEntry {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    status: Option<String>,
}

/// `index.json` の id ごとの状態を読む。ファイルが無ければ空。
pub fn read_statuses(batch: &Path) -> Result<BTreeMap<String, TakeStatus>, String> {
    let path = batch.join("index.json");
    if !path.is_file() {
        return Ok(BTreeMap::new());
    }
    let bytes = fs::read(&path).map_err(|error| format!("index.json を読めません: {error}"))?;
    let entries: Vec<RawIndexEntry> = serde_json::from_slice(&bytes)
        .map_err(|error| format!("index.json を解析できません: {error}"))?;
    let mut statuses = BTreeMap::new();
    for entry in entries {
        let Some(id) = entry
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        let status = entry
            .status
            .as_deref()
            .and_then(TakeStatus::parse)
            .unwrap_or(TakeStatus::Neutral);
        statuses.insert(id.to_string(), status);
    }
    Ok(statuses)
}

/// 1 件の状態を `index.json` へ追記する。
///
/// 既存の項目はそのまま残し、対象オブジェクトの末尾に `status` を足す
/// （すでに `status` があれば値だけ差し替える）。該当 id が無ければ
/// 配列の末尾へ最小限の項目を追記する。
pub fn set_status(batch: &Path, id: &str, status: TakeStatus) -> Result<(), String> {
    let id = id.trim();
    if id.is_empty() {
        return Err("id が空です".to_string());
    }
    let path = batch.join("index.json");
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(source) if source.kind() == io::ErrorKind::NotFound => "[]".to_string(),
        Err(source) => return Err(format!("index.json を読めません: {source}")),
    };
    let updated = match update_status_in_json(&text, id, status)? {
        Some(updated) => updated,
        None => {
            let value = serde_json::json!({ "id": id, "status": status.as_str() });
            append_array_item(&text, &value.to_string())?
        }
    };
    write_json_atomic(&path, &updated)
}

/// 却下したテイクのクリップを `clips/_old/` へ移す。
///
/// 対象は `index.json` で `status: rejected` のテイクに属するファイルだけ。
/// 同じ接頭辞の別 id（`p01` と `p01_wall`）を取り違えないよう、
/// 既知の id のうち**最も長く一致するもの**を所有者とみなす。
pub fn retreat_rejected(batch: &Path) -> Result<RetreatResult, String> {
    let statuses = read_statuses(batch)?;
    let rejected: HashSet<String> = statuses
        .iter()
        .filter(|(_, status)| **status == TakeStatus::Rejected)
        .map(|(id, _)| id.to_lowercase())
        .collect();
    if rejected.is_empty() {
        return Ok(RetreatResult::default());
    }

    let known = known_ids(batch, &statuses);
    let clips_dir = batch.join("clips");
    let old_dir = clips_dir.join(OLD_DIR);
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    match fs::read_dir(&clips_dir) {
        Ok(read) => {
            for entry in read.flatten() {
                if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
                    continue;
                }
                let path = entry.path();
                let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                    continue;
                };
                let Some(owner) = owner_id(name, &known) else {
                    continue;
                };
                if rejected.contains(&owner.to_lowercase()) {
                    files.push((owner.to_string(), path));
                }
            }
        }
        Err(source) if source.kind() == io::ErrorKind::NotFound => {
            return Ok(RetreatResult::default())
        }
        Err(source) => return Err(format!("clips を読めません: {source}")),
    }
    files.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
    if files.is_empty() {
        return Ok(RetreatResult::default());
    }

    fs::create_dir_all(&old_dir).map_err(|error| format!("_old を作れません: {error}"))?;
    let op = next_op(batch)?;
    let mut result = RetreatResult {
        op: Some(op.clone()),
        ..Default::default()
    };
    for (id, source) in files {
        let name = source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
            .to_string();
        let target = unique_target(&old_dir, &name);
        match move_file(&source, &target) {
            Ok(()) => {
                result.moved.push(MoveEdge {
                    id,
                    from: relative_label(batch, &source),
                    to: relative_label(batch, &target),
                });
            }
            Err(error) => result.skipped.push(format!("{name}: {error}")),
        }
    }

    if result.moved.is_empty() {
        result.op = None;
        return Ok(result);
    }
    append_move_record(batch, &op, "move", result.moved.clone())?;
    Ok(result)
}

/// 直前の退避（最後の `move` レコード）を 1 回だけ取り消す。
///
/// 取り消したテイクの状態は `neutral` に戻す（`adopted` にはしない）。
/// 2 回続けて呼んだ場合、直近が `undo` なので何もしない（1 段階だけ）。
pub fn undo_retreat(batch: &Path) -> Result<RetreatResult, String> {
    let mut records = read_move_records(batch)?;
    let Some(last) = records.pop() else {
        return Ok(RetreatResult::default());
    };
    if last.action != "move" || last.moves.is_empty() {
        return Ok(RetreatResult::default());
    }

    let mut result = RetreatResult {
        op: Some(last.op.clone()),
        ..Default::default()
    };
    let mut totals: BTreeMap<String, usize> = BTreeMap::new();
    let mut restored: BTreeMap<String, usize> = BTreeMap::new();
    for edge in &last.moves {
        *totals.entry(edge.id.clone()).or_default() += 1;
    }

    for edge in &last.moves {
        let source = batch.join(relative_to_path(&edge.to));
        let target = batch.join(relative_to_path(&edge.from));
        if !source.is_file() {
            result
                .skipped
                .push(format!("{}: _old にファイルがありません", edge.to));
            continue;
        }
        if target.exists() {
            result
                .skipped
                .push(format!("{}: 戻し先に同名ファイルがあります", edge.from));
            continue;
        }
        match move_file(&source, &target) {
            Ok(()) => {
                *restored.entry(edge.id.clone()).or_default() += 1;
                result.moved.push(MoveEdge {
                    id: edge.id.clone(),
                    from: edge.to.clone(),
                    to: edge.from.clone(),
                });
            }
            Err(error) => result.skipped.push(format!("{}: {error}", edge.from)),
        }
    }

    if result.moved.is_empty() {
        result.op = None;
        return Ok(result);
    }

    // すべて戻せたテイクだけ neutral に戻す（一部だけ残ったものは却下のまま）。
    for (id, total) in totals {
        if restored.get(&id).copied().unwrap_or(0) == total
            && read_statuses(batch)?
                .get(&id)
                .is_some_and(|status| *status == TakeStatus::Rejected)
        {
            set_status(batch, &id, TakeStatus::Neutral)?;
        }
    }

    append_move_record(batch, &last.op, "undo", result.moved.clone())?;
    Ok(result)
}

/// `index.json` のテキストに `status` を追記した結果を返す。
///
/// 対象の id が無ければ `None`。壊れた JSON はエラーにする（上書きしない）。
pub(crate) fn update_status_in_json(
    text: &str,
    id: &str,
    status: TakeStatus,
) -> Result<Option<String>, String> {
    let spans = array_elements(text)?;
    for (start, end) in spans {
        let fields = object_fields(text, start, end)?;
        let Some(id_field) = fields.iter().find(|field| field.key == "id") else {
            continue;
        };
        let Ok(value) =
            serde_json::from_str::<String>(&text[id_field.value_start..id_field.value_end])
        else {
            continue;
        };
        if value.trim() != id {
            continue;
        }

        if let Some(field) = fields.iter().find(|field| field.key == "status") {
            let mut updated = String::with_capacity(text.len() + 12);
            updated.push_str(&text[..field.value_start]);
            updated.push_str(&status.quoted());
            updated.push_str(&text[field.value_end..]);
            return Ok(Some(updated));
        }

        let close = end - 1;
        let mut insert_at = close;
        while insert_at > start + 1 && text.as_bytes()[insert_at - 1].is_ascii_whitespace() {
            insert_at -= 1;
        }
        let multiline = text[start..insert_at].contains('\n');
        let addition = if fields.is_empty() {
            if multiline {
                format!("\n  \"status\": {}", status.quoted())
            } else {
                format!("\"status\": {}", status.quoted())
            }
        } else if multiline {
            let indent = line_indent(text, fields[0].key_start);
            format!(",\n{indent}\"status\": {}", status.quoted())
        } else {
            format!(",\"status\": {}", status.quoted())
        };
        let mut updated = String::with_capacity(text.len() + addition.len());
        updated.push_str(&text[..insert_at]);
        updated.push_str(&addition);
        updated.push_str(&text[insert_at..]);
        return Ok(Some(updated));
    }
    Ok(None)
}

/// 配列の末尾へ 1 要素を追記する（既存の要素はそのまま）。
fn append_array_item(text: &str, value: &str) -> Result<String, String> {
    let bytes = text.as_bytes();
    let start = skip_ws(bytes, 0);
    if bytes.get(start) != Some(&b'[') {
        return Err("index.json の先頭が配列ではありません".to_string());
    }
    let end = value_end(bytes, start).ok_or_else(|| "index.json の配列を読めません".to_string())?;
    let close = end - 1;
    let empty = text[start + 1..close].trim().is_empty();
    if empty {
        let mut updated = String::with_capacity(text.len() + value.len() + 5);
        updated.push_str(&text[..start + 1]);
        updated.push('\n');
        updated.push_str("  ");
        updated.push_str(value);
        updated.push('\n');
        updated.push_str(&text[close..]);
        return Ok(updated);
    }

    let mut insert_at = close;
    while insert_at > start + 1 && bytes[insert_at - 1].is_ascii_whitespace() {
        insert_at -= 1;
    }
    let addition = if text[start..insert_at].contains('\n') {
        format!(",\n  {value}")
    } else {
        format!(", {value}")
    };
    let mut updated = String::with_capacity(text.len() + addition.len());
    updated.push_str(&text[..insert_at]);
    updated.push_str(&addition);
    updated.push_str(&text[insert_at..]);
    Ok(updated)
}

fn write_json_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("フォルダを作れません: {error}"))?;
    }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, text).map_err(|error| format!("一時ファイルを書けません: {error}"))?;
    // Windows の rename は既存ファイルを置き換えられない。
    if path.exists() {
        fs::remove_file(path)
            .map_err(|error| format!("index.json を置き換えられません: {error}"))?;
    }
    fs::rename(&temp, path).map_err(|error| format!("index.json を保存できません: {error}"))
}

fn read_move_records(batch: &Path) -> Result<Vec<MoveRecord>, String> {
    let path = batch.join("clips").join(OLD_DIR).join(MOVES_LOG);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(&path).map_err(|error| format!("_moves.json を読めません: {error}"))?;
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Vec::new());
    }
    serde_json::from_slice(&bytes).map_err(|error| format!("_moves.json を解析できません: {error}"))
}

fn append_move_record(
    batch: &Path,
    op: &str,
    action: &str,
    moves: Vec<MoveEdge>,
) -> Result<(), String> {
    let old_dir = batch.join("clips").join(OLD_DIR);
    fs::create_dir_all(&old_dir).map_err(|error| format!("_old を作れません: {error}"))?;
    let path = old_dir.join(MOVES_LOG);
    let text = fs::read_to_string(&path).unwrap_or_else(|_| "[]".to_string());
    let record = MoveRecord {
        op: op.to_string(),
        action: action.to_string(),
        at: now_millis(),
        moves,
    };
    let json = serde_json::to_string(&record)
        .map_err(|error| format!("移動ログを JSON にできません: {error}"))?;
    let updated = append_array_item(&text, &json)?;
    write_json_atomic(&path, &updated)
}

fn next_op(batch: &Path) -> Result<String, String> {
    let records = read_move_records(batch)?;
    let used: HashSet<String> = records.into_iter().map(|record| record.op).collect();
    let base = now_millis().to_string();
    if !used.contains(&base) {
        return Ok(base);
    }
    for suffix in 2.. {
        let candidate = format!("{base}-{suffix}");
        if !used.contains(&candidate) {
            return Ok(candidate);
        }
    }
    unreachable!("連番は必ず空く")
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// バッチ内の既知の id（`index.json` と `prompts/*.txt`）を、
/// 長い順の (表示用 id, 小文字 id) で返す。
fn known_ids(batch: &Path, statuses: &BTreeMap<String, TakeStatus>) -> Vec<(String, String)> {
    let mut ids: BTreeSet<String> = statuses.keys().cloned().collect();
    if let Ok(read) = fs::read_dir(batch.join("prompts")) {
        for entry in read.flatten() {
            let path = entry.path();
            if !path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("txt"))
            {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
                continue;
            };
            let stem = stem.trim();
            if !stem.is_empty() {
                ids.insert(stem.to_string());
            }
        }
    }
    let mut ids: Vec<(String, String)> = ids
        .into_iter()
        .map(|id| (id.clone(), id.to_lowercase()))
        .collect();
    ids.sort_by(|(left, _), (right, _)| right.len().cmp(&left.len()).then_with(|| left.cmp(right)));
    ids
}

fn owner_id<'a>(name: &str, ids: &'a [(String, String)]) -> Option<&'a str> {
    let lower = name.to_lowercase();
    ids.iter()
        .find(|(_, id)| {
            lower
                .strip_prefix(id.as_str())
                .is_some_and(|rest| rest.starts_with('_'))
        })
        .map(|(id, _)| id.as_str())
}

fn unique_target(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().to_string())
        .unwrap_or_else(|| name.to_string());
    let extension = path
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    for number in 2.. {
        let candidate = dir.join(format!("{stem}__{number}{extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!("連番は必ず空く")
}

fn move_file(source: &Path, target: &Path) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    if fs::rename(source, target).is_ok() {
        return Ok(());
    }
    // ドライブをまたぐ場合などはコピーしてから消す。
    fs::copy(source, target)?;
    fs::remove_file(source)
}

fn relative_label(batch: &Path, path: &Path) -> String {
    path.strip_prefix(batch)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn relative_to_path(relative: &str) -> PathBuf {
    PathBuf::from(relative.replace('/', std::path::MAIN_SEPARATOR_STR))
}

// ---------------------------------------------------------------------------
// JSON の位置を読む小さな走査（部分更新のためだけに使う）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Field {
    key: String,
    key_start: usize,
    value_start: usize,
    value_end: usize,
}

fn skip_ws(bytes: &[u8], mut index: usize) -> usize {
    while index < bytes.len() && bytes[index].is_ascii_whitespace() {
        index += 1;
    }
    index
}

fn string_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut index = start + 1;
    while index < bytes.len() {
        match bytes[index] {
            b'\\' => index += 2,
            b'"' => return Some(index + 1),
            _ => index += 1,
        }
    }
    None
}

fn container_end(bytes: &[u8], start: usize, open: u8, close: u8) -> Option<usize> {
    let mut depth = 0usize;
    let mut index = start;
    while index < bytes.len() {
        match bytes[index] {
            b'"' => index = string_end(bytes, index)?,
            byte if byte == open => {
                depth += 1;
                index += 1;
            }
            byte if byte == close => {
                depth = depth.checked_sub(1)?;
                index += 1;
                if depth == 0 {
                    return Some(index);
                }
            }
            _ => index += 1,
        }
    }
    None
}

fn value_end(bytes: &[u8], start: usize) -> Option<usize> {
    match *bytes.get(start)? {
        b'"' => string_end(bytes, start),
        b'{' => container_end(bytes, start, b'{', b'}'),
        b'[' => container_end(bytes, start, b'[', b']'),
        b't' => Some(start + 4).filter(|end| *end <= bytes.len()),
        b'f' => Some(start + 5).filter(|end| *end <= bytes.len()),
        b'n' => Some(start + 4).filter(|end| *end <= bytes.len()),
        b'-' | b'0'..=b'9' => {
            let mut index = start + 1;
            while index < bytes.len()
                && matches!(bytes[index], b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')
            {
                index += 1;
            }
            Some(index)
        }
        _ => None,
    }
}

/// 先頭の配列要素（オブジェクトなど）の範囲を返す。
fn array_elements(text: &str) -> Result<Vec<(usize, usize)>, String> {
    let bytes = text.as_bytes();
    let mut index = skip_ws(bytes, 0);
    if bytes.get(index) != Some(&b'[') {
        return Err("index.json の先頭が配列ではありません".to_string());
    }
    index += 1;
    let mut spans = Vec::new();
    loop {
        index = skip_ws(bytes, index);
        match bytes.get(index) {
            Some(b']') => break,
            None => return Err("index.json の配列が閉じていません".to_string()),
            _ => {}
        }
        let end =
            value_end(bytes, index).ok_or_else(|| "index.json の要素を読めません".to_string())?;
        spans.push((index, end));
        index = skip_ws(bytes, end);
        match bytes.get(index) {
            Some(b',') => index += 1,
            Some(b']') => break,
            _ => return Err("index.json の要素の区切りが不正です".to_string()),
        }
    }
    Ok(spans)
}

fn object_fields(text: &str, start: usize, end: usize) -> Result<Vec<Field>, String> {
    let bytes = text.as_bytes();
    if bytes.get(start) != Some(&b'{') || end < start + 2 {
        return Err("index.json の要素がオブジェクトではありません".to_string());
    }
    let mut fields = Vec::new();
    let mut index = start + 1;
    loop {
        index = skip_ws(bytes, index);
        match bytes.get(index) {
            Some(b'}') => break,
            None => return Err("index.json のオブジェクトが閉じていません".to_string()),
            _ => {}
        }
        let key_end =
            string_end(bytes, index).ok_or_else(|| "index.json のキーを読めません".to_string())?;
        let key: String = serde_json::from_str(&text[index..key_end])
            .map_err(|error| format!("index.json のキーが不正です: {error}"))?;
        let key_start = index;
        index = skip_ws(bytes, key_end);
        if bytes.get(index) != Some(&b':') {
            return Err("index.json のキーの後に : がありません".to_string());
        }
        index = skip_ws(bytes, index + 1);
        let value_end =
            value_end(bytes, index).ok_or_else(|| "index.json の値を読めません".to_string())?;
        fields.push(Field {
            key,
            key_start,
            value_start: index,
            value_end,
        });
        index = skip_ws(bytes, value_end);
        match bytes.get(index) {
            Some(b',') => index += 1,
            Some(b'}') => break,
            _ => return Err("index.json の項目の区切りが不正です".to_string()),
        }
    }
    Ok(fields)
}

fn line_indent(text: &str, position: usize) -> String {
    let start = text[..position].rfind('\n').map_or(0, |index| index + 1);
    text[start..position]
        .chars()
        .take_while(|character| *character == ' ' || *character == '\t')
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn write(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn batch(dir: &TempDir) -> PathBuf {
        dir.path().join("batch_01")
    }

    #[test]
    fn status_is_appended_without_touching_other_entries() {
        let dir = TempDir::new().unwrap();
        let batch = batch(&dir);
        let original = "[\n  {\"id\":\"p01\",\"ref\":\"a.jpg\",\"face_sim\":0.5},\n  {\"id\":\"p02\",\"ref\":\"b.jpg\"},\n  {\"id\":\"p03\"}\n]";
        write(&batch.join("index.json"), original);

        set_status(&batch, "p02", TakeStatus::Rejected).unwrap();

        let updated = fs::read_to_string(batch.join("index.json")).unwrap();
        assert_eq!(
            updated,
            "[\n  {\"id\":\"p01\",\"ref\":\"a.jpg\",\"face_sim\":0.5},\n  {\"id\":\"p02\",\"ref\":\"b.jpg\",\"status\": \"rejected\"},\n  {\"id\":\"p03\"}\n]"
        );
        assert_eq!(
            read_statuses(&batch).unwrap().get("p02"),
            Some(&TakeStatus::Rejected)
        );
    }

    #[test]
    fn status_replacement_keeps_existing_keys_and_layout() {
        let dir = TempDir::new().unwrap();
        let batch = batch(&dir);
        write(
            &batch.join("index.json"),
            "[\n  {\n    \"id\": \"p01\",\n    \"ref\": \"a.jpg\",\n    \"status\": \"neutral\"\n  }\n]\n",
        );

        set_status(&batch, "p01", TakeStatus::Adopted).unwrap();
        let updated = fs::read_to_string(batch.join("index.json")).unwrap();
        assert_eq!(
            updated,
            "[\n  {\n    \"id\": \"p01\",\n    \"ref\": \"a.jpg\",\n    \"status\": \"adopted\"\n  }\n]\n"
        );
        assert_eq!(
            updated.matches("\"status\"").count(),
            1,
            "status を重複させない"
        );
    }

    #[test]
    fn status_insertion_keeps_pretty_object_indentation() {
        let dir = TempDir::new().unwrap();
        let batch = batch(&dir);
        write(
            &batch.join("index.json"),
            "[\n  {\n    \"id\": \"p01\",\n    \"ref\": \"a.jpg\"\n  },\n  {\n    \"id\": \"p02\"\n  }\n]\n",
        );

        set_status(&batch, "p01", TakeStatus::Adopted).unwrap();
        let updated = fs::read_to_string(batch.join("index.json")).unwrap();
        assert_eq!(
            updated,
            "[\n  {\n    \"id\": \"p01\",\n    \"ref\": \"a.jpg\",\n    \"status\": \"adopted\"\n  },\n  {\n    \"id\": \"p02\"\n  }\n]\n"
        );
    }

    #[test]
    fn missing_entry_is_appended_at_the_end() {
        let dir = TempDir::new().unwrap();
        let batch = batch(&dir);
        write(&batch.join("index.json"), "[\n  {\"id\":\"p01\"}\n]");

        set_status(&batch, "p02", TakeStatus::Adopted).unwrap();

        let updated = fs::read_to_string(batch.join("index.json")).unwrap();
        assert!(updated.ends_with(",\n  {\"id\":\"p02\",\"status\":\"adopted\"}\n]"));
        assert_eq!(
            read_statuses(&batch).unwrap().get("p02"),
            Some(&TakeStatus::Adopted)
        );
    }

    fn rejected_batch(dir: &TempDir) -> PathBuf {
        let batch = batch(dir);
        write(&batch.join("prompts").join("p01.txt"), "one");
        write(&batch.join("prompts").join("p02.txt"), "two");
        write(
            &batch.join("index.json"),
            "[\n  {\"id\":\"p01\",\"status\":\"rejected\"},\n  {\"id\":\"p02\",\"status\":\"neutral\"}\n]",
        );
        write(&batch.join("clips").join("p01_00001_.mp4"), "a");
        write(&batch.join("clips").join("p01_00002__norm.mp4"), "b");
        write(&batch.join("clips").join("p02_00001_.mp4"), "c");
        batch
    }

    #[test]
    fn retreat_moves_rejected_files_and_logs_relative_paths() {
        let dir = TempDir::new().unwrap();
        let batch = rejected_batch(&dir);

        let result = retreat_rejected(&batch).unwrap();

        assert_eq!(result.moved.len(), 2);
        assert!(result.op.is_some());
        assert!(!batch.join("clips/p01_00001_.mp4").exists());
        assert!(!batch.join("clips/p01_00002__norm.mp4").exists());
        assert!(batch.join("clips/p02_00001_.mp4").exists());
        assert_eq!(
            fs::read_to_string(batch.join("clips/_old/p01_00001_.mp4")).unwrap(),
            "a"
        );
        assert_eq!(
            fs::read_to_string(batch.join("clips/_old/p01_00002__norm.mp4")).unwrap(),
            "b"
        );

        let log = fs::read_to_string(batch.join("clips/_old/_moves.json")).unwrap();
        assert!(!log.contains(&batch.to_string_lossy().to_string()));
        assert!(log.contains("clips/p01_00001_.mp4"));
        assert!(log.contains("clips/_old/p01_00001_.mp4"));
        let records = read_move_records(&batch).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].action, "move");
        assert_eq!(records[0].moves.len(), 2);
        assert_eq!(
            read_statuses(&batch).unwrap().get("p01"),
            Some(&TakeStatus::Rejected),
            "退避しても却下の記録は残す"
        );
    }

    #[test]
    fn retreat_does_not_take_a_longer_sibling_id() {
        let dir = TempDir::new().unwrap();
        let batch = batch(&dir);
        write(&batch.join("prompts").join("p01.txt"), "one");
        write(&batch.join("prompts").join("p01_wall.txt"), "two");
        write(
            &batch.join("index.json"),
            "[{\"id\":\"p01\",\"status\":\"rejected\"},{\"id\":\"p01_wall\",\"status\":\"neutral\"}]",
        );
        write(&batch.join("clips").join("p01_00001_.mp4"), "a");
        write(&batch.join("clips").join("p01_wall_00001_.mp4"), "b");

        let result = retreat_rejected(&batch).unwrap();

        assert_eq!(result.moved.len(), 1);
        assert_eq!(result.moved[0].id, "p01");
        assert!(batch.join("clips/p01_wall_00001_.mp4").exists());
    }

    #[test]
    fn retreat_renames_collisions_with_double_underscore_2() {
        let dir = TempDir::new().unwrap();
        let batch = rejected_batch(&dir);
        write(&batch.join("clips/_old/p01_00001_.mp4"), "old");

        let result = retreat_rejected(&batch).unwrap();

        assert!(result
            .moved
            .iter()
            .any(|edge| edge.to == "clips/_old/p01_00001___2.mp4"));
        assert_eq!(
            fs::read_to_string(batch.join("clips/_old/p01_00001___2.mp4")).unwrap(),
            "a"
        );
    }

    #[test]
    fn undo_moves_files_back_and_resets_status() {
        let dir = TempDir::new().unwrap();
        let batch = rejected_batch(&dir);
        retreat_rejected(&batch).unwrap();

        let result = undo_retreat(&batch).unwrap();

        assert_eq!(result.moved.len(), 2);
        assert!(batch.join("clips/p01_00001_.mp4").is_file());
        assert!(batch.join("clips/p01_00002__norm.mp4").is_file());
        assert_eq!(
            read_statuses(&batch).unwrap().get("p01"),
            Some(&TakeStatus::Neutral)
        );
        let records = read_move_records(&batch).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[1].action, "undo");

        // 1 段階だけ。2 回目は何もしない。
        let again = undo_retreat(&batch).unwrap();
        assert!(again.moved.is_empty());
        assert!(again.op.is_none());
    }

    #[test]
    fn undo_only_restores_the_latest_retreat() {
        let dir = TempDir::new().unwrap();
        let batch = rejected_batch(&dir);
        retreat_rejected(&batch).unwrap();

        set_status(&batch, "p02", TakeStatus::Rejected).unwrap();
        // p02 のクリップを追加して 2 回目の退避を作る。
        write(&batch.join("clips").join("p02_00002_.mp4"), "d");
        retreat_rejected(&batch).unwrap();

        let result = undo_retreat(&batch).unwrap();
        assert_eq!(result.moved.len(), 2);
        assert!(result.moved.iter().all(|edge| edge.id == "p02"));
        assert!(batch.join("clips/p02_00001_.mp4").is_file());
        assert!(batch.join("clips/p02_00002_.mp4").is_file());
        assert!(
            !batch.join("clips/p01_00001_.mp4").exists(),
            "古い退避は残る"
        );
    }

    #[test]
    fn broken_index_json_is_not_overwritten() {
        let dir = TempDir::new().unwrap();
        let batch = batch(&dir);
        write(&batch.join("index.json"), "[ broken");

        assert!(set_status(&batch, "p01", TakeStatus::Adopted).is_err());
        assert_eq!(
            fs::read_to_string(batch.join("index.json")).unwrap(),
            "[ broken"
        );
    }
}
