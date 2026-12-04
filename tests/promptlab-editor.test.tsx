import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { clearToasts } from '../src/components/ToastStack'
import type { PromptChip, PromptClip } from '../src/promptlab/model'
import { promptDraftKey, readPromptBookmarks } from '../src/promptlab/model'
import { PromptEditor } from '../src/promptlab/PromptEditor'

function chip(id: string, text: string, role: PromptChip['role'], weight = 1): PromptChip {
  return { id, text, role, weight }
}

function clip(): PromptClip {
  return {
    id: 'test-clip',
    batch: 'batch',
    name: '01_shot',
    chunks: [
      chip('light', 'Soft daylight (left).', 'light'),
      chip('camera', 'Medium shot.', 'camera'),
      chip('audio', 'No music.', 'audio'),
    ],
  }
}

function adoptedButtons(): HTMLElement[] {
  return within(screen.getByRole('list', { name: '採用チップ' })).getAllByRole('button')
}

function preview(): string {
  return screen.getByTestId('positive-preview').textContent ?? ''
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  clearToasts()
})

describe('#120 チップ編集 UI', () => {
  it('採用チップをロール色つきで並べ、変換結果を表示する', () => {
    render(<PromptEditor clip={clip()} />)

    const buttons = adoptedButtons()
    expect(buttons).toHaveLength(3)
    expect(buttons[0]).toHaveTextContent('LIGHT')
    expect(buttons[1]).toHaveTextContent('CAM')
    expect(buttons[2]).toHaveTextContent('AUD')
    // プロトタイプと同じく、weight 1 でも括弧はエスケープする。
    expect(preview()).toBe('Soft daylight \\(left\\). Medium shot. No music.')
  })

  it('Alt+↑↓ で並べ替えられ、フォーカスがチップに残る', () => {
    render(<PromptEditor clip={clip()} />)

    const first = adoptedButtons()[0]
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown', altKey: true })

    expect(adoptedButtons().map((button) => button.textContent)).toEqual([
      expect.stringContaining('Medium shot.'),
      expect.stringContaining('Soft daylight (left).'),
      expect.stringContaining('No music.'),
    ])
    expect(document.activeElement?.getAttribute('data-promptlab-chip')).toBe('light')
    expect(preview().startsWith('Medium shot.')).toBe(true)
  })

  it('ドラッグ＆ドロップでも並べ替えられる', () => {
    render(<PromptEditor clip={clip()} />)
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

  it('並べ替えと weight が再マウント（再起動相当）後も残る', () => {
    const source = clip()
    const view = render(<PromptEditor clip={source} />)

    fireEvent.keyDown(adoptedButtons()[0], { key: 'ArrowDown', altKey: true })
    fireEvent.click(adoptedButtons()[0])
    fireEvent.change(screen.getByLabelText('強弱 (weight)'), { target: { value: '1.25' } })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(preview()).toBe('(Medium shot.:1.25) Soft daylight \\(left\\). No music.')

    view.unmount()
    render(<PromptEditor clip={source} />)

    expect(preview()).toBe('(Medium shot.:1.25) Soft daylight \\(left\\). No music.')
    expect(adoptedButtons()[0]).toHaveTextContent('1.25')
  })

  it('ポップオーバーに全文と 0.5–1.5 のスライダーを出す', () => {
    render(<PromptEditor clip={clip()} />)

    fireEvent.click(adoptedButtons()[0])
    const dialog = screen.getByRole('dialog', { name: 'チップを編集' })
    expect(within(dialog).getByTestId('chip-full-text')).toHaveTextContent('Soft daylight (left).')

    const slider = within(dialog).getByLabelText('強弱 (weight)') as HTMLInputElement
    expect(slider.min).toBe('0.5')
    expect(slider.max).toBe('1.5')
    expect(slider.step).toBe('0.05')

    fireEvent.change(slider, { target: { value: '1.25' } })
    expect(preview()).toBe(
      '(Soft daylight \\(left\\).:1.25) Medium shot. No music.',
    )

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'チップを編集' })).toBeNull()
    expect(document.activeElement?.getAttribute('data-promptlab-chip')).toBe('light')
  })

  it('「元に戻す」で元のプロンプトと並びに戻り、下書きも消える', () => {
    const source = clip()
    render(<PromptEditor clip={source} />)

    fireEvent.keyDown(adoptedButtons()[0], { key: 'ArrowDown', altKey: true })
    fireEvent.click(adoptedButtons()[0])
    fireEvent.change(screen.getByLabelText('強弱 (weight)'), { target: { value: '0.50' } })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(window.localStorage.getItem(promptDraftKey(source.id))).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '元に戻す' }))

    expect(preview()).toBe('Soft daylight \\(left\\). Medium shot. No music.')
    expect(adoptedButtons()[0]).toHaveTextContent('Soft daylight (left).')
    expect(window.localStorage.getItem(promptDraftKey(source.id))).toBeNull()
  })

  it('候補へ移動して採用に戻せる', () => {
    render(<PromptEditor clip={clip()} />)

    fireEvent.click(adoptedButtons()[0])
    fireEvent.click(screen.getByRole('button', { name: '候補へ移動' }))
    expect(adoptedButtons()).toHaveLength(2)

    const candidates = screen.getByRole('list', { name: '候補チップ' })
    fireEvent.click(within(candidates).getByRole('button', { name: /Soft daylight/ }))
    fireEvent.click(screen.getByRole('button', { name: '採用に戻す' }))

    expect(adoptedButtons()).toHaveLength(3)
    expect(screen.queryByRole('list', { name: '候補チップ' })).toBeNull()
  })

  it('ポップオーバーから現在の構成をブクマに保存する', () => {
    const source = clip()
    render(<PromptEditor clip={source} />)

    fireEvent.click(adoptedButtons()[0])
    fireEvent.click(screen.getByRole('button', { name: 'ブクマに保存' }))

    const bookmarks = readPromptBookmarks()
    expect(bookmarks).toHaveLength(1)
    expect(bookmarks[0].name).toBe('01_shot #1')
    expect(bookmarks[0].chunks.map((c) => c.text)).toEqual([
      'Soft daylight (left).',
      'Medium shot.',
      'No music.',
    ])
    expect(screen.queryByRole('dialog', { name: 'チップを編集' })).toBeNull()
  })
})
