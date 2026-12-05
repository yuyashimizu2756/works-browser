/**
 * #195: Tauri コマンドとの対応（引数名と行 → 画面の型）。
 *
 * IPC 自体はモックし、コマンド名・camelCase の引数・マッピングだけを固定する。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  isTauri: () => true,
}))

import {
  candidateFromUnit,
  candidateLanguageFromUnit,
  candidateRoleFromUnit,
  createCandidateStore,
  type PromptUnitRow,
} from '../src/promptlab/candidateStore'

beforeEach(() => {
  invoke.mockReset()
})

function row(overrides: Partial<PromptUnitRow> = {}): PromptUnitRow {
  return {
    id: 7,
    kind: 'phrase',
    text: 'long black hair',
    lang: 'en',
    role: 'hair',
    tags: [],
    favorite: true,
    usage_count: 3,
    created_at: 1000,
    deleted_at: null,
    ...overrides,
  }
}

describe('#195 DB 行のマッピング', () => {
  it('block は文として見せ、未知のロールは本文から推定する', () => {
    expect(candidateFromUnit(row({ kind: 'block' })).kind).toBe('sentence')
    expect(candidateFromUnit(row({ role: 'hair', text: '1girl, silver hair' })).role).toBe(
      'identity',
    )
    expect(candidateFromUnit(row({ role: 'light' })).role).toBe('light')
    expect(candidateRoleFromUnit('のど', '柔らかな光')).toBe('light')
    expect(candidateLanguageFromUnit('')).toBe('other')
    expect(candidateLanguageFromUnit('ja')).toBe('ja')
  })

  it('id は文字列、使用回数は usage へ写す', () => {
    const mapped = candidateFromUnit(row({ id: 42, usage_count: 5, deleted_at: 9 }))
    expect(mapped).toMatchObject({
      id: '42',
      usage: 5,
      favorite: true,
      deletedAt: 9,
      createdAt: 1000,
      updatedAt: 1000,
    })
  })
})

describe('#195 コマンドの引数', () => {
  it('一覧と検索は camelCase で渡す', async () => {
    invoke.mockResolvedValue({ units: [row()], total: 1 })
    const store = createCandidateStore()

    await store.list({ includeDeleted: true, favorite: true, limit: 20 })
    expect(invoke).toHaveBeenLastCalledWith('list_prompt_units', {
      kind: null,
      role: null,
      lang: null,
      favorite: true,
      unused: false,
      includeDeleted: true,
      limit: 20,
      offset: 0,
    })

    await store.search('ポニー', { includeDeleted: true })
    expect(invoke).toHaveBeenLastCalledWith('search_prompt_units', {
      query: 'ポニー',
      kind: null,
      role: null,
      lang: null,
      favorite: null,
      unused: false,
      includeDeleted: true,
      limit: 1000,
      offset: 0,
    })
  })

  it('作成・更新・削除・復元・使用回数のコマンド名', async () => {
    invoke.mockResolvedValue(row())
    const store = createCandidateStore()

    await store.create({
      kind: 'word',
      text: 'neon',
      language: 'en',
      role: 'light',
      favorite: true,
    })
    expect(invoke).toHaveBeenLastCalledWith('create_prompt_unit', {
      kind: 'word',
      text: 'neon',
      lang: 'en',
      role: 'light',
      tags: null,
      favorite: true,
    })

    await store.update(7, { text: 'updated', favorite: true })
    expect(invoke).toHaveBeenLastCalledWith('update_prompt_unit', {
      id: 7,
      kind: null,
      text: 'updated',
      lang: null,
      role: null,
      tags: null,
      favorite: true,
    })

    await store.softDelete(7)
    expect(invoke).toHaveBeenLastCalledWith('delete_prompt_unit', { id: 7 })
    await store.restore(7)
    expect(invoke).toHaveBeenLastCalledWith('restore_prompt_unit', { id: 7 })
    await store.recordUse(7)
    expect(invoke).toHaveBeenLastCalledWith('record_prompt_unit_use', { id: 7 })
  })

  it('コレクションも camelCase の ID で渡す', async () => {
    invoke.mockResolvedValue([])
    const store = createCandidateStore()

    await store.listCollections(true)
    expect(invoke).toHaveBeenLastCalledWith('list_collections', { includeDeleted: true })

    invoke.mockResolvedValue([])
    await store.listCollectionUnits(3, true)
    expect(invoke).toHaveBeenLastCalledWith('list_collection_units', {
      collectionId: 3,
      includeDeleted: true,
    })

    invoke.mockResolvedValue(undefined)
    await store.addCollectionItem(3, 7)
    expect(invoke).toHaveBeenLastCalledWith('add_collection_item', {
      collectionId: 3,
      unitId: 7,
    })

    await store.removeCollectionItem(3, 7)
    expect(invoke).toHaveBeenLastCalledWith('remove_collection_item', {
      collectionId: 3,
      unitId: 7,
    })

    await store.reorderCollectionItems(3, [7, 1])
    expect(invoke).toHaveBeenLastCalledWith('reorder_collection_items', {
      collectionId: 3,
      unitIds: [7, 1],
    })
  })
})
