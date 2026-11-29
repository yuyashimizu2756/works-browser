/**
 * #70: ヘッダーの目アイコンは「押したときだけ全スコープを上書きする一括リセット」。
 *
 * - 押すと作品 / ルートの明示設定をクリアし、`hasAnyVisible` を基準に全体を反転する
 * - 押していない間は従来の継承解決（作品 > ルート > 全体）のまま
 * - アイコンは「どこか 1 つでも表示中か」を反映する
 * - 各画面のトグル / `Ctrl+Shift+H` は現在のスコープに効く（ヘッダーとは独立）
 */
import { fireEvent, render, waitFor } from '@testing-library/react'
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
})

function openAt(search: string) {
  window.history.replaceState({}, '', `/${search}`)
  return render(<App />)
}

function headerToggle(): HTMLElement {
  const toggle = document.querySelector<HTMLElement>('header [data-thumb-toggle="compact"]')
  if (!toggle) throw new Error('ヘッダーのサムネトグルが見つかりません')
  return toggle
}

function card(workId: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-work-id="${workId}"]`)
}

async function waitCard(workId: number): Promise<HTMLElement> {
  await waitFor(() => expect(card(workId)).not.toBeNull(), { timeout: 5000 })
  return card(workId)!
}

async function waitDetailToggle(): Promise<HTMLElement> {
  return waitFor(
    () => {
      const toggle = document.querySelector<HTMLElement>('[data-work-thumb-toggle]')
      expect(toggle).not.toBeNull()
      return toggle!
    },
    { timeout: 5000 },
  )
}

async function backToLibrary() {
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(document.querySelector('[data-work-detail]')).toBeNull(), {
    timeout: 5000,
  })
}

function hasImage(element: HTMLElement | null): boolean {
  return Boolean(element?.querySelector('img'))
}

describe('#70 ヘッダーのサムネイル一括トグル', () => {
  it('作品Aを表示 → ヘッダーで全非表示 → もう一度で全表示', async () => {
    openAt('?bench=24&demo=1&thumbs=hidden')
    fireEvent.click(await waitCard(3))

    const detailToggle = await waitDetailToggle()
    expect(detailToggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(detailToggle)
    expect(detailToggle).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(hasImage(card(3))).toBe(true), { timeout: 5000 })
    await backToLibrary()

    await waitFor(() => expect(hasImage(card(3))).toBe(true), { timeout: 5000 })
    expect(hasImage(card(1))).toBe(false)
    // 作品 3 だけ表示中でも、ヘッダーのアイコンは「表示中」を反映する。
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'true')
    expect(headerToggle()).toHaveAttribute(
      'title',
      expect.stringContaining('個別の設定はリセット'),
    )

    // 作品 A（3）も含めて全非表示になる。
    fireEvent.click(headerToggle())
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(hasImage(card(3))).toBe(false), { timeout: 5000 })
    expect(hasImage(card(1))).toBe(false)

    // 全部非表示の状態で押すと全表示。
    fireEvent.click(headerToggle())
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(hasImage(card(3))).toBe(true), { timeout: 5000 })
    await waitFor(() => expect(hasImage(card(1))).toBe(true), { timeout: 5000 })
  }, 20000)

  it('全表示 → 作品Aだけ非表示 → ヘッダーで明示設定もクリアされる', async () => {
    openAt('?bench=24&demo=1&thumbs=hidden')
    await waitCard(1)

    // ヘッダーで全表示にする。
    fireEvent.click(headerToggle())
    await waitFor(() => expect(hasImage(card(1))).toBe(true), { timeout: 5000 })

    // 作品 3 だけ明示的に非表示（作品 > 全体 の継承解決）。
    fireEvent.click(await waitCard(3))
    const detailToggle = await waitDetailToggle()
    expect(detailToggle).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(detailToggle)
    expect(detailToggle).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(hasImage(card(3))).toBe(false), { timeout: 5000 })
    await backToLibrary()

    await waitFor(() => expect(hasImage(card(1))).toBe(true), { timeout: 5000 })
    expect(hasImage(card(3))).toBe(false)
    // ほかの作品が見えているので、ヘッダーは「表示中」のまま。
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'true')

    // 明示設定があるので、ヘッダーは「どこか表示中」を基準に全非表示へ倒す。
    fireEvent.click(headerToggle())
    await waitFor(() => expect(hasImage(card(1))).toBe(false), { timeout: 5000 })
    expect(hasImage(card(3))).toBe(false)
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'false')

    // 作品 3 の明示設定はクリアされているので、次は全表示になる。
    fireEvent.click(headerToggle())
    await waitFor(() => expect(hasImage(card(3))).toBe(true), { timeout: 5000 })
    expect(hasImage(card(1))).toBe(true)
  }, 20000)

  it('Ctrl+Shift+H は現在のスコープに効き、ヘッダーのリセットとは独立している', async () => {
    openAt('?bench=24&demo=1&thumbs=hidden')
    await waitCard(1)
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'false')

    // 作品詳細では「この作品」だけを切り替える。
    fireEvent.click(await waitCard(3))
    const detailToggle = await waitDetailToggle()
    fireEvent.keyDown(window, {
      key: 'h',
      ctrlKey: true,
      shiftKey: true,
      code: 'KeyH',
    })
    expect(detailToggle).toHaveAttribute('aria-pressed', 'true')
    await backToLibrary()

    await waitFor(() => expect(hasImage(card(3))).toBe(true), { timeout: 5000 })
    expect(hasImage(card(1))).toBe(false)
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'true')

    // ライブラリでは「全体」を切り替える。作品 3 の明示設定はクリアしない。
    fireEvent.keyDown(window, {
      key: 'h',
      ctrlKey: true,
      shiftKey: true,
      code: 'KeyH',
    })
    await waitFor(() => expect(hasImage(card(1))).toBe(true), { timeout: 5000 })
    expect(hasImage(card(3))).toBe(true)

    // 全体を戻しても、作品 3 の明示設定（表示）は残る = ヘッダーのリセットとは別。
    fireEvent.keyDown(window, {
      key: 'h',
      ctrlKey: true,
      shiftKey: true,
      code: 'KeyH',
    })
    await waitFor(() => expect(hasImage(card(1))).toBe(false), { timeout: 5000 })
    expect(hasImage(card(3))).toBe(true)
    expect(headerToggle()).toHaveAttribute('aria-pressed', 'true')
  }, 20000)
})
