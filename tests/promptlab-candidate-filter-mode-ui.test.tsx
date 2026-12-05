/**
 * #207: 候補フィルタを既定で単独選択に（複数モード切替付き）。
 *
 * - 単独: 同じ系列のチップは 1 つだけ。再クリックで解除
 * - 複数: 従来どおり加算
 * - モードは保存され、描き直し（再起動相当）でも維持される
 * - 検索語はカテゴリと別系列で併用できる
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CandidatePane } from '../src/promptlab/CandidatePane'
import { createCandidate, type CandidateBoard } from '../src/promptlab/candidateModel'
import { CANDIDATE_FILTER_MODE_STORAGE_KEY } from '../src/promptlab/candidateFilterMode'

beforeAll(() => {
  // jsdom はレイアウトを持たないので、仮想スクロールが測れる最小の矩形を与える。
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return 640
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

function fixtureBoard(): CandidateBoard {
  return {
    candidates: [
      createCandidate({ id: 's1', text: 'neon alley', role: 'style', now: 1 }),
      createCandidate({ id: 's2', text: 'watercolor paper', role: 'style', now: 2 }),
      createCandidate({ id: 'l1', text: 'cinematic lighting', role: 'light', now: 3 }),
      createCandidate({
        id: 'i1',
        text: '1girl portrait',
        role: 'identity',
        favorite: true,
        now: 4,
      }),
    ],
  }
}

function renderPane(board: CandidateBoard = fixtureBoard()) {
  return render(
    <CandidatePane
      board={board}
      adoptedTexts={new Set()}
      onAdd={() => ({
        board,
        candidate: createCandidate({ id: 'new', text: 'new', now: 5 }),
        created: false,
      })}
      onAdopt={() => {}}
      onDemote={() => {}}
      onDelete={() => {}}
      onRestore={() => {}}
      onToggleFavorite={() => {}}
    />,
  )
}

function chip(name: string) {
  return screen.getByRole('button', { name })
}

function modeButton() {
  return screen.getByRole('button', { name: '複数' })
}

function listbox() {
  return screen.getByRole('listbox', { name: '候補' })
}

function countText(text: string) {
  return screen.getByText(text)
}

describe('#207 候補フィルタの単独選択', () => {
  it('既定は単独で、クリックすると同じ系列のほかのチップを解除する', async () => {
    renderPane()

    expect(modeButton()).toHaveAttribute('aria-pressed', 'false')
    expect(countText('4 / 4')).toBeInTheDocument()

    fireEvent.click(chip('STYLE'))
    await waitFor(() => expect(countText('2 / 4')).toBeInTheDocument())
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'true')
    expect(within(listbox()).getByText('neon alley')).toBeInTheDocument()

    // 同じ系列（ロール）なので STYLE は外れ、LIGHT だけになる。
    fireEvent.click(chip('LIGHT'))
    await waitFor(() => expect(countText('1 / 4')).toBeInTheDocument())
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'false')
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'true')
    expect(within(listbox()).queryByText('neon alley')).not.toBeInTheDocument()
    expect(within(listbox()).getByText('cinematic lighting')).toBeInTheDocument()

    // 同じチップの再クリックで解除。
    fireEvent.click(chip('LIGHT'))
    await waitFor(() => expect(countText('4 / 4')).toBeInTheDocument())
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'false')
  })

  it('「複数」をオンにすると加算され、チップを再クリックするとその値だけ外れる', async () => {
    renderPane()

    fireEvent.click(modeButton())
    expect(modeButton()).toHaveAttribute('aria-pressed', 'true')
    expect(window.localStorage.getItem(CANDIDATE_FILTER_MODE_STORAGE_KEY)).toBe('"multi"')

    fireEvent.click(chip('STYLE'))
    fireEvent.click(chip('LIGHT'))
    await waitFor(() => expect(countText('3 / 4')).toBeInTheDocument())
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'true')
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(chip('STYLE'))
    await waitFor(() => expect(countText('1 / 4')).toBeInTheDocument())
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'false')
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'true')
  })

  it('単独へ戻すときは重ねていた条件を 1 つに畳む', async () => {
    renderPane()

    fireEvent.click(modeButton())
    fireEvent.click(chip('STYLE'))
    fireEvent.click(chip('LIGHT'))
    await waitFor(() => expect(countText('3 / 4')).toBeInTheDocument())

    fireEvent.click(modeButton())
    expect(modeButton()).toHaveAttribute('aria-pressed', 'false')
    // 選んだ順の先頭（STYLE）だけ残す。
    await waitFor(() => expect(countText('2 / 4')).toBeInTheDocument())
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'true')
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'false')
  })

  it('モードは保存され、描き直しても複数のまま', async () => {
    const first = renderPane()
    fireEvent.click(modeButton())
    expect(modeButton()).toHaveAttribute('aria-pressed', 'true')
    first.unmount()

    renderPane()
    expect(modeButton()).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(chip('STYLE'))
    fireEvent.click(chip('LIGHT'))
    await waitFor(() => expect(countText('3 / 4')).toBeInTheDocument())
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'true')
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'true')
  })

  it('検索語はカテゴリと別系列で、併用できる', async () => {
    renderPane()
    const search = screen.getByLabelText('候補を検索')

    fireEvent.change(search, { target: { value: 'neon' } })
    await waitFor(() => expect(countText('1 / 4')).toBeInTheDocument())
    expect(within(listbox()).getByText('neon alley')).toBeInTheDocument()

    // カテゴリを足しても検索語は残る（別系列）。
    fireEvent.click(chip('STYLE'))
    await waitFor(() => expect(countText('1 / 4')).toBeInTheDocument())
    expect(search).toHaveValue('neon')
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'true')

    // 検索に合わないカテゴリは 0 件。単独なので STYLE は外れる。
    fireEvent.click(chip('LIGHT'))
    await waitFor(() =>
      expect(screen.getByText(/「neon」に一致する候補はありません/)).toBeInTheDocument(),
    )
    expect(search).toHaveValue('neon')
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'true')

    // 検索だけ消すと、選んだカテゴリの結果が戻る。
    fireEvent.click(screen.getByRole('button', { name: '検索をクリア' }))
    await waitFor(() => expect(countText('1 / 4')).toBeInTheDocument())
    expect(within(listbox()).getByText('cinematic lighting')).toBeInTheDocument()
  })

  it('お気に入りと未使用も単独モードでは同じ系列として 1 つだけ', async () => {
    renderPane()

    fireEvent.click(chip('★ お気に入り'))
    expect(chip('★ お気に入り')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(chip('未使用'))
    expect(chip('★ お気に入り')).toHaveAttribute('aria-pressed', 'false')
    expect(chip('未使用')).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(chip('未使用'))
    expect(chip('未使用')).toHaveAttribute('aria-pressed', 'false')
  })

  it('「すべて解除」でチップをまとめて外し、モードは変えない', async () => {
    renderPane()

    fireEvent.click(modeButton())
    fireEvent.click(chip('STYLE'))
    fireEvent.click(chip('LIGHT'))
    await waitFor(() => expect(countText('3 / 4')).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'すべて解除' }))
    await waitFor(() => expect(countText('4 / 4')).toBeInTheDocument())
    expect(chip('STYLE')).toHaveAttribute('aria-pressed', 'false')
    expect(chip('LIGHT')).toHaveAttribute('aria-pressed', 'false')
    expect(modeButton()).toHaveAttribute('aria-pressed', 'true')
  })
})
