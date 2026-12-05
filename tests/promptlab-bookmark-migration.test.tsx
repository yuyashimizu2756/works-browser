/**
 * #147: 旧ブクマ（sourcePath 無し）の移行。
 *
 * - 起動時に 1 回だけ、DB の現在の ID からパスを補完する
 * - 解決できた行は localStorage へ保存し直す
 * - 参照先が見つからない行は消さず、未補完のまま残す
 */
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: (...args: unknown[]) => invokeMock(...args),
}))

import {
  PROMPT_BOOKMARKS_STORAGE_KEY,
  createPromptBookmark,
} from '../src/promptlab/bookmarks'
import type { PromptComposition } from '../src/promptlab/composition'
import { usePromptBookmarks } from '../src/promptlab/usePromptBookmarks'

const COMPOSITION: PromptComposition = {
  adopted: [{ text: 'an adult woman with a bob', role: 'identity', weight: 1 }],
  negative: [],
}

function legacySum(overrides: Record<string, unknown> = {}) {
  const { bookmark } = createPromptBookmark([], {
    name: '旧ブクマ',
    composition: COMPOSITION,
    sourceItemId: 7,
    ...overrides,
  })
  // 旧形式: sourcePath フィールド自体が無い
  const { sourcePath: _sourcePath, ...legacy } = bookmark
  return legacy
}

beforeEach(() => {
  window.localStorage.clear()
  invokeMock.mockReset()
})

describe('#147 旧ブクマの移行', () => {
  it('起動時に ID からパスを補完して保存し直し、失敗した行は残す', async () => {
    const migrated = legacySum()
    const missing = { ...legacySum({ sourceItemId: 8 }), id: 'legacy-missing' }
    window.localStorage.setItem(
      PROMPT_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([migrated, missing]),
    )

    invokeMock.mockImplementation(async (command: string, args: { fileId?: number }) => {
      if (command === 'file_path' && args.fileId === 7) {
        return 'C:\\dummy\\promptlab\\legacy.mp4'
      }
      throw new Error('ファイルが見つかりません')
    })

    const { result } = renderHook(() => usePromptBookmarks())

    await waitFor(() => {
      expect(result.current.bookmarks[0].sourcePath).toBe(
        'C:/dummy/promptlab/legacy.mp4',
      )
    })

    expect(result.current.bookmarks).toHaveLength(2)
    expect(result.current.bookmarks[1].id).toBe('legacy-missing')
    expect(result.current.bookmarks[1].sourcePath).toBeNull()
    // 見つかった ID と見つからなかった ID を 1 回ずつ引く
    expect(invokeMock).toHaveBeenCalledTimes(2)

    await waitFor(() => {
      const raw = window.localStorage.getItem(PROMPT_BOOKMARKS_STORAGE_KEY)
      expect(raw).not.toBeNull()
      const stored = JSON.parse(raw!) as Array<{ sourcePath: string | null }>
      expect(stored[0].sourcePath).toBe('C:/dummy/promptlab/legacy.mp4')
      expect(stored[1].sourcePath).toBeNull()
    })
  })

  it('パスを解決できない環境でも落ちず、未補完のまま残す', async () => {
    window.localStorage.setItem(
      PROMPT_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([legacySum()]),
    )

    const { result } = renderHook(() => usePromptBookmarks())
    await waitFor(() => expect(result.current.bookmarks).toHaveLength(1))

    expect(result.current.bookmarks[0].sourcePath).toBeNull()
    expect(result.current.bookmarks[0].name).toBe('旧ブクマ')
  })
})
