import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { H3Result } from '../src/api'
import { TakeList } from '../src/promptlab/TakeList'

const TAKE: H3Result = {
  id: 'a_woman_walks',
  job_id: 'job_1',
  file_name: 'a_woman_walks_00001_.mp4',
  rel_path: '20261205_a/clips/a_woman_walks_00001_.mp4',
  path: 'X:/out/lab/20261205_a/clips/a_woman_walks_00001_.mp4',
  bytes: 1024,
  label: 'take 1',
  at: 0,
  batch: '20261205_a',
  prompt_path: 'X:/out/lab/20261205_a/prompts/a_woman_walks.txt',
}

describe('#155 生成結果からプロンプトを開く', () => {
  it('行のボタンでこのテイクを親へ渡す', () => {
    const onOpenPrompt = vi.fn()
    render(<TakeList results={[TAKE]} onOpenPrompt={onOpenPrompt} />)

    fireEvent.click(
      screen.getByRole('button', { name: '「take 1」のプロンプトを工房で開く' }),
    )

    expect(onOpenPrompt).toHaveBeenCalledWith(TAKE)
    expect(screen.getByText('バッチ 20261205_a')).toBeInTheDocument()
  })

  it('渡されなければボタンを出さない', () => {
    render(<TakeList results={[TAKE]} />)
    expect(
      screen.queryByRole('button', { name: '「take 1」のプロンプトを工房で開く' }),
    ).toBeNull()
  })

  it('フラット形式（prompt_path なし）はボタンを出さない', () => {
    render(
      <TakeList
        results={[{ ...TAKE, batch: null, prompt_path: null, rel_path: 'job_1/take.mp4' }]}
        onOpenPrompt={() => undefined}
      />,
    )
    expect(
      screen.queryByRole('button', { name: '「take 1」のプロンプトを工房で開く' }),
    ).toBeNull()
  })
})
