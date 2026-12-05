/**
 * 設定画面（#8）の純粋なヘルパー。
 *
 * Rust 側の丸め（`config.rs` の `normalized`）と同じ規則を UI でも先に当てて、
 * 保存前のプレビューと保存後の値がずれないようにする。
 */

/** 除外パターンの既定値（Rust の `DEFAULT_EXCLUDE_PATTERNS` と対応）。 */
export const DEFAULT_EXCLUDE_PATTERNS = ['node_modules', '__pycache__', '.*']

/** キャッシュ上限の既定値（MB）。 */
export const DEFAULT_CACHE_LIMIT_MB = 512

/** 品質の範囲。 */
export const QUALITY_MIN = 1
export const QUALITY_MAX = 100

/** #116: プロンプトルートの最大件数（Rust の `MAX_PROMPT_ROOTS` と対応）。 */
export const MAX_PROMPT_ROOTS = 50

/** #116: プロンプトルートの表示用の整形（Rust の `normalize_prompt_root` と同じ）。 */
export function normalizePromptRoot(value: string): string {
  const trimmed = value.trim().replace(/^["']+|["']+$/g, '').trim()
  let result = trimmed
  while (result.length > 3 && /[\\/]$/.test(result)) {
    result = result.slice(0, -1)
  }
  return result
}

function promptRootKey(value: string): string {
  return value.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/**
 * #116: プロンプトルートを追加する。
 *
 * 空白・引用符・末尾の区切りを落とし、大文字小文字と区切り文字の違いを
 * 無視して重複を畳む。上限を超えた分は捨てる。
 */
export function mergePromptRoots(current: readonly string[], added: readonly string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const value of [...current, ...added]) {
    const normalized = normalizePromptRoot(value)
    if (!normalized) continue
    const key = promptRootKey(normalized)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
    if (result.length >= MAX_PROMPT_ROOTS) break
  }
  return result
}

/** #116: プロンプトルートを削除する（大文字小文字・区切り文字の違いは無視）。 */
export function removePromptRoot(current: readonly string[], path: string): string[] {
  const key = promptRootKey(normalizePromptRoot(path))
  return current.filter((value) => promptRootKey(normalizePromptRoot(value)) !== key)
}

/**
 * #146: バッチが 1 件も見つからなかったときのヒント。
 *
 * ルートが存在し、かつバッチ 0 件のときだけ文言を返す（それ以外は `null`）。
 * `batches` は 2 階層まで探すので「直下」ではなく「2 階層以内」と伝える。
 */
export function promptBatchHint(counts: { batches: number }): string | null {
  if (counts.batches > 0) return null
  return 'このフォルダから 2 階層以内に prompts/ か clips/ を持つバッチがありません。ai\\mio のような親フォルダを指定してください'
}

/**
 * テキストエリア（1 行 1 パターン）を配列にする。
 *
 * 空行と `#` 始まりのコメント行を落とし、大文字小文字を無視して重複を畳む。
 * `\` は `/` に寄せる（Rust 側と同じ）。
 */
export function parseExcludePatterns(text: string): string[] {
  const seen = new Set<string>()
  const patterns: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const normalized = trimmed.replace(/\\/g, '/')
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    patterns.push(normalized)
  }
  return patterns
}

/** 配列をテキストエリアの初期値にする（1 行 1 件）。 */
export function excludePatternsToText(patterns: string[]): string {
  return patterns.join('\n')
}

/** 品質を 1–100 の整数に丸める（NaN は既定値）。 */
export function normalizeQuality(value: number, fallback = 75): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(QUALITY_MAX, Math.max(QUALITY_MIN, Math.round(value)))
}

/** キャッシュ上限（MB）を 0–102400 の整数に丸める（0 = 無制限）。 */
export function normalizeCacheLimitMb(value: number, fallback = DEFAULT_CACHE_LIMIT_MB): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(102_400, Math.max(0, Math.round(value)))
}

/** 使用量と上限から「何 % 使っているか」を返す（上限 0 は 0%）。 */
export function cacheUsagePercent(bytes: number, limitBytes: number): number {
  if (limitBytes <= 0) return 0
  return Math.min(100, Math.round((bytes / limitBytes) * 100))
}

/**
 * 走査の再実行が必要な変更か（#8 の「即時反映 / 次回走査」の出し分け）。
 *
 * 除外パターンと深さは索引の作り直しが要る。品質はサムネイルの作り直し、
 * 表示・シールド・音量は即時。
 */
export function requiresRescan(next: {
  excludePatterns: string[]
  depthByRoot: Record<number, number>
}, previous: {
  excludePatterns: string[]
  depthByRoot: Record<number, number>
}): boolean {
  if (excludePatternsToText(next.excludePatterns) !== excludePatternsToText(previous.excludePatterns)) {
    return true
  }
  const ids = new Set([
    ...Object.keys(next.depthByRoot),
    ...Object.keys(previous.depthByRoot),
  ])
  for (const id of ids) {
    const key = Number(id)
    if (next.depthByRoot[key] !== previous.depthByRoot[key]) return true
  }
  return false
}

/** `?settings=1` で設定画面を開いた状態にする（headless 検証・ベンチ用）。 */
export function openSettingsFromUrl(search = window.location.search): boolean {
  try {
    const params = new URLSearchParams(search)
    const value = params.get('settings')
    return value === '1' || value === 'true' || value === 'open'
  } catch {
    return false
  }
}
