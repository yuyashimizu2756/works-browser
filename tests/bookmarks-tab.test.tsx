/**
 * #62: ヘッダーの「ライブラリ / ブックマーク」タブ。
 *
 * - タブのクリックで切り替わる（選択中は `aria-current="page"`）
 * - `Alt+4` / ★ / `Shift+F` でブックマークタブを開く
 * - ブックマークの一覧からファイルを開くとライトボックスになり、`Esc` でタブへ戻る
 * - 戻る操作（`Alt+←`）でタブを跨げる。起動時はライブラリ
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/App'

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

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState({}, '', '/?bench=24&demo=1&thumbs=hidden')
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

function libraryTab() {
  return screen.getByRole('button', { name: 'ライブラリ' })
}

function bookmarksTab() {
  return screen.getByRole('button', { name: 'ブックマーク' })
}

async function openBookmarks() {
  fireEvent.click(bookmarksTab())
  await waitFor(() => expect(document.querySelector('[data-favorites-view]')).not.toBeNull(), {
    timeout: 5000,
  })
}

async function waitForFavoriteFiles() {
  await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBeGreaterThan(0), {
    timeout: 5000,
  })
}

describe('#62 ヘッダーのタブ', () => {
  it('起動時はライブラリで、クリックでブックマークと行き来できる', async () => {
    render(<App />)

    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())
    expect(libraryTab()).toHaveAttribute('aria-current', 'page')
    expect(bookmarksTab()).not.toHaveAttribute('aria-current')
    expect(document.querySelector('[data-favorites-view]')).toBeNull()

    await openBookmarks()
    expect(bookmarksTab()).toHaveAttribute('aria-current', 'page')
    expect(libraryTab()).not.toHaveAttribute('aria-current')
    expect(document.querySelectorAll('[data-work-id]').length).toBe(0)

    fireEvent.click(libraryTab())
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())
    expect(libraryTab()).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('[data-favorites-view]')).toBeNull()
  })

  it('Alt+4 でブックマークタブを開く', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())

    fireEvent.keyDown(window, { key: '4', code: 'Digit4', altKey: true })

    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).not.toBeNull())
    expect(bookmarksTab()).toHaveAttribute('aria-current', 'page')
  })

  it('ツールバーの★と Shift+F でもブックマークタブを開く', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: 'ブックマークタブを開く' }))
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).not.toBeNull())

    // ライブラリへ戻してから Shift+F
    fireEvent.click(libraryTab())
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull())
    fireEvent.keyDown(window, { key: 'F', code: 'KeyF', shiftKey: true })
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).not.toBeNull())
  })

  it('戻る操作（Alt+←）でタブを跨げる', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())

    await openBookmarks()
    fireEvent.click(libraryTab())
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())

    fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).not.toBeNull())

    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())
  })
})

describe('#62 ブックマークから開く', () => {
  it('一覧の項目をクリックするとライトボックスが開き、Esc でブックマークへ戻る', async () => {
    render(<App />)
    await openBookmarks()
    await waitForFavoriteFiles()

    const tile = document.querySelector<HTMLElement>('[data-file-id]')!
    fireEvent.click(tile)

    await waitFor(() => expect(document.querySelector('[data-lightbox]')).not.toBeNull(), {
      timeout: 5000,
    })

    fireEvent.keyDown(document, { key: 'Escape' })

    await waitFor(() => expect(document.querySelector('[data-lightbox]')).toBeNull(), {
      timeout: 5000,
    })
    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()
    expect(bookmarksTab()).toHaveAttribute('aria-current', 'page')
  })

  it('フォーカスした項目で Enter を押しても開く', async () => {
    render(<App />)
    await openBookmarks()
    await waitForFavoriteFiles()

    const tile = document.querySelector<HTMLElement>('[data-file-id]')!
    tile.focus()
    fireEvent.keyDown(tile, { key: 'Enter' })

    await waitFor(() => expect(document.querySelector('[data-lightbox]')).not.toBeNull(), {
      timeout: 5000,
    })
  })
})
