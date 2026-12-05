import { invoke } from '@tauri-apps/api/core'
import type { MediaProbe } from './lib/mediaCodec'
import type { CandidateRole } from './promptlab/candidateModel'
import type { PromptRole } from './promptlab/composition'

export type { MediaProbe }

/** Rust 側 `db::Root` と対応。 */
export type Root = {
  id: number
  path: string
  real_path: string
  label: string
  depth: number
  enabled: boolean
  duplicate_of: number | null
  created_at: number
}

/** Rust 側 `db::RootInfo`（ルート + 集計）。 */
export type RootInfo = {
  root: Root
  works: number
  files: number
  total_bytes: number
  last_scan_at: number | null
  last_scan_status: string | null
  /** #55: パスが実在するか。 */
  exists: boolean
}

export type WorkKind = 'image' | 'video' | 'mixed'

/** #42: サムネイルの表示状態。SQL の `thumb_state` と対応する。 */
export type ThumbState = 'ready' | 'pending' | 'failed'

/** ライブラリ画面の種類フィルタ。 */
export type WorkKindFilter = 'all' | 'video' | 'image'

export type WorkSummary = {
  id: number
  root_id: number
  rel_path: string
  title: string
  kind: WorkKind
  cover_file_id: number | null
  /** #3 が生成するカバーサムネイルの絶対パス。未生成なら null。 */
  cover_thumb: string | null
  /** 先頭 4 ファイルのサムネイル絶対パス（#21 のホバープレビュー / モザイク）。 */
  preview_thumbs: string[]
  file_count: number
  total_bytes: number
  mtime: number
  /** #42: カバーのサムネイル状態（`ready` | `pending` | `failed`）。 */
  cover_thumb_state: ThumbState
  /** #42: 作品内でまだ生成していない件数。 */
  thumb_pending: number
  /** #42: 作品内で生成に失敗した件数。 */
  thumb_failed: number
  /** #51: この作品のお気に入りファイル数（カードの「★ N」バッジ用）。 */
  favorite_files: number
}

export type FileEntry = {
  id: number
  work_id: number
  rel_path: string
  name: string
  kind: 'image' | 'video'
  bytes: number
  width: number | null
  height: number | null
  duration_ms: number | null
  mtime: number
  /** #19 が生成するファイル単位のサムネイルパス。未生成なら null。 */
  thumb_path: string | null
  /** 前回の再生位置（動画のみ・#5）。未保存なら null。 */
  position_ms: number | null
}

export type WorkDetail = {
  work: WorkSummary
  root_label: string
  root_real_path: string
  files: FileEntry[]
}

/** 作品 1 件のヘッダ情報（ファイル一覧なし・#5）。 */
export type WorkInfo = {
  work: WorkSummary
  root_label: string
  root_real_path: string
}

/** 動画の再生位置（#5）。 */
export type FilePosition = {
  file_id: number
  position_ms: number
  duration_ms: number | null
  updated_at: number
}

/** #82: `convert_to_h264` の戻り値。 */
export type ConvertedMedia = {
  /** 変換後のフルパス（表示用）。 */
  path: string
  /** 変換後のファイル名（例 `clip.h264.mp4`）。 */
  name: string
  bytes: number
  elapsed_ms: number
  /** 既定のプレイヤーで開けたか（開けなくても変換は成功）。 */
  opened: boolean
}

/** #82: `convert://progress` イベント。 */
export type ConvertProgress = {
  file_id: number
  /** 0–100。尺が読めないときは 0 のまま。 */
  percent: number
}

/** #60: ファイルから抽出した生成情報。 */
export type GenerationMeta = {
  prompt: string | null
  negative_prompt: string | null
  model: string | null
  loras: string[]
  steps: string | null
  sampler: string | null
  cfg: string | null
  seed: string | null
  size: string | null
  raw: string | null
  source: string
  /** #73: ComfyUI の `workflow`（UI 形式）全文。無ければ null。 */
  workflow_json: string | null
  /** #73: ComfyUI の `prompt`（API 形式）全文。無ければ null。 */
  api_prompt: string | null
}

/** #60: 生成メタデータ検索の 1 件（`search_meta`）。 */
export type FileMetaHit = {
  file_id: number
  work_id: number
  work_title: string
  name: string
  rel_path: string
  kind: 'image' | 'video'
  /** ヒット箇所の抜粋。 */
  snippet: string
}

/** #60: 生成メタデータ付与率の 1 ルート分。 */
export type MetaRootReport = {
  root_id: number
  label: string
  with_meta: number
  total: number
}

/** #60: 生成メタデータ付与率（全体 + ルート別）。 */
export type MetaReport = {
  total: number
  with_meta: number
  without_meta: number
  by_root: MetaRootReport[]
}

/** #60: `index_meta` の結果。 */
export type MetaIndexSummary = {
  total: number
  with_meta: number
  without_meta: number
  failed: number
  /** まだ索引していない件数。0 になるまで繰り返す。 */
  remaining: number
}

/** #73: 「ComfyUI へ」の結果。 */
export type ComfyExport = {
  /** `workflow`（保存してブラウザで開いた）| `api`（コピー用の JSON）。 */
  mode: 'workflow' | 'api'
  /** 保存した workflow のフルパス（workflow のとき）。 */
  path: string | null
  url: string | null
  /** API 形式の JSON（api のとき）。 */
  api_prompt: string | null
  file_name: string
  message: string
}

/** #73: 「この設定で再実行」の結果。 */
export type ComfyQueueResult = {
  prompt_id: string
  number: number | null
  url: string
}

/** #73 / #136: 接続確認（`GET /system_stats`）の結果。 */
export type ComfyStatus = {
  ok: boolean
  /**
   * 失敗の種類（#136）。`ok` / `refused` / `timeout` / `dns` / `empty_url` /
   * `invalid_url` / `http` / `error`。
   */
  kind: string
  url: string
  version: string | null
  message: string
}

/** #179: 生成の段階（常設ステータス行）。 */
export type H3Phase =
  | 'submitting'
  | 'queued'
  | 'running'
  | 'saving'
  | 'done'
  | 'error'
  | 'cancelled'

/** #181: 自動検出で見つかった ComfyUI。 */
export type ComfyFoundPort = {
  port: number
  /** `http://127.0.0.1:<port>`（設定にそのまま入れられる形）。 */
  url: string
  version: string | null
}

/** #181: 自動検出（`127.0.0.1:8188`〜`8199`）の結果。 */
export type ComfyDetect = {
  host: string
  port_start: number
  port_end: number
  /** 見つかったポート（昇順）。 */
  ports: ComfyFoundPort[]
  message: string
}

/** #181: 「起動」の結果の種類。 */
export type ComfyLaunchKind =
  | 'already_running'
  | 'missing_command'
  | 'spawn_failed'
  | 'started'
  | 'timeout'

/** #181: 「起動」の結果。 */
export type ComfyLaunch = {
  kind: ComfyLaunchKind
  /** この操作でプロセスを起動したか。 */
  started: boolean
  /** 既に ComfyUI が応答していた（二重起動しなかった）。 */
  already_running: boolean
  pid: number | null
  command: string
  status: ComfyStatus
  message: string
}

/** #181: 「停止」の結果。 */
export type ComfyStop = {
  stopped: boolean
  pid: number | null
  message: string
}

/** #123: 生成ジョブの状態（`h3://progress` / `h3://done` のペイロード）。 */
export type H3Job = {
  id: string
  prompt_id: string | null
  state: 'queued' | 'running' | 'done' | 'cancelled' | 'error'
  /** #179: 常設ステータス行の段階。 */
  phase: H3Phase
  /** 0–100。 */
  progress: number
  stage: string
  /** #179: キュー待ちのときに前へ並んでいる件数。 */
  queue_ahead: number | null
  /** #179: 生成中のステップ（`/ws` から。分からなければ null）。 */
  step: number | null
  /** #179: 総ステップ数（`/ws` から。分からなければ null）。 */
  step_total: number | null
  /** #190: 実行中のノード ID（`/ws` の executing。分からなければ null）。 */
  node: string | null
  /** #190: 実行中のノード名（送信したワークフローの class_type）。 */
  node_name: string | null
  /** #190: 工程の位置（1 始まり）。 */
  node_index: number | null
  /** #190: ワークフローのノード数（工程の分母）。 */
  node_total: number | null
  /** #190: 再利用（execution_cached）されたノード数。 */
  cached_count: number
  /** #190: `/ws` の status が持つキュー残件数。 */
  queue_remaining: number | null
  /** #190: `/queue` の合計件数（実行中 + 待機）。 */
  queue_total: number | null
  elapsed_secs: number
  eta_secs: number | null
  error: string | null
  demo: boolean
  positive: string
  negative: string
  width: number
  height: number
  frames: number
  steps: number
  seed: number
  results: H3Result[]
  created_at: number
  finished_at: number | null
}

/** #190: 生成中のプレビュー（`h3://preview` のペイロード）。 */
export type H3Preview = {
  /** どのジョブのフレームか（古いフレームを混ぜない）。 */
  job_id: string
  /** `data:image/jpeg;base64,…`（ComfyUI の `b_preview`）。 */
  data_url: string
}

/** #123: 生成結果（テイク）。`rel_path` を `plmedia://` に渡す。 */
export type H3Result = {
  id: string
  job_id: string
  file_name: string
  /** 出力フォルダからの相対パス（`job_x/file.mp4`）。 */
  rel_path: string
  /** 表示用の絶対パス。 */
  path: string
  bytes: number
  label: string
  at: number
  /** #155: 保存先のバッチ名（旧形式は null）。 */
  batch: string | null
  /** #155: 対応する `prompts/<id>.txt` の絶対パス（旧形式は null）。 */
  prompt_path: string | null
  /** #165: 生成時の seed（`index.json` から読む。旧形式は null）。 */
  seed?: number | null
}

/** #123: `h3_start` の入力。 */
export type H3JobRequest = {
  positive: string
  negative?: string
  width?: number
  height?: number
  frames?: number
  steps?: number
  seed?: number
  /** `true` で DEMO（進捗だけ動く）。省略時は設定値。 */
  demo?: boolean
}

/** #169: 生成履歴の状態。 */
export type H3HistoryStatus = 'success' | 'error' | 'canceled'

/** #169: 履歴に残す生成パラメータ（再試行に使う）。 */
export type H3HistoryParams = {
  width: number
  height: number
  frames: number
  steps: number
  seed: number
  demo: boolean
}

/** #169: 生成履歴 1 行（`h3_history` の要素）。 */
export type H3HistoryEntry = {
  id: number
  job_id: string
  started_at: number
  finished_at: number
  status: H3HistoryStatus
  duration_ms: number
  prompt: string
  negative: string
  params: H3HistoryParams
  /** 出力フォルダからの相対パス。DEMO・失敗は null。 */
  output_path: string | null
  error: string | null
}

/** #139: テンプレートのサンプル 1 件（Rust 側 `templates::TemplateSample`）。 */
export type TemplateSample = {
  /** テンプレ置き場からの相対パス。 */
  file: string
  /** 元にしたクリップ名（任意）。 */
  clip: string | null
}

/** #139: テンプレート 1 件（Rust 側 `templates::TemplateEntry`）。 */
export type TemplateEntry = {
  /** 拡張子なしのファイル名。 */
  name: string
  /** meta の label（無ければ `name`）。 */
  label: string
  tags: string[]
  note: string
  samples: TemplateSample[]
  /** JSON のフルパス（選択すると `comfy_template_path` に保存する）。 */
  path: string
  /** `root`（直下）| `advanced`（`advanced/` 配下）。 */
  group: 'root' | 'advanced'
  /** `<name>.meta.json` があったか。 */
  meta_found: boolean
  /** meta が壊れていたときの警告。 */
  warning: string | null
}

/** #139: `comfy_template_list` の戻り値。 */
export type TemplateList = {
  dir: string
  templates: TemplateEntry[]
  /** 置き場が未設定・無いなどの全体の警告。 */
  warnings: string[]
}

/** #139: `comfy_template_sample` の戻り値。 */
export type TemplateSampleData = {
  mime: string
  /** `<img src>` にそのまま渡せる data URL。 */
  data_url: string
}

/** #168: テンプレートの参照スロット 1 件（`LoadImage` ノード 1 つ） */
export type RefSlotInfo = {
  node_id: string
  /** テンプレートが持っている画像名（未設定は null）。 */
  image: string | null
  /** アプリから差し替えられるか（先頭 2 枚だけ true）。 */
  editable: boolean
}

/** #168: `comfy_template_refs` の戻り値。 */
export type TemplateRefInfo = {
  template: string
  template_name: string
  /** `LoadImage` の順（ノード id 昇順）。 */
  slots: RefSlotInfo[]
  /** 未設定・読めない・LoadImage が無いなどの注意。 */
  warning: string | null
}

/** #168: `comfy_ref_list` の 1 件（ComfyUI/input 直下の画像）。 */
export type RefImage = {
  /** input フォルダのファイル名。 */
  name: string
  bytes: number
  modified_ms: number | null
}

/** #168: `comfy_ref_list` の戻り値。 */
export type RefImageList = {
  dir: string
  /** 新しい順。 */
  images: RefImage[]
  warnings: string[]
}

/** #168: `comfy_ref_thumb` の戻り値。 */
export type RefImageData = {
  mime: string
  /** `<img src>` にそのまま渡せる data URL。 */
  data_url: string
}

/** `meta://progress` イベント（#60）。 */
export type MetaProgress = {
  done: number
  total: number
  with_meta: number
}

/** #67: 重複グループの 1 ファイル。 */
export type DupFile = {
  id: number
  work_id: number
  name: string
  rel_path: string
  kind: 'image' | 'video'
  bytes: number
  width: number | null
  height: number | null
  mtime: number
  /** 残す 1 枚（画素数 → バイト数 → 新しい順）。 */
  keeper: boolean
}

/** #67: 重複・類似の 1 グループ。 */
export type DupGroup = {
  /** `exact:<hash>` / `similar:<hash>` */
  key: string
  files: DupFile[]
  total_bytes: number
  /** 1 枚だけ残したときに空くバイト数。 */
  wasted_bytes: number
}

/** #67: 重複判定の状態。 */
export type DupesStats = {
  total: number
  hashed: number
  pending: number
  analyzed_images: number
  exact_groups: number
  exact_wasted_bytes: number
}

/** #67: 1 回の解析結果。 */
export type DupesAnalyzeSummary = {
  total: number
  hashed: number
  images: number
  failed: number
  /** まだ解析していない件数（0 になるまで繰り返す）。 */
  remaining: number
  cancelled: boolean
  elapsed_ms: number
}

/** `dupes://progress` イベント（#67）。 */
export type DupesProgress = {
  done: number
  total: number
}

export type LibraryStats = {  roots: number
  works: number
  files: number
  total_bytes: number
  last_scan_at: number | null
  last_scan_status: string | null
}

/** ルート追加前のパス検証結果（Rust 側 `roots::PathCheck`）。#25 */
export type PathCheck = {
  path: string
  kind: 'directory' | 'file' | 'missing'
  is_drive_root: boolean
  is_system: boolean
  /** 同じ実体パスの既存ルート（追加すると深さだけ更新）。 */
  duplicate_of: number | null
  /** volume serial + file index が一致する別ルート。 */
  same_identity_root: number | null
  warning: string | null
  error: string | null
}

/** ルート追加の候補（`root_suggestions`）。#25 */
export type RootSuggestionsInfo = {
  recent: string[]
  drives: string[]
  known: string[]
}

export type ScanProgress = {
  root_id: number
  phase: string
  files: number
  works: number
  bytes: number
}

export type ScanSummary = {
  root_id: number
  status: 'done' | 'cancelled' | 'duplicate'
  files: number
  works: number
  total_bytes: number
  added: number
  updated: number
  removed: number
  unchanged: number
  duplicates: number
  duration_ms: number
  /** #54: 実体が無いために索引から外した件数。 */
  missing_removed: number
  duplicate_of: number | null
}

/** #54: `open_file` の結果（実体なしで索引から外したか）。 */
export type OpenFileResult = {
  opened: boolean
  removed: boolean
}

export type SortKey =
  | 'mtime'
  | 'created'
  | 'title'
  | 'size'
  | 'files'
  | 'last_opened'
  | 'open_count'

/** ファイルモード（#21）の並び順。`duration` は動画だけ値がある。 */
export type FileSortKey = 'mtime' | 'name' | 'size' | 'duration'

/** ファイルモードの種類フィルタ。 */
export type FileKindFilter = 'all' | 'video' | 'image'

/** ファイルモードの 1 行（`list_files` の `files` 要素）。 */
export type FileSummary = {
  id: number
  work_id: number
  /** ルートからの相対パス。 */
  rel_path: string
  name: string
  kind: 'image' | 'video'
  bytes: number
  width: number | null
  height: number | null
  duration_ms: number | null
  mtime: number
  /** ファイル単位のサムネイルパス（未生成なら null）。 */
  thumb_path: string | null
  /** 所属作品のタイトル（カード左上に小さく出す）。 */
  work_title: string
  /** 所属作品の相対パス。 */
  work_rel_path: string
  root_id: number
  /** 前回の再生位置（動画のみ・#5）。未保存なら null。 */
  position_ms: number | null
  /** #60: 生成情報がキャッシュされているか（「meta」バッジ用）。 */
  has_meta: boolean
  /** #42: サムネイルの状態（`ready` | `pending` | `failed`）。 */
  thumb_state: ThumbState
  /** #42: 失敗した理由（短い文字列）。成功・未生成なら null。 */
  thumb_error: string | null
  /** #51: このファイルがお気に入りか（★はファイル単位）。 */
  favorite: boolean
}

/** `list_files` / `get_work_files` に渡す条件。 */
export type FileQuery = {
  limit: number
  offset: number
  sort: FileSortKey
  /** #59: `asc` で昇順。省略時はキーごとの既定。 */
  dir?: 'asc' | 'desc'
  /** ファイル名 / 相対パスの部分一致。 */
  search?: string
  kind?: Exclude<FileKindFilter, 'all'>
  rootId?: number | null
  /** 作品 1 件に絞る（#5 の作品詳細ギャラリー）。 */
  workId?: number | null
  /** #51: このファイルがお気に入りかで絞る（作品単位ではない）。 */
  favorite?: boolean
  /** #59: お気に入りフォルダ 1 件に絞る（管理画面のツリー選択）。 */
  favoriteFolderId?: number | null
  /** #59: 未分類（フォルダ未指定）のお気に入りだけに絞る。 */
  favoriteUncategorized?: boolean
  /** #60: 生成情報（プロンプト・モデル等）の検索語。 */
  metaQuery?: string
}

export type FilePage = {
  files: FileSummary[]
  total: number
}

/** 削除できなかった 1 件（#15）。 */
export type DeleteFailure = {
  id: number
  reason: string
}

/** `delete_files` の戻り値（#15）。 */
export type DeleteResult = {
  /** 削除できた件数。 */
  deleted: number
  failed: DeleteFailure[]
  /** 恒久削除だったか（false = ゴミ箱）。 */
  permanent: boolean
  /** ゴミ箱から戻せる場合の Undo トークン。 */
  undo_id: string | null
  /** 削除できたファイルの合計サイズ。 */
  deleted_bytes: number
  cancelled: boolean
}

/** `delete://progress` イベント（#15）。 */
export type DeleteProgress = {
  done: number
  total: number
  id: number
  name: string
}

/** `undo_delete` の戻り値（#15）。 */
export type UndoResult = {
  restored: number
  reindexed: number
  failed: string[]
  root_ids: number[]
}

/** 移動前の確認内容（Rust 側 `move_work::MovePlan`）。#57 */
export type MovePlan = {
  work_id: number
  title: string
  source_root_id: number
  source_root_label: string
  target_root_id: number
  target_root_label: string
  /** 移動元のフルパス。 */
  source_path: string
  /** 移動先のフルパス（同名リネーム後）。 */
  target_path: string
  /** 実際に付けるフォルダ名（`"name (2)"` を含む）。 */
  target_name: string
  file_count: number
  total_bytes: number
  /** true = rename で一瞬 / false = コピー + 削除で時間がかかる。 */
  same_volume: boolean
  /** 同名があったため `"name (2)"` にしたか。 */
  conflict_renamed: boolean
  warning: string | null
}

/** `move://progress` イベント（#57）。 */
export type MoveProgress = {
  moved_bytes: number
  total_bytes: number
}

/** `move_work` の戻り値（#57）。失敗しても「どこまで進んだか」を返す。 */
export type MoveOutcome = {
  moved: boolean
  cancelled: boolean
  work_id: number
  source_root_id: number
  target_root_id: number
  source_path: string
  target_path: string
  new_title: string
  conflict_renamed: boolean
  same_volume: boolean
  files: number
  moved_bytes: number
  /** 同一ボリュームの成功時だけ入る（5 秒間有効）。 */
  undo_id: string | null
  failures: string[]
}

/** `undo_move` の戻り値（#57）。 */
export type MoveUndoResult = {
  restored: boolean
  work_id: number
  root_ids: number[]
}

/** #63: `watch://changed` のペイロード（Rust 側 `watch::WatchChanged`）。 */
export type WatchChanged = {
  root_id: number
  /** 追加 + 更新の件数。 */
  added: number
  removed: number
  /** 上限超過で再走査へフォールバックしたか。 */
  rescan: boolean
}

/** #63: ルート別の新着件数（`watch_pending` の 1 行）。 */
export type WatchPending = {
  root_id: number
  added: number
  removed: number
}

/** #167: 生成プリセット 1 件（Rust 側 `config::GenPreset`）。 */
export type GenPreset = {
  /** 表示名（一意）。 */
  name: string
  width: number
  height: number
  frames: number
  steps: number
  /** 表示用の LoRA 名（空 = 指定なし）。 */
  lora: string
  /** 参照画像（ComfyUI の `input` 内の名前）。先頭 2 枚を使う。 */
  refs: string[]
  /** テンプレート名（拡張子なし）。空ならテンプレを切り替えない。 */
  template: string
  /** 論理削除。一覧から外すだけで設定には残る。 */
  deleted: boolean
}

/** 表示設定（Rust 側 `config::AppConfig` と対応）。 */
export type AppConfig = {
  /** #81: `timeline` は更新日のローカル日付ごとにまとめるタイムライン。 */
  view_mode: 'works' | 'files' | 'timeline' | 'favorites'
  /**
   * #22: 互換のため残す旧キー。起動時のサムネイル表示には使わない
   * （表示状態は保存せず、起動ごとに必ず非表示）。
   */
  thumbnails_visible: boolean
  /** #22: グローバルホットキー（例 `Ctrl+Shift+P`）。 */
  shield_hotkey: string
  /** #22: 解除の長押し時間（500 / 1000 / 2000）。 */
  shield_hold_ms: number
  /** #22: 起動直後からシールドするか。 */
  shield_start_hidden: boolean
  /** #22: シールド中の見た目（`files` | `plain`）。 */
  shield_appearance: 'files' | 'plain'
  /** #8: 走査から除外する glob（1 行 1 件）。 */
  exclude_patterns: string[]
  /** #8: ffmpeg のパス。空文字なら自動検出。 */
  ffmpeg_path: string
  /** #8: サムネイルの WebP 品質（1–100）。 */
  thumb_quality: number
  /** #8: サムネイルキャッシュの上限（MB、0 は無制限）。 */
  thumb_cache_limit_mb: number
  /** #45: 表示 OFF のままサムネイルを裏で生成するか（既定 true）。 */
  thumb_background: boolean
  /** #8: 動画の音量を次回起動時に復元するか（既定 false = 毎回ミュート）。 */
  remember_volume: boolean
  /** #7: フォルダ監視（UI ではまだ編集しない。保存時は Rust が既存値を保つ）。 */
  watch_enabled?: boolean
  /** #7: 監視から除外する glob。 */
  watch_exclude?: string[]
  /** #7: ネットワークドライブも監視するか。 */
  watch_network_drives?: boolean
  /** #39: `.ts` を MPEG-TS として索引するか（既定 `false`）。 */
  index_mpeg_ts?: boolean
  /** #46: 中間ファイル（`segments/` の素材）も一覧に出すか（既定 `false`）。 */
  show_intermediate_files: boolean
  /** #73: ComfyUI の URL（例 `http://127.0.0.1:8188`）。 */
  comfy_url: string
  /** #73: ComfyUI の workflows フォルダ。空なら未設定。 */
  comfy_workflows_dir: string
  /** #123: 工房の生成結果（テイク）を置くフォルダ。空なら REAL 生成できない。 */
  comfy_output_dir: string
  /** #155: 生成結果を入れるバッチフォルダ名。空なら日付＋連番で自動。 */
  comfy_batch_name: string
  /** #155: 生成結果の保存形式。`batch`（既定）または従来の `flat`。 */
  output_layout: 'batch' | 'flat'
  /** #123: H3 の API 形式 workflow テンプレートのパス。 */
  comfy_template_path: string
  /** #137: H3 テンプレートの置き場。空なら一覧を出さない。 */
  comfy_template_dir: string
  /** #123: H3 の 1 枚目の参照画像（ComfyUI の input 内の名前）。 */
  comfy_ref_image: string
  /** #123: H3 の 2 枚目の参照画像。空なら 1 枚参照。 */
  comfy_ref_image2: string
  /** #168: ComfyUI の input フォルダ。空なら workflows から推定。 */
  comfy_input_dir?: string
  /** #123: DEMO 生成（進捗だけ動く）を使うか。 */
  comfy_demo: boolean
  /** #181: ComfyUI の起動コマンド（空 = 未設定。既定値にローカルパスは埋めない）。 */
  comfy_launch_command?: string
  /** #181: 起動コマンドの作業ディレクトリ（空 = カレント）。 */
  comfy_launch_dir?: string
  /** #57: 最後に使ったお気に入りフォルダ（★の 1 クリックで入れる先）。null は未分類。 */
  last_favorite_folder: number | null
  /** #116: プロンプト工房のライブラリとして走査するフォルダ（索引の roots とは独立）。 */
  prompt_roots: string[]
  /** #167: 生成プリセット（未設定なら初期 2 件）。 */
  gen_presets: GenPreset[]
  /** #167: 最後に使った生成プリセット名。null は未選択。 */
  last_gen_preset: string | null
}

/** #116: プロンプト工房の走査件数（Rust 側 `prompt_lab::PromptCounts`）。 */
export type PromptCounts = {
  /** 見つかったバッチフォルダ数。 */
  batches: number
  /** id の数（prompt / clip / index.json の和集合）。 */
  items: number
  /** 読めたプロンプトファイル数（空ファイルも含む）。 */
  prompts: number
  /** 一致したクリップファイル数。 */
  clips: number
  /** `index.json` に `ref` がある件数。 */
  with_ref: number
  /** `index.json` に `face_sim` がある件数。 */
  with_face_sim: number
  /** プロンプトが無い件数。 */
  missing_prompts: number
  /** クリップが無い件数。 */
  missing_clips: number
  /** プロンプトはあるが空の件数。 */
  empty_prompts: number
}

/** #116: プロンプトルート 1 件分の走査結果。 */
export type PromptRootSummary = {
  path: string
  exists: boolean
  error: string | null
  counts: PromptCounts
  /** #146: 見つかったバッチフォルダのパス（先頭数件）。 */
  batches: string[]
}

/** #116: 走査で見つかった 1 件（バッチ内の id）。 */
export type TakeStatus = 'adopted' | 'rejected' | 'neutral'

export type PromptItem = {
  id: string
  root: string
  batch: string
  batch_path: string
  /** プロンプト本文。ファイル欠損は null、空ファイルは ''。 */
  prompt: string | null
  prompt_path: string | null
  clip_path: string | null
  clips: string[]
  /** `index.json` の `ref`。 */
  reference: string | null
  /** #168: 生成に使った参照画像（`index.json` の `refs`。古い形式は `ref` から補う）。 */
  refs?: string[]
  /** `index.json` の `face_sim`。 */
  face_sim: number | null
  /** #170: クリップ / プロンプトの最終更新（UNIX エポックからのミリ秒）。 */
  modified_ms: number | null
  /** #170: 先頭クリップの尺（ミリ秒）。 */
  duration_ms: number | null
  /** #170: 先頭クリップの幅（px）。 */
  width: number | null
  /** #170: 先頭クリップの高さ（px）。 */
  height: number | null
  /** #166: 採用 / 却下（`index.json` の `status`）。 */
  status: TakeStatus
  /** #165: 生成時の seed（比較タイルの表示用）。未設定は null。 */
  seed?: number | null
  /** #165: 生成時刻（ミリ秒）。未設定は null。 */
  created_at?: number | null
}

/** #166: 退避で移動した 1 ファイル（バッチからの相対パス）。 */
export type RetreatMove = {
  id: string
  from: string
  to: string
}

/** #166: 退避 / 取り消しの結果。 */
export type RetreatResult = {
  op: string | null
  moved: RetreatMove[]
  skipped: string[]
}

/** #121: #117 の規則で分割したプロンプトの 1 文（ロール付き）。 */
export type PromptChunk = {
  text: string
  role: PromptRole
  /** #205: 候補カテゴリ。古い応答では無いことがある。 */
  category?: CandidateRole
}

/** #205: `reclassify_units` の結果。 */
export type ReclassifySummary = {
  total: number
  updated: number
  unchanged: number
  categories: Record<string, number>
  /** 目視確認用の代表例（カテゴリごとに先頭 5 件）。 */
  samples: Record<string, string[]>
}

/** #116: `scan_prompt_roots` の戻り値。 */
export type PromptScanSummary = {
  roots: PromptRootSummary[]
  totals: PromptCounts
  missing_roots: number
  duration_ms: number
  errors: string[]
  entries: PromptItem[]
}

/** #154: `probe_clip` の戻り値（一覧の行に出す尺・解像度）。 */
export type ClipProbe = {
  duration_ms: number | null
  width: number | null
  height: number | null
}

/** #178: `clip_media_status` の戻り値（再生できない理由の表示用）。 */
export type ClipMediaStatus = {
  /** `plclip` が返す HTTP ステータス（200 なら再生できる）。 */
  status: number
  /** そのまま画面に出せる理由。 */
  message: string
  bytes: number
  mime: string
  playable: boolean
}

/** サムネイルキャッシュの使用量（#8）。 */
export type CacheUsage = {
  path: string
  bytes: number
  files: number
  /** 0 は無制限。 */
  limit_bytes: number
}

/** ffmpeg の検出結果（#8）。 */
export type FfmpegProbe = {
  path: string | null
  source: 'setting' | 'sidecar' | 'path' | 'fallback' | 'none' | string
  version: string | null
  error: string | null
}

/** `get_settings` / `update_settings` の返り値（#8）。 */
export type AppSettings = {
  config: AppConfig
  config_path: string
  roots: RootInfo[]
  thumbs: ThumbSettings
  cache: CacheUsage
  ffmpeg: FfmpegProbe
}

/** `update_settings` の差分（#8）。 */
export type SettingsPatch = {
  view_mode?: AppConfig['view_mode']
  thumbnails_visible?: boolean
  shield_hotkey?: string
  shield_hold_ms?: number
  shield_start_hidden?: boolean
  shield_appearance?: AppConfig['shield_appearance']
  exclude_patterns?: string[]
  ffmpeg_path?: string
  thumb_quality?: number
  thumb_cache_limit_mb?: number
  /** #45: 表示 OFF のまま裏で生成するか。 */
  thumb_background?: boolean
  remember_volume?: boolean
  /** #73: ComfyUI の URL / workflows フォルダ。 */
  comfy_url?: string
  comfy_workflows_dir?: string
  /** #123: 工房の生成結果フォルダ・H3 テンプレート・参照画像・DEMO。 */
  comfy_output_dir?: string
  /** #155: 生成結果を入れるバッチフォルダ名（空 = 自動）。 */
  comfy_batch_name?: string
  /** #155: 生成結果の保存形式（`batch` / `flat`）。 */
  output_layout?: 'batch' | 'flat'
  comfy_template_path?: string
  /** #137: H3 テンプレートの置き場。 */
  comfy_template_dir?: string
  comfy_ref_image?: string
  comfy_ref_image2?: string
  /** #168: ComfyUI の input フォルダ（空 = workflows から推定）。 */
  comfy_input_dir?: string
  comfy_demo?: boolean
  /** #181: ComfyUI の起動コマンド（空 = 未設定）。 */
  comfy_launch_command?: string
  /** #181: 起動コマンドの作業ディレクトリ（空 = カレント）。 */
  comfy_launch_dir?: string
  /** #46: 中間ファイル（`segments/`）も一覧に出すか。 */
  show_intermediate_files?: boolean
  /** #116: プロンプト工房のライブラリとして走査するフォルダ。 */
  prompt_roots?: string[]
  /** #167: 生成プリセット（丸めは Rust 側で行う）。 */
  gen_presets?: GenPreset[]
  /** #167: 最後に使った生成プリセット名（空文字で未選択）。 */
  last_gen_preset?: string | null
}

/** `clear_thumb_cache` の結果（#8）。 */
export type ClearThumbCacheResult = {
  removed: number
  freed_bytes: number
  cache: CacheUsage
}

/** #69: 保存したスマートフォルダ（Rust 側 `db::SmartFolder`）。 */
export type SmartFolder = {
  id: number
  name: string
  /** UI の絞り込み条件（`SmartFolderQuery`）の JSON 文字列。 */
  query_json: string
  sort_order: number
  created_at: number
}

/** #57: お気に入りフォルダ（Rust 側 `db::FavoriteFolder`）。親子は `parent_id`。 */
export type FavoriteFolder = {
  id: number
  /** null は最上位。 */
  parent_id: number | null
  name: string
  /** 同じ親の中での並び順。 */
  sort_order: number
  created_at: number
  /** このフォルダ直下のお気に入りファイル数（子フォルダは含めない）。 */
  count: number
}

/** #59: 管理画面の「すべて」「未分類」の件数。 */
export type FavoriteCounts = {
  all: number
  uncategorized: number
}

/** #149: 索引から見つからないお気に入り（パス基準で保持中）。 */
export type MissingFavoritePath = {
  /** 保存してある絶対パス。 */
  path: string
  /** 所属フォルダ（未分類は null）。 */
  folder_id: number | null
  created_at: number
}

/** `find_works` に渡すページング条件。 */
export type WorkQuery = {
  limit: number
  offset: number
  sort: SortKey
  /** #59: `asc` で昇順。省略時はキーごとの既定。 */
  dir?: 'asc' | 'desc'
  /** タイトル / 作品パスの部分一致。 */
  search?: string
  /** `video`（動画あり）| `image`（画像のみ）。未指定なら全件。 */
  kind?: Exclude<WorkKindFilter, 'all'>
  rootId?: number | null
  /** #6: このタグが付いている作品だけ。 */
  tagId?: number | null
  /** #6: `marks.rating >= minRating`。 */
  minRating?: number | null
  /** #60: 生成情報（プロンプト・モデル等）の検索語。 */
  metaQuery?: string
}

/** ライブラリ全体で共有するタグ（#6）。 */
export type Tag = {
  id: number
  name: string
  /** `#rrggbb`（小文字）。 */
  color: string
  created_at: number
  /** このタグが付いている作品数。 */
  works: number
}

/** #79: 生成情報の頻出語から出したタグ候補。`count` はその語を含むファイル数。 */
export type TagSuggestion = {
  name: string
  count: number
}

/** 作品 1 件の評価・メモ・開封回数（#6 / #51）。お気に入りはファイル単位。 */
export type WorkMark = {
  work_id: number
  /** 1〜5。未評価は null。 */
  rating: number | null
  note: string | null
  /** 最後に作品詳細を開いた時刻（ms）。未開封は null。 */
  last_opened_at: number | null
  open_count: number
}

/** 条件に一致する総数 + 1 ページ分の作品。 */
export type WorkPage = {
  works: WorkSummary[]
  total: number
}

/** サムネイル生成の進捗（`thumbs://progress` イベント）。 */
export type ThumbProgress = {
  done: number
  total: number
  /** #42: 現在処理中の `file_id`（最大 `parallelism` 件）。 */
  in_flight: number[]
}

/** `generate_thumbs` の結果。 */
export type ThumbSummary = {
  total: number
  generated: number
  failed: number
  cancelled: boolean
  elapsed_ms: number
}

export type ThumbQueueStats = {
  pending: number
  ready: number
  total: number
}

export type ThumbSettings = {
  max_edge: number
  quality: number
  parallelism: number
  cache_dir: string
  ffmpeg: string | null
  ffmpeg_source: 'setting' | 'sidecar' | 'path' | 'fallback' | 'none' | string
}

/** `thumb_status` の返り値。 */
export type ThumbStatusInfo = {
  queue: ThumbQueueStats
  settings: ThumbSettings
  generating: boolean
  /** #42: 現在処理中の `file_id`（最大 `parallelism` 件）。 */
  in_flight: number[]
  /** #42: 生成に失敗した件数（`thumb_error` あり）。 */
  failed: number
}

export const api = {
  addRoot: (path: string, depth: number) => invoke<Root>('add_root', { path, depth }),
  /** 選択 / ドロップされたパスを追加前に検証する（#25）。 */
  inspectRootPaths: (paths: string[]) =>
    invoke<PathCheck[]>('inspect_root_paths', { paths }),
  /** 最近追加したフォルダ・ドライブ・既知の候補（#25）。 */
  rootSuggestions: () => invoke<RootSuggestionsInfo>('root_suggestions'),
  listRoots: () => invoke<RootInfo[]>('list_roots'),
  scanRoot: (rootId: number) => invoke<ScanSummary>('scan_root', { rootId }),
  cancelScan: () => invoke<boolean>('cancel_scan'),
  listWorks: (limit: number, offset: number, sort: SortKey, filters?: Pick<WorkQuery, 'tagId' | 'minRating'>) =>
    invoke<WorkSummary[]>('list_works', {
      limit,
      offset,
      sort,
      tagId: filters?.tagId ?? null,
      minRating: filters?.minRating ?? null,
    }),
  findWorks: (query: WorkQuery) =>
    invoke<WorkPage>('find_works', {
      limit: query.limit,
      offset: query.offset,
      sort: query.sort,
      search: query.search ?? null,
      kind: query.kind ?? null,
      rootId: query.rootId ?? null,
      tagId: query.tagId ?? null,
      minRating: query.minRating ?? null,
      dir: query.dir ?? null,
      metaQuery: query.metaQuery ?? null,
    }),
  /** #6: タグの CRUD と作品への付与。 */
  listTags: () => invoke<Tag[]>('list_tags'),
  createTag: (name: string, color: string) => invoke<Tag>('create_tag', { name, color }),
  deleteTag: (tagId: number) => invoke<void>('delete_tag', { tagId }),
  getWorkTags: (workId: number) => invoke<Tag[]>('get_work_tags', { workId }),
  setWorkTags: (workId: number, tagIds: number[]) =>
    invoke<Tag[]>('set_work_tags', { workId, tagIds }),
  /** #79: 生成情報の頻出語からタグ候補（この作品だけ）。生成情報が無ければ空配列。 */
  tagSuggestions: (workId: number, limit = 20) =>
    invoke<TagSuggestion[]>('tag_suggestions', { workId, limit }),
  /** #6: 評価（1〜5 / null）・メモ。お気に入りは `setFileFavorite`（#51）。 */
  getWorkMark: (workId: number) => invoke<WorkMark>('get_work_mark', { workId }),
  setWorkMark: (
    workId: number,
    mark: { rating: number | null; note?: string | null },
  ) =>
    invoke<WorkMark>('set_work_mark', {
      workId,
      rating: mark.rating,
      note: mark.note ?? null,
    }),
  /** #51 / #57: ファイルのお気に入りを切り替える（保存先フォルダは省略で未分類）。 */
  setFileFavorite: (fileId: number, favorite: boolean, folderId?: number | null) =>
    invoke<boolean>('set_file_favorite', { fileId, favorite, folderId: folderId ?? null }),
  /** #88: ファイルの所属フォルダ（★ポップオーバーの初期チェック）。 */
  listFileFolders: (fileId: number) =>
    invoke<number[]>('list_file_folders', { fileId }),
  /** #88: 所属フォルダをまとめて置き換える（空配列 = 未分類）。 */
  setFileFolders: (fileId: number, folderIds: readonly number[]) =>
    invoke<number[]>('set_file_folders', { fileId, folderIds: [...folderIds] }),
  /** #88: ファイルをフォルダへ追加する（既にある所属はそのまま）。 */
  addFileToFolders: (fileId: number, folderIds: readonly number[]) =>
    invoke<number[]>('add_file_to_folders', { fileId, folderIds: [...folderIds] }),
  /** #88: ファイルを指定フォルダから外す（他の所属は残る）。 */
  removeFileFromFolders: (fileId: number, folderIds: readonly number[]) =>
    invoke<number[]>('remove_file_from_folders', { fileId, folderIds: [...folderIds] }),
  /** #6: 作品詳細を開いた記録（`open_count += 1`）。 */
  recordOpen: (workId: number) => invoke<WorkMark>('record_open', { workId }),
  /** ファイルモード（#21）。`files` + `works` を JOIN して 600 件ずつ返す。 */
  listFiles: (query: FileQuery) =>
    invoke<FilePage>('list_files', {
      limit: query.limit,
      offset: query.offset,
      sort: query.sort,
      kind: query.kind ?? null,
      rootId: query.rootId ?? null,
      query: query.search ?? null,
      dir: query.dir ?? null,
      metaQuery: query.metaQuery ?? null,
      favorite: query.favorite ?? null,
      favoriteFolderId: query.favoriteFolderId ?? null,
      favoriteUncategorized: query.favoriteUncategorized ?? null,
    }),
  /** 表示設定（`config.json`）の読み書き（#21 / #22）。 */
  loadConfig: () => invoke<AppConfig>('load_config'),
  saveConfig: (config: AppConfig) => invoke<AppConfig>('save_config', { config }),
  /** #8: 設定画面の初期表示（config.json + ルート + サムネイル + ffmpeg）。 */
  getSettings: () => invoke<AppSettings>('get_settings'),
  /** #8: 設定の差分を保存して更新後の内容を受け取る。 */
  updateSettings: (patch: SettingsPatch) => invoke<AppSettings>('update_settings', { patch }),
  /** #116: プロンプト工房のライブラリ（`prompt_roots`）を走査して件数を返す。 */
  scanPromptRoots: () => invoke<PromptScanSummary>('scan_prompt_roots'),
  /** #121: プロンプトを #117 の規則で文単位に分け、ロールを付けて返す。 */
  chunkPrompt: (text: string) => invoke<PromptChunk[]>('chunk_prompt', { text }),
  /** #205: 既存の候補をカテゴリ分類し直す（role のみ更新・冪等）。 */
  reclassifyUnits: () => invoke<ReclassifySummary>('reclassify_units'),
  /** #166: テイクの状態を `index.json` へ追記する。 */
  setTakeStatus: (batchPath: string, id: string, status: TakeStatus) =>
    invoke<TakeStatus>('set_take_status', { batchPath, id, status }),
  /** #166: 却下したテイクのクリップを `clips/_old/` へまとめて移す。 */
  retreatRejectedTakes: (batchPath: string) =>
    invoke<RetreatResult>('retreat_rejected_takes', { batchPath }),
  /** #166: 直前の退避を 1 回だけ取り消す。 */
  undoRetreat: (batchPath: string) =>
    invoke<RetreatResult>('undo_retreat', { batchPath }),
  /**
   * #154: クリップ 1 件のサムネイル（キャッシュのフルパス）。
   * 索引外のクリップはパス基準で 1 枚だけ作る。失敗は `null`。
   * 画像非表示中は呼ばないこと（呼ぶのは表示 ON になった行だけ）。
   */
  thumbForPath: (path: string) => invoke<string | null>('thumb_for_path', { path }),
  /** #154: クリップの尺・解像度。読めなければ `null`。 */
  probeClip: (path: string) => invoke<ClipProbe | null>('probe_clip', { path }),
  /** #178: `plclip` で配信できるか（再生失敗の理由表示用）。 */
  clipMediaStatus: (path: string) => invoke<ClipMediaStatus>('clip_media_status', { path }),
  /** #8: サムネイルキャッシュを削除する（DB の参照も外す）。 */
  clearThumbCache: () => invoke<ClearThumbCacheResult>('clear_thumb_cache'),
  /** #8: ffmpeg を確認する。`path` 省略で自動検出。 */
  ffmpegProbe: (path?: string | null) =>
    invoke<FfmpegProbe>('ffmpeg_probe', { path: path ?? null }),
  /** #82: 再生できない動画のコンテナ・コーデックを調べる（ライトボックスの error 時）。 */
  probeMedia: (fileId: number) => invoke<MediaProbe>('probe_media', { fileId }),
  /** #82: 元ファイルを残したまま H.264 の別ファイルを作り、既定のプレイヤーで開く。 */
  convertToH264: (fileId: number) =>
    invoke<ConvertedMedia>('convert_to_h264', { fileId }),
  /** #8: ルートの深さ・有効 / 無効を更新する。 */
  updateRoot: (rootId: number, patch: { depth?: number; enabled?: boolean }) =>
    invoke<Root>('update_root', {
      rootId,
      depth: patch.depth ?? null,
      enabled: patch.enabled ?? null,
    }),
  /** #8: ルートを削除する（作品・ファイル・走査履歴も消える）。 */
  deleteRoot: (rootId: number) => invoke<void>('delete_root', { rootId }),
  /** #22: シールドの ON / OFF をウィンドウ（タイトル・Alt+Tab・キャプチャ除外）へ反映する。 */
  setShieldActive: (active: boolean) => invoke<void>('set_shield_active', { active }),
  /** #22: 設定変更後のグローバルホットキー再登録。衝突時は reject される。 */
  applyShieldHotkey: (hotkey: string) => invoke<void>('apply_shield_hotkey', { hotkey }),
  getWork: (workId: number) => invoke<WorkDetail>('get_work', { workId }),
  /** 作品詳細のヘッダだけ（ファイル一覧なし・#5）。 */
  getWorkSummary: (workId: number) => invoke<WorkInfo>('get_work_summary', { workId }),
  /** 作品内のファイル一覧（#5）。300 件ずつ読み、仮想スクロールで並べる。 */
  getWorkFiles: (query: FileQuery) =>
    invoke<FilePage>('get_work_files', {
      workId: query.workId ?? 0,
      limit: query.limit,
      offset: query.offset,
      sort: query.sort,
      // #93: 作品詳細の ↑/↓ を最後の 1 ホップで捨てない（未指定は Rust 側の既定）。
      dir: query.dir ?? null,
      kind: query.kind ?? null,
      query: query.search ?? null,
      metaQuery: query.metaQuery ?? null,
    }),
  /** 動画の再生位置（#5）。0 以下を渡すと「最初から」に戻る。 */
  saveFilePosition: (fileId: number, positionMs: number, durationMs: number | null) =>
    invoke<void>('save_file_position', { fileId, positionMs, durationMs }),
  getFilePosition: (fileId: number) =>
    invoke<FilePosition | null>('get_file_position', { fileId }),
  clearFilePosition: (fileId: number) => invoke<void>('clear_file_position', { fileId }),
  /**
   * #32: 再生診断の 1 行を追記する（`%APPDATA%\works-browser\playback.log`）。
   * UI は整形済みの文字列だけを渡し、パスや追記方法は Rust 側が決める。
   */
  playbackLog: (line: string) => invoke<void>('playback_log', { line }),
  /** #60: ファイルに埋め込まれた生成情報（プロンプト・モデル等）を読む。 */
  getGenerationMeta: (fileId: number) =>
    invoke<GenerationMeta | null>('get_generation_meta', { fileId }),
  /** #60: 生成情報の検索（FTS5 + LIKE フォールバック）。 */
  searchMeta: (query: string, limit = 100) =>
    invoke<FileMetaHit[]>('search_meta', { query, limit }),
  /** #60: 生成情報の付与率（設定画面の表示用）。 */
  metaReport: () => invoke<MetaReport>('meta_report'),
  /** #60: 未抽出のファイルを `limit` 件だけ索引する。進捗は `meta://progress`。 */
  indexMeta: (limit = 500) => invoke<MetaIndexSummary>('index_meta', { limit }),
  /** #73: workflow を保存して ComfyUI を開く / API 形式を返す（コピー用）。 */
  comfyOpen: (fileId: number) => invoke<ComfyExport>('comfy_open', { fileId }),
  /** #73: 保存済みの API 形式プロンプトを ComfyUI のキューへ送る。 */
  comfyQueuePrompt: (fileId: number) =>
    invoke<ComfyQueueResult>('comfy_queue_prompt', { fileId }),
  /**
   * #136: `GET /system_stats` で ComfyUI の接続状態を確認する（2 秒で打ち切り）。
   * `url` を渡すとその URL（設定画面の入力中の値）だけを確認し、保存はしない。
   */
  comfyStatus: (url?: string) =>
    invoke<ComfyStatus>('comfy_status', { url: url ?? null }),
  /** #181: `127.0.0.1:8188`〜`8199` を自動検出する（設定は書き換えない）。 */
  comfyDetect: () => invoke<ComfyDetect>('comfy_detect'),
  /** #181: 設定の起動コマンドで ComfyUI をバックグラウンド起動する（最大 60 秒確認）。 */
  comfyLaunch: () => invoke<ComfyLaunch>('comfy_launch'),
  /** #181: このアプリから起動した ComfyUI を停止する。 */
  comfyStop: () => invoke<ComfyStop>('comfy_stop'),
  /** #181: このアプリから起動した ComfyUI の PID（無ければ null）。 */
  comfyLaunchPid: () => invoke<number | null>('comfy_launch_pid'),
  /** #123: H3 の生成を開始する（REAL / DEMO は request.demo か設定で決まる）。 */
  h3Start: (request: H3JobRequest) => invoke<H3Job>('h3_start', { request }),
  /** #123: 実行中の生成を中止する。 */
  h3Cancel: () => invoke<H3Job>('h3_cancel'),
  /** #123: 直近の生成ジョブ（再起動・再接続用）。 */
  h3Status: () => invoke<H3Job | null>('h3_status'),
  /** #123: 保存済みのテイク一覧（新しい順）。 */
  h3Results: () => invoke<H3Result[]>('h3_results'),
  /** #169: 生成履歴（新しい順）。`filter` は success / error / canceled。 */
  h3History: (filter?: string | null, query?: string | null, limit?: number) =>
    invoke<H3HistoryEntry[]>('h3_history', {
      filter: filter ?? null,
      query: query ?? null,
      limit: limit ?? null,
    }),
  /** #169: 履歴 1 行と同じプロンプト・パラメータで新しいジョブを始める。 */
  h3Retry: (id: number) => invoke<H3Job>('h3_retry', { id }),
  /** #139: テンプレ置き場の一覧（meta 付き）。 */
  comfyTemplateList: () => invoke<TemplateList>('comfy_template_list'),
  /** #139: サンプル 1 枚を data URL で受け取る（非表示の間は呼ばない）。 */
  comfyTemplateSample: (name: string, group: TemplateEntry['group'], sample: string) =>
    invoke<TemplateSampleData>('comfy_template_sample', { name, group, sample }),
  /** #168: 選択中テンプレートの参照スロット（`LoadImage` の枚数と現在値）。 */
  comfyTemplateRefs: () => invoke<TemplateRefInfo>('comfy_template_refs'),
  /** #168: ComfyUI/input の画像一覧（メタデータだけ。画像は読まない）。 */
  comfyRefList: () => invoke<RefImageList>('comfy_ref_list'),
  /** #168: 参照画像 1 枚を data URL で受け取る（非表示の間は呼ばない）。 */
  comfyRefThumb: (name: string) => invoke<RefImageData>('comfy_ref_thumb', { name }),
  /** #15: 作品 id から削除対象のファイル id を引く（UI はパスを渡さない）。 */
  workFileIds: (workIds: number[]) => invoke<number[]>('work_file_ids', { workIds }),
  /** #15: 選択したファイルを削除する。既定はゴミ箱、`permanent` で恒久削除。 */
  deleteFiles: (ids: number[], permanent = false) =>
    invoke<DeleteResult>('delete_files', { ids, permanent }),
  /** #15: 実行中の削除をキャンセルする（成功分は確定済み）。 */
  cancelDelete: () => invoke<boolean>('cancel_delete'),
  /** #15: 直前のゴミ箱移動を取り消す（5 秒以内）。 */
  undoDelete: (undoId: string) => invoke<UndoResult>('undo_delete', { undoId }),
  /** #57: 移動前の確認内容（移動先パス・サイズ・同一 / 別ボリューム）。 */
  inspectMove: (workId: number, targetRootId: number) =>
    invoke<MovePlan>('inspect_move', { workId, targetRootId }),
  /** #57: 作品フォルダを移動先ルートへ移す。同名は `"name (2)"` にリネーム。 */
  moveWork: (workId: number, targetRootId: number, onConflict: 'rename' | 'skip' = 'rename') =>
    invoke<MoveOutcome>('move_work', { workId, targetRootId, onConflict }),
  /** #57: 実行中の移動をキャンセルする（コピー先の部分データは削除）。 */
  cancelMove: () => invoke<boolean>('cancel_move'),
  /** #57: 直前に移動した作品を元へ戻す（同一ボリュームのみ・5 秒以内）。 */
  undoMove: (moveId: string) => invoke<MoveUndoResult>('undo_move', { moveId }),
  /** #63: ルート別の新着件数（監視で増えた累計・メモリのみ）。 */
  watchPending: () => invoke<WatchPending[]>('watch_pending'),
  /** #63: そのルートを開いたので新着バッジを消す。 */
  clearWatchPending: (rootId: number) => invoke<void>('clear_watch_pending', { rootId }),
  /** #69: 保存したスマートフォルダの一覧（並び順 → id 順）。 */
  listSmartFolders: () => invoke<SmartFolder[]>('list_smart_folders'),
  /** #69: 現在の条件を名前付きで保存する（同じ名前は条件の更新）。 */
  saveSmartFolder: (name: string, queryJson: string) =>
    invoke<SmartFolder>('save_smart_folder', { name, queryJson }),
  /** #69: スマートフォルダの名前を変える。 */
  renameSmartFolder: (id: number, name: string) =>
    invoke<SmartFolder>('rename_smart_folder', { id, name }),
  /** #69: スマートフォルダを消す（保存した条件だけ）。 */
  deleteSmartFolder: (id: number) => invoke<void>('delete_smart_folder', { id }),
  /** #57: お気に入りフォルダの一覧（ツリー順: 親 → 子、兄弟は並び順）。 */
  listFavoriteFolders: () => invoke<FavoriteFolder[]>('list_favorite_folders'),
  /** #59: 「すべて」「未分類」の件数。 */
  favoriteFileCounts: () => invoke<FavoriteCounts>('favorite_file_counts'),
  /** #149: 索引から見つからないお気に入り（同じパスが戻ると自動で再リンク）。 */
  listMissingFavoritePaths: () => invoke<MissingFavoritePath[]>('list_missing_favorite_paths'),
  /** #57: フォルダを作る（同じ親に同名があると reject）。 */
  createFavoriteFolder: (parentId: number | null, name: string) =>
    invoke<FavoriteFolder>('create_favorite_folder', { parentId, name }),
  /** #57: フォルダ名を変える（同じ親に同名があると reject）。 */
  renameFavoriteFolder: (id: number, name: string) =>
    invoke<FavoriteFolder>('rename_favorite_folder', { id, name }),
  /** #59: フォルダを別の親へ移す / 兄弟の中で並び替える。 */
  moveFavoriteFolder: (id: number, parentId: number | null, index?: number | null) =>
    invoke<FavoriteFolder>('move_favorite_folder', {
      id,
      parentId,
      index: index ?? null,
    }),
  /** #57: フォルダを消す。中身は未分類へ移り、ファイルは消えない。 */
  deleteFavoriteFolder: (id: number) => invoke<void>('delete_favorite_folder', { id }),
  /** エクスプローラでファイルを選択 / 作品フォルダを開く（#5）。 */
  revealFile: (fileId: number) => invoke<void>('reveal_file', { fileId }),
  revealWork: (workId: number) => invoke<void>('reveal_work', { workId }),
  /** #24: ファイルのフルパス（Rust 側で解決。UI では組み立てない）。 */
  filePath: (fileId: number) => invoke<string>('file_path', { fileId }),
  /** #26: 既定のアプリ（外部プレイヤー）で開く。 */
  openFile: (fileId: number) => invoke<OpenFileResult>('open_file', { fileId }),
  /** #54: 開けなかったメディアの実体を確認し、無ければ索引から外す。 */
  dropMissingFile: (fileId: number) => invoke<boolean>('drop_missing_file', { fileId }),
  libraryStats: () => invoke<LibraryStats>('library_stats'),
  searchFiles: (query: string, limit = 100) =>
    invoke<FileEntry[]>('search_files', { query, limit }),
  // サムネイル（#19）。UI からの生成キックは ThumbStatus が 1 回だけ行う。
  thumbStatus: () => invoke<ThumbStatusInfo>('thumb_status'),
  thumbQueueSize: () => invoke<number>('thumb_queue_size'),
  generateThumbs: (limit = 500, force = false) =>
    invoke<ThumbSummary>('generate_thumbs', { limit, force }),
  /** #42: 失敗した 1 件だけ作り直す。 */
  retryThumb: (fileId: number) => invoke<ThumbSummary>('retry_thumb', { fileId }),
  cancelThumbs: () => invoke<boolean>('cancel_thumbs'),
  resetThumbs: (deleteFiles = true) => invoke<number>('reset_thumbs', { deleteFiles }),
  /** #67: 重複・類似の解析（重いので明示実行）。 */
  dupesStats: () => invoke<DupesStats>('dupes_stats'),
  dupesGroups: (mode: 'exact' | 'similar', threshold = 8, limit = 60) =>
    invoke<DupGroup[]>('dupes_groups', { mode, threshold, limit }),
  dupesAnalyze: (limit = 1200) => invoke<DupesAnalyzeSummary>('dupes_analyze', { limit }),
  cancelDupes: () => invoke<boolean>('cancel_dupes'),
}
