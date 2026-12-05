/**
 * #170: クリップ一覧の検索・絞り込み・並べ替えの UI。
 *
 * - 検索でプロンプト本文を絞り、件数を `1 / 3` で出す
 * - バッチ / face_sim / 日付の条件を組み合わせられる
 * - 条件は再マウント（再起動相当）後も復元される
 * - 0 件のときは案内を出し、「解除」で戻せる
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { PromptLabView } from '../src/promptlab/PromptLabView'
import type { PromptLabClip } from '../src/promptlab/clipModel'

function day(year: number, month: number, date: number): number {
  return new Date(year, month - 1, date, 12, 0, 0).getTime()
}

const CLIPS: PromptLabClip[] = [
  {
    id: 'clip-a',
    name: 'batch-a / p01',
    title: 'batch-a / p01',
    thumbSrc: null,
    prompt: 'an adult woman with a bob',
    batch: 'batch-a',
    batchPath: 'X:/prompts/batch-a',
    faceSim: 0.62,
    modifiedMs: day(2026, 1, 10),
    durationMs: 3000,
    width: 576,
    height: 1024,
  },
  {
    id: 'clip-b',
    name: 'batch-a / p02',
    title: 'batch-a / p02',
    thumbSrc: null,
    prompt: 'ＡＤＵＬＴ woman in the rain',
    batch: 'batch-a',
    batchPath: 'X:/prompts/batch-a',
    faceSim: 0.85,
    modifiedMs: day(2026, 1, 20),
    durationMs: 6500,
    width: 1080,
    height: 1920,
  },
  {
    id: 'clip-c',
    name: 'batch-b / p01',
    title: 'batch-b / p01',
    thumbSrc: null,
    prompt: 'a quiet room',
    batch: 'batch-b',
    batchPath: 'X:/prompts/batch-b',
    faceSim: null,
    modifiedMs: null,
    durationMs: null,
    width: null,
    height: null,
  },
]

function clipPane(): HTMLElement {
  return screen.getByRole('region', { name: 'クリップ' })
}

function rowIds(): string[] {
  return [...clipPane().querySelectorAll('[data-prompt-media-id]')].map(
    (element) => element.getAttribute('data-prompt-media-id') ?? '',
  )
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#170 クリップ一覧の検索と絞り込み', () => {
  it('検索は全角半角・大小文字を吸収し、件数を「表示 / 全体」で出す', () => {
    render(<PromptLabView clips={CLIPS} />)
    expect(rowIds()).toEqual(['clip-b', 'clip-a', 'clip-c'])

    fireEvent.change(screen.getByLabelText('クリップを検索（プロンプト本文）'), {
      target: { value: 'ＡＤＵＬＴ' },
    })

    expect(rowIds()).toEqual(['clip-b', 'clip-a'])
    expect(within(clipPane()).getByText('2 / 3')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('検索をクリア'))
    expect(rowIds()).toHaveLength(3)
    expect(within(clipPane()).getByText('3')).toBeInTheDocument()
  })

  it('face_sim 0.8 以上を 1 操作で絞れる（件数表示つき）', () => {
    render(<PromptLabView clips={CLIPS} />)

    fireEvent.click(screen.getByLabelText('絞り込み条件を表示'))
    fireEvent.click(screen.getByLabelText('face_sim 0.8 以上'))

    expect(rowIds()).toEqual(['clip-b'])
    expect(within(clipPane()).getByText('1 / 3')).toBeInTheDocument()
    expect(screen.getByLabelText('face_sim 0.8 以上')).toHaveAttribute('aria-pressed', 'true')
  })

  it('バッチ・日付・長さ・解像度の条件を組み合わせられる', () => {
    render(<PromptLabView clips={CLIPS} />)

    fireEvent.change(screen.getByLabelText('バッチで絞り込み'), {
      target: { value: 'X:/prompts/batch-a' },
    })
    expect(rowIds()).toEqual(['clip-b', 'clip-a'])

    fireEvent.click(screen.getByLabelText('絞り込み条件を表示'))
    fireEvent.change(screen.getByLabelText('日付（から）'), {
      target: { value: '2026-01-15' },
    })
    expect(rowIds()).toEqual(['clip-b'])

    fireEvent.change(screen.getByLabelText('長さの下限（秒）'), { target: { value: '5' } })
    expect(rowIds()).toEqual(['clip-b'])

    fireEvent.change(screen.getByLabelText('解像度の下限（短辺 px）'), {
      target: { value: '1000' },
    })
    expect(rowIds()).toEqual(['clip-b'])
    expect(within(clipPane()).getByText('1 / 3')).toBeInTheDocument()
  })

  it('並び順を変えると行の順が変わる', () => {
    render(<PromptLabView clips={CLIPS} />)

    fireEvent.change(screen.getByLabelText('並べ替え'), { target: { value: 'oldest' } })
    expect(rowIds()).toEqual(['clip-a', 'clip-b', 'clip-c'])

    fireEvent.change(screen.getByLabelText('並べ替え'), { target: { value: 'name' } })
    expect(rowIds()).toEqual(['clip-a', 'clip-b', 'clip-c'])

    fireEvent.change(screen.getByLabelText('並べ替え'), { target: { value: 'faceSim' } })
    expect(rowIds()).toEqual(['clip-b', 'clip-a', 'clip-c'])
  })

  it('0 件なら案内を出し、解除で元に戻る', () => {
    render(<PromptLabView clips={CLIPS} />)

    fireEvent.change(screen.getByLabelText('クリップを検索（プロンプト本文）'), {
      target: { value: '一致しない語' },
    })

    expect(screen.getByText('条件に一致するクリップがありません')).toBeInTheDocument()
    expect(within(clipPane()).queryAllByRole('listitem')).toHaveLength(0)

    fireEvent.click(screen.getByLabelText('絞り込みを解除'))
    expect(rowIds()).toHaveLength(3)
    expect(within(clipPane()).getByText('3')).toBeInTheDocument()
  })

  it('条件は再マウント（再起動相当）後も復元される', () => {
    const first = render(<PromptLabView clips={CLIPS} />)

    fireEvent.change(screen.getByLabelText('クリップを検索（プロンプト本文）'), {
      target: { value: 'adult' },
    })
    fireEvent.change(screen.getByLabelText('並べ替え'), { target: { value: 'oldest' } })
    fireEvent.click(screen.getByLabelText('絞り込み条件を表示'))
    fireEvent.click(screen.getByLabelText('face_sim 0.7 以上'))
    expect(rowIds()).toEqual(['clip-b'])

    first.unmount()

    render(<PromptLabView clips={CLIPS} />)
    expect(screen.getByLabelText('クリップを検索（プロンプト本文）')).toHaveValue('adult')
    expect(screen.getByLabelText('並べ替え')).toHaveValue('oldest')
    fireEvent.click(screen.getByLabelText('絞り込み条件を表示'))
    expect(screen.getByLabelText('face_sim 0.7 以上')).toHaveAttribute('aria-pressed', 'true')
    expect(rowIds()).toEqual(['clip-b'])
    expect(within(clipPane()).getByText('1 / 3')).toBeInTheDocument()
  })
})
