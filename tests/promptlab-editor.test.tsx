import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { PromptChip } from '../src/promptlab/composition'
import { hasPromptDraft, promptDraftKey } from '../src/promptlab/editing'
import { PromptEditor } from '../src/promptlab/PromptEditor'

function chip(text: string, role: PromptChip['role'], weight = 1): PromptChip {
  return { text, role, weight }
}

function sourceChips(): PromptChip[] {
  return [
    chip('Soft daylight (left).', 'light'),
    chip('Medium shot.', 'camera'),
    chip('No music.', 'audio'),
  ]
}

function Harness({
  initial,
  draftId,
  negative = [],
  onSave = () => {},
  onDemote = () => {},
}: {
  initial: PromptChip[]
  draftId?: string
  negative?: PromptChip[]
  onSave?: () => void
  onDemote?: (index: number) => void
}) {
  const [adopted, setAdopted] = useState<PromptChip[]>(initial)
  return (
    <PromptEditor
      adopted={adopted}
      negative={negative}
      original={initial}
      draftId={draftId}
      onAdoptedChange={setAdopted}
      onDemote={onDemote}
      onSaveBookmark={onSave}
    />
  )
}

function adoptedButtons(): HTMLElement[] {
  return within(screen.getByRole('list', { name: '採用チップ' })).getAllByRole('button', {
    name: /を編集$/,
  })
}

function preview(): string {
  return screen.getByTestId('positive-preview').textContent ?? ''
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#120 チップ編集 UI', () => {
  it('採用チップをロール色つきで並べ、変換結果とネガティブを表示する', () => {
    render(
      <Harness
        initial={sourceChips()}
        negative={[chip('blurry', 'action')]}
      />,
    )

    const buttons = adoptedButtons()
    expect(buttons).toHaveLength(3)
    expect(buttons[0]).toHaveTextContent('LIGHT')
    expect(buttons[1]).toHaveTextContent('CAM')
    expect(buttons[2]).toHaveTextContent('AUD')
    // プロトタイプと同じく、weight 1 でも括弧はエスケープする。
    expect(preview()).toBe('Soft daylight \\(left\\). Medium shot. No music.')
    expect(
      within(screen.getByRole('list', { name: 'ネガティブチップ' })).getByText('blurry'),
    ).toBeInTheDocument()
  })

  it('Alt+↑↓ で並べ替えられ、フォーカスがチップに残る', () => {
    render(<Harness initial={sourceChips()} />)

    const first = adoptedButtons()[0]
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown', altKey: true })

    expect(adoptedButtons()[0]).toHaveTextContent('Medium shot.')
    expect(document.activeElement?.getAttribute('data-promptlab-chip')).not.toBeNull()
    expect(preview().startsWith('Medium shot.')).toBe(true)
  })

  it('ドラッグ＆ドロップでも並べ替えられる', () => {
    render(<Harness initial={sourceChips()} />)
    const [first, , third] = adoptedButtons()
    const dataTransfer = { effectAllowed: '', setData: vi.fn() }
    // jsdom の矩形は 0 なので、下半分へ落としたことにする（clientY が無くても
    // 前後どちらでも先頭が入れ替わるよう、いちばん後ろのチップへ落とす）。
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

    fireEvent.dragStart(first, { dataTransfer })
    expect(dataTransfer.setData).toHaveBeenCalled()
    fireEvent.dragOver(third, { dataTransfer, clientY: 0 })
    fireEvent.drop(third, { dataTransfer, clientY: 0 })

    expect(preview().startsWith('Medium shot.')).toBe(true)
  })

  it('並べ替えと weight が再マウント（再起動相当）後も残る', async () => {
    const source = sourceChips()
    const view = render(<Harness initial={source} draftId="test" />)

    fireEvent.keyDown(adoptedButtons()[0], { key: 'ArrowDown', altKey: true })
    fireEvent.click(adoptedButtons()[0])
    fireEvent.change(screen.getByLabelText('強弱 (weight)'), { target: { value: '1.25' } })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(preview()).toBe('(Medium shot.:1.25) Soft daylight \\(left\\). No music.')
    expect(hasPromptDraft('test')).toBe(true)

    view.unmount()
    render(<Harness initial={source} draftId="test" />)

    await waitFor(() =>
      expect(preview()).toBe('(Medium shot.:1.25) Soft daylight \\(left\\). No music.'),
    )
    expect(adoptedButtons()[0]).toHaveTextContent('1.25')
  })

  it('ポップオーバーに全文と 0.5–1.5 のスライダーを出す', () => {
    render(<Harness initial={sourceChips()} />)

    fireEvent.click(adoptedButtons()[0])
    const dialog = screen.getByRole('dialog', { name: 'チップを編集' })
    expect(within(dialog).getByTestId('chip-full-text')).toHaveTextContent(
      'Soft daylight (left).',
    )

    const slider = within(dialog).getByLabelText('強弱 (weight)') as HTMLInputElement
    expect(slider.min).toBe('0.5')
    expect(slider.max).toBe('1.5')
    expect(slider.step).toBe('0.05')

    fireEvent.change(slider, { target: { value: '1.25' } })
    expect(preview()).toBe('(Soft daylight \\(left\\).:1.25) Medium shot. No music.')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'チップを編集' })).toBeNull()
    expect(document.activeElement?.getAttribute('data-promptlab-chip')).not.toBeNull()
  })

  it('「元に戻す」で元のプロンプトと並びに戻り、下書きも消える', () => {
    const source = sourceChips()
    render(<Harness initial={source} draftId="reset" />)

    fireEvent.keyDown(adoptedButtons()[0], { key: 'ArrowDown', altKey: true })
    fireEvent.click(adoptedButtons()[0])
    fireEvent.change(screen.getByLabelText('強弱 (weight)'), { target: { value: '0.50' } })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(window.localStorage.getItem(promptDraftKey('reset'))).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }))

    expect(preview()).toBe('Soft daylight \\(left\\). Medium shot. No music.')
    expect(adoptedButtons()[0]).toHaveTextContent('Soft daylight (left).')
    expect(window.localStorage.getItem(promptDraftKey('reset'))).toBeNull()
  })

  it('チップの「候補へ戻す」で onDemote(index) を呼ぶ', () => {
    const onDemote = vi.fn()
    render(<Harness initial={sourceChips()} onDemote={onDemote} />)

    fireEvent.click(
      screen.getByRole('button', { name: '「Soft daylight (left).」を候補へ戻す' }),
    )

    expect(onDemote).toHaveBeenCalledWith(0)
  })

  it('ポップオーバーの「候補へ移動」も onDemote(index) を呼ぶ', () => {
    const onDemote = vi.fn()
    render(<Harness initial={sourceChips()} onDemote={onDemote} />)

    fireEvent.click(adoptedButtons()[1])
    fireEvent.click(screen.getByRole('button', { name: '候補へ移動' }))

    expect(onDemote).toHaveBeenCalledWith(1)
    expect(screen.queryByRole('dialog', { name: 'チップを編集' })).toBeNull()
  })

  it('ポップオーバーから現在の構成のブクマ保存を呼ぶ', () => {
    const onSave = vi.fn()
    render(<Harness initial={sourceChips()} onSave={onSave} />)

    fireEvent.click(adoptedButtons()[0])
    fireEvent.click(screen.getByRole('button', { name: 'ブクマに保存' }))

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'チップを編集' })).toBeNull()
  })
})

/** #203: 直接編集モード（本文とモードを親が持つ）。 */
function ModeHarness({
  initial,
  onDemote = () => {},
}: {
  initial: PromptChip[]
  onDemote?: (index: number) => void
}) {
  const [adopted, setAdopted] = useState<PromptChip[]>(initial)
  const [manual, setManual] = useState(false)
  const [raw, setRaw] = useState('')
  return (
    <>
      <PromptEditor
        adopted={adopted}
        original={initial}
        draftId="mode"
        manual={manual}
        raw={raw}
        onAdoptedChange={setAdopted}
        onManualChange={setRaw}
        onManualModeChange={setManual}
        onDemote={onDemote}
        onSaveBookmark={() => {}}
      />
      <span data-testid="mode">{manual ? 'manual' : 'chips'}</span>
    </>
  )
}

function manualPrompt(): HTMLTextAreaElement {
  return screen.getByTestId('manual-prompt') as HTMLTextAreaElement
}

describe('#203 チップ / 直接編集の切替', () => {
  it('直接編集へ切り替えると、今のチップから本文を作って初期値にする', () => {
    render(<ModeHarness initial={sourceChips()} />)

    fireEvent.click(screen.getByRole('button', { name: '直接編集' }))

    expect(screen.getByTestId('mode')).toHaveTextContent('manual')
    expect(manualPrompt().value).toBe('Soft daylight (left). Medium shot. No music.')
  })

  it('本文を編集すると raw が変わり、チップへ戻しても再切替で復元される', () => {
    render(<ModeHarness initial={sourceChips()} />)
    fireEvent.click(screen.getByRole('button', { name: '直接編集' }))

    fireEvent.change(manualPrompt(), { target: { value: 'custom body\n\n(soft light:1.25)' } })
    expect(manualPrompt().value).toBe('custom body\n\n(soft light:1.25)')

    fireEvent.click(screen.getByRole('button', { name: 'チップ' }))
    const dialog = screen.getByRole('dialog', { name: 'チップに戻しますか？' })
    expect(dialog).toHaveTextContent('下書きとして保持')
    fireEvent.click(within(dialog).getByRole('button', { name: '続ける' }))

    expect(screen.getByTestId('mode')).toHaveTextContent('chips')
    fireEvent.click(screen.getByRole('button', { name: '直接編集' }))
    expect(manualPrompt().value).toBe('custom body\n\n(soft light:1.25)')
  })

  it('直接編集モードでチップを触ると確認し、キャンセルでは何もしない', () => {
    const onDemote = vi.fn()
    render(<ModeHarness initial={sourceChips()} onDemote={onDemote} />)
    fireEvent.click(screen.getByRole('button', { name: '直接編集' }))

    fireEvent.click(
      screen.getByRole('button', { name: '「Soft daylight (left).」を候補へ戻す' }),
    )
    const dialog = screen.getByRole('dialog', { name: 'チップを編集しますか？' })
    expect(dialog).toHaveTextContent('本文へ反映されません')
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    expect(onDemote).not.toHaveBeenCalled()

    fireEvent.click(
      screen.getByRole('button', { name: '「Soft daylight (left).」を候補へ戻す' }),
    )
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'チップを編集しますか？' })).getByRole(
        'button',
        { name: '続ける' },
      ),
    )
    expect(onDemote).toHaveBeenCalledWith(0)
  })
})
