/**
 * #95 / #108: ファイルモードで「長さ」を選ぶと、種類も「動画のみ」に追従すること。
 *
 * #108 で双方向にした:
 * - 「長さ」の間は「画像のみ」を選べない（disabled + 理由）
 * - 「長さ」から別の並び順へ戻すと、duration を選ぶ前の種類へ復元する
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

async function toolbar() {
  return screen.findByLabelText('ファイルのツールバー', undefined, { timeout: 5000 })
}

function sortTrigger(label: string) {
  return screen.getByRole('button', { name: `並び替え（現在: ${label}）` })
}

function chooseSort(current: string, next: string) {
  fireEvent.click(sortTrigger(current))
  fireEvent.click(screen.getByRole('menuitemradio', { name: next }))
}

function openFilter() {
  const bar = screen.getByLabelText('ファイルのツールバー')
  // メニューが開いていれば、そのトリガーをもう一度押して閉じる
  const open = screen.queryByRole('dialog', { name: '絞り込み' })
  if (!open) {
    const trigger = within(bar).getByRole('button', { name: /^フィルタ/ })
    fireEvent.click(trigger)
  }
  return screen.getByRole('dialog', { name: '絞り込み' })
}

function closeFilter() {
  if (screen.queryByRole('dialog', { name: '絞り込み' })) {
    fireEvent.keyDown(document, { key: 'Escape' })
  }
}

/** 絞り込みダイアログの「種類」節のボタン。 */
function kindChoice(dialog: HTMLElement, name: string) {
  return within(within(dialog).getByRole('region', { name: '種類' })).getByRole('button', {
    name,
  })
}

describe('#95 / #108 ファイルモードの「長さ」と種類', () => {
  it('「長さ」を選ぶと種類が「動画のみ」になる', async () => {
    render(<App />)
    await toolbar()

    // 初期は「動画のみ」が未選択
    let dialog = openFilter()
    expect(kindChoice(dialog, '動画のみ')).toHaveAttribute('aria-pressed', 'false')
    closeFilter()

    chooseSort('更新日', '長さ')

    // 種類の件数バッジと表示が動画のみへ追従する
    const filter = await within(await toolbar()).findByRole('button', {
      name: 'フィルタ（1 件適用中）',
    })
    expect(screen.getByRole('button', { name: '動画のみ を解除' })).toBeInTheDocument()

    fireEvent.click(filter)
    dialog = screen.getByRole('dialog', { name: '絞り込み' })
    expect(kindChoice(dialog, '動画のみ')).toHaveAttribute('aria-pressed', 'true')
  })

  it('「長さ」の間は「画像のみ」を選べない（disabled + 理由）', async () => {
    render(<App />)
    await toolbar()

    chooseSort('更新日', '長さ')

    const dialog = openFilter()
    const image = kindChoice(dialog, '画像のみ')
    expect(image).toBeDisabled()
    expect(image).toHaveAttribute('title', '「長さ」で並べ替え中は画像を含められません')

    // 押しても種類は動画のみのまま（空の一覧にならない）
    fireEvent.click(image)
    expect(image).toHaveAttribute('aria-pressed', 'false')
    expect(kindChoice(dialog, '動画のみ')).toHaveAttribute('aria-pressed', 'true')

    // 「すべて」は選べる（動画だけが並ぶだけで空にはならない）
    fireEvent.click(kindChoice(dialog, 'すべて'))
    expect(kindChoice(dialog, 'すべて')).toHaveAttribute('aria-pressed', 'true')
  })

  it('「長さ」から戻すと、直前の種類（画像のみ）が復元される', async () => {
    render(<App />)
    await toolbar()

    // 先に「画像のみ」を選んでおく
    let dialog = openFilter()
    fireEvent.click(kindChoice(dialog, '画像のみ'))
    expect(kindChoice(dialog, '画像のみ')).toHaveAttribute('aria-pressed', 'true')
    closeFilter()

    chooseSort('更新日', '長さ')
    expect(screen.getByRole('button', { name: '動画のみ を解除' })).toBeInTheDocument()

    // 別の並び順へ戻すと「画像のみ」が戻る（動画のみに固定されたままにしない）
    chooseSort('長さ', '更新日')
    expect(screen.queryByRole('button', { name: '動画のみ を解除' })).toBeNull()
    expect(screen.getByRole('button', { name: '画像のみ を解除' })).toBeInTheDocument()

    dialog = openFilter()
    expect(kindChoice(dialog, '画像のみ')).toHaveAttribute('aria-pressed', 'true')
  })

  it('「長さ」から戻すと、直前の種類（すべて）が復元される', async () => {
    render(<App />)
    await toolbar()

    // 初期は「すべて」（種類のチップは出ない）
    expect(screen.queryByRole('button', { name: /を解除$/ })).toBeNull()

    chooseSort('更新日', '長さ')
    expect(screen.getByRole('button', { name: '動画のみ を解除' })).toBeInTheDocument()

    chooseSort('長さ', '名前')
    // 「すべて」に戻るので種類のチップは消える
    expect(screen.queryByRole('button', { name: '動画のみ を解除' })).toBeNull()
    expect(screen.queryByRole('button', { name: /を解除$/ })).toBeNull()
  })
})
