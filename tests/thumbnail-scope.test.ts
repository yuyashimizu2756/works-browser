/**
 * #41: サムネイル表示の階層スコープ（純粋ロジック）。
 *
 * - `works[workId] ?? roots[rootId] ?? global` の継承
 * - トグルは現在のスコープだけを変える
 * - 全体を ON にしても、明示的に OFF にした作品は OFF のまま
 */
import { describe, expect, it } from 'vitest'
import {
  INITIAL_THUMBNAIL_SCOPE,
  hasAnyVisibleThumbnail,
  resolveRootThumbnailVisible,
  resolveThumbnailVisible,
  thumbnailScopeInheritedFrom,
  toggleAllThumbnailScopes,
  toggleThumbnailScope,
} from '../src/lib/thumbnailScope'

describe('#41 サムネイル表示の階層スコープ', () => {
  it('起動時は全体 false。ルート・作品は全体を継承する', () => {
    const state = INITIAL_THUMBNAIL_SCOPE
    expect(state.global).toBe(false)
    expect(resolveRootThumbnailVisible(state, 1)).toBe(false)
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(false)
    expect(thumbnailScopeInheritedFrom(state, { kind: 'root', rootId: 1 })).toBe('global')
    expect(
      thumbnailScopeInheritedFrom(state, { kind: 'work', workId: 10, rootId: 1 }),
    ).toBe('global')
  })

  it('ルート設定は配下の作品へ継承され、作品設定が最優先', () => {
    let state = toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, { kind: 'root', rootId: 1 })
    expect(resolveRootThumbnailVisible(state, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 11, 1)).toBe(true)
    // 別ルートは全体（false）のまま
    expect(resolveThumbnailVisible(state, 20, 2)).toBe(false)

    state = toggleThumbnailScope(state, { kind: 'work', workId: 10, rootId: 1 })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(false)
    expect(resolveThumbnailVisible(state, 11, 1)).toBe(true)
    expect(thumbnailScopeInheritedFrom(state, { kind: 'work', workId: 10, rootId: 1 })).toBeNull()
    expect(thumbnailScopeInheritedFrom(state, { kind: 'work', workId: 11, rootId: 1 })).toBe('root')
  })

  it('作品のトグルはその作品だけを変え、他の作品は継承したまま', () => {
    const state = toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, {
      kind: 'work',
      workId: 10,
      rootId: 1,
    })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 11, 1)).toBe(false)
    expect(state.global).toBe(false)
    expect(state.roots).toEqual({})
  })

  it('ルートのトグルは全体を変えず、配下だけを変える', () => {
    const state = toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, { kind: 'root', rootId: 2 })
    expect(resolveRootThumbnailVisible(state, 2)).toBe(true)
    expect(resolveRootThumbnailVisible(state, 1)).toBe(false)
    expect(state.global).toBe(false)
    expect(state.works).toEqual({})
  })

  it('全体 ON は未設定のルート・作品を ON にし、個別 OFF は残す', () => {
    let state = toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, {
      kind: 'work',
      workId: 10,
      rootId: 1,
    })
    state = toggleThumbnailScope(state, { kind: 'global' })
    expect(state.global).toBe(true)
    // 作品 10 は明示的に ON にしたので ON のまま。明示 OFF の作品を作る
    state = toggleThumbnailScope(state, { kind: 'work', workId: 11, rootId: 1 })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 11, 1)).toBe(false)
    expect(resolveThumbnailVisible(state, 12, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 20, 2)).toBe(true)
  })

  it('全体 OFF に戻しても個別 ON は残る（下位が上位を上書き）', () => {
    let state = toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, {
      kind: 'work',
      workId: 10,
      rootId: 1,
    })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(true)
    state = toggleThumbnailScope(state, { kind: 'global' })
    state = toggleThumbnailScope(state, { kind: 'global' })
    expect(state.global).toBe(false)
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 11, 1)).toBe(false)
  })

  it('hasAnyVisibleThumbnail は 1 つでも表示中なら true', () => {
    expect(hasAnyVisibleThumbnail(INITIAL_THUMBNAIL_SCOPE)).toBe(false)
    expect(
      hasAnyVisibleThumbnail(
        toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, { kind: 'work', workId: 1 }),
      ),
    ).toBe(true)
    expect(
      hasAnyVisibleThumbnail(
        toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, { kind: 'root', rootId: 3 }),
      ),
    ).toBe(true)
  })
})

describe('#70 ヘッダーの一括トグル', () => {
  it('作品だけ表示中でも、押すと明示設定をクリアして全非表示になる', () => {
    let state = toggleThumbnailScope(INITIAL_THUMBNAIL_SCOPE, {
      kind: 'work',
      workId: 10,
      rootId: 1,
    })
    expect(hasAnyVisibleThumbnail(state)).toBe(true)

    state = toggleAllThumbnailScopes(state)
    expect(state).toEqual({ global: false, roots: {}, works: {} })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(false)
    expect(hasAnyVisibleThumbnail(state)).toBe(false)
  })

  it('全部非表示なら押すと全表示になる（反転の基準は hasAnyVisible）', () => {
    const state = toggleAllThumbnailScopes({
      global: false,
      roots: { 1: false },
      works: { 10: false },
    })
    expect(state).toEqual({ global: true, roots: {}, works: {} })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 20, 2)).toBe(true)
  })

  it('全体 ON でも個別 OFF が 1 つでもあれば「表示中」とみなして全非表示にする', () => {
    const state = toggleAllThumbnailScopes({
      global: true,
      roots: {},
      works: { 10: false },
    })
    expect(state).toEqual({ global: false, roots: {}, works: {} })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(false)
    expect(resolveThumbnailVisible(state, 11, 1)).toBe(false)
  })

  it('もう一度押すと全表示になり、クリアした明示設定は戻らない', () => {
    let state = toggleAllThumbnailScopes({
      global: false,
      roots: { 1: true },
      works: { 10: true, 11: false },
    })
    expect(state.global).toBe(false)

    state = toggleAllThumbnailScopes(state)
    expect(state).toEqual({ global: true, roots: {}, works: {} })
    expect(resolveThumbnailVisible(state, 10, 1)).toBe(true)
    expect(resolveThumbnailVisible(state, 11, 1)).toBe(true)
  })
})
