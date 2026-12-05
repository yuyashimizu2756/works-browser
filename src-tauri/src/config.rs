//! アプリ設定（`config.json`）。
//!
//! #21 / #81 で追加した表示モード（作品 / ファイル / タイムライン）とサムネイル表示トグル、
//! #22 で追加したプライバシーシールド、#8 の除外パターン・サムネイル・再生音量の
//! 設定を保存する。保存先は `%APPDATA%\works-browser\config.json`。
//! 開発・検証では `WORKS_BROWSER_CONFIG` で上書きできる。
//!
//! 壊れた JSON は `config.json.bak` に退避してから既定値で起動する。
//! 未知の値は既定値（作品 / サムネ表示 / Ctrl+Shift+P / 1 秒 / 512MB）に丸める。
//! 設定は「次回起動時に復元できればよい」ので、読み込みでアプリを止めない。

use std::fs;
use std::io;
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// 作品カードグリッド。
pub const VIEW_MODE_WORKS: &str = "works";
/// `files` を直接並べるファイルモード。
pub const VIEW_MODE_FILES: &str = "files";
/// #81: 更新日のローカル日付ごとにまとめるタイムライン。
pub const VIEW_MODE_TIMELINE: &str = "timeline";
/// #59: お気に入りの管理画面（フォルダツリー＋一覧）。
pub const VIEW_MODE_FAVORITES: &str = "favorites";

/// #22: シールド解除の長押し時間（ミリ秒）。
pub const SHIELD_HOLD_MS: [u32; 3] = [500, 1_000, 2_000];
/// #22: シールド中の見た目（ファイル名リスト）。
pub const SHIELD_APPEARANCE_FILES: &str = "files";
/// #22: シールド中の見た目（無地）。
pub const SHIELD_APPEARANCE_PLAIN: &str = "plain";
/// #22: 既定のグローバルホットキー。
pub const DEFAULT_SHIELD_HOTKEY: &str = "Ctrl+Shift+P";
/// #73: ComfyUI の既定 URL（ローカルの ComfyUI）。
pub const DEFAULT_COMFY_URL: &str = "http://127.0.0.1:8188";
/// #155: 生成結果の保存形式（バッチ形式。既定）。
pub const OUTPUT_LAYOUT_BATCH: &str = "batch";
/// #155: 生成結果の保存形式（従来のジョブフォルダ形式）。
pub const OUTPUT_LAYOUT_FLAT: &str = "flat";

/// #8: 除外パターンの既定値（1 行 1 glob）。`.*` はドットで始まる名前すべて。
pub const DEFAULT_EXCLUDE_PATTERNS: [&str; 3] = ["node_modules", "__pycache__", ".*"];
/// #8: 除外パターンの最大件数。
pub const MAX_EXCLUDE_PATTERNS: usize = 200;
/// #8: 除外パターン 1 件の最大長。
pub const MAX_EXCLUDE_PATTERN_LEN: usize = 200;

/// #8: WebP の既定品質（#3 と同じ）。
pub const DEFAULT_THUMB_QUALITY: f32 = 75.0;
/// #8: サムネイルキャッシュの既定上限（MB）。
pub const DEFAULT_THUMB_CACHE_LIMIT_MB: u32 = 512;
/// #8: キャッシュ上限の範囲（0 は無制限）。
pub const THUMB_CACHE_LIMIT_RANGE_MB: RangeInclusive<u32> = 0..=102_400;
/// #8: 品質の範囲。
pub const THUMB_QUALITY_RANGE: RangeInclusive<f32> = 1.0..=100.0;

/// #116: プロンプト工房のライブラリとして走査するフォルダの最大件数。
pub const MAX_PROMPT_ROOTS: usize = 50;

/// #167: 生成プリセットの最大件数。
pub const MAX_GEN_PRESETS: usize = 50;
/// #167: 生成プリセット名の最大長。
pub const MAX_GEN_PRESET_NAME_LEN: usize = 60;
/// #167: プリセットに保存する参照画像の最大枚数（H3 は 2 枚まで）。
pub const MAX_GEN_PRESET_REFS: usize = 2;

/// #167: 生成プリセット 1 件。
///
/// 解像度・フレーム数・steps・LoRA・参照画像・テンプレートを名前でまとめる。
/// `template` はテンプレ選択（#137 / #139）と同じ拡張子なしの名前
/// （例 `03_10eros_full`）。選択時に実パスへ解決して
/// [`AppConfig::comfy_template_path`] へ保存する。
///
/// 削除は論理削除（`deleted`）。最後に使った名前を
/// [`AppConfig::last_gen_preset`] に残すため、行そのものは消さない。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct GenPreset {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub steps: u32,
    /// 表示用の LoRA 名（空なら指定なし）。
    pub lora: String,
    /// H3 に渡す参照画像（ComfyUI の `input` 内の名前）。先頭 2 枚を使う。
    pub refs: Vec<String>,
    /// テンプレート名（拡張子なし）。空ならテンプレを切り替えない。
    pub template: String,
    /// 論理削除。一覧から外すだけで設定には残す。
    pub deleted: bool,
}

impl Default for GenPreset {
    fn default() -> Self {
        Self {
            name: String::new(),
            width: 576,
            height: 864,
            frames: 124,
            steps: 4,
            lora: String::new(),
            refs: Vec::new(),
            template: String::new(),
            deleted: false,
        }
    }
}

impl GenPreset {
    /// #167: 同梱する初期プリセット。
    ///
    /// テンプレ名は #137 / #139 の一覧（`comfy_template_dir`）と対応する。
    pub fn defaults() -> Vec<Self> {
        vec![
            Self {
                name: "標準".to_string(),
                width: 768,
                height: 1024,
                frames: 240,
                steps: 4,
                template: "03_10eros_full".to_string(),
                ..Self::default()
            },
            Self {
                name: "notice".to_string(),
                width: 576,
                height: 1024,
                frames: 240,
                steps: 4,
                template: "01_dasiwa_turbo".to_string(),
                ..Self::default()
            },
        ]
    }
}

/// #167: 名前の前後空白を落とし、範囲外の値を丸める。
///
/// 名前が空のプリセットは選べないので落とす。削除済み（`deleted`）は
/// 最後に使った名前の解決に要るので残す。
fn normalize_gen_presets(presets: Vec<GenPreset>) -> Vec<GenPreset> {
    let mut out = Vec::new();
    for mut preset in presets {
        preset.name = preset.name.trim().to_string();
        if preset.name.is_empty() {
            continue;
        }
        if preset.name.chars().count() > MAX_GEN_PRESET_NAME_LEN {
            preset.name = preset.name.chars().take(MAX_GEN_PRESET_NAME_LEN).collect();
        }
        // 名前は選択キーなので一意にする（手で編集された設定の重複は先勝ち）。
        if out
            .iter()
            .any(|existing: &GenPreset| existing.name == preset.name)
        {
            continue;
        }
        preset.width = preset.width.clamp(64, 4_096);
        preset.height = preset.height.clamp(64, 4_096);
        preset.frames = preset.frames.clamp(1, 1_000);
        preset.steps = preset.steps.clamp(1, 100);
        preset.lora = preset.lora.trim().to_string();
        preset.template = preset.template.trim().to_string();
        preset.refs = preset
            .refs
            .into_iter()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .take(MAX_GEN_PRESET_REFS)
            .collect();
        out.push(preset);
        if out.len() >= MAX_GEN_PRESETS {
            break;
        }
    }
    out
}

/// `config.json` の中身。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    /// `works` | `files` | `timeline`。
    pub view_mode: String,
    /// false のときサムネイルを一切読まない（#21 のコンパクト表示）。
    /// #22: 互換のため残す旧キー。UI は起動時にこの値を読まない
    /// （表示状態は保存せず、起動ごとに必ず非表示から始める）。
    pub thumbnails_visible: bool,
    /// #22: グローバルホットキー（例 `Ctrl+Shift+P`）。
    pub shield_hotkey: String,
    /// #22: 解除に必要な長押し時間（500 / 1000 / 2000）。
    pub shield_hold_ms: u32,
    /// #22: 起動直後からシールドするか。
    pub shield_start_hidden: bool,
    /// #22: シールド中の見た目（`files` | `plain`）。
    pub shield_appearance: String,
    /// #8: 走査から除外する glob パターン（1 行 1 件）。
    pub exclude_patterns: Vec<String>,
    /// #8: 動画サムネイルに使う ffmpeg のパス。空なら自動検出。
    pub ffmpeg_path: String,
    /// #8: サムネイルの WebP 品質（1–100）。
    pub thumb_quality: f32,
    /// #8: サムネイルキャッシュの上限（MB、0 は無制限）。
    pub thumb_cache_limit_mb: u32,
    /// #45: 表示 OFF のままサムネイルを裏で生成するか（既定 ON）。
    ///
    /// 表示（#22 / #41）には影響しない。OFF にすると自動生成を止める。
    pub thumb_background: bool,
    /// #8: 動画の音量を次回起動時に復元するか（既定 false = 毎回ミュート）。
    pub remember_volume: bool,
    /// #7: フォルダ監視を有効にするか（既定で有効）。
    pub watch_enabled: bool,
    /// #7: 監視から除外するパスの glob（ファイル名 / ルート相対パスに一致）。
    pub watch_exclude: Vec<String>,
    /// #7: ネットワークドライブ（`L:\` や UNC）も監視するか。既定は監視しない。
    pub watch_network_drives: bool,
    /// #39: `.ts` を MPEG-TS として索引するか。既定は `false`
    /// （TypeScript のソースを動画として拾わないため）。
    pub index_mpeg_ts: bool,
    /// #46: 中間ファイル（`segments/` 配下の素材）も一覧に出すか。
    ///
    /// 既定は `false`。完成品（`final_long.mp4`）と素材が同じ映像になるため、
    /// 作品のファイル一覧・ライトボックス・ファイルモード・検索からは外す。
    /// ON にすると作業中の確認用に従来どおり全部見える。
    pub show_intermediate_files: bool,
    /// #73: ComfyUI の URL（`GET /system_stats` / `POST /prompt` の接続先）。
    pub comfy_url: String,
    /// #73: ComfyUI の workflows フォルダ（`ComfyUI/user/default/workflows`）。
    /// 空なら「ComfyUI へ」で workflow を保存できない。
    pub comfy_workflows_dir: String,
    /// #123: 工房の生成結果（テイク）を置くフォルダ。空なら REAL 生成できない。
    pub comfy_output_dir: String,
    /// #155: 生成結果を入れるバッチフォルダの名前。空なら日付＋連番
    /// （`YYYYMMDD_a` → `_b` …）を自動で決める。
    pub comfy_batch_name: String,
    /// #155: 生成結果の保存形式。`batch`（既定）は
    /// `<出力フォルダ>/<batch>/{prompts,clips,index.json}`、
    /// `flat` は従来どおり `<出力フォルダ>/<job id>/<file>`。
    pub output_layout: String,
    /// #123: H3 の API 形式 workflow（ref2v）テンプレートのパス。
    /// 空なら REAL 生成できない（DEMO は動く）。
    pub comfy_template_path: String,
    /// #137: H3 テンプレートの置き場。直下と `advanced/` の `*.json` を
    /// 候補として列挙する。空なら一覧は出さず、`comfy_template_path` を直接使う。
    pub comfy_template_dir: String,
    /// #123: H3 に渡す 1 枚目の参照画像（ComfyUI の `input` 内の名前）。
    /// 空ならテンプレートの値をそのまま使う。
    pub comfy_ref_image: String,
    /// #123: H3 に渡す 2 枚目の参照画像。空なら 1 枚参照のまま。
    pub comfy_ref_image2: String,
    /// #168: ComfyUI の `input` フォルダ（参照画像の一覧に使う）。
    ///
    /// 空なら `comfy_workflows_dir`（`ComfyUI/user/default/workflows`）の
    /// 先祖から `input` を探す。見つからなければ一覧は空になる。
    pub comfy_input_dir: String,
    /// #123: GPU が無い環境向けの DEMO 生成（進捗だけ動く）。既定は ON。
    pub comfy_demo: bool,
    /// #181: ComfyUI の起動コマンド（例 `python main.py --port 8188`）。
    ///
    /// 公開リポジトリなので特定のローカルパスは既定値に埋めない（既定は空 =
    /// 未設定）。空のとき「起動」は失敗理由を返すだけで、勝手に何も起動しない。
    pub comfy_launch_command: String,
    /// #181: 起動コマンドを実行する作業ディレクトリ。空ならカレント。
    pub comfy_launch_dir: String,
    /// #57: 最後に使ったお気に入りフォルダ（★の 1 クリックで入れる先）。
    ///
    /// `None` は未分類。存在しないフォルダが残っていても、読み込み時に
    /// [`AppConfig::normalized`] は消さない（DB 側の一覧と突き合わせて UI が未分類へ倒す）。
    pub last_favorite_folder: Option<i64>,
    /// #116: プロンプト工房のライブラリとして走査するフォルダ。
    ///
    /// 索引 DB の `roots`（ライブラリの走査対象）とは独立。ここに追加しても
    /// 作品・ファイルの索引は増えない。H3 のバッチフォルダ
    /// （`<batch>/prompts/<id>.txt` + `clips/<id>_*.mp4` + `index.json`）を
    /// 含むフォルダ、またはバッチフォルダそのものを指定する。
    pub prompt_roots: Vec<String>,
    /// #167: 生成プリセット（名前付きの解像度 / frames / steps / LoRA / 参照 / テンプレ）。
    ///
    /// 未設定の設定ファイルでは [`GenPreset::defaults`] を同梱する。空配列は
    /// 「すべて削除した」状態なので、既定には戻さない。
    pub gen_presets: Vec<GenPreset>,
    /// #167: 最後に使った生成プリセットの名前。無ければ `None`。
    pub last_gen_preset: Option<String>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            view_mode: VIEW_MODE_WORKS.to_string(),
            // #22: 互換のための旧キー。起動時の表示復元には使わない
            thumbnails_visible: false,
            shield_hotkey: DEFAULT_SHIELD_HOTKEY.to_string(),
            shield_hold_ms: 1_000,
            shield_start_hidden: false,
            shield_appearance: SHIELD_APPEARANCE_FILES.to_string(),
            exclude_patterns: DEFAULT_EXCLUDE_PATTERNS
                .iter()
                .map(|pattern| (*pattern).to_string())
                .collect(),
            ffmpeg_path: String::new(),
            thumb_quality: DEFAULT_THUMB_QUALITY,
            thumb_cache_limit_mb: DEFAULT_THUMB_CACHE_LIMIT_MB,
            thumb_background: true,
            remember_volume: false,
            watch_enabled: true,
            watch_exclude: Vec::new(),
            watch_network_drives: false,
            index_mpeg_ts: false,
            show_intermediate_files: false,
            comfy_url: DEFAULT_COMFY_URL.to_string(),
            comfy_workflows_dir: String::new(),
            comfy_output_dir: String::new(),
            comfy_batch_name: String::new(),
            output_layout: OUTPUT_LAYOUT_BATCH.to_string(),
            comfy_template_path: String::new(),
            comfy_template_dir: String::new(),
            comfy_ref_image: String::new(),
            comfy_ref_image2: String::new(),
            comfy_input_dir: String::new(),
            comfy_demo: true,
            comfy_launch_command: String::new(),
            comfy_launch_dir: String::new(),
            last_favorite_folder: None,
            prompt_roots: Vec::new(),
            gen_presets: GenPreset::defaults(),
            last_gen_preset: None,
        }
    }
}

impl AppConfig {
    /// 未知の値を既定値に寄せる（古い設定を読んだとき用）。
    pub fn normalized(mut self) -> Self {
        if self.view_mode != VIEW_MODE_FILES
            && self.view_mode != VIEW_MODE_TIMELINE
            && self.view_mode != VIEW_MODE_FAVORITES
        {
            self.view_mode = VIEW_MODE_WORKS.to_string();
        }
        self.shield_hotkey = self.shield_hotkey.trim().to_string();
        if self.shield_hotkey.is_empty() {
            self.shield_hotkey = DEFAULT_SHIELD_HOTKEY.to_string();
        }
        if !SHIELD_HOLD_MS.contains(&self.shield_hold_ms) {
            self.shield_hold_ms = 1_000;
        }
        if self.shield_appearance != SHIELD_APPEARANCE_PLAIN {
            self.shield_appearance = SHIELD_APPEARANCE_FILES.to_string();
        }

        // #8: 除外パターンは前後の空白を落とし、空行・重複（大文字小文字無視）を畳む。
        let mut patterns: Vec<String> = Vec::new();
        for pattern in self.exclude_patterns {
            let trimmed = pattern.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            if patterns
                .iter()
                .any(|existing| existing.eq_ignore_ascii_case(trimmed))
            {
                continue;
            }
            let mut value = trimmed.replace('\\', "/");
            if value.chars().count() > MAX_EXCLUDE_PATTERN_LEN {
                value = value.chars().take(MAX_EXCLUDE_PATTERN_LEN).collect();
            }
            patterns.push(value);
            if patterns.len() >= MAX_EXCLUDE_PATTERNS {
                break;
            }
        }
        self.exclude_patterns = patterns;

        self.ffmpeg_path = self.ffmpeg_path.trim().to_string();
        if !self.thumb_quality.is_finite() {
            self.thumb_quality = DEFAULT_THUMB_QUALITY;
        }
        self.thumb_quality = self
            .thumb_quality
            .clamp(*THUMB_QUALITY_RANGE.start(), *THUMB_QUALITY_RANGE.end());
        self.thumb_cache_limit_mb = self.thumb_cache_limit_mb.clamp(
            *THUMB_CACHE_LIMIT_RANGE_MB.start(),
            *THUMB_CACHE_LIMIT_RANGE_MB.end(),
        );
        // 除外 glob は空要素を落とし、数が増えすぎないようにする（誤った設定で
        // 監視スレッドが極端に遅くならないための上限）。
        self.watch_exclude = self
            .watch_exclude
            .into_iter()
            .map(|pattern| pattern.trim().to_string())
            .filter(|pattern| !pattern.is_empty())
            .take(200)
            .collect();
        // #73: ComfyUI の URL は前後の空白と末尾の `/` を落とす。
        // 空にされたら既定（ローカルの ComfyUI）に戻す。URL の妥当性は
        // 送信時に検証し、設定はユーザーの入力を勝手に書き換えない。
        self.comfy_url = self.comfy_url.trim().trim_end_matches('/').to_string();
        if self.comfy_url.is_empty() {
            self.comfy_url = DEFAULT_COMFY_URL.to_string();
        }
        self.comfy_workflows_dir = self.comfy_workflows_dir.trim().to_string();
        // #116: プロンプトルートは前後の空白・引用符を落とし、空・重複
        // （大文字小文字と区切り文字の違いを無視）を畳む。索引 DB の
        // `roots` とは別物なので、ここでは存在チェックをしない
        // （フォルダが消えていても設定は残し、走査時に「欠損」として扱う）。
        let mut prompt_roots: Vec<String> = Vec::new();
        for root in self.prompt_roots {
            let value = normalize_prompt_root(&root);
            if value.is_empty() {
                continue;
            }
            let key = prompt_root_key(&value);
            if prompt_roots
                .iter()
                .any(|existing| prompt_root_key(existing) == key)
            {
                continue;
            }
            prompt_roots.push(value);
            if prompt_roots.len() >= MAX_PROMPT_ROOTS {
                break;
            }
        }
        self.prompt_roots = prompt_roots;
        // #123: 出力フォルダ・テンプレート・参照画像は前後の空白だけ落とす。
        // パスの存在確認は生成開始時に行い、設定はユーザーの入力を勝手に書き換えない。
        self.comfy_output_dir = self.comfy_output_dir.trim().to_string();
        // #155: バッチ名はフォルダ名なので前後の空白だけ落とす。不正な文字は
        // 保存時に `_` へ置き換える（ユーザーの入力を勝手に書き換えない）。
        self.comfy_batch_name = self.comfy_batch_name.trim().to_string();
        // #155: 保存形式は `flat` だけを特別扱いし、未知の値は既定（batch）へ寄せる。
        self.output_layout = if self
            .output_layout
            .trim()
            .eq_ignore_ascii_case(OUTPUT_LAYOUT_FLAT)
        {
            OUTPUT_LAYOUT_FLAT.to_string()
        } else {
            OUTPUT_LAYOUT_BATCH.to_string()
        };
        self.comfy_template_path = self.comfy_template_path.trim().to_string();
        self.comfy_template_dir = self.comfy_template_dir.trim().to_string();
        self.comfy_ref_image = self.comfy_ref_image.trim().to_string();
        self.comfy_ref_image2 = self.comfy_ref_image2.trim().to_string();
        // #168: input フォルダも前後の空白だけ落とす（存在確認は一覧時に行う）。
        self.comfy_input_dir = self.comfy_input_dir.trim().to_string();
        // #181: 起動コマンド・作業ディレクトリも前後の空白だけ落とす。
        // コマンドはユーザーのものなので、中身（パス等）は書き換えない。
        self.comfy_launch_command = self.comfy_launch_command.trim().to_string();
        self.comfy_launch_dir = self.comfy_launch_dir.trim().to_string();
        // #57: 0 以下は不正な id（SQLite の id は 1 以上）。未分類に戻す。
        self.last_favorite_folder = self.last_favorite_folder.filter(|id| *id > 0);
        // #167: 生成プリセットは名前を整え、範囲外の値を丸める。名前が空の
        // ものは選べないので落とす。削除済みは最後に使った名前の解決に要る。
        self.gen_presets = normalize_gen_presets(self.gen_presets);
        self.last_gen_preset = self
            .last_gen_preset
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty());
        // 削除済み・存在しない名前は「未選択」に戻す（UI が迷わないように）。
        if let Some(name) = &self.last_gen_preset {
            if !self
                .gen_presets
                .iter()
                .any(|preset| !preset.deleted && preset.name == *name)
            {
                self.last_gen_preset = None;
            }
        }
        self
    }

    /// #8: キャッシュ上限をバイトで返す（0 は無制限）。
    pub fn thumb_cache_limit_bytes(&self) -> u64 {
        u64::from(self.thumb_cache_limit_mb) * 1024 * 1024
    }
}

/// #116: プロンプトルートの表示用の整形（空白・引用符・末尾の区切りを落とす）。
fn normalize_prompt_root(value: &str) -> String {
    let trimmed = value.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    let mut out = trimmed.to_string();
    // `D:\` のようなドライブ直下は残す（3 文字以下は触らない）。
    while out.len() > 3 && (out.ends_with('\\') || out.ends_with('/')) {
        out.pop();
    }
    out
}

/// #116: 重複判定のキー（区切り文字と大文字小文字を無視する）。
fn prompt_root_key(value: &str) -> String {
    value
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

/// 設定ファイルの場所。`WORKS_BROWSER_CONFIG` があればそれを使う。
pub fn default_config_path() -> PathBuf {
    if let Ok(custom) = std::env::var("WORKS_BROWSER_CONFIG") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("works-browser").join("config.json")
}

/// 設定を読む。存在しない・読めない場合は既定値を返す。
///
/// 壊れた JSON は `config.json.bak` に退避してから既定値にする（#8）。
/// ユーザーが手で直せるよう、壊れた内容は消さずに残す。
pub fn load(path: &Path) -> AppConfig {
    let Ok(text) = fs::read_to_string(path) else {
        return AppConfig::default();
    };
    match serde_json::from_str::<AppConfig>(&text) {
        Ok(config) => config.normalized(),
        Err(error) => {
            eprintln!("設定ファイルが壊れているため既定値を使います: {error}");
            quarantine(path);
            AppConfig::default()
        }
    }
}

/// 壊れた設定を `config.json.bak` に退避する。失敗しても起動は止めない。
fn quarantine(path: &Path) {
    let backup = path.with_extension("json.bak");
    if backup.exists() {
        let _ = fs::remove_file(&backup);
    }
    let _ = fs::rename(path, &backup);
}

/// 部分的な設定 JSON を既存の設定へ重ねる。
///
/// UI（`save_config`）は表示・シールドの項目だけを送る。送られてこなかった
/// 項目は既存の値を保つ（`index_mpeg_ts` のように設定画面が無い項目が、
/// 表示設定の保存で既定値に戻らないようにするため）。#39
pub fn merge(previous: &AppConfig, partial: &serde_json::Value) -> AppConfig {
    let Ok(mut merged) = serde_json::to_value(previous) else {
        return previous.clone().normalized();
    };
    if let (Some(destination), Some(source)) = (merged.as_object_mut(), partial.as_object()) {
        for (key, value) in source {
            // 未知のキーは増やさない（設定ファイルを汚さない）
            if destination.contains_key(key) {
                destination.insert(key.clone(), value.clone());
            }
        }
    }
    serde_json::from_value::<AppConfig>(merged)
        .map(AppConfig::normalized)
        .unwrap_or_else(|_| previous.clone().normalized())
}

/// 設定を書く。同じディレクトリの一時ファイルを経由して置き換える。
pub fn save(path: &Path, config: &AppConfig) -> io::Result<()> {
    let config = config.clone().normalized();
    let json = serde_json::to_string_pretty(&config)
        .map_err(|error| io::Error::other(format!("設定を JSON にできません: {error}")))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, json)?;
    // Windows の rename は既存ファイルを置き換えられない
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn missing_file_returns_defaults() {
        let dir = TempDir::new().unwrap();
        let config = load(&dir.path().join("config.json"));
        assert_eq!(config, AppConfig::default());
        assert_eq!(config.view_mode, "works");
        // 既定はサムネ非表示（グリッド＋プレースホルダ）
        assert!(!config.thumbnails_visible);
        assert_eq!(config.shield_hotkey, "Ctrl+Shift+P");
        assert_eq!(config.shield_hold_ms, 1_000);
        assert!(!config.shield_start_hidden);
        assert_eq!(config.shield_appearance, "files");
        assert_eq!(
            config.exclude_patterns,
            vec!["node_modules", "__pycache__", ".*"]
        );
        assert_eq!(config.ffmpeg_path, "");
        assert_eq!(config.thumb_quality, 75.0);
        assert_eq!(config.thumb_cache_limit_mb, 512);
        assert!(config.thumb_background, "バックグラウンド生成は既定 ON");
        assert!(!config.remember_volume);
        assert!(
            !config.show_intermediate_files,
            "中間ファイルは既定で非表示（#46）"
        );
        assert_eq!(config.comfy_url, DEFAULT_COMFY_URL);
        assert_eq!(config.comfy_workflows_dir, "");
        assert_eq!(config.comfy_output_dir, "");
        assert_eq!(config.comfy_template_path, "");
        assert_eq!(config.comfy_template_dir, "");
        assert_eq!(config.comfy_ref_image, "");
        assert_eq!(config.comfy_ref_image2, "");
        assert_eq!(config.comfy_input_dir, "");
        assert!(config.comfy_demo, "DEMO は既定 ON（GPU が無くても動く）");
        assert_eq!(config.comfy_launch_command, "");
        assert_eq!(config.comfy_launch_dir, "");
        assert_eq!(config.last_favorite_folder, None);
        assert!(config.prompt_roots.is_empty(), "プロンプトルートは既定で空");
    }

    #[test]
    fn save_and_load_roundtrip() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("nested").join("config.json");
        let config = AppConfig {
            view_mode: "files".to_string(),
            thumbnails_visible: false,
            shield_hotkey: "Ctrl+Alt+S".to_string(),
            shield_hold_ms: 2_000,
            shield_start_hidden: true,
            shield_appearance: "plain".to_string(),
            exclude_patterns: vec!["models".to_string(), "*.tmp".to_string()],
            ffmpeg_path: r"C:\tools\ffmpeg.exe".to_string(),
            thumb_quality: 82.0,
            thumb_cache_limit_mb: 256,
            thumb_background: false,
            remember_volume: true,
            watch_enabled: false,
            watch_exclude: vec!["*.tmp".to_string(), "cache/**".to_string()],
            watch_network_drives: true,
            index_mpeg_ts: true,
            show_intermediate_files: true,
            comfy_url: "http://127.0.0.1:9000".to_string(),
            comfy_workflows_dir: r"ComfyUI\user\default\workflows".to_string(),
            comfy_output_dir: r"X:\out\lab".to_string(),
            comfy_batch_name: "night_shift".to_string(),
            output_layout: OUTPUT_LAYOUT_FLAT.to_string(),
            comfy_template_path: r"X:\work\h3_api.json".to_string(),
            comfy_template_dir: r"X:\work\templates".to_string(),
            comfy_ref_image: "ref_image_1.png".to_string(),
            comfy_ref_image2: "ref_image_2.png".to_string(),
            comfy_input_dir: r"X:\ComfyUI\input".to_string(),
            comfy_demo: false,
            comfy_launch_command: "python main.py --port 8188".to_string(),
            comfy_launch_dir: r"X:\ComfyUI".to_string(),
            last_favorite_folder: Some(42),
            prompt_roots: vec![r"D:\work\prompts".to_string()],
            gen_presets: GenPreset::defaults(),
            last_gen_preset: Some("標準".to_string()),
        };
        save(&path, &config).unwrap();
        assert_eq!(load(&path), config);
    }

    #[test]
    fn corrupt_json_falls_back_to_defaults() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, b"{ not json").unwrap();
        assert_eq!(load(&path), AppConfig::default());
    }

    #[test]
    fn corrupt_json_is_quarantined_to_bak() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, b"{ broken").unwrap();

        assert_eq!(load(&path), AppConfig::default());
        assert!(!path.exists(), "壊れた設定はその場に残さない");
        let backup = path.with_extension("json.bak");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "{ broken");
    }

    #[test]
    fn unknown_view_mode_is_normalized() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"view_mode":"grid","thumbnails_visible":false}"#).unwrap();
        let config = load(&path);
        assert_eq!(config.view_mode, "works");
        assert!(!config.thumbnails_visible);
    }

    #[test]
    fn timeline_view_mode_is_kept() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"view_mode":"timeline"}"#).unwrap();
        assert_eq!(load(&path).view_mode, VIEW_MODE_TIMELINE);

        save(
            &path,
            &AppConfig {
                view_mode: VIEW_MODE_TIMELINE.to_string(),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(load(&path).view_mode, VIEW_MODE_TIMELINE);
    }

    #[test]
    fn favorites_view_mode_is_kept() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"view_mode":"favorites"}"#).unwrap();
        assert_eq!(load(&path).view_mode, VIEW_MODE_FAVORITES);

        save(
            &path,
            &AppConfig {
                view_mode: VIEW_MODE_FAVORITES.to_string(),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(load(&path).view_mode, VIEW_MODE_FAVORITES);
    }

    #[test]
    fn save_normalizes_view_mode() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        save(
            &path,
            &AppConfig {
                view_mode: "unknown".to_string(),
                thumbnails_visible: true,
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(load(&path).view_mode, "works");
    }

    #[test]
    fn shield_values_are_normalized() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(
            &path,
            br#"{"shield_hotkey":"  ","shield_hold_ms":730,"shield_appearance":"video"}"#,
        )
        .unwrap();
        let config = load(&path);
        assert_eq!(config.shield_hotkey, "Ctrl+Shift+P");
        assert_eq!(config.shield_hold_ms, 1_000);
        assert_eq!(config.shield_appearance, "files");
    }

    #[test]
    fn exclude_patterns_are_trimmed_deduped_and_capped() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(
            &path,
            br##"{"exclude_patterns":["  models  ","","#comment","MODELS","*.tmp","cache\\"]}"##,
        )
        .unwrap();
        let config = load(&path);
        assert_eq!(
            config.exclude_patterns,
            vec!["models", "*.tmp", "cache/"],
            "空白と重複とコメント行を落とし、区切りは / に寄せる"
        );
    }

    #[test]
    fn thumbnail_values_are_clamped() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(
            &path,
            br#"{"thumb_quality":999,"thumb_cache_limit_mb":99999999}"#,
        )
        .unwrap();
        let config = load(&path);
        assert_eq!(config.thumb_quality, 100.0);
        assert_eq!(
            config.thumb_cache_limit_mb,
            *THUMB_CACHE_LIMIT_RANGE_MB.end()
        );

        let negative = AppConfig {
            thumb_quality: -5.0,
            ..AppConfig::default()
        }
        .normalized();
        assert_eq!(negative.thumb_quality, 1.0);
        assert_eq!(
            AppConfig::default().thumb_cache_limit_bytes(),
            512 * 1024 * 1024
        );
    }

    #[test]
    fn thumb_background_defaults_on_and_persists_off() {
        // #45: 既定は ON。項目の無い古い設定も ON に丸める（マイグレーション不要）。
        assert!(AppConfig::default().thumb_background);
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"view_mode":"files"}"#).unwrap();
        assert!(load(&path).thumb_background);

        // OFF は保存して再起動（再読み込み）しても OFF のまま
        save(
            &path,
            &AppConfig {
                thumb_background: false,
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert!(!load(&path).thumb_background);
    }

    #[test]
    fn shield_hold_ms_accepts_settings_options() {
        for hold in SHIELD_HOLD_MS {
            let config = AppConfig {
                shield_hold_ms: hold,
                ..AppConfig::default()
            };
            assert_eq!(config.normalized().shield_hold_ms, hold);
        }
    }

    #[test]
    fn watch_settings_default_and_normalize() {
        let defaults = AppConfig::default();
        assert!(defaults.watch_enabled, "監視は既定で有効");
        assert!(defaults.watch_exclude.is_empty());
        assert!(
            !defaults.watch_network_drives,
            "ネットワークは既定で監視しない"
        );
        assert!(!defaults.index_mpeg_ts, "`.ts` は既定で索引しない");

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(
            &path,
            br#"{"watch_enabled":false,"watch_exclude":["  *.tmp  ","", "  ","cache/**"],"watch_network_drives":true}"#,
        )
        .unwrap();
        let config = load(&path);
        assert!(!config.watch_enabled);
        assert_eq!(config.watch_exclude, vec!["*.tmp", "cache/**"]);
        assert!(config.watch_network_drives);
    }

    #[test]
    fn index_mpeg_ts_is_opt_in() {
        assert!(!AppConfig::default().index_mpeg_ts);

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        // 既存の設定（項目なし）は false に丸まる
        fs::write(&path, br#"{"watch_enabled":true}"#).unwrap();
        assert!(!load(&path).index_mpeg_ts);

        fs::write(&path, br#"{"index_mpeg_ts":true}"#).unwrap();
        assert!(load(&path).index_mpeg_ts);
    }

    /// #46: 中間ファイルの表示は既定 OFF。古い設定（項目なし）も OFF に丸める。
    #[test]
    fn show_intermediate_files_defaults_off_and_persists_on() {
        assert!(!AppConfig::default().show_intermediate_files);

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"view_mode":"files"}"#).unwrap();
        assert!(!load(&path).show_intermediate_files);

        save(
            &path,
            &AppConfig {
                show_intermediate_files: true,
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert!(load(&path).show_intermediate_files);
    }

    #[test]
    fn comfy_url_defaults_and_normalizes_without_breaking_old_config() {
        assert_eq!(AppConfig::default().comfy_url, DEFAULT_COMFY_URL);
        assert!(AppConfig::default().comfy_workflows_dir.is_empty());
        // #137: 置き場は既定で未設定（従来どおりパス直指定も使える）
        assert!(AppConfig::default().comfy_template_dir.is_empty());
        // #168: ComfyUI/input も既定で未設定（workflows から推定する）
        assert!(AppConfig::default().comfy_input_dir.is_empty());

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        // 項目の無い古い設定は既定値に丸まる（マイグレーション不要）
        fs::write(&path, br#"{"view_mode":"files"}"#).unwrap();
        assert_eq!(load(&path).comfy_url, DEFAULT_COMFY_URL);

        fs::write(
            &path,
            br#"{"comfy_url":"  http://192.168.0.5:8188/  ","comfy_workflows_dir":"  ComfyUI\\workflows  ","comfy_output_dir":"  X:\\out\\lab  ","comfy_template_path":"  X:\\work\\h3.json  ","comfy_template_dir":"  X:\\work\\templates  ","comfy_ref_image":"  ref1.png  ","comfy_ref_image2":"  ref2.png  ","comfy_input_dir":"  X:\\ComfyUI\\input  ","comfy_demo":false}"#,
        )
        .unwrap();
        let config = load(&path);
        assert_eq!(config.comfy_url, "http://192.168.0.5:8188");
        assert_eq!(config.comfy_workflows_dir, r"ComfyUI\workflows");
        assert_eq!(config.comfy_output_dir, r"X:\out\lab");
        // #155: 項目の無い古い設定はバッチ形式（既定）になる。
        assert_eq!(config.output_layout, OUTPUT_LAYOUT_BATCH);
        assert_eq!(config.comfy_template_path, r"X:\work\h3.json");
        assert_eq!(config.comfy_template_dir, r"X:\work\templates");
        assert_eq!(config.comfy_ref_image, "ref1.png");
        assert_eq!(config.comfy_ref_image2, "ref2.png");
        assert_eq!(config.comfy_input_dir, r"X:\ComfyUI\input");
        assert!(!config.comfy_demo);

        fs::write(&path, br#"{"comfy_url":"   "}"#).unwrap();
        assert_eq!(load(&path).comfy_url, DEFAULT_COMFY_URL);
    }

    /// #181: 起動コマンド・作業ディレクトリは既定で空（ローカルパスを埋め込まない）。
    #[test]
    fn comfy_launch_settings_default_empty_and_trim() {
        assert!(AppConfig::default().comfy_launch_command.is_empty());
        assert!(AppConfig::default().comfy_launch_dir.is_empty());

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        // 項目の無い古い設定は空に丸まる（マイグレーション不要）
        fs::write(&path, br#"{"view_mode":"files"}"#).unwrap();
        assert!(load(&path).comfy_launch_command.is_empty());

        fs::write(
            &path,
            br#"{"comfy_launch_command":"  python main.py --port 8188  ","comfy_launch_dir":"  X:\\ComfyUI  "}"#,
        )
        .unwrap();
        let config = load(&path);
        assert_eq!(config.comfy_launch_command, "python main.py --port 8188");
        assert_eq!(config.comfy_launch_dir, r"X:\ComfyUI");
    }

    #[test]
    fn output_layout_accepts_flat_and_falls_back_to_batch() {
        assert_eq!(AppConfig::default().output_layout, OUTPUT_LAYOUT_BATCH);

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"output_layout":" flat "}"#).unwrap();
        assert_eq!(load(&path).output_layout, OUTPUT_LAYOUT_FLAT);

        fs::write(&path, br#"{"output_layout":"BATCH"}"#).unwrap();
        assert_eq!(load(&path).output_layout, OUTPUT_LAYOUT_BATCH);

        fs::write(&path, br#"{"output_layout":"unknown"}"#).unwrap();
        assert_eq!(load(&path).output_layout, OUTPUT_LAYOUT_BATCH);
    }

    #[test]
    fn last_favorite_folder_defaults_to_none_and_rejects_invalid_ids() {
        // #57: 古い設定（項目なし）は未分類から始まる。
        assert_eq!(AppConfig::default().last_favorite_folder, None);
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"view_mode":"files"}"#).unwrap();
        assert_eq!(load(&path).last_favorite_folder, None);

        // 保存した id は再起動しても残る。
        save(
            &path,
            &AppConfig {
                last_favorite_folder: Some(7),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(load(&path).last_favorite_folder, Some(7));

        // 0 以下は未分類に丸める。
        fs::write(&path, br#"{"last_favorite_folder":-3}"#).unwrap();
        assert_eq!(load(&path).last_favorite_folder, None);
    }

    /// #116: プロンプトルートは索引 DB の roots と独立して config.json に残る。
    #[test]
    fn prompt_roots_default_empty_and_normalize() {
        assert!(AppConfig::default().prompt_roots.is_empty());

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        // 項目の無い古い設定でも空配列に丸まる（マイグレーション不要）
        fs::write(&path, br#"{"view_mode":"files"}"#).unwrap();
        assert!(load(&path).prompt_roots.is_empty());

        fs::write(
            &path,
            br#"{"prompt_roots":["  \"D:\\work\\prompts\"  ","", "  ","d:/work/PROMPTS","D:\\Other\\"]}"#,
        )
        .unwrap();
        let config = load(&path);
        assert_eq!(
            config.prompt_roots,
            vec![r"D:\work\prompts", r"D:\Other"],
            "空白・引用符・末尾の区切りを落とし、大文字小文字と区切り文字の違いを重複として畳む"
        );

        save(
            &path,
            &AppConfig {
                prompt_roots: vec![r"D:\work\prompts".to_string()],
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(
            load(&path).prompt_roots,
            vec![r"D:\work\prompts".to_string()],
            "保存しても索引 DB の roots には影響しない"
        );
    }

    #[test]
    fn prompt_roots_are_capped() {
        let config = AppConfig {
            prompt_roots: (0..MAX_PROMPT_ROOTS + 10)
                .map(|index| format!(r"D:\prompts\{index}"))
                .collect(),
            ..AppConfig::default()
        };
        let normalized = config.normalized();
        assert_eq!(normalized.prompt_roots.len(), MAX_PROMPT_ROOTS);
        assert_eq!(normalized.prompt_roots[0], r"D:\prompts\0");
    }

    #[test]
    fn partial_save_keeps_unmentioned_settings() {
        // UI は表示・シールド項目だけを送る（#21 / #22）。`index_mpeg_ts` は
        // 送られてこなければ既存の値を保つ（#39）。
        let previous = AppConfig {
            index_mpeg_ts: true,
            watch_enabled: false,
            ..AppConfig::default()
        };

        let merged = merge(
            &previous,
            &serde_json::json!({"view_mode": "files", "thumbnails_visible": false}),
        );
        assert_eq!(merged.view_mode, "files");
        assert!(!merged.thumbnails_visible);
        assert!(merged.index_mpeg_ts, "指定の無い項目は既存の値を保つ");
        assert!(!merged.watch_enabled);

        // 明示された値はそのまま反映する
        let merged = merge(&previous, &serde_json::json!({"index_mpeg_ts": false}));
        assert!(!merged.index_mpeg_ts);
    }

    /// #167: 生成プリセットの初期 2 件と、再起動後も残ること。
    #[test]
    fn gen_presets_default_and_roundtrip() {
        let defaults = AppConfig::default().gen_presets;
        assert_eq!(defaults.len(), 2);
        assert_eq!(defaults[0].name, "標準");
        assert_eq!(
            (
                defaults[0].width,
                defaults[0].height,
                defaults[0].frames,
                defaults[0].steps
            ),
            (768, 1024, 240, 4)
        );
        assert_eq!(defaults[0].template, "03_10eros_full");
        assert_eq!(defaults[1].name, "notice");
        assert_eq!(
            (
                defaults[1].width,
                defaults[1].height,
                defaults[1].frames,
                defaults[1].steps
            ),
            (576, 1024, 240, 4)
        );
        assert_eq!(defaults[1].template, "01_dasiwa_turbo");
        assert_eq!(defaults[0].lora, "");

        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        // 項目の無い古い設定には初期プリセットを同梱する。
        fs::write(&path, br#"{"view_mode":"files"}"#).unwrap();
        assert_eq!(load(&path).gen_presets, defaults);

        // 編集・論理削除・最後に使った名前は保存して再起動しても残る。
        let mut presets = defaults.clone();
        presets[0].width = 832;
        presets[1].deleted = true;
        presets.push(GenPreset {
            name: " 追加 ".to_string(),
            width: 640,
            height: 960,
            frames: 160,
            steps: 6,
            lora: " detail_x ".to_string(),
            refs: vec![" a.png ".to_string(), "b.png".to_string()],
            template: "04_motion".to_string(),
            deleted: false,
        });
        save(
            &path,
            &AppConfig {
                gen_presets: presets,
                last_gen_preset: Some(" 追加 ".to_string()),
                ..AppConfig::default()
            },
        )
        .unwrap();
        let reloaded = load(&path);
        assert_eq!(reloaded.gen_presets[0].width, 832);
        assert!(reloaded.gen_presets[1].deleted);
        assert_eq!(reloaded.gen_presets[2].name, "追加");
        assert_eq!(reloaded.gen_presets[2].refs, vec!["a.png", "b.png"]);
        assert_eq!(reloaded.last_gen_preset.as_deref(), Some("追加"));
    }

    /// #167: 空配列は「すべて削除」なので、既定に戻さない。
    #[test]
    fn empty_gen_presets_stay_empty() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        fs::write(&path, br#"{"gen_presets":[]}"#).unwrap();
        assert!(load(&path).gen_presets.is_empty());
    }

    /// #167: 範囲外の値と空の名前を丸める。削除済みは残す。
    #[test]
    fn gen_presets_are_normalized() {
        let config = AppConfig {
            gen_presets: vec![
                GenPreset {
                    name: "  big  ".to_string(),
                    width: 0,
                    height: 99_999,
                    frames: 0,
                    steps: 1_000,
                    refs: vec![" ".to_string(), "a.png".to_string(), "b.png".to_string()],
                    ..GenPreset::default()
                },
                GenPreset {
                    name: "   ".to_string(),
                    ..GenPreset::default()
                },
                GenPreset {
                    name: "gone".to_string(),
                    deleted: true,
                    ..GenPreset::default()
                },
            ],
            last_gen_preset: Some("  big ".to_string()),
            ..AppConfig::default()
        }
        .normalized();

        assert_eq!(config.gen_presets.len(), 2, "名前が空のものは落とす");
        assert_eq!(config.gen_presets[0].name, "big");
        assert_eq!(config.gen_presets[0].width, 64);
        assert_eq!(config.gen_presets[0].height, 4_096);
        assert_eq!(config.gen_presets[0].frames, 1);
        assert_eq!(config.gen_presets[0].steps, 100);
        assert_eq!(config.gen_presets[0].refs, vec!["a.png", "b.png"]);
        assert!(config.gen_presets[1].deleted, "削除済みは残す");
        assert_eq!(config.last_gen_preset.as_deref(), Some("big"));
    }

    /// #167: 削除済み・存在しない「最後に使った名前」は未選択に戻す。
    #[test]
    fn last_gen_preset_must_be_active() {
        let deleted = AppConfig {
            gen_presets: vec![GenPreset {
                name: "古い".to_string(),
                deleted: true,
                ..GenPreset::default()
            }],
            last_gen_preset: Some("古い".to_string()),
            ..AppConfig::default()
        }
        .normalized();
        assert_eq!(deleted.last_gen_preset, None);

        let missing = AppConfig {
            gen_presets: Vec::new(),
            last_gen_preset: Some("無い".to_string()),
            ..AppConfig::default()
        }
        .normalized();
        assert_eq!(missing.last_gen_preset, None);
    }
}
