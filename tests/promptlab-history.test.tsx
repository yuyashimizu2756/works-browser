/**
 * #169: 生成履歴ペイン。
 *
 * - 状態（成功 / 失敗 / 中止）をバッジで出す
 * - フィルタを押すと親へ状態を渡す
 * - 行を押すと当時のプロンプトを開く
 * - 失敗した行だけ「同じ設定で再試行」を出す
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { H3HistoryEntry } from '../src/api'
import { H3HistoryPanel } from '../src/promptlab/H3HistoryPanel'
import { promptCompositionFromText } from '../src/promptlab/composition'

function entry(overrides: Partial<H3HistoryEntry> = {}): H3HistoryEntry {
  return {
    id: 1,
    job_id: 'job_1',
    started_at: new Date(2026, 11, 5, 10, 30).getTime(),
    finished_at: new Date(2026, 11, 5, 10, 31).getTime(),
    status: 'success',
    duration_ms: 62_000,
    prompt: 'a woman walks through the rain',
    negative: 'blurry',
    params: { width: 576, height: 864, frames: 124, steps: 4, seed: 42, demo: false },
    output_path: 'job_1/take.mp4',
    error: null,
    ...overrides,
  }
}

const FAILED = entry({
  id: 2,
  job_id: 'job_2',
  status: 'error',
  prompt: 'a man runs',
  output_path: null,
  error: 'ComfyUI に接続できません',
})

function renderPanel(entries: H3HistoryEntry[], overrides: Record<string, unknown> = {}) {
  const props = {
    entries,
    filter: 'all' as const,
    onFilterChange: vi.fn(),
    query: '',
    onQueryChange: vi.fn(),
    onOpenPrompt: vi.fn(),
    onRetry: vi.fn(),
    onRefresh: vi.fn(),
    ...overrides,
  }
  return { ...props, ...render(<H3HistoryPanel {...props} />) }
}

describe('#169 生成履歴', () => {
  it('成功・失敗・中止を並べ、プロンプトと所要時間を出す', () => {
    const { container } = renderPanel([
      FAILED,
      entry({ id: 3, job_id: 'job_3', status: 'canceled', prompt: 'a dog sleeps' }),
      entry(),
    ])

    expect(container.querySelector('[data-history-status="success"]')).not.toBeNull()
    expect(container.querySelector('[data-history-status="error"]')).not.toBeNull()
    expect(container.querySelector('[data-history-status="canceled"]')).not.toBeNull()
    expect(screen.getByText('a woman walks through the rain')).toBeInTheDocument()
    expect(screen.getByText('ComfyUI に接続できません')).toBeInTheDocument()
    expect(screen.getAllByText(/所要 1:02/).length).toBeGreaterThan(0)
    expect(screen.getAllByText('576×864 / 124f / 4 steps').length).toBeGreaterThan(0)
  })

  it('状態フィルタを押すと親へ渡す', () => {
    const props = renderPanel([entry()])

    fireEvent.click(screen.getByRole('button', { name: '失敗' }))
    expect(props.onFilterChange).toHaveBeenCalledWith('error')

    fireEvent.click(screen.getByRole('button', { name: '中止' }))
    expect(props.onFilterChange).toHaveBeenCalledWith('canceled')
  })

  it('行を押すと当時のプロンプトを開く', () => {
    const props = renderPanel([entry()])

    fireEvent.click(
      screen.getByRole('button', { name: '履歴 job_1 のプロンプトを開く' }),
    )
    expect(props.onOpenPrompt).toHaveBeenCalledWith(entry())
  })

  it('失敗した行だけ同じ設定で再試行できる', () => {
    const props = renderPanel([FAILED, entry()])

    expect(screen.getAllByRole('button', { name: /同じ設定で再試行/ })).toHaveLength(1)
    fireEvent.click(
      screen.getByRole('button', { name: 'job_2 を同じ設定で再試行' }),
    )
    expect(props.onRetry).toHaveBeenCalledWith(FAILED)
  })

  it('検索語は親へ渡し、空なら案内を出す', () => {
    const props = renderPanel([])

    fireEvent.change(screen.getByRole('searchbox', { name: '履歴のプロンプトを検索' }), {
      target: { value: 'woman' },
    })
    expect(props.onQueryChange).toHaveBeenCalledWith('woman')
    expect(screen.getByText('履歴はまだありません')).toBeInTheDocument()
  })

  it('DEMO と更新ボタンを出す', () => {
    const props = renderPanel([
      entry({
        status: 'canceled',
        params: { width: 576, height: 864, frames: 124, steps: 4, seed: 1, demo: true },
      }),
    ])

    expect(screen.getByText('DEMO')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '履歴を更新' }))
    expect(props.onRefresh).toHaveBeenCalled()
  })

  it('履歴のプロンプトとネガティブを構成へ戻す', () => {
    const composition = promptCompositionFromText('a woman\nb man', 'blurry, lowres')

    expect(composition.adopted.map((chip) => chip.text)).toEqual(['a woman', 'b man'])
    expect(composition.negative.map((chip) => chip.text)).toEqual(['blurry', 'lowres'])
    expect(promptCompositionFromText('a woman').negative).toEqual([])
  })
})
