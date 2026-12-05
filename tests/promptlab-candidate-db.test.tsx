/**
 * #195: 候補ペインの DB 接続。
 *
 * Tauri は呼ばず、`CandidateStore` のメモリ実装をフックへ渡して、
 * 読み込み・楽観更新・ロールバック・検索・移行・インポート後の再読み込みを
 * 固定する。1,000 件の描画は実際の CandidatePane で確かめる。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import {
  createCandidate,
  type PromptCandidate,
} from '../src/promptlab/candidateModel'
import { CandidatePane } from '../src/promptlab/CandidatePane'
import { PROMPT_UNITS_IMPORTED_EVENT } from '../src/promptlab/candidateEvents'
import {
  CANDIDATE_STORAGE_KEY,
  candidateMigrationKey,
} from '../src/promptlab/candidateMigration'
import type {
  CandidateCollection,
  CandidatePatch,
  CandidateQuery,
  CandidateStore,
  NewCandidateRecord,
} from '../src/promptlab/candidateStore'
import { useCandidateBoard } from '../src/promptlab/useCandidateBoard'

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return 640
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return 800
    },
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    },
  )
})

beforeEach(() => {
  window.localStorage.clear()
})

function candidate(id: number, overrides: Partial<PromptCandidate> = {}): PromptCandidate {
  return {
    id: String(id),
    text: `候補 ${id}`,
    role: 'style',
    kind: 'word',
    language: 'ja',
    favorite: false,
    usage: 0,
    createdAt: id,
    updatedAt: id,
    deletedAt: null,
    ...overrides,
  }
}

type Calls = {
  list: number
  search: string[]
  create: NewCandidateRecord[]
  update: { id: number; patch: CandidatePatch }[]
  softDelete: number[]
  restore: number[]
  recordUse: number[]
}

function memoryStore(initial: PromptCandidate[] = []) {
  let rows = [...initial]
  let nextId = rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1
  let nextCollectionId = 1
  let collections: CandidateCollection[] = []
  const calls: Calls = {
    list: 0,
    search: [],
    create: [],
    update: [],
    softDelete: [],
    restore: [],
    recordUse: [],
  }

  const find = (id: number) => {
    const index = rows.findIndex((row) => Number(row.id) === id)
    if (index < 0) throw new Error(`missing candidate: ${id}`)
    return index
  }

  const store: CandidateStore = {
    async list(query: CandidateQuery = {}) {
      calls.list += 1
      const filtered = query.includeDeleted
        ? rows
        : rows.filter((row) => row.deletedAt === null)
      return {
        candidates: filtered.slice(query.offset ?? 0, (query.offset ?? 0) + (query.limit ?? 1000)),
        total: filtered.length,
      }
    },
    async search(query: string) {
      calls.search.push(query)
      const needle = query.toLowerCase()
      return {
        candidates: rows.filter(
          (row) => row.deletedAt === null && row.text.toLowerCase().includes(needle),
        ),
        total: 0,
      }
    },
    async create(input) {
      calls.create.push(input)
      const created: PromptCandidate = {
        id: String(nextId),
        text: input.text,
        role: input.role,
        kind: input.kind,
        language: input.language,
        favorite: input.favorite ?? false,
        usage: 0,
        createdAt: nextId,
        updatedAt: nextId,
        deletedAt: null,
      }
      nextId += 1
      rows = [created, ...rows]
      return created
    },
    async update(id, patch) {
      calls.update.push({ id, patch })
      const index = find(id)
      const next: PromptCandidate = {
        ...rows[index],
        ...(patch.text !== undefined ? { text: patch.text } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
        ...(patch.language !== undefined ? { language: patch.language } : {}),
        ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
      }
      rows = rows.map((row, rowIndex) => (rowIndex === index ? next : row))
      return next
    },
    async softDelete(id) {
      calls.softDelete.push(id)
      const index = find(id)
      const next = { ...rows[index], deletedAt: Date.now() }
      rows = rows.map((row, rowIndex) => (rowIndex === index ? next : row))
      return next
    },
    async restore(id) {
      calls.restore.push(id)
      const index = find(id)
      const next = { ...rows[index], deletedAt: null }
      rows = rows.map((row, rowIndex) => (rowIndex === index ? next : row))
      return next
    },
    async recordUse(id) {
      calls.recordUse.push(id)
      const index = find(id)
      const next = { ...rows[index], usage: rows[index].usage + 1 }
      rows = rows.map((row, rowIndex) => (rowIndex === index ? next : row))
      return next
    },
    async versions() {
      return []
    },
    async listCollections() {
      return collections
    },
    async createCollection(name) {
      const created: CandidateCollection = {
        id: nextCollectionId,
        name,
        createdAt: nextCollectionId,
        deletedAt: null,
        itemCount: 0,
      }
      nextCollectionId += 1
      collections = [created, ...collections]
      return created
    },
    async renameCollection(id, name) {
      collections = collections.map((collection) =>
        collection.id === id ? { ...collection, name } : collection,
      )
      return collections.find((collection) => collection.id === id)!
    },
    async deleteCollection(id) {
      collections = collections.filter((collection) => collection.id !== id)
      return { id, name: '', createdAt: 0, deletedAt: Date.now(), itemCount: 0 }
    },
    async restoreCollection(id) {
      return { id, name: '', createdAt: 0, deletedAt: null, itemCount: 0 }
    },
    async listCollectionUnits() {
      return rows
    },
    async addCollectionItem() {},
    async removeCollectionItem() {},
    async reorderCollectionItems() {},
  }

  return {
    store,
    calls,
    rows: () => rows,
    insert(row: PromptCandidate) {
      rows = [row, ...rows]
    },
  }
}

describe('#195 DB から候補を読む', () => {
  it('起動時に DB の一覧を読み込む', async () => {
    const { store } = memoryStore([
      candidate(1, { text: 'cinematic lighting' }),
      candidate(2, { text: 'ネオンに滲む雨の路地' }),
    ])
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )

    await waitFor(() => expect(result.current.board.candidates).toHaveLength(2))
    expect(result.current.loading).toBe(false)
    expect(result.current.board.candidates.map((row) => row.text)).toEqual([
      'cinematic lighting',
      'ネオンに滲む雨の路地',
    ])
  })

  it('追加はすぐ一覧に出し、成功したら DB の id に置き換える', async () => {
    const { store, calls } = memoryStore()
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => {
      result.current.add({ text: 'neon light' })
    })

    // 楽観更新: 次の描画ではもう一覧に居る（id は仮）。
    expect(result.current.board.candidates).toHaveLength(1)
    expect(result.current.board.candidates[0].id.startsWith('cand-')).toBe(true)

    await waitFor(() => expect(result.current.board.candidates[0].id).toBe('1'))
    expect(calls.create[0]).toMatchObject({
      text: 'neon light',
      kind: 'phrase',
      role: 'lighting',
      language: 'en',
    })
  })

  it('まとめ追加（#121）も 1 件ずつ DB へ書く', async () => {
    const { store, calls } = memoryStore()
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => {
      result.current.addMany([
        { text: 'soft light', role: 'light' },
        { text: 'wide shot', role: 'camera' },
      ])
    })

    expect(result.current.board.candidates).toHaveLength(2)
    await waitFor(() => expect(calls.create).toHaveLength(2))
    expect(calls.create.map((row) => row.text).sort()).toEqual(['soft light', 'wide shot'])
  })

  it('削除済みと同じ本文を追加すると、新しい行を作らず復元する', async () => {
    const { store, calls, rows } = memoryStore([
      candidate(1, { text: 'neon light', deletedAt: 5 }),
    ])
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.board.candidates).toHaveLength(1))

    act(() => {
      result.current.add({ text: 'ＮＥＯＮ　ＬＩＧＨＴ' })
    })

    await waitFor(() => expect(calls.restore).toEqual([1]))
    expect(calls.create).toHaveLength(0)
    expect(rows()[0].deletedAt).toBeNull()
    expect(result.current.board.candidates[0].deletedAt).toBeNull()
    expect(calls.update[0]?.patch.role).toBeUndefined()
  })

  it('本文の更新は楽観反映し、DB の値で置き換える', async () => {
    const { store, calls } = memoryStore([candidate(1, { text: 'neon' })])
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.board.candidates).toHaveLength(1))

    act(() => result.current.update('1', { text: 'neon sign' }))

    expect(result.current.board.candidates[0].text).toBe('neon sign')
    await waitFor(() =>
      expect(calls.update).toEqual([{ id: 1, patch: { text: 'neon sign' } }]),
    )
  })

  it('論理削除と復元は DB に残る', async () => {
    const { store, rows } = memoryStore([candidate(1, { text: 'neon light' })])
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.board.candidates).toHaveLength(1))

    act(() => result.current.softDelete('1'))
    await waitFor(() => expect(rows()[0].deletedAt).not.toBeNull())
    expect(result.current.board.candidates[0].deletedAt).not.toBeNull()

    act(() => result.current.restore('1'))
    await waitFor(() => expect(rows()[0].deletedAt).toBeNull())
    expect(result.current.board.candidates[0].deletedAt).toBeNull()
  })

  it('DB が失敗したら楽観更新を戻す', async () => {
    const base = memoryStore([candidate(1, { text: 'neon light' })])
    const store: CandidateStore = {
      ...base.store,
      softDelete: vi.fn().mockRejectedValue(new Error('DB が応答しません')),
    }
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.board.candidates).toHaveLength(1))

    act(() => result.current.softDelete('1'))

    await waitFor(() => expect(result.current.error).toContain('DB が応答しません'))
    expect(result.current.board.candidates[0].deletedAt).toBeNull()
  })

  it('お気に入りの切り替えも失敗したら戻す', async () => {
    const base = memoryStore([candidate(1, { text: 'neon light', favorite: false })])
    const store: CandidateStore = {
      ...base.store,
      update: vi.fn().mockRejectedValue(new Error('書き込み失敗')),
    }
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.board.candidates).toHaveLength(1))

    act(() => result.current.toggleFavorite('1'))

    await waitFor(() => expect(result.current.error).toContain('書き込み失敗'))
    expect(result.current.board.candidates[0].favorite).toBe(false)
  })
})

describe('#195 検索', () => {
  it('入力から 150ms 待ち、全角半角を正規化して DB へ渡す', async () => {
    const { store, calls } = memoryStore([
      candidate(1, { text: 'ネオンに滲む雨の路地' }),
      candidate(2, { text: 'cinematic lighting' }),
    ])
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => result.current.setSearchQuery('ﾈｵﾝ'))

    // すぐには引かない（デバウンス）。
    expect(calls.search).toHaveLength(0)
    await waitFor(() => expect(calls.search).toEqual(['ネオン']), { timeout: 1000 })
    await waitFor(() =>
      expect(result.current.board.candidates.map((row) => row.text)).toEqual([
        'ネオンに滲む雨の路地',
      ]),
    )
  })

  it('本文に無い日本語名（ロール）でも読み込み済みの一覧から引ける', async () => {
    const { store, calls } = memoryStore([
      candidate(1, { text: 'soft light', role: 'light' }),
      candidate(2, { text: '雨の路地', role: 'style' }),
    ])
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => result.current.setSearchQuery('照明'))

    await waitFor(() =>
      expect(result.current.board.candidates.map((row) => row.text)).toEqual(['soft light']),
    )
    expect(calls.search).toContain('照明')
  })
})

describe('#195 移行とインポート', () => {
  it('localStorage の旧データを初回だけ DB へ移す（サンプルは除く）', async () => {
    const legacy = {
      candidates: [
        createCandidate({ id: 'cand-user', text: 'ユーザーの候補', role: 'light', now: 2 }),
        createCandidate({ id: 'seed-1', text: '見本の候補', now: 1 }),
      ],
    }
    window.localStorage.setItem(CANDIDATE_STORAGE_KEY, JSON.stringify(legacy))

    const first = memoryStore()
    const view = renderHook(() => useCandidateBoard({ store: first.store }))
    await waitFor(() => expect(first.calls.create).toHaveLength(1))
    expect(first.calls.create[0].text).toBe('ユーザーの候補')
    expect(window.localStorage.getItem(candidateMigrationKey())).toBeTruthy()
    view.unmount()

    // 2 回目は印があるので、DB の一覧を読むだけ。
    const second = memoryStore(first.rows())
    const secondView = renderHook(() => useCandidateBoard({ store: second.store }))
    await waitFor(() => expect(second.calls.list).toBeGreaterThan(0))
    expect(second.calls.create).toHaveLength(0)
    secondView.unmount()
  })

  it('削除済みと使用回数も移行する', async () => {
    const board = {
      candidates: [
        {
          ...createCandidate({ id: 'cand-used', text: '使った候補', now: 2 }),
          usage: 3,
          deletedAt: 10,
        },
      ],
    }
    window.localStorage.setItem(CANDIDATE_STORAGE_KEY, JSON.stringify(board))
    const { store, calls, rows } = memoryStore()

    const view = renderHook(() => useCandidateBoard({ store }))

    await waitFor(() => expect(calls.create).toHaveLength(1))
    await waitFor(() => expect(calls.recordUse).toEqual([1, 1, 1]))
    await waitFor(() => expect(calls.softDelete).toEqual([1]))
    expect(rows()[0].usage).toBe(3)
    expect(rows()[0].deletedAt).not.toBeNull()
    view.unmount()
  })

  it('インポート完了イベントで一覧を読み直す', async () => {
    const { store, calls, insert } = memoryStore([candidate(1)])
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(calls.list).toBe(1))

    insert(candidate(2, { text: '取り込んだ候補' }))
    act(() => {
      window.dispatchEvent(
        new CustomEvent(PROMPT_UNITS_IMPORTED_EVENT, {
          detail: { added: 1, skipped: 0, failed: 0 },
        }),
      )
    })

    await waitFor(() => expect(calls.list).toBe(2))
    await waitFor(() =>
      expect(result.current.board.candidates.map((row) => row.text)).toContain(
        '取り込んだ候補',
      ),
    )
  })
})

describe('#195 コレクション', () => {
  it('作成したコレクションを一覧に反映する', async () => {
    const { store } = memoryStore()
    const { result } = renderHook(() =>
      useCandidateBoard({ store, migrateLegacy: false }),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))

    await act(async () => {
      await result.current.createCollection('髪型')
    })

    expect(result.current.collections.map((collection) => collection.name)).toEqual(['髪型'])
  })
})

function PaneHarness({ store }: { store: CandidateStore }) {
  const board = useCandidateBoard({ store, migrateLegacy: false })
  return (
    <CandidatePane
      board={board.board}
      adoptedTexts={new Set()}
      onAdd={board.add}
      onAdopt={() => {}}
      onDemote={() => {}}
      onDelete={board.softDelete}
      onRestore={board.restore}
      onToggleFavorite={board.toggleFavorite}
    />
  )
}

describe('#195 大量件数', () => {
  it('DB の 1,000 件を読み、描画する行は仮想化で絞る', async () => {
    const rows = Array.from({ length: 1000 }, (_, index) =>
      candidate(index + 1, { text: `候補 #${String(index + 1).padStart(4, '0')}` }),
    )
    const { store } = memoryStore(rows)

    render(<PaneHarness store={store} />)

    await waitFor(() =>
      expect(document.querySelectorAll('[data-candidate-row]').length).toBeGreaterThan(0),
    )
    expect(document.querySelectorAll('[data-candidate-row]').length).toBeLessThan(80)
  })
})
