/**
 * #206: 候補ペインの「見た目 / セリフ」系列。
 *
 * - 既定は見た目で、`role = dialogue` は 1 件も出ない
 * - セリフ側はセリフだけ。カテゴリチップは出さない
 * - フィルタは系列ごとに独立（見た目のカテゴリがセリフ側に効かない）
 * - ドラッグ元の系列で採用先を決める（逆に入らない）
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CandidatePane } from '../src/promptlab/CandidatePane'
import { PromptLabView } from '../src/promptlab/PromptLabView'
import {
  createCandidate,
  type CandidateBoard,
  type CandidateRole,
} from '../src/promptlab/candidateModel'
import type { PromptComposition } from '../src/promptlab/composition'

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

function candidate(id: string, text: string, role: CandidateRole, now: number) {
  return createCandidate({ id, text, role, now })
}

function fixtureBoard(): CandidateBoard {
  return {
    candidates: [
      candidate('v1', 'neon alley', 'style', 1),
      candidate('v2', 'soft daylight', 'light', 2),
      candidate('d1', '……ん……', 'dialogue', 3),
      candidate('d2', '……はぁ……', 'dialogue', 4),
    ],
  }
}

function renderPane(onAdd?: (input: { text: string; role?: CandidateRole }) => void) {
  const board = fixtureBoard()
  return render(
    <CandidatePane
      board={board}
      adoptedTexts={new Set()}
      onAdd={(input) => {
        onAdd?.(input)
        return {
          board,
          candidate: createCandidate({ id: 'new', text: input.text, now: 5 }),
          created: true,
        }
      }}
      onAdopt={() => {}}
      onDemote={() => {}}
      onDelete={() => {}}
      onRestore={() => {}}
      onToggleFavorite={() => {}}
    />,
  )
}

function listbox(): HTMLElement {
  return screen.getByRole('listbox', { name: '候補' })
}

function tab(name: RegExp): HTMLElement {
  return screen.getByRole('tab', { name })
}

/** ドラッグ＆ドロップ用の最小 dataTransfer。jsdom には実装が無い。 */
function makeDataTransfer() {
  const store = new Map<string, string>()
  const types: string[] = []
  return {
    types,
    effectAllowed: '',
    dropEffect: '',
    setData(type: string, value: string) {
      store.set(type, value)
      if (!types.includes(type)) types.push(type)
    },
    getData(type: string) {
      return store.get(type) ?? ''
    },
  }
}

function composition(): PromptComposition {
  return {
    adopted: [{ text: 'a woman stands', role: 'identity', weight: 1 }],
    negative: [],
    blocks: [
      { id: 'a', text: 'a woman stands', role: 'identity', enabled: true, weight: 1 },
    ],
  }
}

describe('#206 候補の系列タブ', () => {
  it('既定の見た目にはセリフを出さず、セリフ側はセリフだけを出す', () => {
    renderPane()

    expect(tab(/見た目/)).toHaveAttribute('aria-selected', 'true')
    expect(tab(/見た目/)).toHaveTextContent('2')
    expect(tab(/セリフ/)).toHaveAttribute('aria-selected', 'false')
    expect(tab(/セリフ/)).toHaveTextContent('2')

    expect(within(listbox()).getByText('neon alley')).toBeInTheDocument()
    expect(within(listbox()).getByText('soft daylight')).toBeInTheDocument()
    expect(within(listbox()).queryByText('……ん……')).not.toBeInTheDocument()
    // 見た目のカテゴリ一覧にセリフ（SAY）は無い。
    expect(screen.queryByRole('button', { name: 'SAY' })).not.toBeInTheDocument()

    fireEvent.click(tab(/セリフ/))

    expect(tab(/セリフ/)).toHaveAttribute('aria-selected', 'true')
    expect(within(listbox()).getByText('……ん……')).toBeInTheDocument()
    expect(within(listbox()).getByText('……はぁ……')).toBeInTheDocument()
    expect(within(listbox()).queryByText('neon alley')).not.toBeInTheDocument()
    // セリフ側はカテゴリ・種類・言語のチップを出さない（最小限）。
    expect(screen.queryByRole('button', { name: 'LIGHT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'STYLE' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '単語' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '★ お気に入り' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '未使用' })).toBeInTheDocument()
  })

  it('フィルタは系列ごとに独立している', async () => {
    renderPane()

    fireEvent.click(screen.getByRole('button', { name: 'STYLE' }))
    await waitFor(() =>
      expect(within(listbox()).queryByText('soft daylight')).not.toBeInTheDocument(),
    )
    expect(within(listbox()).getByText('neon alley')).toBeInTheDocument()

    fireEvent.click(tab(/セリフ/))
    // 見た目のカテゴリ選択はセリフ側に効かない。
    expect(within(listbox()).getByText('……ん……')).toBeInTheDocument()
    expect(within(listbox()).getByText('……はぁ……')).toBeInTheDocument()

    fireEvent.click(tab(/見た目/))
    expect(screen.getByRole('button', { name: 'STYLE' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await waitFor(() =>
      expect(within(listbox()).queryByText('soft daylight')).not.toBeInTheDocument(),
    )
  })

  it('セリフ側で追加した候補は role = dialogue で保存される', () => {
    const onAdd = vi.fn()
    renderPane(onAdd)

    fireEvent.click(tab(/セリフ/))
    const input = screen.getByLabelText('新しい候補のテキスト')
    fireEvent.change(input, { target: { value: 'hello there' } })
    fireEvent.submit(input.closest('form')!)

    expect(onAdd).toHaveBeenCalledWith({ text: 'hello there', role: 'dialogue' })
  })
})

describe('#206 ドラッグ元で採用先を決める', () => {
  it('見た目の候補をセリフ欄へ落としても本文ブロックへ入る', async () => {
    render(
      <PromptLabView initialCandidates={fixtureBoard()} initialComposition={composition()} />,
    )
    const blockList = screen.getByRole('list', { name: 'プロンプトブロック' })
    const dialogueSection = screen.getByRole('region', { name: 'セリフ' })
    expect(within(blockList).getAllByRole('textbox')).toHaveLength(1)

    const dataTransfer = makeDataTransfer()
    fireEvent.dragStart(within(listbox()).getByText('soft daylight'), { dataTransfer })
    fireEvent.dragOver(dialogueSection, { dataTransfer })
    fireEvent.drop(dialogueSection, { dataTransfer })

    await waitFor(() =>
      expect(within(blockList).getAllByRole('textbox')).toHaveLength(2),
    )
    expect(screen.queryByRole('list', { name: 'セリフ一覧' })).not.toBeInTheDocument()
  })

  it('セリフの候補を本文ブロックへ落としても音声枠へ入る', async () => {
    render(
      <PromptLabView initialCandidates={fixtureBoard()} initialComposition={composition()} />,
    )
    const blockList = screen.getByRole('list', { name: 'プロンプトブロック' })
    fireEvent.click(tab(/セリフ/))

    const dataTransfer = makeDataTransfer()
    fireEvent.dragStart(within(listbox()).getByText('……ん……'), { dataTransfer })
    const firstBlock = document.querySelector<HTMLElement>('[data-promptlab-block="a"]')!
    fireEvent.dragOver(firstBlock, { dataTransfer })
    fireEvent.drop(firstBlock, { dataTransfer })

    const rows = await screen.findByRole('list', { name: 'セリフ一覧' })
    expect(rows.children).toHaveLength(1)
    expect(within(blockList).getAllByRole('textbox')).toHaveLength(1)
    expect(screen.getByRole('status')).toHaveTextContent('「……ん……」をセリフに採用しました')
  })
})
