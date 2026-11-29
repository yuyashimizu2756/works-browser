/**
 * #73: 一覧（ブックマーク / ファイル一覧）のライトボックスは「戻る」で閉じる。
 *
 * - 戻るの優先順位は ①ダイアログ ②一覧のライトボックス ③履歴を 1 つ戻る
 * - ブックマークで開いて戻るとタブはブックマークのまま、もう一度でライブラリ
 * - ファイル一覧（ライブラリ）でも同じ
 * - `Esc` は従来どおりライトボックスだけを閉じ、履歴は動かさない
 * - 一覧のライトボックスが開いている間、進むは何もしない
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

function useViewport(width: number, height: number) {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return width
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return height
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
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState({}, '', '/?bench=24&demo=1&thumbs=hidden')
  useViewport(1040, 800)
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

async function waitForFileTiles() {
  await waitFor(
    () => expect(document.querySelectorAll('[data-file-id]').length).toBeGreaterThan(0),
    { timeout: 5000 },
  )
}

async function openFirstFileLightbox() {
  await waitForFileTiles()
  fireEvent.click(document.querySelector<HTMLElement>('[data-file-id]')!)
  await waitFor(() => expect(document.querySelector('[data-lightbox]')).not.toBeNull(), {
    timeout: 5000,
  })
}

/** マウスのサイドボタン（戻る）と同じ経路。 */
function pressBackButton() {
  fireEvent.mouseDown(window, { button: 3 })
}

/** `Alt+←`。 */
function pressAltLeft() {
  fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
}

/** `Alt+→`。 */
function pressAltRight() {
  fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
}

async function waitForLightboxClosed() {
  await waitFor(() => expect(document.querySelector('[data-lightbox]')).toBeNull(), {
    timeout: 5000,
  })
}

/** ライトボックス上部バーの表示中ファイル名。 */
function lightboxFileName(): string | null {
  const topbar = document.querySelector<HTMLElement>('[data-lightbox-topbar]')
  const name = topbar?.querySelector<HTMLElement>('span.truncate')
  return name?.textContent?.trim() ?? null
}

describe('#73 ブックマークのライトボックスと戻る', () => {
  it('戻るとライトボックスだけを閉じ、もう一度でライブラリへ戻る', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())
    await openBookmarks()
    await openFirstFileLightbox()

    pressAltLeft()
    await waitForLightboxClosed()
    // ブックマークタブのまま（ライブラリへ飛ばない）
    expect(bookmarksTab()).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()

    // 二度目は履歴どおりライブラリへ
    pressAltLeft()
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull(), {
      timeout: 5000,
    })
    expect(libraryTab()).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('[data-favorites-view]')).toBeNull()
  })

  it('マウスのサイドボタン（戻る）でもライトボックスだけを閉じる', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())
    await openBookmarks()
    await openFirstFileLightbox()

    pressBackButton()
    await waitForLightboxClosed()
    expect(bookmarksTab()).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()
  })
})

describe('#73 ファイル一覧のライトボックスと戻る', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/?bench=24&demo=1&thumbs=hidden&mode=files')
  })

  it('戻るとライトボックスだけを閉じ、ライブラリのファイル一覧に残る', async () => {
    render(<App />)
    await openFirstFileLightbox()
    expect(libraryTab()).toHaveAttribute('aria-current', 'page')

    pressAltLeft()
    await waitForLightboxClosed()
    await waitForFileTiles()
    // タブも表示モードも変わらない（作品グリッドではなくファイル一覧のまま）
    expect(libraryTab()).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('[data-favorites-view]')).toBeNull()
    expect(document.querySelector('[data-file-id]')).not.toBeNull()
  })

  it('開いている間の「進む」は何もしない', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('[data-file-id]')).not.toBeNull())

    // ブックマークへ進んでから戻り、進む履歴を作る
    await openBookmarks()
    pressAltLeft()
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitForFileTiles()

    await openFirstFileLightbox()
    const shownBefore = lightboxFileName()
    pressAltRight()

    // ライトボックスが開いたまま、履歴も表示中のファイルも動かない
    expect(document.querySelector('[data-lightbox]')).not.toBeNull()
    expect(lightboxFileName()).toBe(shownBefore)
    expect(libraryTab()).toHaveAttribute('aria-current', 'page')
    expect(document.querySelector('[data-favorites-view]')).toBeNull()
  })
})

describe('#73 Esc は戻るの優先順位に干渉しない', () => {
  it('Esc で閉じてもタブは変わらず、次の戻るでライブラリへ戻る', async () => {
    render(<App />)
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull())
    await openBookmarks()
    await openFirstFileLightbox()

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitForLightboxClosed()
    expect(bookmarksTab()).toHaveAttribute('aria-current', 'page')

    // Esc は履歴を消費しないので、戻ると 1 つ前（ライブラリ）へ
    pressAltLeft()
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull(), {
      timeout: 5000,
    })
    expect(libraryTab()).toHaveAttribute('aria-current', 'page')
  })
})
