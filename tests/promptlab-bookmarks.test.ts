/**
 * #122: 工房のブクマの保存 / 復元 / 改名 / 削除。
 *
 * - 保存と復元で構成（並び・weight・ネガティブ）が一致する
 * - 復元は複製なので、画面側の編集でブクマが変わらない
 * - 壊れた localStorage でも一覧が空になるだけで落ちない
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  PROMPT_BOOKMARKS_STORAGE_KEY,
  createPromptBookmark,
  deletePromptBookmark,
  findPromptBookmark,
  nextPromptBookmarkName,
  normalizePromptBookmarks,
  readPromptBookmarks,
  renamePromptBookmark,
  restorePromptBookmark,
  writePromptBookmarks,
} from '../src/promptlab/bookmarks'
import {
  normalizePromptComposition,
  promptCompositionsEqual,
  type PromptComposition,
} from '../src/promptlab/composition'

const COMPOSITION: PromptComposition = {
  adopted: [
    { text: 'an adult woman with a bob', role: 'identity', weight: 1.25 },
    { text: 'camera slowly pans left', role: 'camera', weight: 1 },
  ],
  negative: [{ text: 'blurry, extra fingers', role: 'action', weight: 0.75 }],
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#122 工房のブクマ', () => {
  it('保存した構成をそのまま復元できる', () => {
    const { bookmarks, bookmark } = createPromptBookmark([], {
      name: '夜景',
      composition: COMPOSITION,
    })

    expect(bookmarks).toHaveLength(1)
    expect(bookmark.name).toBe('夜景')
    expect(restorePromptBookmark(bookmark)).toEqual(normalizePromptComposition(COMPOSITION))
    expect(
      promptCompositionsEqual(restorePromptBookmark(bookmark), normalizePromptComposition(COMPOSITION)),
    ).toBe(true)
  })

  it('復元は複製を返すので、画面側で上書きしてもブクマは変わらない', () => {
    const { bookmark } = createPromptBookmark([], { name: 'A', composition: COMPOSITION })

    const restored = restorePromptBookmark(bookmark)
    restored.adopted[0].weight = 0.5
    restored.adopted[0].text = 'changed on screen'
    restored.adopted.pop()
    restored.negative.push({ text: 'added on screen', role: 'action', weight: 1 })

    expect(bookmark.composition.adopted).toHaveLength(2)
    expect(bookmark.composition.adopted[0]).toEqual({
      text: 'an adult woman with a bob',
      role: 'identity',
      weight: 1.25,
    })
    expect(bookmark.composition.negative).toHaveLength(1)
    expect(
      promptCompositionsEqual(restorePromptBookmark(bookmark), normalizePromptComposition(COMPOSITION)),
    ).toBe(true)
  })

  it('改名・削除ができ、改名しても構成は変わらない', () => {
    const first = createPromptBookmark([], { name: 'A', composition: COMPOSITION }).bookmark
    const second = createPromptBookmark([first], {
      name: 'B',
      composition: { adopted: [], negative: [] },
    }).bookmark
    const list = [second, first]

    const renamed = renamePromptBookmark(list, first.id, '  夜景  ', 123)
    const target = findPromptBookmark(renamed, first.id)
    expect(target?.name).toBe('夜景')
    expect(target?.updatedAt).toBe(123)
    expect(target ? restorePromptBookmark(target) : null).toEqual(
      normalizePromptComposition(COMPOSITION),
    )

    const deleted = deletePromptBookmark(renamed, first.id)
    expect(findPromptBookmark(deleted, first.id)).toBeNull()
    expect(findPromptBookmark(deleted, second.id)?.name).toBe('B')
  })

  it('空の名前は既定名になり、次の番号は既存の最大 +1', () => {
    const first = createPromptBookmark([], { name: '  ', composition: COMPOSITION }).bookmark
    expect(first.name).toBe('ブクマ 1')

    const list = [first, createPromptBookmark([first], { composition: COMPOSITION }).bookmark]
    expect(nextPromptBookmarkName(list)).toBe('ブクマ 3')
    expect(createPromptBookmark(list, { composition: COMPOSITION }).bookmark.name).toBe('ブクマ 3')
  })

  it('localStorage に保存して読み直せる', () => {
    const { bookmarks } = createPromptBookmark([], { name: '保存', composition: COMPOSITION })
    writePromptBookmarks(bookmarks)

    const raw = window.localStorage.getItem(PROMPT_BOOKMARKS_STORAGE_KEY)
    expect(raw).not.toBeNull()
    expect(readPromptBookmarks()).toEqual(bookmarks)
  })

  it('壊れた保存値は捨て、読める行だけ残す', () => {
    window.localStorage.setItem(
      PROMPT_BOOKMARKS_STORAGE_KEY,
      JSON.stringify([
        { id: 'ok', name: 'ok', composition: COMPOSITION, createdAt: 1, updatedAt: 2 },
        { id: 'no-composition', name: 'x' },
        { name: 'no-id', composition: COMPOSITION },
        { id: 'dup', name: 'first', composition: { adopted: [], negative: [] } },
        { id: 'dup', name: 'second', composition: { adopted: [], negative: [] } },
        null,
      ]),
    )

    const read = readPromptBookmarks()
    expect(read.map((bookmark) => bookmark.id)).toEqual(['ok', 'no-composition', 'dup'])
    expect(read[0].sourceItemId).toBeNull()
    expect(read[1].composition).toEqual({ adopted: [], negative: [] })
  })

  it('壊れた JSON は空配列（画面を止めない）', () => {
    window.localStorage.setItem(PROMPT_BOOKMARKS_STORAGE_KEY, '{not json')
    expect(readPromptBookmarks()).toEqual([])
    expect(normalizePromptBookmarks('nope')).toEqual([])
  })

  it('weight は 0.5–1.5 に丸め、保存時に複製する', () => {
    const source: PromptComposition = {
      adopted: [
        { text: ' too heavy ', role: 'style', weight: 9 },
        { text: 'too light', role: 'camera', weight: 0 },
      ],
      negative: [],
    }
    const { bookmark } = createPromptBookmark([], { name: 'weight', composition: source })

    // 保存後に元の配列を書き換えても、ブクマは影響を受けない
    source.adopted[0].weight = 0.5
    source.adopted[0].text = 'changed'

    expect(bookmark.composition.adopted[0]).toEqual({
      text: 'too heavy',
      role: 'style',
      weight: 1.5,
    })
    expect(bookmark.composition.adopted[1].weight).toBe(0.5)
  })
})
