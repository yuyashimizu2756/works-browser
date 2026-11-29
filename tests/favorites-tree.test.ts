/**
 * #59: お気に入り管理画面の純粋ロジック。
 *
 * - ツリー構築（階層・折りたたみ）
 * - 件数（すべて / 未分類 / フォルダ / 削除時に未分類へ移る件数）
 * - ドラッグ&ドロップの移動先（親の変更・並び替え・循環の拒否）
 */
import { describe, expect, it } from 'vitest'
import type { FavoriteFolderNode } from '../src/lib/favorite'
import {
  favoriteFolderDrop,
  favoriteFolderNameError,
  favoriteFolderRemovedCount,
  favoriteFolderSubtreeIds,
  favoriteScopeKey,
  favoriteScopeQuery,
  favoriteTreeRows,
  nextFavoriteFolderName,
} from '../src/lib/favorites'

const folders: FavoriteFolderNode[] = [
  { id: 1, parent_id: null, name: '参考', sort_order: 0, count: 2 },
  { id: 2, parent_id: 1, name: '人物', sort_order: 0, count: 1 },
  { id: 3, parent_id: 1, name: '背景', sort_order: 1, count: 3 },
  { id: 4, parent_id: null, name: '動画', sort_order: 1, count: 0 },
]

describe('ツリー構築', () => {
  it('親 → 子の順に深さを付けて並べる', () => {
    expect(favoriteTreeRows(folders, new Set()).map((row) => [row.name, row.depth])).toEqual([
      ['参考', 0],
      ['人物', 1],
      ['背景', 1],
      ['動画', 0],
    ])
  })

  it('折りたたんだフォルダの子孫は出さない', () => {
    expect(
      favoriteTreeRows(folders, new Set([1])).map((row) => [row.name, row.depth]),
    ).toEqual([
      ['参考', 0],
      ['動画', 0],
    ])
    // 開閉できるか（子を持つか）は折りたたみ中でも分かる
    const collapsed = favoriteTreeRows(folders, new Set([1]))
    expect(collapsed[0].hasChildren).toBe(true)
    expect(collapsed[0].expanded).toBe(false)
  })

  it('壊れた親（孤児）も表示から漏らさない', () => {
    const rows = favoriteTreeRows(
      [...folders, { id: 9, parent_id: 99, name: '孤児', sort_order: 0, count: 0 }],
      new Set(),
    )
    expect(rows.map((row) => row.name)).toContain('孤児')
  })
})

describe('件数と削除時の移動', () => {
  it('子孫を含めた削除件数を数える', () => {
    expect(favoriteFolderSubtreeIds(folders, 1)).toEqual([1, 2, 3])
    expect(favoriteFolderRemovedCount(folders, 1)).toBe(6)
    expect(favoriteFolderRemovedCount(folders, 4)).toBe(0)
  })

  it('スコープを list_files の条件へ変換する', () => {
    expect(favoriteScopeQuery('all')).toEqual({
      favoriteFolderId: null,
      favoriteUncategorized: false,
    })
    expect(favoriteScopeQuery('uncategorized')).toEqual({
      favoriteFolderId: null,
      favoriteUncategorized: true,
    })
    expect(favoriteScopeQuery(3)).toEqual({
      favoriteFolderId: 3,
      favoriteUncategorized: false,
    })
    expect(favoriteScopeKey('uncategorized')).toBe('uncategorized')
    expect(favoriteScopeKey(3)).toBe('3')
  })

  it('同じ親の同名を避けて新しいフォルダ名を作る', () => {
    expect(nextFavoriteFolderName(folders, null)).toBe('新しいフォルダ')
    const withDefault: FavoriteFolderNode[] = [
      ...folders,
      { id: 10, parent_id: null, name: '新しいフォルダ', sort_order: 2, count: 0 },
    ]
    expect(nextFavoriteFolderName(withDefault, null)).toBe('新しいフォルダ 2')
  })

  it('空名・同じ階層の同名をエラーにする（大文字小文字は無視）', () => {
    const siblings = folders.filter((folder) => folder.parent_id === null)
    expect(favoriteFolderNameError('', siblings)).toBe('フォルダ名を入力してください')
    expect(favoriteFolderNameError('   ', siblings)).toBe('フォルダ名を入力してください')
    expect(favoriteFolderNameError('動画', siblings)).toBe('「動画」は同じ階層に既にあります')
    expect(favoriteFolderNameError('参考', [{ name: '参考' }])).toBe(
      '「参考」は同じ階層に既にあります',
    )
    expect(favoriteFolderNameError('新規', siblings)).toBeNull()
    // 名前変更では元の名前（自分自身）を重複扱いしない
    expect(favoriteFolderNameError('参考', siblings, '参考')).toBeNull()
    // 別の階層なら同名でよい
    expect(favoriteFolderNameError('動画', folders.filter((folder) => folder.parent_id === 1))).toBeNull()
  })
})

describe('ドラッグ&ドロップの移動先', () => {
  it('フォルダの上へ落とすと子の末尾へ移す', () => {
    expect(
      favoriteFolderDrop({ folders, draggedId: 4, targetId: 1, position: 'inside' }),
    ).toEqual({ parentId: 1, index: 2, valid: true, reason: null })
  })

  it('兄弟の前後へ落とすと並び順を変える', () => {
    expect(
      favoriteFolderDrop({ folders, draggedId: 4, targetId: 3, position: 'before' }),
    ).toEqual({ parentId: 1, index: 1, valid: true, reason: null })
    expect(
      favoriteFolderDrop({ folders, draggedId: 2, targetId: 4, position: 'after' }),
    ).toEqual({ parentId: null, index: 2, valid: true, reason: null })
  })

  it('「すべて」へ落とすと最上位の末尾へ移す', () => {
    const drop = favoriteFolderDrop({
      folders,
      draggedId: 3,
      targetId: null,
      position: 'inside',
    })
    expect(drop).toEqual({ parentId: null, index: 2, valid: true, reason: null })
  })

  it('自分自身・自分の子孫へは移動できない', () => {
    expect(
      favoriteFolderDrop({ folders, draggedId: 1, targetId: 1, position: 'inside' }).valid,
    ).toBe(false)
    const intoChild = favoriteFolderDrop({
      folders,
      draggedId: 1,
      targetId: 3,
      position: 'inside',
    })
    expect(intoChild.valid).toBe(false)
    expect(intoChild.reason).toContain('子フォルダ')
  })
})
