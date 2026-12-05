//! プロンプト工房のライブラリ走査（#116）。
//!
//! 設定 `prompt_roots` のフォルダを読み、H3 のバッチフォルダ
//! （`<batch>/prompts/<id>.txt` + `clips/<id>_*.mp4` + `index.json`）を
//! 1 件ずつ [`PromptItem`] にまとめる。
//!
//! - 索引 DB（`roots` / `works` / `files`）には一切触れない。既存のライブラリを
//!   汚さないための独立した走査。
//! - ルート未設定・フォルダ欠損・空プロンプト・壊れた `index.json` でも止まらない。
//!   欠損や読めなかったファイルは件数（`missing_*`）と `errors` に残す。
//! - `clips/<id>_*.mp4` は既知の id（prompt のファイル名 / `index.json` の `id`）と
//!   前方一致で対応づける。id に `_` を含んでも壊れないよう、**長い id を優先**する。
//!   `__norm` 付きの派生クリップは数えない（本体だけを 1 件として扱う）。

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::index::db;
use crate::promptlab::clipmeta;
use crate::promptlab::takes::TakeStatus;

/// `index.json` 1 件のうち、ライブラリに必要な項目だけを読む。
#[derive(Debug, Default, Deserialize)]
struct IndexEntry {
    #[serde(default)]
    id: Option<String>,
    /// 参照画像（`ref`）のファイル名。`ref` は Rust の予約語なので別名にする。
    #[serde(default, rename = "ref")]
    reference: Option<String>,
    /// #168: 生成に使った参照画像の一覧（`refs`）。古い `index.json` は
    /// `ref` だけを持つので、読み込み時に補う。
    #[serde(default)]
    refs: Option<Vec<String>>,
    #[serde(default)]
    face_sim: Option<f64>,
    /// #166: テイクの採用 / 却下。未設定は `neutral`。
    #[serde(default)]
    status: Option<String>,
    /// #165: 生成時の seed（比較タイルの表示用）。
    #[serde(default)]
    seed: Option<u64>,
    /// #165: 生成時刻（ミリ秒）。
    #[serde(default)]
    created_at: Option<u64>,
}

/// 1 件分の走査結果。
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PromptItem {
    /// バッチ内の id（`prompts/<id>.txt` のファイル名 / `index.json` の `id`）。
    pub id: String,
    /// 設定されたプロンプトルート（表示用パス）。
    pub root: String,
    /// バッチフォルダの名前。
    pub batch: String,
    /// バッチフォルダの絶対パス（表示用）。
    pub batch_path: String,
    /// プロンプトのテキスト。ファイルが無い・読めない場合は `None`。
    /// 空ファイルは `Some("")`（「空プロンプト」と「ファイル欠損」を区別する）。
    pub prompt: Option<String>,
    /// プロンプトファイルの絶対パス（空プロンプトでも入る）。
    pub prompt_path: Option<String>,
    /// 最初のクリップの絶対パス（無ければ `None`）。
    pub clip_path: Option<String>,
    /// 一致したクリップの絶対パス（`__norm` を除く・名前順）。
    pub clips: Vec<String>,
    /// `index.json` の `ref`（参照画像）。未設定は `None`。
    pub reference: Option<String>,
    /// #168: 生成に使った参照画像（`index.json` の `refs`。古い形式は `ref` から補う）。
    pub refs: Vec<String>,
    /// `index.json` の `face_sim`。未設定は `None`。
    pub face_sim: Option<f64>,
    /// #170: クリップ / プロンプトの最終更新（UNIX エポックからのミリ秒）。
    /// 日付範囲の絞り込みと「新しい順」に使う。読めなければ `None`。
    pub modified_ms: Option<u64>,
    /// #170: 先頭クリップの尺（ミリ秒）。取れなければ `None`。
    pub duration_ms: Option<u64>,
    /// #170: 先頭クリップの幅（px）。取れなければ `None`。
    pub width: Option<u32>,
    /// #170: 先頭クリップの高さ（px）。取れなければ `None`。
    pub height: Option<u32>,
    /// #166: 採用 / 却下（`index.json` の `status`）。未設定は `neutral`。
    pub status: TakeStatus,
    /// #165: `index.json` の `seed`（比較タイルの表示用）。未設定は `None`。
    pub seed: Option<u64>,
    /// #165: `index.json` の `created_at`（ミリ秒）。未設定は `None`。
    pub created_at: Option<u64>,
}

/// 件数のまとまり（ルート別・全体で共通）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct PromptCounts {
    /// 見つかったバッチフォルダ数。
    pub batches: u64,
    /// id の数（prompt / clip / index.json の和集合）。
    pub items: u64,
    /// 読めたプロンプトファイル数（空ファイルも含む）。
    pub prompts: u64,
    /// 一致したクリップファイル数（`__norm` を除く実ファイル）。
    pub clips: u64,
    /// `ref` がある件数。
    pub with_ref: u64,
    /// `face_sim` がある件数。
    pub with_face_sim: u64,
    /// プロンプトが無い（または読めない）件数。
    pub missing_prompts: u64,
    /// クリップが 1 本も無い件数。
    pub missing_clips: u64,
    /// プロンプトはあるが中身が空の件数。
    pub empty_prompts: u64,
}

impl PromptCounts {
    fn add(&mut self, other: &Self) {
        self.batches += other.batches;
        self.items += other.items;
        self.prompts += other.prompts;
        self.clips += other.clips;
        self.with_ref += other.with_ref;
        self.with_face_sim += other.with_face_sim;
        self.missing_prompts += other.missing_prompts;
        self.missing_clips += other.missing_clips;
        self.empty_prompts += other.empty_prompts;
    }
}

/// 1 つのプロンプトルートの結果。
#[derive(Debug, Clone, Serialize)]
pub struct PromptRootSummary {
    /// 設定されたパス（表示用）。
    pub path: String,
    /// フォルダが存在するか。存在しない・フォルダでない場合は `false`。
    pub exists: bool,
    /// 走査できなかった理由（欠損・権限なしなど）。
    pub error: Option<String>,
    /// このルートの件数。
    pub counts: PromptCounts,
    /// 見つかったバッチフォルダのパス（表示用・名前順・先頭 [`MAX_LISTED_BATCHES`] 件）。
    ///
    /// #146: どのフォルダが拾われたか設定画面で確認できるようにする。
    pub batches: Vec<String>,
}

/// `scan_prompt_roots` の戻り値。
#[derive(Debug, Clone, Default, Serialize)]
pub struct PromptScanSummary {
    /// ルート別の結果（設定順）。
    pub roots: Vec<PromptRootSummary>,
    /// 全ルートの合計。UI の件数表示はこれを使う。
    pub totals: PromptCounts,
    /// 存在しなかったルートの数。
    pub missing_roots: u64,
    /// 走査にかかった時間（ミリ秒）。
    pub duration_ms: u64,
    /// 読めなかったファイルなどの注意（最大 [`MAX_ERRORS`] 件）。
    pub errors: Vec<String>,
    /// 見つかった項目（ルート順 → バッチ名順 → id 順）。
    pub entries: Vec<PromptItem>,
}

/// `errors` に残す最大件数（壊れたフォルダで UI が巨大にならないように）。
const MAX_ERRORS: usize = 20;

/// サマリに載せるバッチパスの最大件数（#146）。件数は `counts.batches` に全件入る。
const MAX_LISTED_BATCHES: usize = 5;

/// バッチ探索の深さ（root を 0 として、直下の子と孫まで）。
const MAX_BATCH_DEPTH: usize = 2;

/// バッチ探索で降りないフォルダ名（大文字小文字は無視）。
const SKIPPED_DIR_NAMES: &[&str] = &["target", "node_modules"];

/// プロンプト 1 ファイルの上限。これを超えるファイルは読まずに欠損扱いにする。
const MAX_PROMPT_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Default)]
struct ItemBuilder {
    prompt_path: Option<PathBuf>,
    prompt: Option<String>,
    clips: Vec<PathBuf>,
    reference: Option<String>,
    refs: Vec<String>,
    face_sim: Option<f64>,
    status: TakeStatus,
    seed: Option<u64>,
    created_at: Option<u64>,
}

/// 設定されたプロンプトルートをすべて走査する。
///
/// ルートが空なら空のサマリを返す（エラーにしない）。1 つのルートが欠損・
/// 権限なしでも、残りのルートは走査する。
pub fn scan(prompt_roots: &[String]) -> PromptScanSummary {
    let started = Instant::now();
    let mut summary = PromptScanSummary::default();
    let mut seen: HashSet<String> = HashSet::new();

    for root in prompt_roots {
        let path = Path::new(root);
        let display = db::display_path(path);
        // 設定は `config::normalized` で畳んでいるが、直接呼ばれても二重走査しない。
        let key = display.replace('/', "\\").to_lowercase();
        if key.trim().is_empty() || !seen.insert(key) {
            continue;
        }

        let root_summary = scan_root(path, display, &mut summary.entries, &mut summary.errors);
        if root_summary.exists {
            summary.totals.add(&root_summary.counts);
        } else {
            summary.missing_roots += 1;
        }
        summary.roots.push(root_summary);
    }

    summary.duration_ms = started.elapsed().as_millis() as u64;
    summary
}

fn scan_root(
    path: &Path,
    display: String,
    entries: &mut Vec<PromptItem>,
    errors: &mut Vec<String>,
) -> PromptRootSummary {
    let mut summary = PromptRootSummary {
        path: display,
        exists: false,
        error: None,
        counts: PromptCounts::default(),
        batches: Vec::new(),
    };

    match fs::metadata(path) {
        Err(source) => {
            let message = format!("フォルダが見つかりません: {}: {source}", summary.path);
            summary.error = Some(message.clone());
            push_error(errors, message);
            return summary;
        }
        Ok(meta) if !meta.is_dir() => {
            let message = format!("フォルダではありません: {}", summary.path);
            summary.error = Some(message.clone());
            push_error(errors, message);
            return summary;
        }
        Ok(_) => {
            summary.exists = true;
        }
    }

    let batches = batch_dirs(path, errors);
    summary.batches = batches
        .iter()
        .take(MAX_LISTED_BATCHES)
        .map(|batch| db::display_path(batch))
        .collect();
    for batch in &batches {
        summary.counts.batches += 1;
        let counts = scan_batch(batch, &summary.path, entries, errors);
        summary.counts.add(&counts);
    }

    summary
}

/// ルート自身・直下・直下の子の直下からバッチフォルダを返す（#146）。
///
/// 探索は [`MAX_BATCH_DEPTH`] 階層まで。順序はルート自身 → 直下 → 孫で、
/// 各階層は名前順。バッチと判定したフォルダの中は見ない（`prompts/` や
/// `clips/` の中身をさらにバッチ扱いしない）。隠しフォルダと
/// `target` / `node_modules` は降りない。
/// `index.json` だけのフォルダ（参照画像の置き場など）はバッチにしない。
fn batch_dirs(root: &Path, errors: &mut Vec<String>) -> Vec<PathBuf> {
    if is_batch_dir(root) {
        return vec![root.to_path_buf()];
    }

    let mut found = Vec::new();
    match read_child_dirs(root) {
        Ok(children) => collect_batches(&children, 1, &mut found),
        Err(source) => push_error(
            errors,
            format!("フォルダを開けません: {}: {source}", db::display_path(root)),
        ),
    }
    found
}

/// 子フォルダを（`depth` が上限に達するまで）再帰的にたどってバッチを集める。
fn collect_batches(dirs: &[PathBuf], depth: usize, found: &mut Vec<PathBuf>) {
    for dir in dirs {
        if is_batch_dir(dir) {
            found.push(dir.clone());
            continue;
        }
        if depth >= MAX_BATCH_DEPTH {
            continue;
        }
        // 権限なしなどで読めないフォルダは黙って飛ばす（走査全体は止めない）。
        if let Ok(children) = read_child_dirs(dir) {
            collect_batches(&children, depth + 1, found);
        }
    }
}

/// フォルダ直下の子フォルダを名前順で返す（隠し・`target`・`node_modules` は除く）。
fn read_child_dirs(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut dirs = Vec::new();
    for entry in fs::read_dir(dir)? {
        let Ok(entry) = entry else {
            continue;
        };
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.')
            || SKIPPED_DIR_NAMES
                .iter()
                .any(|skip| name.eq_ignore_ascii_case(skip))
        {
            continue;
        }
        if !entry.file_type().is_ok_and(|file_type| file_type.is_dir()) {
            continue;
        }
        dirs.push(entry.path());
    }
    dirs.sort();
    Ok(dirs)
}

fn is_batch_dir(dir: &Path) -> bool {
    dir.join("prompts").is_dir() || dir.join("clips").is_dir()
}

/// 1 つのバッチフォルダを走査して件数を返す。項目は `entries` に積む。
fn scan_batch(
    batch: &Path,
    root_label: &str,
    entries: &mut Vec<PromptItem>,
    errors: &mut Vec<String>,
) -> PromptCounts {
    let mut builders: BTreeMap<String, ItemBuilder> = BTreeMap::new();
    read_prompts(batch, &mut builders, errors);
    read_index(batch, &mut builders, errors);
    attach_clips(batch, &mut builders);

    let batch_name = batch
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| db::display_path(batch));
    let batch_path = db::display_path(batch);

    // #170: 尺・解像度はファイルを開くため、件数が多いバッチでは時間がかかる。
    // 項目ごとに独立なので rayon で並列に読む（完了順に依存しないよう最後に id で並べ直す）。
    let mut items: Vec<PromptItem> = builders
        .into_iter()
        .collect::<Vec<(String, ItemBuilder)>>()
        .into_par_iter()
        .filter_map(|(id, builder)| build_item(id, builder, root_label, &batch_name, &batch_path))
        .collect();
    // 並列化しても従来どおり id 順で返す。
    items.sort_by(|left, right| left.id.cmp(&right.id));

    let mut counts = PromptCounts::default();
    for item in items {
        counts.items += 1;
        match item.prompt.as_deref() {
            Some(text) => {
                counts.prompts += 1;
                if text.trim().is_empty() {
                    counts.empty_prompts += 1;
                }
            }
            None => {
                counts.missing_prompts += 1;
            }
        }
        counts.clips += item.clips.len() as u64;
        if item.clips.is_empty() {
            counts.missing_clips += 1;
        }
        if item.reference.is_some() {
            counts.with_ref += 1;
        }
        if item.face_sim.is_some() {
            counts.with_face_sim += 1;
        }

        entries.push(item);
    }

    counts
}

/// 1 件分の走査結果を組み立てる。`None` は一覧に出さない項目（#166）。
fn build_item(
    id: String,
    builder: ItemBuilder,
    root_label: &str,
    batch_name: &str,
    batch_path: &str,
) -> Option<PromptItem> {
    let mut clips: Vec<String> = builder
        .clips
        .iter()
        .map(|path| db::display_path(path))
        .collect();
    clips.sort();

    // #166: 退避済み（却下 + クリップ無し）は一覧に出さない。
    // 却下してもクリップが残っている間は、取り消せるよう表示する。
    if builder.status == TakeStatus::Rejected && clips.is_empty() {
        return None;
    }

    // #170: 日付はプロンプト / クリップの最終更新のうち新しい方。
    // 尺・解像度は先頭クリップのヘッダーから読む（ffmpeg は使わない）。
    let modified_ms = builder
        .clips
        .iter()
        .filter_map(|path| modified_ms(path))
        .chain(builder.prompt_path.as_deref().and_then(modified_ms))
        .max();
    let meta = builder
        .clips
        .first()
        .map(|path| clipmeta::read(path))
        .unwrap_or_default();

    Some(PromptItem {
        id,
        root: root_label.to_string(),
        batch: batch_name.to_string(),
        batch_path: batch_path.to_string(),
        prompt: builder.prompt,
        prompt_path: builder.prompt_path.map(|path| db::display_path(&path)),
        clip_path: clips.first().cloned(),
        clips,
        reference: builder.reference,
        refs: builder.refs,
        face_sim: builder.face_sim,
        modified_ms,
        duration_ms: meta.duration_ms,
        width: meta.width,
        height: meta.height,
        status: builder.status,
        seed: builder.seed,
        created_at: builder.created_at,
    })
}

/// `prompts/<id>.txt` を読み、id → ビルダーにプロンプトを入れる。
fn read_prompts(
    batch: &Path,
    builders: &mut BTreeMap<String, ItemBuilder>,
    errors: &mut Vec<String>,
) {
    let dir = batch.join("prompts");
    // `prompts/` が無いのは正常（clips だけのバッチもある）。
    let Ok(read) = fs::read_dir(&dir) else {
        return;
    };

    for entry in read.flatten() {
        let path = entry.path();
        let is_txt = path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("txt"));
        if !is_txt || !entry.file_type().is_ok_and(|file_type| file_type.is_file()) {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_string)
        else {
            continue;
        };

        let builder = builders.entry(id).or_default();
        builder.prompt_path = Some(path.clone());
        match read_prompt_text(&path) {
            Ok(text) => builder.prompt = Some(text),
            Err(source) => {
                push_error(
                    errors,
                    format!(
                        "プロンプトを読めません: {}: {source}",
                        db::display_path(&path)
                    ),
                );
                builder.prompt = None;
            }
        }
    }
}

fn read_prompt_text(path: &Path) -> io::Result<String> {
    let meta = fs::metadata(path)?;
    if meta.len() > MAX_PROMPT_BYTES {
        return Err(io::Error::other("ファイルが大きすぎます"));
    }
    let bytes = fs::read(path)?;
    let text = String::from_utf8_lossy(&bytes);
    // BOM と前後の空白・改行を落とす。空プロンプトは `Some("")` になる。
    Ok(text.trim_start_matches('\u{feff}').trim().to_string())
}

/// `index.json` の `id` / `ref` / `face_sim` を読む。壊れていても走査は続ける。
fn read_index(
    batch: &Path,
    builders: &mut BTreeMap<String, ItemBuilder>,
    errors: &mut Vec<String>,
) {
    let path = batch.join("index.json");
    if !path.is_file() {
        return;
    }

    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(source) => {
            push_error(
                errors,
                format!(
                    "index.json を読めません: {}: {source}",
                    db::display_path(&path)
                ),
            );
            return;
        }
    };
    let parsed: Vec<IndexEntry> = match serde_json::from_slice(&bytes) {
        Ok(parsed) => parsed,
        Err(source) => {
            push_error(
                errors,
                format!(
                    "index.json を解析できません: {}: {source}",
                    db::display_path(&path)
                ),
            );
            return;
        }
    };

    for entry in parsed {
        let Some(id) = entry
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        let builder = builders.entry(id.to_string()).or_default();
        // #168: 新しい `refs` を優先し、古い `ref` だけの index も読めるようにする。
        let mut refs: Vec<String> = entry
            .refs
            .unwrap_or_default()
            .into_iter()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .take(3)
            .collect();
        if refs.is_empty() {
            if let Some(reference) = entry
                .reference
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                refs.push(reference.to_string());
            }
        }
        if let Some(first) = refs.first() {
            builder.reference = Some(first.clone());
            builder.refs = refs;
        }
        if let Some(face_sim) = entry.face_sim.filter(|value| value.is_finite()) {
            builder.face_sim = Some(face_sim);
        }
        if let Some(status) = entry.status.as_deref().and_then(TakeStatus::parse) {
            builder.status = status;
        }
        if let Some(seed) = entry.seed {
            builder.seed = Some(seed);
        }
        if let Some(created_at) = entry.created_at {
            builder.created_at = Some(created_at);
        }
    }
}

/// `clips/<id>_*.mp4` を既知の id に対応づける。
///
/// id 自体に `_` が含まれる（`p01_wall_undress`）ため、単純な分割ではなく
/// 「`<id>_` で始まる」かつ「最も長い id」を選ぶ。`__norm` の派生は数えない。
fn attach_clips(batch: &Path, builders: &mut BTreeMap<String, ItemBuilder>) {
    let dir = batch.join("clips");
    let Ok(read) = fs::read_dir(&dir) else {
        return;
    };

    // 長い id を先に比較する（`p01_wall` より `p01_wall_undress` を優先）。
    let mut ids: Vec<(String, String)> = builders
        .keys()
        .map(|id| (id.clone(), id.to_lowercase()))
        .collect();
    ids.sort_by(|(left, _), (right, _)| right.len().cmp(&left.len()).then_with(|| left.cmp(right)));

    for entry in read.flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|file_type| file_type.is_file()) {
            continue;
        }
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let lower_name = name.to_lowercase();
        if !lower_name.ends_with(".mp4") || lower_name.contains("__norm") {
            continue;
        }
        let matched = ids.iter().find(|(_, lower_id)| {
            lower_name
                .strip_prefix(lower_id.as_str())
                .is_some_and(|rest| rest.starts_with('_'))
        });
        let Some((id, _)) = matched else {
            continue;
        };
        if let Some(builder) = builders.get_mut(id) {
            builder.clips.push(path);
        }
    }

    // 念のため、ディレクトリの列挙順に依存しないよう名前順にそろえる。
    for builder in builders.values_mut() {
        builder.clips.sort();
    }
}

fn push_error(errors: &mut Vec<String>, message: String) {
    if errors.len() < MAX_ERRORS {
        errors.push(message);
    }
}

/// ファイルの最終更新を UNIX エポックからのミリ秒で返す（読めなければ `None`）。
fn modified_ms(path: &Path) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    modified
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|elapsed| elapsed.as_millis() as u64)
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

    fn touch(path: &Path) {
        write(path, "");
    }

    fn roots(dir: &Path) -> Vec<String> {
        vec![db::display_path(dir)]
    }

    #[test]
    fn no_roots_returns_empty_summary() {
        let summary = scan(&[]);
        assert!(summary.roots.is_empty());
        assert!(summary.entries.is_empty());
        assert_eq!(summary.totals.items, 0);
        assert_eq!(summary.missing_roots, 0);
        assert!(summary.errors.is_empty());
    }

    #[test]
    fn missing_root_is_reported_without_failing() {
        let dir = TempDir::new().unwrap();
        let missing = dir.path().join("does-not-exist");
        let summary = scan(&roots(&missing));

        assert_eq!(summary.missing_roots, 1);
        assert_eq!(summary.roots.len(), 1);
        assert!(!summary.roots[0].exists);
        assert!(summary.roots[0].error.is_some());
        assert!(!summary.errors.is_empty());
        assert!(summary.entries.is_empty());
    }

    #[test]
    fn file_root_is_reported_as_not_a_folder() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("not-a-folder.txt");
        write(&file, "hello");

        let summary = scan(&roots(&file));
        assert_eq!(summary.missing_roots, 1);
        assert!(!summary.roots[0].exists);
        assert!(summary.roots[0]
            .error
            .as_deref()
            .unwrap()
            .contains("フォルダではありません"));
    }

    #[test]
    fn scans_prompts_clips_and_index_with_counts() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch_a");
        write(&batch.join("prompts").join("p01.txt"), "line one");
        write(&batch.join("prompts").join("p02.txt"), "");
        write(&batch.join("prompts").join("p09.txt"), "prompt only");
        touch(&batch.join("clips").join("p01_00001_.mp4"));
        touch(&batch.join("clips").join("p01_00002_.mp4"));
        touch(&batch.join("clips").join("p02_00001_.mp4"));
        touch(&batch.join("clips").join("p02_00001__norm.mp4"));
        touch(&batch.join("clips").join("orphan_99999_.mp4"));
        write(
            &batch.join("index.json"),
            r#"[
              {"id":"p01","ref":"ref_a.jpg","face_sim":0.51,"seed":1234,"created_at":1700000000000},
              {"id":"p02","refs":["ref_b.png","ref_c.png"],"face_sim":0.62},
              {"id":"p03","ref":"ref_c.jpg"}
            ]"#,
        );

        let summary = scan(&roots(dir.path()));

        assert_eq!(summary.missing_roots, 0);
        assert_eq!(summary.totals.batches, 1);
        assert_eq!(summary.totals.items, 4, "p01/p02/p03/p09 の和集合");
        assert_eq!(summary.totals.prompts, 3);
        assert_eq!(summary.totals.empty_prompts, 1);
        assert_eq!(summary.totals.missing_prompts, 1, "p03 は index のみ");
        assert_eq!(summary.totals.clips, 3, "__norm と孤立クリップは数えない");
        assert_eq!(summary.totals.missing_clips, 2, "p03 と p09");
        assert_eq!(
            summary.totals.with_ref, 3,
            "#168: refs だけの項目も参照あり"
        );
        assert_eq!(summary.totals.with_face_sim, 2);

        let items: BTreeMap<&str, &PromptItem> = summary
            .entries
            .iter()
            .map(|item| (item.id.as_str(), item))
            .collect();
        assert_eq!(items["p01"].prompt.as_deref(), Some("line one"));
        assert_eq!(items["p01"].clips.len(), 2);
        assert_eq!(items["p01"].reference.as_deref(), Some("ref_a.jpg"));
        assert_eq!(items["p01"].refs, vec!["ref_a.jpg"]);
        assert_eq!(items["p01"].seed, Some(1234));
        assert_eq!(items["p01"].created_at, Some(1_700_000_000_000));
        // #168: `refs` 配列があれば順番どおりに読む（`reference` は先頭）。
        assert_eq!(items["p02"].refs, vec!["ref_b.png", "ref_c.png"]);
        assert_eq!(items["p02"].reference.as_deref(), Some("ref_b.png"));
        assert_eq!(items["p02"].prompt.as_deref(), Some(""));
        assert_eq!(items["p02"].face_sim, Some(0.62));
        assert!(items["p03"].prompt.is_none());
        assert!(items["p03"].clips.is_empty());
        assert_eq!(items["p09"].clip_path, None);
        assert!(items["p01"].batch_path.ends_with("batch_a"));
        // #170: 更新日時はプロンプト / クリップのファイルから取る。
        assert!(items["p01"].modified_ms.is_some());
        // 中身が空の mp4 は尺・解像度を取れない（走査は止めない）。
        assert_eq!(items["p01"].duration_ms, None);
        assert_eq!(items["p01"].width, None);
        assert_eq!(items["p01"].height, None);
    }

    #[test]
    fn root_can_be_a_single_batch_folder() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch_self");
        write(&batch.join("prompts").join("only.txt"), "just one");
        touch(&batch.join("clips").join("only_00001_.mp4"));

        let summary = scan(&roots(&batch));
        assert_eq!(summary.totals.batches, 1);
        assert_eq!(summary.totals.items, 1);
        assert_eq!(summary.totals.prompts, 1);
        assert_eq!(summary.totals.clips, 1);
        assert_eq!(summary.entries[0].batch, "batch_self");
    }

    #[test]
    fn scans_multiple_batches_under_a_root() {
        let dir = TempDir::new().unwrap();
        for name in ["batch_b", "batch_a"] {
            let batch = dir.path().join(name);
            write(&batch.join("prompts").join(format!("{name}_001.txt")), name);
            touch(&batch.join("clips").join(format!("{name}_001_00001_.mp4")));
        }
        // index.json だけのフォルダはバッチ扱いしない。
        write(
            &dir.path().join("refs").join("index.json"),
            r#"[{"id":"ref_only","ref":"x.jpg"}]"#,
        );

        let summary = scan(&roots(dir.path()));
        assert_eq!(summary.totals.batches, 2);
        assert_eq!(summary.totals.items, 2);
        assert!(
            summary
                .entries
                .iter()
                .all(|item| item.batch.starts_with("batch_")),
            "index.json だけの refs は含めない"
        );
    }

    // -----------------------------------------------------------------------
    // #146: 2 階層対応（グループフォルダをルートにしたとき）
    // -----------------------------------------------------------------------

    fn normalize(path: &str) -> String {
        path.replace('\\', "/")
    }

    #[test]
    fn finds_batches_two_levels_below_the_root() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("mio").join("batch37_civitai");
        write(&batch.join("prompts").join("p01.txt"), "two levels");
        touch(&batch.join("clips").join("p01_00001_.mp4"));

        let summary = scan(&roots(dir.path()));

        assert_eq!(summary.totals.batches, 1);
        assert_eq!(summary.totals.items, 1);
        assert_eq!(summary.totals.prompts, 1);
        assert_eq!(summary.totals.clips, 1);
        assert_eq!(summary.entries[0].batch, "batch37_civitai");
        assert_eq!(summary.roots[0].counts.batches, 1);
        assert_eq!(summary.roots[0].batches.len(), 1);
        assert!(normalize(&summary.roots[0].batches[0]).ends_with("mio/batch37_civitai"));
    }

    #[test]
    fn scans_batches_at_one_and_two_levels_together() {
        let dir = TempDir::new().unwrap();
        let direct = dir.path().join("batch_direct");
        write(&direct.join("prompts").join("d01.txt"), "direct");
        let nested = dir.path().join("civitai").join("raw_clips");
        write(&nested.join("prompts").join("n01.txt"), "nested");
        // 孫がバッチでないフォルダ（子の子の子）は見ない。
        let too_deep = dir.path().join("studies").join("misc").join("batch_deep");
        write(&too_deep.join("prompts").join("x01.txt"), "deep");

        let summary = scan(&roots(dir.path()));

        assert_eq!(summary.totals.batches, 2, "直下 1 件 + 2 階層 1 件");
        assert_eq!(summary.totals.items, 2);
        let ids: Vec<&str> = summary
            .entries
            .iter()
            .map(|item| item.id.as_str())
            .collect();
        assert!(ids.contains(&"d01"));
        assert!(ids.contains(&"n01"));
        assert!(!ids.contains(&"x01"), "3 階層下は走査しない");
    }

    #[test]
    fn group_root_still_scans_batches_directly_under_it() {
        // 1 階層ルート（`ai\mio` 直接指定）の回帰。
        let dir = TempDir::new().unwrap();
        let group = dir.path().join("mio");
        for name in ["batch_37", "batch_38"] {
            let batch = group.join(name);
            write(&batch.join("prompts").join("p01.txt"), name);
            touch(&batch.join("clips").join("p01_00001_.mp4"));
        }

        let summary = scan(&roots(&group));

        assert_eq!(summary.totals.batches, 2);
        assert_eq!(summary.totals.items, 2);
        assert_eq!(summary.roots[0].batches.len(), 2);
        assert!(summary.roots[0]
            .batches
            .iter()
            .all(|path| normalize(path).contains("/mio/batch_")));
    }

    #[test]
    fn skips_hidden_target_and_node_modules_while_descending() {
        let dir = TempDir::new().unwrap();
        let ok = dir.path().join("mio").join("batch_ok");
        write(&ok.join("prompts").join("ok.txt"), "ok");
        for skipped in [".git", "target", "node_modules"] {
            let batch = dir.path().join(skipped).join("batch_skipped");
            write(&batch.join("prompts").join("skip.txt"), "skip");
        }

        let summary = scan(&roots(dir.path()));

        assert_eq!(
            summary.totals.batches, 1,
            "隠し・target・node_modules は降りない"
        );
        assert_eq!(summary.entries.len(), 1);
        assert_eq!(summary.entries[0].batch, "batch_ok");
    }

    #[test]
    fn summary_lists_at_most_max_listed_batches() {
        let dir = TempDir::new().unwrap();
        for number in 1..=MAX_LISTED_BATCHES + 2 {
            let batch = dir.path().join(format!("batch_{number:02}"));
            write(&batch.join("prompts").join("p01.txt"), "x");
        }

        let summary = scan(&roots(dir.path()));

        assert_eq!(summary.totals.batches, (MAX_LISTED_BATCHES + 2) as u64);
        assert_eq!(summary.roots[0].counts.batches, summary.totals.batches);
        assert_eq!(summary.roots[0].batches.len(), MAX_LISTED_BATCHES);
        let listed: Vec<String> = summary.roots[0]
            .batches
            .iter()
            .map(|path| {
                normalize(path)
                    .rsplit('/')
                    .next()
                    .unwrap_or_default()
                    .to_string()
            })
            .collect();
        assert_eq!(
            listed,
            (1..=MAX_LISTED_BATCHES)
                .map(|number| format!("batch_{number:02}"))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn clip_ids_prefer_the_longest_match() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch");
        write(&batch.join("prompts").join("p01_wall.txt"), "short");
        write(&batch.join("prompts").join("p01_wall_undress.txt"), "long");
        touch(&batch.join("clips").join("p01_wall_00001_.mp4"));
        touch(&batch.join("clips").join("p01_wall_undress_00002_.mp4"));

        let summary = scan(&roots(&batch));
        let items: BTreeMap<&str, &PromptItem> = summary
            .entries
            .iter()
            .map(|item| (item.id.as_str(), item))
            .collect();
        assert_eq!(items["p01_wall"].clips.len(), 1);
        assert_eq!(items["p01_wall_undress"].clips.len(), 1);
        assert_eq!(summary.totals.clips, 2);
    }

    #[test]
    fn broken_index_json_does_not_stop_the_scan() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch");
        write(&batch.join("prompts").join("p01.txt"), "ok");
        write(&batch.join("index.json"), "{ not json");
        touch(&batch.join("clips").join("p01_00001_.mp4"));

        let summary = scan(&roots(&batch));
        assert_eq!(summary.totals.items, 1);
        assert_eq!(summary.totals.prompts, 1);
        assert_eq!(summary.totals.clips, 1);
        assert!(summary
            .errors
            .iter()
            .any(|error| error.contains("index.json")));
    }

    /// プロトタイプ相当（190 件）のバッチでも件数がずれない。
    #[test]
    fn scans_190_entries_with_expected_counts() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch_190");
        fs::create_dir_all(batch.join("prompts")).unwrap();
        fs::create_dir_all(batch.join("clips")).unwrap();

        let mut index = String::from("[\n");
        for number in 0..190 {
            let id = format!("p{number:03}");
            write(&batch.join("prompts").join(format!("{id}.txt")), &id);
            touch(&batch.join("clips").join(format!("{id}_00001_.mp4")));
            if number > 0 {
                index.push_str(",\n");
            }
            if number % 2 == 0 {
                index.push_str(&format!(
                    r#"  {{"id":"{id}","ref":"ref.jpg","face_sim":0.5}}"#
                ));
            } else {
                index.push_str(&format!(r#"  {{"id":"{id}","face_sim":0.6}}"#));
            }
        }
        index.push_str("\n]");
        write(&batch.join("index.json"), &index);

        let summary = scan(&roots(dir.path()));
        assert_eq!(summary.totals.batches, 1);
        assert_eq!(summary.totals.items, 190);
        assert_eq!(summary.totals.prompts, 190);
        assert_eq!(summary.totals.clips, 190);
        assert_eq!(summary.totals.with_ref, 95);
        assert_eq!(summary.totals.with_face_sim, 190);
        assert_eq!(summary.totals.missing_prompts, 0);
        assert_eq!(summary.totals.missing_clips, 0);
        assert_eq!(summary.entries.len(), 190);
    }

    #[test]
    fn reads_take_status_and_keeps_it_across_rescans() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch");
        write(&batch.join("prompts").join("p01.txt"), "one");
        touch(&batch.join("clips").join("p01_00001_.mp4"));
        write(
            &batch.join("index.json"),
            r#"[{"id":"p01","status":"adopted"}]"#,
        );

        let first = scan(&roots(&batch));
        assert_eq!(first.entries[0].status, TakeStatus::Adopted);
        let second = scan(&roots(&batch));
        assert_eq!(second.entries[0].status, TakeStatus::Adopted);
    }

    #[test]
    fn rejected_take_without_clips_disappears_from_the_list() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch");
        write(&batch.join("prompts").join("p01.txt"), "one");
        write(&batch.join("prompts").join("p02.txt"), "two");
        touch(&batch.join("clips").join("p01_00001_.mp4"));
        touch(&batch.join("clips").join("p02_00001_.mp4"));
        write(
            &batch.join("index.json"),
            r#"[
              {"id":"p01","status":"rejected"},
              {"id":"p02","status":"neutral"}
            ]"#,
        );

        let before = scan(&roots(&batch));
        assert_eq!(before.entries.len(), 2, "却下でもクリップがあれば残す");

        // 退避（移動）後は p01 のクリップが無くなる。
        fs::create_dir_all(batch.join("clips").join("_old")).unwrap();
        fs::rename(
            batch.join("clips").join("p01_00001_.mp4"),
            batch.join("clips").join("_old").join("p01_00001_.mp4"),
        )
        .unwrap();

        let after = scan(&roots(&batch));
        assert_eq!(after.entries.len(), 1);
        assert_eq!(after.entries[0].id, "p02");
        assert_eq!(after.totals.items, 1);
        assert_eq!(after.totals.clips, 1);
        // status は index.json に残っている（再走査で消えない）。
        assert_eq!(
            crate::promptlab::takes::read_statuses(&batch)
                .unwrap()
                .get("p01"),
            Some(&TakeStatus::Rejected)
        );
    }

    #[test]
    fn duplicate_roots_are_scanned_once() {
        let dir = TempDir::new().unwrap();
        let batch = dir.path().join("batch");
        write(&batch.join("prompts").join("p01.txt"), "x");
        let root = db::display_path(&batch);
        let summary = scan(&[root.clone(), root.to_uppercase()]);

        assert_eq!(summary.roots.len(), 1);
        assert_eq!(summary.totals.items, 1);
    }
}
