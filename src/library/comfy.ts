import type { ComfyStatus, GenerationMeta } from '../api'

/** #136: 接続状態を確認するときのデバウンス（URL 入力中に毎回叩かない）。 */
export const COMFY_STATUS_DEBOUNCE_MS = 500
/** #181: 接続できないときの自動再確認の間隔（5 秒）。 */
export const COMFY_RETRY_DELAY_MS = 5_000
/** #181: 自動再確認の回数（無限ポーリングしない）。 */
export const COMFY_RETRY_ATTEMPTS = 4

/**
 * #136: 直近の接続確認の結果。
 *
 * 起動時に 1 回確認した結果を、生成ペイン / 設定画面を開いた直後の表示に使う
 * （ポーリングはしない。画面を開いたときと「再確認」で更新する）。
 */
let cachedComfyStatus: ComfyStatus | null = null

export function rememberComfyStatus(status: ComfyStatus | null): void {
  cachedComfyStatus = status
}

export function lastComfyStatus(): ComfyStatus | null {
  return cachedComfyStatus
}

/** #136: 失敗理由（Rust の `ComfyStatus.kind`）の日本語ラベル。 */
export function comfyStatusReason(kind: string | undefined): string {
  switch (kind) {
    case 'refused':
      return '接続拒否'
    case 'timeout':
      return 'タイムアウト'
    case 'dns':
      return '名前解決失敗'
    case 'empty_url':
      return 'URL未設定'
    case 'invalid_url':
      return 'URLが不正'
    case 'launch_missing':
      return '起動コマンド未設定'
    case 'http':
      return 'HTTPエラー'
    case 'ok':
      return ''
    default:
      return '接続エラー'
  }
}

/**
 * #136: 設定画面 / 生成ペインに出す見出し。
 *
 * 接続できていれば `接続OK (ComfyUI 0.3.40)`、失敗なら
 * `未起動 / 接続できません`。理由は `comfyStatusReason` で別に出す。
 */
export function comfyStatusLabel(
  status: Pick<ComfyStatus, 'ok' | 'kind' | 'version'> | null | undefined,
): string {
  if (!status) return '未確認'
  if (status.ok) {
    return status.version ? `接続OK (ComfyUI ${status.version})` : '接続OK'
  }
  return '未起動 / 接続できません'
}

/**
 * #136: 生成ボタン（「この設定で再実行」）を無効にする理由。
 * `null` は無効化しない（未確認のうちは押せる）。
 */
export function comfyGenerationBlockedReason(
  status: Pick<ComfyStatus, 'ok' | 'kind' | 'message'> | null | undefined,
): string | null {
  if (!status || status.ok) return null
  const reason = comfyStatusReason(status.kind)
  return reason ? `ComfyUI に接続できません（${reason}）` : 'ComfyUI に接続できません'
}

/**
 * #181: 接続できないときに 5 秒間隔で数回だけ自動再確認する。
 *
 * `attempts` 回を超えたら必ず止まる（無限ポーリングしない）。`isCancelled`
 * が true になったら待機の前後で打ち切る（URL の変更・画面を閉じたとき用）。
 * 最初の確認でつながれば待たずに返す。
 */
export type ComfyRecheckOptions = {
  attempts?: number
  delayMs?: number
  /** 再確認する価値がある失敗か（既定は接続拒否 / タイムアウト / 名前解決失敗）。 */
  shouldRetry?: (status: ComfyStatus) => boolean
  isCancelled?: () => boolean
  /** テスト用の待機（既定は `setTimeout`）。 */
  wait?: (ms: number) => Promise<void>
  /** 確認のたびに呼ばれる（画面を逐次更新する用）。 */
  onStatus?: (status: ComfyStatus, attempt: number) => void
}

export async function recheckComfy(
  check: () => Promise<ComfyStatus>,
  options: ComfyRecheckOptions = {},
): Promise<ComfyStatus> {
  const attempts = Math.max(1, Math.floor(options.attempts ?? 1))
  const delayMs = Math.max(0, options.delayMs ?? COMFY_RETRY_DELAY_MS)
  const shouldRetry = options.shouldRetry ?? comfyShouldAutoDetect
  const wait =
    options.wait ??
    ((ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)))

  let status = await check()
  options.onStatus?.(status, 1)
  for (let attempt = 2; attempt <= attempts && !status.ok; attempt += 1) {
    if (!shouldRetry(status)) break
    if (options.isCancelled?.()) return status
    await wait(delayMs)
    if (options.isCancelled?.()) return status
    status = await check()
    options.onStatus?.(status, attempt)
  }
  return status
}

/**
 * #181: 接続失敗のあと自動検出を試す価値があるか。
 *
 * URL が未設定・不正のときは、勝手に探さずにユーザーの修正を待つ。
 */
export function comfyShouldAutoDetect(
  status: Pick<ComfyStatus, 'ok' | 'kind'> | null | undefined,
): boolean {
  if (!status || status.ok) return false
  return status.kind === 'refused' || status.kind === 'timeout' || status.kind === 'dns'
}

/** #181: 起動ボタンが押せない理由（`null` なら押せる）。 */
export function comfyLaunchBlockedReason(command: string | null | undefined): string | null {
  return (command ?? '').trim() ? null : '起動コマンド未設定'
}

/**
 * #73: 生成情報から「ComfyUI へ」で何ができるか。
 *
 * - `workflow`: UI 形式がある → workflows フォルダへ保存して `?workflow=` で開く
 * - `api`: UI 形式は無いが API 形式がある → クリップボードへコピー
 * - `none`: どちらも無い → ボタンを出さない
 */
export type ComfyAction = 'workflow' | 'api' | 'none'

export function comfyActionFor(meta: GenerationMeta | null | undefined): ComfyAction {
  if (!meta) return 'none'
  if (meta.workflow_json?.trim()) return 'workflow'
  if (meta.api_prompt?.trim()) return 'api'
  return 'none'
}

/** #73: 「この設定で再実行」（`POST /prompt`）ができるか。 */
export function canQueuePrompt(meta: GenerationMeta | null | undefined): boolean {
  return Boolean(meta?.api_prompt?.trim())
}

/**
 * #73: 設定画面で ComfyUI の 2 項目だけを保存するときの差分。
 *
 * Rust 側で URL の前後の空白・末尾 `/` を落とすので、ここでは trim だけする。
 */
export function comfySettingsPatch(url: string, workflowsDir: string) {
  return {
    comfy_url: url.trim(),
    comfy_workflows_dir: workflowsDir.trim(),
  }
}
