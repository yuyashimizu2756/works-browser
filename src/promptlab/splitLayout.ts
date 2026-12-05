/**
 * #199: プロンプトタブの 2 カラム（採用 / 候補）の比率。
 *
 * 既定は採用 55 : 候補 45。ドラッグで動かした比率は localStorage へ保存し、
 * 再起動後も同じ配分で開く。狭いウィンドウ（`SPLIT_MIN_WIDTH` 未満）では
 * 2 カラムをやめて上下に積む（比率はそのまま覚えておく）。
 */

/** 既定の採用側の幅（%）。 */
export const DEFAULT_ADOPT_RATIO = 55
/** ドラッグで動かせる採用側の下限（%）。 */
export const MIN_ADOPT_RATIO = 30
/** ドラッグで動かせる採用側の上限（%）。 */
export const MAX_ADOPT_RATIO = 70
/** これ未満のウィンドウ幅では上下に積む（px）。 */
export const SPLIT_MIN_WIDTH = 1100

export const PROMPT_SPLIT_STORAGE_KEY = 'works-browser.promptlab-split.v1'

/** 比率を保存できる範囲へ丸める。壊れた値は既定へ戻す。 */
export function clampAdoptRatio(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ADOPT_RATIO
  const clamped = Math.min(MAX_ADOPT_RATIO, Math.max(MIN_ADOPT_RATIO, value))
  return Math.round(clamped)
}

/** この幅で 2 カラムにするか（狭ければ上下）。 */
export function isSplitWidth(width: number): boolean {
  return width >= SPLIT_MIN_WIDTH
}

/**
 * 保存値を読む。オブジェクト（`{ adopt }`）と素の数値の両方を受け付け、
 * 壊れた JSON・範囲外の値は既定へ戻す。
 */
export function parseAdoptRatio(raw: string | null | undefined): number {
  if (!raw) return DEFAULT_ADOPT_RATIO
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'number') return clampAdoptRatio(parsed)
    if (parsed && typeof parsed === 'object') {
      const adopt = (parsed as Record<string, unknown>).adopt
      if (typeof adopt === 'number') return clampAdoptRatio(adopt)
    }
    return DEFAULT_ADOPT_RATIO
  } catch {
    return DEFAULT_ADOPT_RATIO
  }
}

export function serializeAdoptRatio(ratio: number): string {
  return JSON.stringify({ adopt: clampAdoptRatio(ratio) })
}

/** localStorage から読む（読めなければ既定）。 */
export function readAdoptRatio(): number {
  if (typeof window === 'undefined') return DEFAULT_ADOPT_RATIO
  try {
    return parseAdoptRatio(window.localStorage.getItem(PROMPT_SPLIT_STORAGE_KEY))
  } catch {
    return DEFAULT_ADOPT_RATIO
  }
}

/** localStorage へ書く（失敗してもその場の幅は効く）。 */
export function saveAdoptRatio(ratio: number): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(PROMPT_SPLIT_STORAGE_KEY, serializeAdoptRatio(ratio))
  } catch {
    // 保存できなくても表示は続ける。
  }
}
