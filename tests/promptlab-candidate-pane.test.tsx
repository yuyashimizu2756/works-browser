import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../src/api'
import {
  createCandidate,
  makeCandidates,
  seedBoard,
  type CandidateBoard,
} from '../src/promptlab/candidateModel'
import type { PromptComposition } from '../src/promptlab/composition'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { PromptLabView } from '../src/promptlab/PromptLabView'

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

function fixtureBoard(): CandidateBoard {
  return {
    candidates: [
      createCandidate({
        id: 'c1',
        text: 'cinematic lighting',
        role: 'light',
        now: 1,
      }),
      createCandidate({
        id: 'c2',
        text: 'ネオンに滲む雨の路地',
        role: 'style',
        now: 2,
      }),
      createCandidate({
        id: 'c3',
        text: '1girl, silver hair, red eyes',
        role: 'identity',
        favorite: true,
        now: 3,
      }),
      createCandidate({
        id: 'c4',
        text: '雨が降っている。',
        role: 'action',
        now: 4,
      }),
    ],
  }
}

function renderPane(
  board: CandidateBoard = fixtureBoard(),
  composition?: PromptComposition,
) {
  return render(
    <PromptLabView initialCandidates={board} initialComposition={composition} />,
  )
}

function listbox() {
  return screen.getByRole('listbox', { name: '候補' })
}

async function flushFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  })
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

describe('#133 候補ペイン', () => {
  it('⌘K / Ctrl+K で検索へフォーカスする', () => {
    renderPane()
    const search = screen.getByLabelText('候補を検索')

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(search).toHaveFocus()

    search.blur()
    fireEvent.keyDown(window, { key: 'K', ctrlKey: true })
    expect(search).toHaveFocus()
  })

  it('全角・大文字の検索でも候補に当たる', async () => {
    renderPane()
    const search = screen.getByLabelText('候補を検索')

    fireEvent.change(search, { target: { value: 'ﾈｵﾝ' } })

    await waitFor(() => expect(screen.getByText('ネオンに滲む雨の路地')).toBeInTheDocument())
    expect(screen.queryByText('cinematic lighting')).not.toBeInTheDocument()
    expect(screen.queryByText('1girl, silver hair, red eyes')).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'CINEMATIC' } })
    await waitFor(() => expect(screen.getByText('cinematic lighting')).toBeInTheDocument())
  })

  it('#205 カテゴリ別の件数を出し、そのカテゴリで絞れる', () => {
    renderPane()
    const group = screen.getByRole('group', { name: '候補の絞り込み' })

    // 4 件が lighting / style / identity / action に 1 件ずつ。
    expect(within(group).getByRole('button', { name: 'LIGHT' })).toHaveTextContent('LIGHT 1')
    expect(within(group).getByRole('button', { name: 'STYLE' })).toHaveTextContent('STYLE 1')
    expect(within(group).getByRole('button', { name: 'ID' })).toHaveTextContent('ID 1')
    expect(within(group).getByRole('button', { name: 'ACT' })).toHaveTextContent('ACT 1')
    // 0 件のカテゴリも件数付きで出す（合計 = 4）。
    expect(within(group).getByRole('button', { name: 'OUT' })).toHaveTextContent('OUT 0')
    expect(within(group).getByRole('button', { name: 'PLACE' })).toHaveTextContent('PLACE 0')

    fireEvent.click(within(group).getByRole('button', { name: 'STYLE' }))

    expect(within(listbox()).getByText('ネオンに滲む雨の路地')).toBeInTheDocument()
    expect(within(listbox()).queryByText('cinematic lighting')).not.toBeInTheDocument()
    expect(within(listbox()).queryByText('1girl, silver hair, red eyes')).not.toBeInTheDocument()
  })

  it('単語を入力して Enter で候補に追加できる', async () => {
    renderPane()
    const input = screen.getByLabelText('新しい候補のテキスト')

    fireEvent.change(input, { target: { value: 'neon sign' } })
    expect(screen.getByTestId('candidate-infer')).toHaveTextContent('LIGHT・フレーズ・英語')

    fireEvent.submit(input.closest('form')!)

    await waitFor(() => expect(within(listbox()).getByText('neon sign')).toBeInTheDocument())
    expect(input).toHaveValue('')
    expect(screen.getByText(/候補に追加しました/)).toBeInTheDocument()
  })

  it('選択テキストをそのまま候補に保存できる', async () => {
    render(
      <>
        <p data-testid="source">踏切の音が遠ざかっていく</p>
        <PromptLabView initialCandidates={fixtureBoard()} />
      </>,
    )

    const source = screen.getByTestId('source')
    act(() => {
      const range = document.createRange()
      range.selectNodeContents(source)
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      document.dispatchEvent(new Event('selectionchange'))
    })

    expect(screen.getByText(/選択中「踏切の音が遠ざかっていく」/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '候補に追加' }))

    await waitFor(() =>
      expect(within(listbox()).getByText('踏切の音が遠ざかっていく')).toBeInTheDocument(),
    )
  })

  it('候補をクリックで採用し、採用チップのクリックで候補へ戻せる', async () => {
    renderPane()

    fireEvent.click(screen.getByText('cinematic lighting'))

    const adopted = await screen.findByRole('button', {
      name: '「cinematic lighting」を候補へ戻す',
    })
    expect(adopted).toBeInTheDocument()
    expect(within(listbox()).queryByText('cinematic lighting')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('「cinematic lighting」を採用しました')

    fireEvent.click(adopted)

    await waitFor(() =>
      expect(within(listbox()).getByText('cinematic lighting')).toBeInTheDocument(),
    )
    expect(
      screen.queryByRole('button', { name: '「cinematic lighting」を候補へ戻す' }),
    ).not.toBeInTheDocument()
  })

  it('キーボードで移動して Enter 採用、Delete で論理削除、削除済みから復元できる', async () => {
    renderPane()
    const list = listbox()
    list.focus()

    fireEvent.keyDown(list, { key: 'ArrowDown' })
    fireEvent.keyDown(list, { key: 'Enter' })

    expect(
      await screen.findByRole('button', { name: '「ネオンに滲む雨の路地」を候補へ戻す' }),
    ).toBeInTheDocument()

    // 残った先頭（cinematic lighting）を Delete で削除する。
    fireEvent.keyDown(list, { key: 'Home' })
    fireEvent.keyDown(list, { key: 'Delete' })

    await waitFor(() =>
      expect(within(listbox()).queryByText('cinematic lighting')).not.toBeInTheDocument(),
    )

    const deletedToggle = screen.getByRole('button', { name: /削除済み/ })
    expect(deletedToggle).toHaveTextContent('1')
    fireEvent.click(deletedToggle)

    const deletedList = screen.getByRole('listbox', { name: '削除済みの候補' })
    expect(within(deletedList).getByText('cinematic lighting')).toBeInTheDocument()

    fireEvent.click(
      within(deletedList).getByRole('button', { name: '「cinematic lighting」を復元' }),
    )

    await waitFor(() =>
      expect(within(deletedList).queryByText('cinematic lighting')).not.toBeInTheDocument(),
    )

    fireEvent.click(screen.getByRole('button', { name: /削除済み/ }))
    expect(within(listbox()).getByText('cinematic lighting')).toBeInTheDocument()
  })

  it('ドラッグ＆ドロップで候補→採用、採用→候補へ移動できる', async () => {
    renderPane()
    const dataTransfer = makeDataTransfer()
    const adoptedZone = document.querySelector('[data-promptlab-adopt-zone]')!

    fireEvent.dragStart(screen.getByText('cinematic lighting'), { dataTransfer })
    fireEvent.dragOver(adoptedZone, { dataTransfer })
    fireEvent.drop(adoptedZone, { dataTransfer })

    const adopted = await screen.findByRole('button', {
      name: '「cinematic lighting」を候補へ戻す',
    })

    const backTransfer = makeDataTransfer()
    fireEvent.dragStart(adopted, { dataTransfer: backTransfer })
    fireEvent.dragOver(listbox(), { dataTransfer: backTransfer })
    fireEvent.drop(listbox(), { dataTransfer: backTransfer })

    await waitFor(() =>
      expect(within(listbox()).getByText('cinematic lighting')).toBeInTheDocument(),
    )
  })

  it('復元した構成のチップも候補へ戻せる（#122 のデータと接続）', async () => {
    const composition: PromptComposition = {
      adopted: [{ text: 'an adult woman with a bob', role: 'identity', weight: 1.25 }],
      negative: [{ text: 'blurry', role: 'action', weight: 1 }],
    }
    renderPane(fixtureBoard(), composition)

    expect(screen.getByText('an adult woman with a bob')).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: '「an adult woman with a bob」を候補へ戻す' }),
    )

    await waitFor(() =>
      expect(within(listbox()).getByText('an adult woman with a bob')).toBeInTheDocument(),
    )
  })

  it('1,000 件でも描画する行を絞り、スクロールで後ろの候補を出す', async () => {
    render(
      <PromptLabView initialCandidates={{ candidates: makeCandidates(1000) }} />,
    )

    await waitFor(() =>
      expect(document.querySelectorAll('[data-candidate-row]').length).toBeGreaterThan(0),
    )

    expect(document.querySelectorAll('[data-candidate-row]').length).toBeLessThan(80)

    const list = screen.getByRole('listbox', { name: '候補' })
    await act(async () => {
      list.scrollTop = 64 * 500
      fireEvent.scroll(list)
    })
    await flushFrame()

    const indexes = Array.from(document.querySelectorAll('[data-candidate-row]')).map((row) =>
      Number(row.getAttribute('data-candidate-index')),
    )
    expect(Math.max(...indexes)).toBeGreaterThan(450)
    expect(document.querySelectorAll('[data-candidate-row]').length).toBeLessThan(80)
  })

  it('サンプルデータでも一覧と採用プロンプトの案内が描画される', () => {
    render(<PromptLabView initialCandidates={seedBoard()} />)

    expect(within(listbox()).getAllByRole('option').length).toBeGreaterThan(0)
    expect(screen.getByText(/下の候補をクリックするとここへ採用されます/)).toBeInTheDocument()
  })

  it('候補の「＋」でも採用できる', async () => {
    renderPane()

    fireEvent.click(screen.getByRole('button', { name: '「cinematic lighting」を採用' }))

    expect(
      await screen.findByRole('button', { name: '「cinematic lighting」を候補へ戻す' }),
    ).toBeInTheDocument()
    expect(within(listbox()).queryByText('cinematic lighting')).not.toBeInTheDocument()
  })

  it('#121 同じバッチの他のクリップから候補を追加できる', async () => {
    const chunkSpy = vi.spyOn(api, 'chunkPrompt').mockImplementation(async (text) =>
      text === 'other prompt'
        ? [
            { text: 'A lamp casts a warm light.', role: 'light' },
            { text: 'cinematic lighting', role: 'style' },
          ]
        : [],
    )

    const clips: PromptLabClip[] = [
      {
        id: 'a',
        name: 'cut-a',
        thumbSrc: null,
        batch: 'batch_01',
        batchPath: 'D:/dummy/batch_01',
        prompt: 'cut a prompt',
      },
      {
        id: 'b',
        name: 'cut-b',
        thumbSrc: null,
        batch: 'batch_01',
        batchPath: 'D:/dummy/batch_01',
        prompt: 'other prompt',
      },
    ]

    const { container } = render(
      <PromptLabView
        clips={clips}
        initialCandidates={{ candidates: [createCandidate({ id: 'c1', text: 'cinematic lighting', now: 1 })] }}
      />,
    )

    const extract = screen.getByRole('button', { name: 'このバッチから候補を追加' })
    expect(extract).toBeDisabled()

    fireEvent.click(container.querySelector<HTMLElement>('[data-prompt-media-id="a"] button')!)
    await waitFor(() => expect(extract).toBeEnabled())
    expect(extract).toHaveTextContent('他の 1 カット')

    fireEvent.click(extract)

    await waitFor(() =>
      expect(within(listbox()).getByText('A lamp casts a warm light.')).toBeInTheDocument(),
    )
    // 採用中（読み込んだ cut a のプロンプト）と既存候補は増えない。
    expect(screen.getByRole('status')).toHaveTextContent('このバッチから 1 件を候補に追加しました')
    expect(chunkSpy).toHaveBeenCalledWith('other prompt')
    chunkSpy.mockRestore()
  })

  it('#121 候補が 0 件のバッチでも表示が崩れない', async () => {
    vi.spyOn(api, 'chunkPrompt').mockResolvedValue([])

    const { container } = render(
      <PromptLabView
        clips={[
          {
            id: 'only',
            name: 'cut-only',
            thumbSrc: null,
            batch: 'batch_solo',
            batchPath: 'D:/dummy/batch_solo',
            prompt: 'only prompt',
          },
        ]}
        initialCandidates={{ candidates: [] }}
      />,
    )

    const extract = screen.getByRole('button', { name: 'このバッチから候補を追加' })
    fireEvent.click(container.querySelector<HTMLElement>('[data-prompt-media-id="only"] button')!)

    await waitFor(() => expect(extract).toBeDisabled())
    expect(screen.getByText(/候補がまだありません/)).toBeInTheDocument()
    expect(within(listbox()).queryAllByRole('option')).toHaveLength(0)
  })
})

describe('#206 セリフの採用', () => {
  it('role=dialogue の候補は音声枠へ入り、本文ブロックは増えない', async () => {
    const board: CandidateBoard = {
      candidates: [
        createCandidate({ id: 'say1', text: '……ん……', role: 'dialogue', now: 1 }),
        createCandidate({ id: 'vis1', text: 'soft daylight', role: 'lighting', now: 2 }),
      ],
    }
    render(
      <PromptLabView
        initialCandidates={board}
        initialComposition={{
          adopted: [{ text: 'a woman stands', role: 'identity', weight: 1 }],
          negative: [],
          blocks: [
            {
              id: 'a',
              text: 'a woman stands',
              role: 'identity',
              enabled: true,
              weight: 1,
            },
          ],
        }}
      />,
    )

    const blockList = screen.getByRole('list', { name: 'プロンプトブロック' })
    expect(within(blockList).getAllByRole('textbox')).toHaveLength(1)

    // #206: セリフは「セリフ」タブにだけ出る。
    expect(within(listbox()).queryByText('……ん……')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /セリフ/ }))
    fireEvent.click(within(listbox()).getByText('……ん……'))

    const section = await screen.findByRole('region', { name: 'セリフ' })
    expect(within(section).getByLabelText('セリフ 1 の本文')).toHaveValue('……ん……')
    // 視覚チップ（本文ブロック）は増えない。
    expect(within(blockList).getAllByRole('textbox')).toHaveLength(1)
    expect(screen.getByTestId('positive-preview').textContent).toContain(
      'At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
    )
    expect(screen.getByRole('status')).toHaveTextContent(
      '「……ん……」をセリフに採用しました',
    )
  })
})
