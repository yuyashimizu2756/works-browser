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
  migratePromptBookmarks,
  nextPromptBookmarkName,
  normalizePromptBookmarks,
  normalizePromptSourcePath,
  promptSourcePathKey,
  readPromptBookmarks,
  renamePromptBookmark,
  resolvePromptBookmarkTarget,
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
    expect(read[0].sourcePath).toBeNull()
    expect(read[1].composition).toEqual({
      adopted: [],
      negative: [],
      manual: false,
      raw: '',
    })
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

describe('#147 パス基準の参照', () => {
  const CLIP_PATH = 'C:/dummy/promptlab/clip-01.mp4'

  function makeBookmark(sourceItemId: number | null, sourcePath: string | null) {
    return createPromptBookmark([], {
      name: 'path',
      composition: COMPOSITION,
      sourceItemId,
      sourcePath,
    }).bookmark
  }

  it('保存時に区切りをそろえた絶対パスを必ず持ち、相対パスは捨てる', () => {
    const { bookmark } = createPromptBookmark([], {
      name: 'path',
      composition: COMPOSITION,
      sourceItemId: 12,
      sourcePath: '  C:\\dummy\\promptlab\\clip-01.mp4  ',
    })

    expect(bookmark.sourceItemId).toBe(12)
    expect(bookmark.sourcePath).toBe(CLIP_PATH)
    expect(normalizePromptSourcePath('C:/dummy//promptlab/')).toBe('C:/dummy/promptlab')
    expect(promptSourcePathKey('c:\\DUMMY\\promptlab\\clip-01.mp4')).toBe(CLIP_PATH.toLowerCase())

    const relative = makeBookmark(3, 'clips/clip-01.mp4')
    expect(relative.sourcePath).toBeNull()
    expect(normalizePromptSourcePath(42)).toBeNull()
  })

  it('移動で ID が振り直されても、パスが一致する項目へ解決する', () => {
    const bookmark = makeBookmark(1, CLIP_PATH)
    const targets = [
      { id: 1, path: 'C:/dummy/promptlab/other.mp4' },
      { id: 99, path: 'C:\\dummy\\promptlab\\clip-01.mp4' },
    ]

    expect(resolvePromptBookmarkTarget(bookmark, targets)?.id).toBe(99)
  })

  it('パスが見つからないときだけ ID にフォールバックする', () => {
    const bookmark = makeBookmark(1, CLIP_PATH)
    const byId = [{ id: 1, path: 'C:/dummy/after-move/clip-01.mp4' }]
    expect(resolvePromptBookmarkTarget(bookmark, byId)?.id).toBe(1)

    const none = [{ id: 2, path: 'C:/dummy/promptlab/other.mp4' }]
    expect(resolvePromptBookmarkTarget(bookmark, none)).toBeNull()
    expect(resolvePromptBookmarkTarget(makeBookmark(null, CLIP_PATH), none)).toBeNull()
  })

  it('旧ブクマは ID からパスを補完し、失敗しても消さずに残す', () => {
    const legacy = makeBookmark(7, null)

    const migrated = migratePromptBookmarks([legacy], (id) =>
      id === 7 ? 'C:\\dummy\\promptlab\\legacy.mp4' : null,
    )
    expect(migrated.migrated).toBe(1)
    expect(migrated.bookmarks[0].sourcePath).toBe('C:/dummy/promptlab/legacy.mp4')
    expect(migrated.bookmarks[0].id).toBe(legacy.id)
    expect(migrated.bookmarks[0].composition).toEqual(legacy.composition)

    const failed = migratePromptBookmarks([legacy], () => {
      throw new Error('db unavailable')
    })
    expect(failed.migrated).toBe(0)
    expect(failed.bookmarks).toEqual([legacy])

    // 既にパスがある行は上書きしない
    const kept = makeBookmark(7, CLIP_PATH)
    expect(migratePromptBookmarks([kept], () => 'C:/dummy/other.mp4').bookmarks[0].sourcePath).toBe(
      CLIP_PATH,
    )
    // ID の無いブクマは対象外
    expect(migratePromptBookmarks([makeBookmark(null, null)], () => CLIP_PATH).migrated).toBe(0)
  })

  it('参照先が消えてもブクマ本体は残り、保存し直しても消えない', () => {
    const bookmark = makeBookmark(1, CLIP_PATH)
    expect(resolvePromptBookmarkTarget(bookmark, [])).toBeNull()
    writePromptBookmarks([bookmark])

    const read = readPromptBookmarks()
    expect(read).toHaveLength(1)
    expect(read[0].sourcePath).toBe(CLIP_PATH)
  })
})
