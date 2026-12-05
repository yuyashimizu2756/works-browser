/**
 * #189: 工房のタブ状態（中央・右ペイン）。
 *
 * 中央は「プロンプト / 生成」、右は「プレビュー / 結果 / 履歴」。
 * 再起動後も同じタブで開けるよう、選んだタブだけを localStorage へ保存する。
 *
 * 既定は中央「プロンプト」、右「結果」。右の既定を結果にするのは、
 * 生成直後にテイク一覧を見たい場面が多いため（プレビューの表示 / 非表示は
 * #187 の目アイコンで別に持つ）。
 */

export const CENTER_TABS = ['prompt', 'gen'] as const
export type CenterTab = (typeof CENTER_TABS)[number]

/**
 * 右ペインの並び順（表示はこの順、既定は `results`）。
 *
 * #204: `both` は「同時表示」タブ。プレビューと結果を上下に並べ、境界を
 * ドラッグで調整できる。既存の 3 タブの挙動は変えず、4 つ目として追加する。
 */
export const RIGHT_TABS = ['preview', 'results', 'history', 'both'] as const
export type RightTab = (typeof RIGHT_TABS)[number]

export type PromptLabTabs = {
  center: CenterTab
  right: RightTab
}

export const PROMPT_TABS_STORAGE_KEY = 'works-browser.promptlab-tabs.v1'

export const DEFAULT_PROMPT_TABS: PromptLabTabs = {
  center: 'prompt',
  right: 'results',
}

function isCenterTab(value: unknown): value is CenterTab {
  return typeof value === 'string' && (CENTER_TABS as readonly string[]).includes(value)
}

function isRightTab(value: unknown): value is RightTab {
  return typeof value === 'string' && (RIGHT_TABS as readonly string[]).includes(value)
}

/**
 * 保存値を読む。壊れた JSON・知らない値は既定へ戻す
 * （片方だけ壊れていても、もう片方は残す）。
 */
export function parsePromptLabTabs(raw: string | null | undefined): PromptLabTabs {
  const fallback = { ...DEFAULT_PROMPT_TABS }
  if (!raw) return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return fallback
    const record = parsed as Record<string, unknown>
    return {
      center: isCenterTab(record.center) ? record.center : fallback.center,
      right: isRightTab(record.right) ? record.right : fallback.right,
    }
  } catch {
    return fallback
  }
}

export function serializePromptLabTabs(tabs: PromptLabTabs): string {
  return JSON.stringify({ center: tabs.center, right: tabs.right })
}

/** localStorage から読む（読めなければ既定）。 */
export function readPromptLabTabs(): PromptLabTabs {
  if (typeof window === 'undefined') return { ...DEFAULT_PROMPT_TABS }
  try {
    return parsePromptLabTabs(window.localStorage.getItem(PROMPT_TABS_STORAGE_KEY))
  } catch {
    return { ...DEFAULT_PROMPT_TABS }
  }
}

/** localStorage へ書く（失敗してもその場の切替は効く）。 */
export function savePromptLabTabs(tabs: PromptLabTabs): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(PROMPT_TABS_STORAGE_KEY, serializePromptLabTabs(tabs))
  } catch {
    // 保存できなくても表示は続ける。
  }
}
