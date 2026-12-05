/**
 * #223: 工房の左右サイドバー（クリップ / プレビュー）の折りたたみと初期比率。
 *
 * 保存値は「折りたたみ中かどうか」を左右別に持つ（`true` = 閉じている）。
 * 既定は両方開（`{ left: false, right: false }`）。比率の保存キーとは分け、
 * 折りたたみを開閉してもドラッグで決めた比率は変えない。
 */

export type PromptLabSidebars = {
  /** 左（クリップ一覧）を折りたたんでいる。 */
  left: boolean
  /** 右（プレビュー / 結果 / 履歴）を折りたたんでいる。 */
  right: boolean
}

export const SIDEBARS_STORAGE_KEY = 'works-browser.promptlab.sidebars.v1'

export const DEFAULT_PROMPT_LAB_SIDEBARS: PromptLabSidebars = {
  left: false,
  right: false,
}

/** これ未満のウィンドウ幅では左右を詰めた初期比率にする（px）。 */
export const RESPONSIVE_PANE_BREAKPOINT = 1200

/** 広いときの初期比率（左 % / 右ペインの開始位置 %）。 */
export const WIDE_LEFT_PANE_RATIO = 20
export const WIDE_RIGHT_PANE_RATIO = 70
/** 狭いときの初期比率（左 16% / 右 26%）。 */
export const NARROW_LEFT_PANE_RATIO = 16
export const NARROW_RIGHT_PANE_RATIO = 74

export type LabPaneDefaultRatios = {
  left: number
  right: number
}

function isCollapsed(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/** 保存値を読む。壊れた JSON・知らない値は既定（両方開）へ戻す。 */
export function parsePromptLabSidebars(
  raw: string | null | undefined,
): PromptLabSidebars {
  const fallback = { ...DEFAULT_PROMPT_LAB_SIDEBARS }
  if (!raw) return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return fallback
    const record = parsed as Record<string, unknown>
    return {
      left: isCollapsed(record.left) ?? fallback.left,
      right: isCollapsed(record.right) ?? fallback.right,
    }
  } catch {
    return fallback
  }
}

export function serializePromptLabSidebars(sidebars: PromptLabSidebars): string {
  return JSON.stringify({ left: sidebars.left, right: sidebars.right })
}

/** localStorage から読む（読めなければ両方開）。 */
export function readPromptLabSidebars(): PromptLabSidebars {
  if (typeof window === 'undefined') return { ...DEFAULT_PROMPT_LAB_SIDEBARS }
  try {
    return parsePromptLabSidebars(
      window.localStorage.getItem(SIDEBARS_STORAGE_KEY),
    )
  } catch {
    return { ...DEFAULT_PROMPT_LAB_SIDEBARS }
  }
}

/** localStorage へ書く（失敗してもその場の開閉は効く）。 */
export function savePromptLabSidebars(sidebars: PromptLabSidebars): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      SIDEBARS_STORAGE_KEY,
      serializePromptLabSidebars(sidebars),
    )
  } catch {
    // 保存できなくても表示は続ける。
  }
}

/**
 * 保存値が無いときの初期比率をウィンドウ幅で決める。
 * 狭いウィンドウでは左右を詰めて中央を広く取る。
 */
export function defaultLabPaneRatios(width: number): LabPaneDefaultRatios {
  const narrow = Number.isFinite(width) && width < RESPONSIVE_PANE_BREAKPOINT
  return narrow
    ? { left: NARROW_LEFT_PANE_RATIO, right: NARROW_RIGHT_PANE_RATIO }
    : { left: WIDE_LEFT_PANE_RATIO, right: WIDE_RIGHT_PANE_RATIO }
}
