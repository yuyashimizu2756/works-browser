/**
 * プロンプト工房のブクマ（#122 / #147）。
 *
 * 保存するのは「現在の構成」と、その元になった項目（`sourcePath`）。
 * 画面側で構成を上書きしても、ここに保存したブクマは変更しない。
 * 復元は必ず複製を返すので、復元後の編集がブクマへ波及しない。
 *
 * 参照元は**絶対パス優先**。`sourceItemId` は再スキャンや移動で振り直される
 * ため互換用に残し、パスが見つからないときだけフォールバックに使う。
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
  /**
   * どの項目から作ったか（旧形式の DB アイテム ID）。
   * 再スキャンやフォルダ移動で振り直されるため、参照は `sourcePath` を優先する。
   */
  sourceItemId: number | null
  /**
   * 参照元の正規化した絶対パス（#147）。
   *
   * 移動・再スキャンでもファイルそのものを指せるように、保存時に必ず入れる。
   * 旧データや、項目に紐づかない保存では `null`（移行は `migratePromptBookmarks`）。
   */
  sourcePath: string | null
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

/**
 * 参照元パスを保存・比較できる形にそろえる（#147）。
 *
 * - 前後の空白を落とし、区切りを `/` に統一する
 * - 連続する `/` を畳む（UNC の先頭 `//` は残す）
 * - ドライブ文字は大文字、末尾の `/` は落とす
 * - 絶対パスでなければ `null`（相対パスは保存しない）
 */
export function normalizePromptSourcePath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let path = value.trim().replace(/\\/g, '/')
  if (!path) return null

  const unc = path.startsWith('//')
  let body = unc ? path.slice(2) : path
  body = body.replace(/\/{2,}/g, '/')

  const isAbsolute = unc || body.startsWith('/') || /^[A-Za-z]:\//.test(body)
  if (!isAbsolute) return null

  if (/^[A-Za-z]:/.test(body)) body = body[0].toUpperCase() + body.slice(1)
  body = body.replace(/\/+$/, '')
  if (!body) return null
  // ドライブ直下（`C:`）はルートを表す `/` を残す。
  if (/^[A-Za-z]:$/.test(body)) body += '/'

  return unc ? `//${body}` : body
}

/**
 * パスの同一判定に使うキー。Windows の大文字小文字を無視するため小文字にする。
 * 保存値そのものは [`normalizePromptSourcePath`] の結果を残す（表示用）。
 */
export function promptSourcePathKey(value: unknown): string | null {
  const normalized = normalizePromptSourcePath(value)
  return normalized ? normalized.toLowerCase() : null
}

/** ブクマの参照元になりうる項目（クリップ / テイク）。 */
export type PromptBookmarkTarget = {
  id: number | string
  path?: string | null
}

/**
 * ブクマの参照先を項目一覧から探す（#147）。
 *
 * **パス優先**。移動・再スキャンで `id` が振り直されても、同じファイルなら
 * ここで見つかる。パスが無い / 一致しないときだけ `sourceItemId` で照合する。
 */
export function resolvePromptBookmarkTarget<T extends PromptBookmarkTarget>(
  bookmark: Pick<PromptBookmark, 'sourceItemId' | 'sourcePath'>,
  targets: readonly T[],
): T | null {
  const key = promptSourcePathKey(bookmark.sourcePath)
  if (key) {
    for (const target of targets) {
      if (promptSourcePathKey(target.path) === key) return target
    }
  }

  const itemId = bookmark.sourceItemId
  if (itemId !== null) {
    for (const target of targets) {
      if (typeof target.id === 'number' && target.id === itemId) return target
    }
  }

  return null
}

/** 旧ブクマの移行で使う ID → パス解決。見つからない / 失敗は `null`。 */
export type PromptSourcePathLookup = (itemId: number) => string | null | undefined

export type PromptBookmarkMigration = {
  bookmarks: PromptBookmark[]
  /** パスを補完できた件数。 */
  migrated: number
}

/**
 * `sourcePath` を持たない旧ブクマへ、現在の ID から引いたパスを補完する（#147）。
 *
 * 1 回だけ走らせる想定。解決に失敗しても例外を投げず、その行は未補完のまま残す
 * （次回起動で再試行できる）。既に `sourcePath` がある行には触らない。
 */
export function migratePromptBookmarks(
  bookmarks: readonly PromptBookmark[],
  pathForItemId: PromptSourcePathLookup,
): PromptBookmarkMigration {
  let migrated = 0
  const next = bookmarks.map((bookmark) => {
    if (bookmark.sourcePath || bookmark.sourceItemId === null) return bookmark

    let path: string | null = null
    try {
      path = normalizePromptSourcePath(pathForItemId(bookmark.sourceItemId))
    } catch {
      path = null
    }
    if (!path) return bookmark

    migrated += 1
    return { ...bookmark, sourcePath: path }
  })

  return { bookmarks: migrated > 0 ? next : bookmarks.slice(), migrated }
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
    sourcePath: normalizePromptSourcePath(raw.sourcePath),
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
  /** 参照元の絶対パス（#147）。保存時に渡す。 */
  sourcePath?: unknown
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
    sourcePath: normalizePromptSourcePath(input.sourcePath),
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
