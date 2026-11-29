/**
 * #57: お気に入りフォルダの純粋ロジック。
 *
 * - ★の 1 クリック（未登録 → 最後のフォルダ / 登録済み → 解除）
 * - 削除済みの「最後のフォルダ」は未分類へ倒す
 * - ツリー順のフラット化・パス表示・トースト文言
 */
import { describe, expect, it } from 'vitest'
import {
  favoriteFolderName,
  favoriteFolderPath,
  favoriteToastMessage,
  flattenFavoriteFolders,
  normalizeLastFavoriteFolder,
  resolveFavoriteClick,
} from '../src/lib/favorite'

const folders = [
  { id: 1, parent_id: null, name: '参考', sort_order: 0, count: 2 },
  { id: 2, parent_id: 1, name: '人物', sort_order: 0, count: 1 },
  { id: 3, parent_id: null, name: '素材', sort_order: 1, count: 0 },
  { id: 4, parent_id: 1, name: '背景', sort_order: 1, count: 0 },
]

describe('resolveFavoriteClick', () => {
  it('未登録は最後に使ったフォルダへ入れる', () => {
    expect(resolveFavoriteClick({ favorite: false }, 2, folders)).toEqual({
      next: true,
      folderId: 2,
    })
  })

  it('最後のフォルダが無ければ未分類', () => {
    expect(resolveFavoriteClick({ favorite: false }, null, folders)).toEqual({
      next: true,
      folderId: null,
    })
  })

  it('削除済みのフォルダは未分類へ倒す', () => {
    expect(resolveFavoriteClick({ favorite: false }, 99, folders)).toEqual({
      next: true,
      folderId: null,
    })
  })

  it('登録済みは 1 クリックで解除する（フォルダは触らない）', () => {
    expect(resolveFavoriteClick({ favorite: true }, 2, folders)).toEqual({
      next: false,
      folderId: null,
    })
  })
})

describe('favoriteToastMessage', () => {
  it('未分類は明示する', () => {
    expect(favoriteToastMessage({ wasFavorite: false, next: true })).toBe(
      'お気に入りに追加しました（未分類）',
    )
  })

  it('フォルダ名を出す', () => {
    expect(
      favoriteToastMessage({ wasFavorite: false, next: true, folderName: '参考' }),
    ).toBe('お気に入りに追加しました（参考）')
  })

  it('移動と解除', () => {
    expect(
      favoriteToastMessage({ wasFavorite: true, next: true, folderName: '人物' }),
    ).toBe('お気に入りのフォルダを変更しました（人物）')
    expect(favoriteToastMessage({ wasFavorite: true, next: false })).toBe(
      'お気に入りから外しました',
    )
  })
})

describe('folders', () => {
  it('ツリー順に深さ付きで並べる（兄弟は並び順）', () => {
    expect(
      flattenFavoriteFolders([
        ...folders,
        { id: 5, parent_id: null, name: '先頭', sort_order: -1, count: 0 },
      ]).map((folder) => `${folder.depth}:${folder.name}`),
    ).toEqual(['0:先頭', '0:参考', '1:人物', '1:背景', '0:素材'])
  })

  it('親が消えた行も最後に拾う', () => {
    const orphan = { id: 9, parent_id: 404, name: '孤児', sort_order: 0, count: 0 }
    expect(flattenFavoriteFolders([orphan]).map((folder) => folder.name)).toEqual(['孤児'])
  })

  it('パスは祖先を含める', () => {
    expect(favoriteFolderPath(folders, 2)).toBe('参考 / 人物')
    expect(favoriteFolderPath(folders, 3)).toBe('素材')
    expect(favoriteFolderPath(folders, 99)).toBeNull()
    expect(favoriteFolderPath(folders, null)).toBeNull()
  })

  it('名前と最後のフォルダは実在するものだけ残す', () => {
    expect(favoriteFolderName(folders, 2)).toBe('人物')
    expect(favoriteFolderName(folders, null)).toBeNull()
    expect(normalizeLastFavoriteFolder(2, folders)).toBe(2)
    expect(normalizeLastFavoriteFolder(99, folders)).toBeNull()
    expect(normalizeLastFavoriteFolder(undefined, folders)).toBeNull()
  })
})
