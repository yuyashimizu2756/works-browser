/**
 * #69: ブックマークタブでもライブラリと同じ共通ショートカットが効くことの回帰テスト。
 *
 * - `Ctrl+Shift+H` がサムネイル表示を切り替える
 * - `Alt+1..3` がライブラリへ戻って表示モードを切り替える
 * - `Ctrl+1..9` / `Ctrl+0` がライブラリへ戻ってルートを絞り込む（無反応にしない）
 * - `Alt+4` / `Shift+F` はブックマークタブで二重に履歴を積まない
 * - 検索入力中・ダイアログ表示中は誤発火しない
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

function bookmarksTab() {
  return screen.getByRole('button', { name: 'ブックマーク' })
}

async function openBookmarks() {
  fireEvent.click(bookmarksTab())
  await waitFor(() => expect(document.querySelector('[data-favorites-view]')).not.toBeNull(), {
    timeout: 5000,
  })
}

async function waitForBookmarkFiles() {
  await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBeGreaterThan(0), {
    timeout: 5000,
  })
}

/** 表示モードのセグメント（ライブラリ / ファイル / タイムライン）。 */
function modeButton(label: '作品' | 'ファイル' | 'タイムライン') {
  const group = screen.getByRole('group', { name: '表示モード' })
  return within(group).getByRole('button', { name: label })
}

function press(
  target: EventTarget,
  key: string,
  modifiers: { altKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean } = {},
  code?: string,
) {
  fireEvent.keyDown(target, { key, code, ...modifiers })
}

describe('#69 ブックマークタブの共通ショートカット', () => {
  it('Ctrl+Shift+H でサムネイル表示を切り替える', async () => {
    render(<App />)
    await openBookmarks()
    await waitForBookmarkFiles()
    expect(document.querySelector('[data-file-id] img')).toBeNull()

    press(window, 'H', { ctrlKey: true, shiftKey: true }, 'KeyH')
    await waitFor(() => expect(document.querySelector('[data-file-id] img')).not.toBeNull(), {
      timeout: 5000,
    })
    // ブックマークのツールバーのトグルと同じ「全体」スコープが ON になる。
    expect(
      document.querySelector('[data-favorites-view] button[aria-label="サムネイルを非表示にする"]'),
    ).not.toBeNull()

    press(window, 'H', { ctrlKey: true, shiftKey: true }, 'KeyH')
    await waitFor(() => expect(document.querySelector('[data-file-id] img')).toBeNull(), {
      timeout: 5000,
    })
  }, 20000)

  it('Alt+1 / Alt+2 / Alt+3 でライブラリへ戻って各表示モードになる', async () => {
    render(<App />)
    await openBookmarks()

    press(window, '1', { altKey: true }, 'Digit1')
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull(), {
      timeout: 5000,
    })
    await waitFor(() => expect(modeButton('作品')).toHaveAttribute('aria-pressed', 'true'))

    await openBookmarks()
    press(window, '2', { altKey: true }, 'Digit2')
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitFor(() => expect(modeButton('ファイル')).toHaveAttribute('aria-pressed', 'true'))
    await waitFor(() => expect(document.querySelector('[data-file-id]')).not.toBeNull(), {
      timeout: 5000,
    })

    await openBookmarks()
    press(window, '3', { altKey: true }, 'Digit3')
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitFor(() =>
      expect(modeButton('タイムライン')).toHaveAttribute('aria-pressed', 'true'),
    )
    await waitFor(() => expect(document.querySelector('[data-timeline]')).not.toBeNull(), {
      timeout: 5000,
    })
  }, 30000)

  it('Ctrl+1 はライブラリへ戻してルートを絞り込み、Ctrl+0 で解除する', async () => {
    // `empty=` を付けるとベンチでもサイドバーのルート（写真 / イラスト …）が出る。
    window.history.replaceState({}, '', '/?bench=24&empty=thumbs&demo=1&thumbs=hidden')
    render(<App />)
    await openBookmarks()
    await waitForBookmarkFiles()

    press(window, '1', { ctrlKey: true }, 'Digit1')
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitFor(() => expect(screen.queryByText('ルート: 写真')).not.toBeNull(), {
      timeout: 5000,
    })

    await openBookmarks()
    press(window, '0', { ctrlKey: true }, 'Digit0')
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitFor(() => expect(screen.queryByText('ルート: 写真')).toBeNull(), {
      timeout: 5000,
    })
  }, 30000)

  it('Alt+4 / Shift+F はブックマークタブで二重に遷移しない', async () => {
    render(<App />)
    await openBookmarks()

    press(window, '4', { altKey: true }, 'Digit4')
    press(window, '4', { altKey: true }, 'Digit4')
    press(window, 'F', { shiftKey: true }, 'KeyF')
    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()

    // 余分に履歴を積んでいれば、1 回戻ってもブックマークのままになる。
    press(window, 'ArrowLeft', { altKey: true })
    await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull(), {
      timeout: 5000,
    })
    expect(document.querySelector('[data-favorites-view]')).toBeNull()
  }, 20000)

  it('検索入力中・ダイアログ表示中はショートカットが誤発火しない', async () => {
    render(<App />)
    await openBookmarks()
    await waitForBookmarkFiles()

    const search = document.querySelector<HTMLInputElement>('[data-favorite-search]')
    expect(search).not.toBeNull()
    search!.focus()

    press(search!, 'H', { ctrlKey: true, shiftKey: true }, 'KeyH')
    press(search!, '1', { altKey: true }, 'Digit1')
    press(search!, '4', { altKey: true }, 'Digit4')
    press(search!, '1', { ctrlKey: true }, 'Digit1')

    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()
    expect(document.querySelector('[data-file-id] img')).toBeNull()

    // ヘルプ（role="dialog"）表示中も同様に動かさない。
    press(window, '?', { shiftKey: true }, 'Slash')
    await waitFor(() => expect(document.querySelector('[data-shortcuts-dialog]')).not.toBeNull(), {
      timeout: 5000,
    })
    press(window, '1', { altKey: true }, 'Digit1')
    press(window, 'H', { ctrlKey: true, shiftKey: true }, 'KeyH')
    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()
    expect(document.querySelector('[data-file-id] img')).toBeNull()
  }, 20000)
})
