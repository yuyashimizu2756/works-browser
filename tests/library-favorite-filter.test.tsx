/**
 * #51 / #59: お気に入りの入口。
 *
 * #59 でツールバーの★と `Shift+F` は「ファイルモード＋絞り込み」ではなく、
 * お気に入りの管理画面（`favorites`）を開くようになった。
 * 作品カードには押せない「★ N」バッジだけが出る（#51 のまま）。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { LibraryView } from '../src/library/LibraryView'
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
  vi.restoreAllMocks()
})

function setup() {
  const onViewModeChange = vi.fn()
  const view = render(
    <LibraryView
      roots={[]}
      rootAccents={new Map()}
      onOpenWork={vi.fn()}
      onOpenFile={vi.fn()}
      onOpenRoots={vi.fn()}
      refreshToken={0}
      source={async () => ({
        total: 1,
        works: [makeWork({ id: 1, title: '作品', favorite_files: 1 })],
      })}
      bench={false}
      benchCount={0}
      viewMode="works"
      onViewModeChange={onViewModeChange}
      onToggleThumbnails={vi.fn()}
      thumbnailsVisible={false}
    />,
  )
  return { view, onViewModeChange }
}

describe('#59 お気に入りの入口', () => {
  it('ツールバーの★でお気に入りの管理画面を開く', async () => {
    const { onViewModeChange } = setup()
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))

    fireEvent.click(screen.getByRole('button', { name: 'お気に入りファイルの一覧を表示' }))

    expect(onViewModeChange).toHaveBeenCalledWith('favorites')
  })

  it('Shift+F でも同じ画面を開く', async () => {
    const { onViewModeChange } = setup()
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))

    fireEvent.keyDown(window, { key: 'F', code: 'KeyF', shiftKey: true })

    expect(onViewModeChange).toHaveBeenCalledWith('favorites')
  })

  it('作品カードには押せない「★ N」バッジだけが出る', async () => {
    setup()
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))
    expect(document.querySelector('[data-work-favorite-badge]')).toHaveTextContent('1')
    const card = document.querySelector('[data-work-id]') as HTMLElement
    expect(card.querySelector('[data-work-favorite]')).toBeNull()
    expect(card.querySelector('[data-work-favorite-wrapper]')).toBeNull()
  })
})
