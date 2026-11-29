/**
 * #41: サムネイル表示のスコープを実画面で確認する。
 *
 * - 作品詳細で ON にすると、その作品だけ表示され、ライブラリの他作品は非表示のまま
 * - 別の作品を開くと全体（false）を継承して非表示
 * - ルート絞り込み中のトグルはそのルートだけ。絞り込みを外すと全体の既定に戻る
 * - 再マウント（再起動相当）で保存されていない
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

function labeledToggle(container: ParentNode = document.body) {
  const toggle = container.querySelector<HTMLElement>('[data-thumb-toggle="labeled"]')
  if (!toggle) throw new Error('サムネトグルが見つかりません')
  return toggle
}

function card(workId: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-work-id="${workId}"]`)
}

async function waitCard(workId: number): Promise<HTMLElement> {
  await waitFor(() => expect(card(workId)).not.toBeNull(), { timeout: 5000 })
  return card(workId)!
}

function hasImage(element: HTMLElement | null): boolean {
  return Boolean(element?.querySelector('img'))
}

describe('#41 サムネイル表示の階層スコープ（画面）', () => {
  it('作品詳細のトグルはその作品だけを変え、再マウントで戻る', async () => {
    const view = openAt('?bench=24&demo=1&thumbs=hidden')
    fireEvent.click(await waitCard(3))

    const detailToggle = await waitFor(
      () => {
        const toggle = document.querySelector<HTMLElement>('[data-work-thumb-toggle]')
        expect(toggle).not.toBeNull()
        return toggle!
      },
      { timeout: 5000 },
    )
    expect(detailToggle).toHaveAttribute('aria-pressed', 'false')
    // #41: 継承中はツールチップで「上位の設定に従っている」ことが分かる。
    expect(detailToggle).toHaveAttribute('title', expect.stringContaining('上位の全体設定'))
    await waitFor(() => expect(document.querySelector('[data-file-id]')).not.toBeNull(), {
      timeout: 5000,
    })
    expect(document.querySelector('[data-file-id] img')).toBeNull()

    fireEvent.click(detailToggle)
    expect(detailToggle).toHaveAttribute('aria-pressed', 'true')
    expect(detailToggle).not.toHaveAttribute('title', expect.stringContaining('上位の全体設定'))
    await waitFor(() => expect(document.querySelector('[data-file-id] img')).not.toBeNull(), {
      timeout: 5000,
    })

    // ライブラリへ戻る。作品 3 だけ画像があり、作品 1 は非表示のまま。
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[data-work-detail]')).toBeNull(), {
      timeout: 5000,
    })
    const card3 = await waitCard(3)
    const card1 = await waitCard(1)
    await waitFor(() => expect(hasImage(card3)).toBe(true), { timeout: 5000 })
    expect(hasImage(card1)).toBe(false)

    // 別の作品 4 を開くと、全体（false）を継承して非表示。
    fireEvent.click(await waitCard(4))
    const toggleB = await waitFor(
      () => {
        const toggle = document.querySelector<HTMLElement>('[data-work-thumb-toggle]')
        expect(toggle).not.toBeNull()
        return toggle!
      },
      { timeout: 5000 },
    )
    expect(toggleB).toHaveAttribute('aria-pressed', 'false')

    // 再マウント（再起動相当）しても作品 3 の ON は保存されていない。
    view.unmount()
    openAt('?bench=24&demo=1&thumbs=hidden&detail=3')
    const remounted = await waitFor(
      () => {
        const toggle = document.querySelector<HTMLElement>('[data-work-thumb-toggle]')
        expect(toggle).not.toBeNull()
        return toggle!
      },
      { timeout: 5000 },
    )
    expect(remounted).toHaveAttribute('aria-pressed', 'false')

    // #41: ショートカットも「この作品」のスコープに効く。
    fireEvent.keyDown(window, {
      key: 'h',
      ctrlKey: true,
      shiftKey: true,
      code: 'KeyH',
    })
    expect(remounted).toHaveAttribute('aria-pressed', 'true')
  }, 20000)

  it('ルート絞り込み中のトグルはそのルートだけ、解除すると全体の既定に戻る', async () => {
    openAt('?bench=24&empty=thumbs&demo=1&thumbs=hidden')
    await waitCard(1)
    const toggle = labeledToggle()
    expect(toggle).toHaveAttribute('aria-pressed', 'false')

    // サイドバーでルート「写真」(root 1) を選ぶ。
    const sidebar = screen.getByLabelText('ルート一覧')
    const root1 = sidebar.querySelector<HTMLElement>('[data-root-drop="1"] button')
    if (!root1) throw new Error('ルート 1 のボタンが見つかりません')
    fireEvent.click(root1)
    await waitCard(1)
    expect(labeledToggle()).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(labeledToggle())
    expect(labeledToggle()).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(hasImage(card(1))).toBe(true), { timeout: 5000 })

    // 絞り込みを外すと、全体トグルは false のまま。root 1 の設定だけが残る。
    fireEvent.click(within(sidebar).getByRole('button', { name: /^すべて/ }))
    await waitCard(2)
    expect(labeledToggle()).toHaveAttribute('aria-pressed', 'false')
    expect(hasImage(card(1))).toBe(true)
    expect(hasImage(card(2))).toBe(false)

    // 全体を ON にすると、個別設定の無い作品 2 も表示される。
    fireEvent.click(labeledToggle())
    expect(labeledToggle()).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(hasImage(card(2))).toBe(true), { timeout: 5000 })
  }, 20000)
})
