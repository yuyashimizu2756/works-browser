/**
 * プロンプト工房のブクマ（#122）。
 *
 * 保存するのは「現在の構成」だけ（採用チップ・weight・ネガティブ）。
 * 画面側で構成を上書きしても、ここに保存したブクマは変更しない。
 * 復元は必ず複製を返すので、復元後の編集がブクマへ波及しない。
 *
 * #122 の時点では工房の DB コマンドがまだ無いため、既存の表示設定と同じく
 * `localStorage` を正にする（Tauri の WebView でも再起動後に残る）。
 * #118 の `pl_bookmarks` が使えるようになったら、このモジュールの
 * `read` / `write` だけを IPC に差し替えれば呼び出し側は変えずに済む。
 */
import {
  clonePromptComposition,
  normalizePromptComposition,
  type PromptComposition,
} from './composition'

export type PromptBookmark = {
  id: string
  name: string
  composition: PromptComposition
  /** どのクリップから作ったか。工房の一覧が無い間は null。 */
  sourceItemId: number | null
  createdAt: number
  updatedAt: number
}

export const PROMPT_BOOKMARKS_STORAGE_KEY = 'works-browser.promptlab-bookmarks'

export const MAX_PROMPT_BOOKMARK_NAME_LENGTH = 120

const FALLBACK_BOOKMARK_NAME = 'ブクマ'

/** 名前を 1 行に丸める。空なら既定名（連番を付けたいときは呼び出し側で決める）。 */
export function normalizePromptBookmarkName(
  value: unknown,
  fallback = FALLBACK_BOOKMARK_NAME,
): string {
  if (typeof value !== 'string') return fallback
  const name = value.replace(/\s+/g, ' ').trim().slice(0, MAX_PROMPT_BOOKMARK_NAME_LENGTH)
  return name || fallback
}

/** 次に保存するときの既定名。既存の `ブクマ N` と重ならない番号にする。 */
export function nextPromptBookmarkName(bookmarks: readonly PromptBookmark[]): string {
  let max = 0
  for (const bookmark of bookmarks) {
    const match = /^ブクマ (\d+)$/.exec(bookmark.name)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `ブクマ ${max + 1}`
}

function normalizeSourceItemId(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 保存値 1 件を検証する。壊れていれば `null`。 */
export function normalizePromptBookmark(value: unknown): PromptBookmark | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Record<keyof PromptBookmark, unknown>>
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null
  const createdAt = normalizeTimestamp(raw.createdAt, 0)
  return {
    id: raw.id.trim(),
    name: normalizePromptBookmarkName(raw.name),
    composition: normalizePromptComposition(raw.composition),
    sourceItemId: normalizeSourceItemId(raw.sourceItemId),
    createdAt,
    updatedAt: normalizeTimestamp(raw.updatedAt, createdAt),
  }
}

/** 保存値の配列を検証する。id の重複は先勝ちで捨てる。 */
export function normalizePromptBookmarks(value: unknown): PromptBookmark[] {
  if (!Array.isArray(value)) return []
  const out: PromptBookmark[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const bookmark = normalizePromptBookmark(item)
    if (!bookmark || seen.has(bookmark.id)) continue
    seen.add(bookmark.id)
    out.push(bookmark)
  }
  return out
}

function defaultStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** `localStorage` から読む。壊れた値は空配列（画面は止めない）。 */
export function readPromptBookmarks(storage: Storage | null = defaultStorage()): PromptBookmark[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(PROMPT_BOOKMARKS_STORAGE_KEY)
    if (!raw) return []
    return normalizePromptBookmarks(JSON.parse(raw))
  } catch {
    return []
  }
}

/** `localStorage` へ書く。容量不足などで失敗しても画面は止めない。 */
export function writePromptBookmarks(
  bookmarks: readonly PromptBookmark[],
  storage: Storage | null = defaultStorage(),
): void {
  if (!storage) return
  try {
    storage.setItem(PROMPT_BOOKMARKS_STORAGE_KEY, JSON.stringify(bookmarks))
  } catch {
    // 保存できない環境（プライベートモード等）では、その場の操作だけを許す
  }
}

function makeBookmarkId(now: number, bookmarks: readonly PromptBookmark[]): string {
  const existing = new Set(bookmarks.map((bookmark) => bookmark.id))
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${now.toString(36)}-${Math.random().toString(36).slice(2)}`
  const base = `plb-${random}`
  if (!existing.has(base)) return base
  let suffix = 2
  while (existing.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

export type NewPromptBookmark = {
  name?: unknown
  composition: PromptComposition
  sourceItemId?: number | null
}

export type CreatePromptBookmarkOptions = {
  now?: number
  id?: string
}

/**
 * ブクマを 1 件追加する。新しいものが先頭。
 *
 * `name` が空なら `ブクマ N` を自動で付ける（後から改名できる）。
 * 構成は保存時に複製・正規化するので、呼び出し側がその後で編集しても
 * 保存済みのブクマは変わらない。
 */
export function createPromptBookmark(
  bookmarks: readonly PromptBookmark[],
  input: NewPromptBookmark,
  options: CreatePromptBookmarkOptions = {},
): { bookmarks: PromptBookmark[]; bookmark: PromptBookmark } {
  const now = options.now ?? Date.now()
  const bookmark: PromptBookmark = {
    id:
      options.id && !bookmarks.some((existing) => existing.id === options.id)
        ? options.id
        : makeBookmarkId(now, bookmarks),
    name: normalizePromptBookmarkName(input.name, nextPromptBookmarkName(bookmarks)),
    composition: clonePromptComposition(normalizePromptComposition(input.composition)),
    sourceItemId: normalizeSourceItemId(input.sourceItemId),
    createdAt: now,
    updatedAt: now,
  }
  return { bookmarks: [bookmark, ...bookmarks], bookmark }
}

/** 改名する。空名は受け付けず、元の一覧をそのまま返す。 */
export function renamePromptBookmark(
  bookmarks: readonly PromptBookmark[],
  id: string,
  name: unknown,
  now = Date.now(),
): PromptBookmark[] {
  const normalized = normalizePromptBookmarkName(name, '')
  if (!normalized) return bookmarks.slice()
  let changed = false
  const next = bookmarks.map((bookmark) => {
    if (bookmark.id !== id) return bookmark
    changed = true
    return { ...bookmark, name: normalized, updatedAt: now }
  })
  return changed ? next : bookmarks.slice()
}

/** 削除する。存在しない id なら元の一覧のコピー。 */
export function deletePromptBookmark(
  bookmarks: readonly PromptBookmark[],
  id: string,
): PromptBookmark[] {
  return bookmarks.filter((bookmark) => bookmark.id !== id)
}

export function findPromptBookmark(
  bookmarks: readonly PromptBookmark[],
  id: string | null | undefined,
): PromptBookmark | null {
  if (!id) return null
  return bookmarks.find((bookmark) => bookmark.id === id) ?? null
}

/**
 * 復元用の構成。**必ず複製**を返す。
 * 画面側が weight や並びを変えても、ブクマ本体は変わらない。
 */
export function restorePromptBookmark(bookmark: PromptBookmark): PromptComposition {
  return clonePromptComposition(normalizePromptComposition(bookmark.composition))
}
