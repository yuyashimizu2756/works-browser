/**
 * #95: ファイルモードで「長さ」を選ぶと、種類も「動画のみ」に追従すること。
 *
 * 「画像のみ」＋「長さ」で空の一覧にならないよう、並び順の変更が種類の
 * 絞り込みにも反映される（チップの表示も動画のみになる）。
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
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
  window.history.replaceState({}, '', '/?bench=24&mode=files&thumbs=hidden')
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
  // 並び順の保存値が前のテストから漏れないようにする。
  window.localStorage.clear()
})

describe('#95 ファイルモードの「長さ」', () => {
  it('「長さ」を選ぶと種類が「動画のみ」になる', async () => {
    render(<App />)
    const toolbar = await screen.findByLabelText('ファイルのツールバー', undefined, {
      timeout: 5000,
    })

    // 初期は「動画のみ」が未選択
    fireEvent.click(within(toolbar).getByRole('button', { name: 'フィルタ' }))
    let dialog = screen.getByRole('dialog', { name: '絞り込み' })
    expect(
      within(within(dialog).getByRole('region', { name: '種類' })).getByRole('button', {
        name: '動画のみ',
      }),
    ).toHaveAttribute('aria-pressed', 'false')
    fireEvent.keyDown(document, { key: 'Escape' })

    // 並び替えを「長さ」にする
    fireEvent.click(within(toolbar).getByRole('button', { name: '並び替え（現在: 更新日）' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: '長さ' }))

    // 種類の件数バッジと表示が動画のみへ追従する
    const filter = await within(toolbar).findByRole('button', {
      name: 'フィルタ（1 件適用中）',
    })
    expect(screen.getByRole('button', { name: '動画のみ を解除' })).toBeInTheDocument()

    fireEvent.click(filter)
    dialog = screen.getByRole('dialog', { name: '絞り込み' })
    expect(
      within(within(dialog).getByRole('region', { name: '種類' })).getByRole('button', {
        name: '動画のみ',
      }),
    ).toHaveAttribute('aria-pressed', 'true')
  })
})
