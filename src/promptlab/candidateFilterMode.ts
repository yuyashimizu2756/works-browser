/**
 * #207: 候補ペインのフィルタチップの選択モード。
 *
 * 既定は「単独」で、クリックすると同じ系列（ロール / 種類 / 言語 / 状態）の
 * ほかのチップを解除して 1 つだけ選ぶ。もう一度クリックすると解除する。
 * 「複数」に切り替えると従来どおり加算式（AND）になる。
 *
 * モードは localStorage に保存し、再起動後も同じ選び方から始められる。
 * チップの選択値そのもの（どのロールを選んだか）は保存しない
 * （一覧の条件はその場の操作で決め直せるようにする）。
 */

/** チップの選択モード。 */
export type CandidateFilterMode = 'single' | 'multi'

export const CANDIDATE_FILTER_MODES = ['single', 'multi'] as const

/** 保存キー。既存の `works-browser.promptlab-*` の作法に合わせる。 */
export const CANDIDATE_FILTER_MODE_STORAGE_KEY =
  'works-browser.promptlab-candidate-filter-mode.v1'

/** 既定は単独（#207）。 */
export const DEFAULT_CANDIDATE_FILTER_MODE: CandidateFilterMode = 'single'

export const CANDIDATE_FILTER_MODE_LABELS: Record<CandidateFilterMode, string> = {
  single: '単独',
  multi: '複数',
}

export function isCandidateFilterMode(value: unknown): value is CandidateFilterMode {
  return (
    typeof value === 'string' &&
    (CANDIDATE_FILTER_MODES as readonly string[]).includes(value)
  )
}

/** 保存値を読む。壊れた JSON・未知の値は既定（単独）に落とす。 */
export function parseCandidateFilterMode(
  raw: string | null | undefined,
): CandidateFilterMode {
  if (!raw) return DEFAULT_CANDIDATE_FILTER_MODE
  try {
    const parsed: unknown = JSON.parse(raw)
    // 文字列そのものと `{ mode }` の両方を受ける（将来の拡張用）。
    if (isCandidateFilterMode(parsed)) return parsed
    if (parsed && typeof parsed === 'object') {
      const mode = (parsed as Record<string, unknown>).mode
      if (isCandidateFilterMode(mode)) return mode
    }
  } catch {
    // 壊れた値は既定へ
  }
  return DEFAULT_CANDIDATE_FILTER_MODE
}

export function serializeCandidateFilterMode(mode: CandidateFilterMode): string {
  return JSON.stringify(mode)
}

/** localStorage から読む（プライベートモードなどで失敗しても既定値）。 */
export function readCandidateFilterMode(): CandidateFilterMode {
  if (typeof window === 'undefined') return DEFAULT_CANDIDATE_FILTER_MODE
  try {
    return parseCandidateFilterMode(
      window.localStorage.getItem(CANDIDATE_FILTER_MODE_STORAGE_KEY),
    )
  } catch {
    return DEFAULT_CANDIDATE_FILTER_MODE
  }
}

/** localStorage へ書く（失敗しても表示は続ける）。 */
export function saveCandidateFilterMode(mode: CandidateFilterMode): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      CANDIDATE_FILTER_MODE_STORAGE_KEY,
      serializeCandidateFilterMode(mode),
    )
  } catch {
    // 保存できなくても、その場の切り替えは効く。
  }
}

/**
 * チップをクリックしたときの次の選択値。
 *
 * - 単独: 同じ系列では 1 つだけ残す。選択中のものを再クリックすると解除。
 * - 複数: 従来どおり、選択していなければ足し、選択中なら外す。
 *
 * 系列が分かれているもの（ロールと種類など）は別々の配列で持つので、
 * ここでは同じ配列の中だけを見ればよい。
 */
export function toggleFilterChoice<T>(
  values: readonly T[],
  value: T,
  mode: CandidateFilterMode,
): T[] {
  if (mode === 'multi') {
    return values.includes(value)
      ? values.filter((current) => current !== value)
      : [...values, value]
  }
  // 単独モード。選択中なら解除、そうでなければそれだけにする。
  return values.includes(value) ? [] : [value]
}

/** 単独モードへ切り替えるとき、複数選ばれていた系列を先頭の 1 つに畳む。 */
export function normalizeForFilterMode<T>(
  values: readonly T[],
  mode: CandidateFilterMode,
): T[] {
  if (mode === 'multi' || values.length <= 1) return [...values]
  return [values[0]]
}
