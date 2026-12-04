/**
 * #122: 工房タブでも `Ctrl+Shift+H` とヘッダーの目が同じ状態を指す。
 *
 * 工房は他のタブと違い `useLibraryShortcuts` を通らないため、タブ内の
 * リスナーがヘッダーの `useThumbnailVisible` を共有していることを確認する。
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState({}, '', '/?tab=prompt&bench=24&thumbs=hidden')
})

describe('#122 工房タブのサムネショートカット', () => {
  it('Ctrl+Shift+H が工房とヘッダーの両方に効き、非表示中は img が無い', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'プロンプト工房' })

    const promptToggle = document.querySelector<HTMLElement>(
      '[data-thumb-toggle="labeled"]',
    )!
    const headerToggle = document.querySelector<HTMLElement>(
      'header [data-thumb-toggle="compact"]',
    )!

    expect(promptToggle).toHaveAttribute('aria-pressed', 'false')
    expect(headerToggle).toHaveAttribute('aria-pressed', 'false')
    expect(document.querySelectorAll('img')).toHaveLength(0)

    fireEvent.keyDown(window, {
      key: 'h',
      ctrlKey: true,
      shiftKey: true,
      code: 'KeyH',
    })

    expect(promptToggle).toHaveAttribute('aria-pressed', 'true')
    expect(headerToggle).toHaveAttribute('aria-pressed', 'true')
  })
})
