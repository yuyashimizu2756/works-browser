import { useCallback, useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { api } from '../api'
import {
  createPromptBookmark,
  deletePromptBookmark,
  findPromptBookmark,
  migratePromptBookmarks,
  normalizePromptSourcePath,
  readPromptBookmarks,
  renamePromptBookmark,
  restorePromptBookmark,
  writePromptBookmarks,
  type NewPromptBookmark,
  type PromptBookmark,
} from './bookmarks'
import type { PromptComposition } from './composition'

export type PromptBookmarkSource = {
  sourceItemId?: number | null
  /** 参照元の絶対パス（#147）。クリップ / テイクの `path` をそのまま渡す。 */
  sourcePath?: string | null
}

export type PromptBookmarksApi = {
  bookmarks: PromptBookmark[]
  /** 直近に復元・保存したブクマ。画面の強調表示にだけ使う。 */
  activeId: string | null
  /** 現在の構成を保存する。名前を省略すると `ブクマ N`。 */
  save: (
    composition: PromptComposition,
    name?: string,
    source?: PromptBookmarkSource,
  ) => PromptBookmark
  rename: (id: string, name: string) => void
  remove: (id: string) => void
  /** 復元用の複製を返す。見つからなければ null。 */
  restore: (id: string) => PromptComposition | null
  setActiveId: (id: string | null) => void
}

export type UsePromptBookmarksOptions = {
  /**
   * 旧ブクマ（`sourcePath` 無し）の移行に使う ID → パス解決（#147）。
   * 既定は `file_path` コマンド。デスクトップ以外では何もしない。
   */
  resolveSourcePath?: (itemId: number) => Promise<string | null>
  /** 移行を走らせるか（既定 `true`）。 */
  migrate?: boolean
}

/** `file_path` からパスを引く。見つからない / Tauri 外では null（落とさない）。 */
async function resolveFilePath(itemId: number): Promise<string | null> {
  if (!isTauri()) return null
  try {
    return await api.filePath(itemId)
  } catch {
    return null
  }
}

/**
 * ブクマの一覧と永続化（#122 / #147）。
 *
 * 保存は `localStorage`（`bookmarks.ts` のコメント参照）。操作のたびに
 * 書き直すので、再起動後も同じ一覧が戻る。
 *
 * 起動時に 1 回だけ、`sourcePath` を持たない旧ブクマを現在の ID から補完する。
 * 失敗した行は消さず、未補完のまま残す（次回起動で再試行）。
 */
export function usePromptBookmarks(
  options: UsePromptBookmarksOptions = {},
): PromptBookmarksApi {
  const { resolveSourcePath = resolveFilePath, migrate = true } = options
  const [bookmarks, setBookmarks] = useState<PromptBookmark[]>(() => readPromptBookmarks())
  const [activeId, setActiveId] = useState<string | null>(null)
  // 連続して保存したときも前の追加を落とさないよう、最新値を ref でも持つ。
  const bookmarksRef = useRef(bookmarks)
  // 移行で引いたパス。同じ ID を保存時に使い回せるよう覚えておく。
  const sourcePathsRef = useRef(new Map<number, string>())
  const migrationStartedRef = useRef(false)

  useEffect(() => {
    writePromptBookmarks(bookmarks)
  }, [bookmarks])

  useEffect(() => {
    if (!migrate || migrationStartedRef.current) return
    migrationStartedRef.current = true

    const legacy = bookmarksRef.current.filter(
      (bookmark) => !bookmark.sourcePath && bookmark.sourceItemId !== null,
    )
    if (legacy.length === 0) return

    const ids = Array.from(
      new Set(legacy.map((bookmark) => bookmark.sourceItemId as number)),
    )

    // StrictMode の再実行でも 1 回だけ。画面が閉じても書き込みは害がない。
    void (async () => {
      const resolved = await Promise.all(
        ids.map(async (id) => {
          const path = await Promise.resolve()
            .then(() => resolveSourcePath(id))
            .catch(() => null)
          return [id, path] as const
        }),
      )
      for (const [id, path] of resolved) {
        if (path) sourcePathsRef.current.set(id, path)
      }

      const result = migratePromptBookmarks(bookmarksRef.current, (id) => {
        return sourcePathsRef.current.get(id) ?? null
      })
      if (result.migrated > 0) {
        bookmarksRef.current = result.bookmarks
        setBookmarks(result.bookmarks)
      }
    })()
  }, [migrate, resolveSourcePath])

  const save = useCallback(
    (composition: PromptComposition, name?: string, source?: PromptBookmarkSource) => {
      const sourceItemId = source?.sourceItemId ?? null
      const providedPath = normalizePromptSourcePath(source?.sourcePath)
      const input: NewPromptBookmark = {
        name,
        composition,
        sourceItemId,
        // 渡されたパスを優先し、無ければ移行で引いたパスを使う（#147）。
        sourcePath:
          providedPath ??
          (sourceItemId !== null ? sourcePathsRef.current.get(sourceItemId) ?? null : null),
      }
      const result = createPromptBookmark(bookmarksRef.current, input)
      bookmarksRef.current = result.bookmarks
      setBookmarks(result.bookmarks)
      setActiveId(result.bookmark.id)
      return result.bookmark
    },
    [],
  )

  const rename = useCallback((id: string, name: string) => {
    setBookmarks((current) => {
      const next = renamePromptBookmark(current, id, name)
      bookmarksRef.current = next
      return next
    })
  }, [])

  const remove = useCallback((id: string) => {
    setBookmarks((current) => {
      const next = deletePromptBookmark(current, id)
      bookmarksRef.current = next
      return next
    })
    setActiveId((current) => (current === id ? null : current))
  }, [])

  const restore = useCallback((id: string) => {
    const bookmark = findPromptBookmark(bookmarksRef.current, id)
    if (!bookmark) return null
    setActiveId(bookmark.id)
    return restorePromptBookmark(bookmark)
  }, [])

  return { bookmarks, activeId, save, rename, remove, restore, setActiveId }
}
