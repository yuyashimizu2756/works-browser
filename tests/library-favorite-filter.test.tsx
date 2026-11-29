/**
 * #49: 一覧ツールバーの「お気に入り」フィルタと、絞り込み中の★解除。
 *
 * `LibraryView` に合成の作品ソースとメモリ上のマークを渡し、
 * - ツールバーのトグル / `Shift+F` で `favorite` フィルタが切り替わる
 * - 絞り込み中にカードの★を外すと、そのカードが一覧から消え件数も 0 になる
 * を確認する。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { WorkMark, WorkPage, WorkQuery } from '../src/api'
import { LibraryView } from '../src/library/LibraryView'
import type { TagData } from '../src/library/tagData'
import { setTagData } from '../src/library/tagData'
import type { WorkPageSource } from '../src/library/useWorkFeed'
import { makeWork } from './fixtures'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        start: index * 300,
      })),
    getTotalSize: () => options.count * 300,
    measure: () => {},
  }),
}))

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return 1040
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

afterEach(() => {
  setTagData(null)
})

function markFor(workId: number, favorites: ReadonlySet<number>): WorkMark {
  return {
    work_id: workId,
    favorite: favorites.has(workId),
    rating: null,
    note: null,
    last_opened_at: null,
    open_count: 0,
  }
}

function setup() {
  const favorites = new Set([1])
  const all = [
    makeWork({ id: 1, title: 'お気に入り作品', favorite: true }),
    makeWork({ id: 2, title: '通常の作品', favorite: false }),
  ]

  const source: WorkPageSource = async (query: WorkQuery): Promise<WorkPage> => {
    const rows = all.filter((work) => !query.favorite || favorites.has(work.id))
    return {
      total: rows.length,
      works: rows.map((work) => ({ ...work, favorite: favorites.has(work.id) })),
    }
  }

  const fake: TagData = {
    listTags: async () => [],
    createTag: async () => ({
      id: 1,
      name: 'tag',
      color: '#000000',
      created_at: 0,
      works: 0,
    }),
    deleteTag: async () => undefined,
    getWorkTags: async () => [],
    setWorkTags: async () => [],
    tagSuggestions: async () => [],
    getWorkMark: async (workId) => markFor(workId, favorites),
    setWorkMark: async (workId, mark) => {
      if (mark.favorite) favorites.add(workId)
      else favorites.delete(workId)
      return markFor(workId, favorites)
    },
    recordOpen: async (workId) => markFor(workId, favorites),
  }
  setTagData(fake)

  render(
    <LibraryView
      roots={[]}
      rootAccents={new Map()}
      onOpenWork={vi.fn()}
      onOpenFile={vi.fn()}
      onOpenRoots={vi.fn()}
      refreshToken={0}
      source={source}
      bench={false}
      benchCount={0}
      viewMode="works"
      onViewModeChange={vi.fn()}
      onToggleThumbnails={vi.fn()}
      thumbnailsVisible={false}
    />,
  )
}

function cardCount() {
  return document.querySelectorAll('[data-work-id]').length
}

describe('#49 お気に入りフィルタ', () => {
  it('ツールバーのトグルと Shift+F で切り替わり、絞り込み中に★を外すと消える', async () => {
    setup()

    await waitFor(() => expect(cardCount()).toBe(2), { timeout: 5000 })

    // トグルを押すとお気に入りだけになる（件数はボタン内に出る）
    fireEvent.click(screen.getByRole('button', { name: 'お気に入りのみ表示' }))
    await waitFor(() => expect(cardCount()).toBe(1), { timeout: 5000 })
    const onButton = screen.getByRole('button', { name: 'お気に入り絞り込みを解除' })
    expect(onButton).toHaveAttribute('aria-pressed', 'true')
    expect(onButton).toHaveTextContent('1')

    // 絞り込み中にカードの★を外すと、そのカードが一覧から消える
    const card = document.querySelector<HTMLElement>('[data-work-id="1"]')
    expect(card).not.toBeNull()
    fireEvent.click(within(card!).getByRole('button', { name: 'お気に入り作品 をお気に入りから外す' }))

    await waitFor(() => expect(cardCount()).toBe(0), { timeout: 5000 })
    expect(screen.getByRole('button', { name: 'お気に入り絞り込みを解除' })).toHaveTextContent('0')

    // Shift+F でフィルタを解除すると、外した作品も含めて戻る
    fireEvent.keyDown(window, { key: 'F', code: 'KeyF', shiftKey: true })
    await waitFor(() => expect(cardCount()).toBe(2), { timeout: 5000 })
    expect(screen.getByRole('button', { name: 'お気に入りのみ表示' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })
})
