/**
 * #208: ブロック文書エディタ。
 *
 * - 行 = ブロック（役割ラベル・有効チェック・行内編集）
 * - Enter で分割、空行の Backspace で結合
 * - ドラッグ / Alt+↑↓ で並べ替え、行メニューで weight / 複製 / 削除 / 候補保存
 * - 候補ペインからのドロップをその位置へ挿入
 * - 範囲選択のフローティングツールバー
 * - 生テキスト（Avoid 付き）の読み取り専用プレビュー
 */
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type {
  PromptBlock,
  PromptChip,
  PromptDialogueLine,
  PromptRole,
} from '../src/promptlab/composition'
import { hasPromptDraft, promptDraftKey } from '../src/promptlab/editing'
import { PromptEditor } from '../src/promptlab/PromptEditor'

const CANDIDATE_TYPE = 'application/x-promptlab-candidate'

function block(
  id: string,
  text: string,
  role: PromptRole = 'action',
  weight = 1,
  enabled = true,
): PromptBlock {
  return { id, text, role, weight, enabled }
}

function initialBlocks(): PromptBlock[] {
  return [
    block('a', 'Soft daylight (left).', 'light'),
    block('b', 'Medium shot.', 'camera'),
    block('c', 'No music.', 'audio'),
  ]
}

function chip(text: string, role: PromptChip['role'], weight = 1): PromptChip {
  return { text, role, weight }
}

function dialogueLine(at: string, text: string): PromptDialogueLine {
  return { id: `d-${at}`, at, text }
}

function Harness({
  initial,
  draftId,
  negative = [],
  dialogue = [],
  onSave = () => {},
  onDemote = () => {},
  onDemoteDialogue = () => {},
  onSaveCandidate = () => {},
  onDropCandidate = () => {},
  onDropCandidateAsDialogue = () => {},
  onBlocksChange,
}: {
  initial: PromptBlock[]
  draftId?: string
  negative?: PromptChip[]
  dialogue?: PromptDialogueLine[]
  onSave?: () => void
  onDemote?: (blockId: string) => void
  onDemoteDialogue?: (dialogueId: string) => void
  onSaveCandidate?: (text: string, role: PromptRole) => void
  onDropCandidate?: (index: number, candidateId: string) => void
  onDropCandidateAsDialogue?: (candidateId: string) => void
  onBlocksChange?: (blocks: PromptBlock[]) => void
}) {
  const [blocks, setBlocks] = useState<PromptBlock[]>(initial)
  const [lines, setLines] = useState<PromptDialogueLine[]>(dialogue)
  return (
    <PromptEditor
      blocks={blocks}
      dialogue={lines}
      negative={negative}
      original={initial}
      originalDialogue={dialogue}
      draftId={draftId}
      onBlocksChange={(next) => {
        setBlocks(next)
        onBlocksChange?.(next)
      }}
      onDialogueChange={setLines}
      onDemote={onDemote}
      onDemoteDialogue={onDemoteDialogue}
      onSaveBookmark={onSave}
      onSaveCandidate={onSaveCandidate}
      onDropCandidate={onDropCandidate}
      onDropCandidateAsDialogue={onDropCandidateAsDialogue}
    />
  )
}

function blockList(): HTMLElement {
  return screen.getByRole('list', { name: 'プロンプトブロック' })
}

function textBoxes(): HTMLElement[] {
  return within(blockList()).getAllByRole('textbox')
}

function preview(): string {
  return screen.getByTestId('positive-preview').textContent ?? ''
}

function caretAt(element: HTMLElement, offset: number) {
  element.focus()
  const range = document.createRange()
  const node = element.firstChild
  if (node && node.nodeType === Node.TEXT_NODE) {
    const length = node.textContent?.length ?? 0
    range.setStart(node, Math.max(0, Math.min(length, offset)))
    range.collapse(true)
  } else {
    range.selectNodeContents(element)
    range.collapse(true)
  }
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

function selectText(element: HTMLElement, start: number, end: number) {
  const node = element.firstChild as Text
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

function dragTransfer(types: string[], data: Record<string, string> = {}) {
  return {
    types,
    effectAllowed: '',
    dropEffect: '',
    setData: vi.fn(),
    getData: (type: string) => data[type] ?? '',
  }
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#208 ブロック文書エディタ', () => {
  it('ブロックを役割色つきで並べ、有効な本文と Avoid をプレビューする', () => {
    render(<Harness initial={initialBlocks()} negative={[chip('blurry', 'action')]} />)

    const boxes = textBoxes()
    expect(boxes).toHaveLength(3)
    expect(boxes.map((element) => element.textContent)).toEqual([
      'Soft daylight (left).',
      'Medium shot.',
      'No music.',
    ])
    expect(within(blockList()).getByText('LIGHT')).toBeInTheDocument()
    expect(preview()).toBe(
      'Soft daylight \\(left\\). Medium shot. No music.\nAvoid: blurry',
    )
    expect(
      within(screen.getByRole('list', { name: 'ネガティブチップ' })).getByText('blurry'),
    ).toBeInTheDocument()
  })

  it('Alt+↑↓ で並べ替えられ、フォーカスが同じブロックに残る', () => {
    render(<Harness initial={initialBlocks()} />)

    const first = textBoxes()[0]
    caretAt(first, 0)
    fireEvent.keyDown(first, { key: 'ArrowDown', altKey: true })

    expect(textBoxes().map((element) => element.textContent)).toEqual([
      'Medium shot.',
      'Soft daylight (left).',
      'No music.',
    ])
    expect(preview().startsWith('Medium shot.')).toBe(true)
    expect(document.activeElement?.getAttribute('data-promptlab-block-text')).toBe('a')
  })

  it('ドラッグハンドルで並べ替えられる', () => {
    const { container } = render(<Harness initial={initialBlocks()} />)
    const handle = screen.getByRole('button', {
      name: '「Soft daylight (left).」をドラッグして並べ替え',
    })
    const third = container.querySelector<HTMLElement>('[data-promptlab-block="c"]')!
    vi.spyOn(third, 'getBoundingClientRect').mockReturnValue({
      top: -100,
      bottom: -90,
      height: 10,
      left: 0,
      right: 100,
      width: 100,
      x: 0,
      y: -100,
      toJSON: () => ({}),
    } as DOMRect)

    const dataTransfer = dragTransfer(['text/plain'])
    fireEvent.dragStart(handle, { dataTransfer })
    fireEvent.dragOver(third, { dataTransfer, clientY: 0 })
    fireEvent.drop(third, { dataTransfer, clientY: 0 })

    // jsdom は clientY を渡さないので、対象の「前」へ入る並べ替えを確認する。
    expect(textBoxes().map((element) => element.textContent)).toEqual([
      'Medium shot.',
      'Soft daylight (left).',
      'No music.',
    ])
  })

  it('Enter でカーソル位置に分割し、後半へフォーカスする', () => {
    render(<Harness initial={initialBlocks()} />)

    const first = textBoxes()[0]
    caretAt(first, 'Soft day'.length)
    fireEvent.keyDown(first, { key: 'Enter' })

    expect(textBoxes().map((element) => element.textContent)).toEqual([
      'Soft day',
      'light (left).',
      'Medium shot.',
      'No music.',
    ])
    // 分割しても全体の本文は変わらない（1 スペース結合）。
    expect(preview()).toBe('Soft day light \\(left\\). Medium shot. No music.')
    expect(document.activeElement?.textContent).toBe('light (left).')
  })

  it('空行の Backspace で前の行と結合する', () => {
    render(
      <Harness initial={[...initialBlocks(), block('d', '')]} />,
    )

    const empty = textBoxes()[3]
    caretAt(empty, 0)
    fireEvent.keyDown(empty, { key: 'Backspace' })

    expect(textBoxes()).toHaveLength(3)
    expect(document.activeElement?.textContent).toBe('No music.')
    expect(document.activeElement?.getAttribute('data-promptlab-block-text')).toBe('c')
  })

  it('チェックを外すとプレビューから外れる（無効化）', () => {
    render(<Harness initial={initialBlocks()} />)

    fireEvent.click(screen.getByRole('checkbox', { name: '「Medium shot.」を有効にする' }))

    expect(preview()).toBe('Soft daylight \\(left\\). No music.')
    expect(
      document.querySelector('[data-promptlab-block="b"]')?.getAttribute('data-enabled'),
    ).toBe('false')
  })

  it('行メニューの weight がプレビューと再マウント後の下書きに残る', async () => {
    const source = initialBlocks()
    const view = render(<Harness initial={source} draftId="block-weight" />)

    fireEvent.click(
      screen.getByRole('button', { name: '「Soft daylight (left).」のメニュー' }),
    )
    const menu = screen.getByRole('dialog', { name: 'ブロックのメニュー' })
    fireEvent.change(within(menu).getByLabelText('強弱 (weight)'), {
      target: { value: '1.25' },
    })
    expect(preview()).toBe(
      '(Soft daylight \\(left\\).:1.25) Medium shot. No music.',
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'ブロックのメニュー' })).toBeNull()
    expect(hasPromptDraft('block-weight')).toBe(true)

    view.unmount()
    render(<Harness initial={source} draftId="block-weight" />)
    await waitFor(() =>
      expect(preview()).toBe(
        '(Soft daylight \\(left\\).:1.25) Medium shot. No music.',
      ),
    )
  })

  it('行メニューから複製・削除できる', () => {
    render(<Harness initial={initialBlocks()} />)

    fireEvent.click(screen.getByRole('button', { name: '「Medium shot.」のメニュー' }))
    fireEvent.click(screen.getByRole('button', { name: '複製' }))
    expect(textBoxes().map((element) => element.textContent)).toEqual([
      'Soft daylight (left).',
      'Medium shot.',
      'Medium shot.',
      'No music.',
    ])

    fireEvent.click(screen.getAllByRole('button', { name: '「Medium shot.」のメニュー' })[0])
    fireEvent.click(screen.getByRole('button', { name: 'このブロックを削除' }))
    expect(textBoxes()).toHaveLength(3)
    expect(preview()).toBe('Soft daylight \\(left\\). Medium shot. No music.')
  })

  it('「元に戻す」で元の文書に戻り、下書きも消える', () => {
    render(<Harness initial={initialBlocks()} draftId="block-reset" />)

    fireEvent.click(screen.getByRole('checkbox', { name: '「No music.」を有効にする' }))
    expect(window.localStorage.getItem(promptDraftKey('block-reset'))).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }))

    expect(preview()).toBe('Soft daylight \\(left\\). Medium shot. No music.')
    expect(window.localStorage.getItem(promptDraftKey('block-reset'))).toBeNull()
  })

  it('「候補へ戻す」でブロック ID を親へ渡し、行を消す', () => {
    const onDemote = vi.fn()
    render(<Harness initial={initialBlocks()} onDemote={onDemote} />)

    fireEvent.click(
      screen.getByRole('button', { name: '「Soft daylight (left).」を候補へ戻す' }),
    )

    expect(onDemote).toHaveBeenCalledWith('a')
    expect(textBoxes()).toHaveLength(2)
  })

  it('範囲選択のツールバーから候補に保存できる', () => {
    const onSaveCandidate = vi.fn()
    render(<Harness initial={initialBlocks()} onSaveCandidate={onSaveCandidate} />)

    const first = textBoxes()[0]
    selectText(first, 0, 4)
    fireEvent.mouseUp(first)

    const toolbar = screen.getByRole('toolbar', { name: '選択範囲の操作' })
    expect(toolbar).toHaveTextContent('Soft')
    fireEvent.click(within(toolbar).getByRole('button', { name: '候補に保存' }))

    expect(onSaveCandidate).toHaveBeenCalledWith('Soft', 'light')
    expect(screen.queryByRole('toolbar', { name: '選択範囲の操作' })).toBeNull()
  })

  it('候補のドロップ位置にブロックを挿入する', () => {
    const onDropCandidate = vi.fn()
    const { container } = render(
      <Harness initial={initialBlocks()} onDropCandidate={onDropCandidate} />,
    )
    const second = container.querySelector<HTMLElement>('[data-promptlab-block="b"]')!
    vi.spyOn(second, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 100,
      height: 100,
      left: 0,
      right: 200,
      width: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)

    const dataTransfer = dragTransfer([CANDIDATE_TYPE], { [CANDIDATE_TYPE]: 'c1' })
    fireEvent.dragOver(second, { dataTransfer, clientY: 10 })
    fireEvent.drop(second, { dataTransfer, clientY: 10 })

    // 「Medium shot.」の前半（= index 1）へ挿入。
    expect(onDropCandidate).toHaveBeenCalledWith(1, 'c1')
  })

  it('ブロックが 0 件でも落ちない', () => {
    render(<Harness initial={[]} />)

    expect(
      screen.getByText(/^ブロックがありません。/),
    ).toBeInTheDocument()
    expect(preview()).toBe('（有効なブロックがありません）')
  })
})

describe('#222 行を追加', () => {
  it('0 件から「＋ 行を追加」で空の行が 1 つ増え、フォーカスされる', () => {
    const onBlocksChange = vi.fn()
    render(<Harness initial={[]} onBlocksChange={onBlocksChange} />)

    fireEvent.click(screen.getByRole('button', { name: '＋ 行を追加' }))

    expect(textBoxes()).toHaveLength(1)
    expect(textBoxes()[0].textContent).toBe('')
    expect(document.activeElement).toBe(textBoxes()[0])
    expect(onBlocksChange).toHaveBeenCalledTimes(1)
    const next = onBlocksChange.mock.calls[0][0] as PromptBlock[]
    expect(next).toHaveLength(1)
    expect(next[0]).toMatchObject({ text: '', role: 'action', enabled: true })
  })

  it('追加した空行は生成されるプロンプトに含まれない', () => {
    render(<Harness initial={initialBlocks()} />)
    const before = preview()

    fireEvent.click(screen.getByRole('button', { name: '＋ 行を追加' }))

    expect(textBoxes()).toHaveLength(4)
    expect(textBoxes()[3].textContent).toBe('')
    expect(preview()).toBe(before)
  })

  it('行メニューの「下に行を追加」でその行の直後に入り、フォーカスされる', () => {
    render(<Harness initial={initialBlocks()} />)

    fireEvent.click(
      screen.getByRole('button', { name: '「Soft daylight (left).」のメニュー' }),
    )
    fireEvent.click(screen.getByRole('button', { name: '下に行を追加' }))

    expect(textBoxes().map((element) => element.textContent)).toEqual([
      'Soft daylight (left).',
      '',
      'Medium shot.',
      'No music.',
    ])
    expect(document.activeElement).toBe(textBoxes()[1])
    expect(screen.queryByRole('dialog', { name: 'ブロックのメニュー' })).toBeNull()
    expect(preview()).toBe('Soft daylight \\(left\\). Medium shot. No music.')
  })
})

describe('#206 セリフ欄（音声枠）', () => {
  it('本文ブロックとは別枠で表示し、プレビューに時刻付きで合成する', () => {
    render(
      <Harness
        initial={initialBlocks()}
        dialogue={[dialogueLine('00:03.0', '……ん……')]}
      />,
    )

    const section = screen.getByRole('region', { name: 'セリフ' })
    expect(within(section).getByLabelText('セリフ 1 の時刻')).toHaveValue('00:03.0')
    expect(within(section).getByLabelText('セリフ 1 の本文')).toHaveValue('……ん……')
    // セリフは本文ブロックを増やさない。
    expect(textBoxes()).toHaveLength(3)
    expect(preview()).toContain(
      'At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
    )
  })

  it('追加・編集・並べ替え・削除ができ、下書きにも残る', () => {
    render(<Harness initial={[]} draftId="dlg-draft" />)

    fireEvent.click(screen.getByRole('button', { name: 'セリフを追加' }))
    fireEvent.change(screen.getByLabelText('セリフ 1 の本文'), {
      target: { value: '……ん……' },
    })
    expect(preview()).toContain('<d>[Japanese] ……ん……</d>')

    fireEvent.click(screen.getByRole('button', { name: 'セリフを追加' }))
    expect(screen.getByLabelText('セリフ 2 の時刻')).toHaveValue('00:08.0')
    fireEvent.change(screen.getByLabelText('セリフ 2 の本文'), {
      target: { value: '……はぁ……' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'セリフ 2 を上へ' }))
    expect(screen.getByLabelText('セリフ 1 の本文')).toHaveValue('……はぁ……')

    const time = screen.getByLabelText('セリフ 1 の時刻')
    fireEvent.change(time, { target: { value: '0:12' } })
    fireEvent.blur(time)
    expect(screen.getByLabelText('セリフ 1 の時刻')).toHaveValue('00:12.0')
    expect(preview()).toContain('At 00:12.0 ')

    fireEvent.click(
      screen.getByRole('button', { name: '「……はぁ……」のセリフを削除' }),
    )
    expect(screen.getByRole('list', { name: 'セリフ一覧' }).children).toHaveLength(1)

    const draft = JSON.parse(
      window.localStorage.getItem(promptDraftKey('dlg-draft')) ?? '{}',
    ) as { version?: number; dialogue?: { at: string; text: string }[] }
    expect(draft.version).toBe(3)
    expect(draft.dialogue?.map(({ at, text }) => [at, text])).toEqual([
      ['00:03.0', '……ん……'],
    ])
  })

  it('候補のドロップをセリフ枠として親へ渡す', () => {
    const onDropCandidateAsDialogue = vi.fn()
    render(
      <Harness initial={[]} onDropCandidateAsDialogue={onDropCandidateAsDialogue} />,
    )

    const section = screen.getByRole('region', { name: 'セリフ' })
    const dataTransfer = dragTransfer([CANDIDATE_TYPE], { [CANDIDATE_TYPE]: 'c1' })
    fireEvent.dragOver(section, { dataTransfer })
    fireEvent.drop(section, { dataTransfer })

    expect(onDropCandidateAsDialogue).toHaveBeenCalledWith('c1')
  })

  it('「候補へ戻す」でセリフ ID を親へ渡し、行を消す', () => {
    const onDemoteDialogue = vi.fn()
    render(
      <Harness
        initial={[]}
        dialogue={[dialogueLine('00:03.0', '……ん……')]}
        onDemoteDialogue={onDemoteDialogue}
      />,
    )

    fireEvent.click(
      screen.getByRole('button', { name: '「……ん……」を候補へ戻す' }),
    )

    expect(onDemoteDialogue).toHaveBeenCalledWith('d-00:03.0')
    expect(
      screen.queryByRole('list', { name: 'セリフ一覧' }),
    ).not.toBeInTheDocument()
  })
})
