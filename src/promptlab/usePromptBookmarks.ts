import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createPromptBookmark,
  deletePromptBookmark,
  findPromptBookmark,
  readPromptBookmarks,
  renamePromptBookmark,
  restorePromptBookmark,
  writePromptBookmarks,
  type PromptBookmark,
} from './bookmarks'
import type { PromptComposition } from './composition'

export type PromptBookmarksApi = {
  bookmarks: PromptBookmark[]
  /** 直近に復元・保存したブクマ。画面の強調表示にだけ使う。 */
  activeId: string | null
  /** 現在の構成を保存する。名前を省略すると `ブクマ N`。 */
  save: (composition: PromptComposition, name?: string) => PromptBookmark
  rename: (id: string, name: string) => void
  remove: (id: string) => void
  /** 復元用の複製を返す。見つからなければ null。 */
  restore: (id: string) => PromptComposition | null
  setActiveId: (id: string | null) => void
}

/**
 * ブクマの一覧と永続化（#122）。
 *
 * 保存は `localStorage`（`bookmarks.ts` のコメント参照）。操作のたびに
 * 書き直すので、再起動後も同じ一覧が戻る。
 */
export function usePromptBookmarks(): PromptBookmarksApi {
  const [bookmarks, setBookmarks] = useState<PromptBookmark[]>(() => readPromptBookmarks())
  const [activeId, setActiveId] = useState<string | null>(null)
  // 連続して保存したときも前の追加を落とさないよう、最新値を ref でも持つ。
  const bookmarksRef = useRef(bookmarks)

  useEffect(() => {
    writePromptBookmarks(bookmarks)
  }, [bookmarks])

  const save = useCallback((composition: PromptComposition, name?: string) => {
    const result = createPromptBookmark(bookmarksRef.current, { name, composition })
    bookmarksRef.current = result.bookmarks
    setBookmarks(result.bookmarks)
    setActiveId(result.bookmark.id)
    return result.bookmark
  }, [])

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
