/**
 * #165: 生成結果パネルから 2 本を選んで比較ビューを開き、その場で採用する。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../src/api'
import type { PromptScanSummary, TakeStatus } from '../src/api'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { PromptLabView } from '../src/promptlab/PromptLabView'
import { resetPromptScanForTests } from '../src/promptlab/promptScan'

const BATCH = 'X:/prompts/batch-01'
const CLIP_A = `${BATCH}/clips/p01_a.mp4`
const CLIP_B = `${BATCH}/clips/p02_a.mp4`

function clip(overrides: Partial<PromptLabClip> = {}): PromptLabClip {
  return {
    id: CLIP_A,
    name: 'batch-01 / p01',
    title: 'batch-01 / p01',
    thumbSrc: null,
    path: CLIP_A,
    clipPath: CLIP_A,
    batch: 'batch-01',
    batchPath: BATCH,
    takeId: 'p01',
    status: 'neutral',
    seed: 111,
    createdAt: new Date(2026, 11, 4, 14, 5).getTime(),
    ...overrides,
  }
}

function emptyScan(): PromptScanSummary {
  return {
    roots: [],
    totals: {
      batches: 0,
      items: 0,
      prompts: 0,
      clips: 0,
      with_ref: 0,
      with_face_sim: 0,
      missing_prompts: 0,
      missing_clips: 0,
      empty_prompts: 0,
    },
    missing_roots: 0,
    duration_ms: 0,
    errors: [],
    entries: [],
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  resetPromptScanForTests()
  vi.spyOn(api, 'scanPromptRoots').mockResolvedValue(emptyScan())
})

describe('#165 生成結果パネルからの比較', () => {
  it('2 本を選ぶと比較ビューが開き、タイルの情報と採用を扱える', async () => {
    const setStatus = vi
      .spyOn(api, 'setTakeStatus')
      .mockResolvedValue('adopted' satisfies TakeStatus)

    render(
      <PromptLabView
        clips={[
          clip({ status: 'adopted' }),
          clip({
            id: CLIP_B,
            name: 'batch-01 / p02',
            title: 'batch-01 / p02',
            path: CLIP_B,
            clipPath: CLIP_B,
            takeId: 'p02',
            seed: 222,
          }),
        ]}
        takes={[
          { id: 'take-1', name: 'take 1', thumbSrc: null, path: CLIP_A },
          { id: 'take-2', name: 'take 2', thumbSrc: null, path: CLIP_B },
        ]}
      />,
    )

    const open = screen.getByRole('button', { name: '比較ビューを開く' })
    expect(open).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '「take 1」を比較に追加' }))
    fireEvent.click(screen.getByRole('button', { name: '「take 2」を比較に追加' }))

    expect(screen.getByText('比較 2 / 4')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '比較ビューを開く' }))

    const view = screen.getByRole('region', { name: 'テイク比較' })
    expect(within(view).getByText('seed 111')).toBeInTheDocument()
    expect(within(view).getByText('seed 222')).toBeInTheDocument()
    expect(within(view).getAllByText('生成 12/4 14:05')).toHaveLength(2)
    // 採用済みのテイクは押せない（二重保存しない）。
    expect(within(view).getByRole('button', { name: '「take 1」は採用済み' })).toBeDisabled()

    fireEvent.click(within(view).getByRole('button', { name: '「take 2」を採用' }))

    await waitFor(() => expect(setStatus).toHaveBeenCalledWith(BATCH, 'p02', 'adopted'))
    expect(screen.getByRole('status')).toHaveTextContent('「take 2」を採用にしました')

    fireEvent.click(within(view).getByRole('button', { name: '比較を閉じる' }))
    expect(screen.queryByRole('region', { name: 'テイク比較' })).toBeNull()
  })

  it('4 本で打ち止め（5 本目は追加できない）', () => {
    const clips = [1, 2, 3, 4, 5].map((number) =>
      clip({
        id: `${BATCH}/clips/p0${number}_a.mp4`,
        name: `batch-01 / p0${number}`,
        path: `${BATCH}/clips/p0${number}_a.mp4`,
        clipPath: `${BATCH}/clips/p0${number}_a.mp4`,
        takeId: `p0${number}`,
      }),
    )

    render(
      <PromptLabView
        clips={clips}
        takes={clips.map((entry, index) => ({
          id: `take-${index + 1}`,
          name: `take ${index + 1}`,
          thumbSrc: null,
          path: entry.path,
        }))}
      />,
    )

    for (let number = 1; number <= 4; number += 1) {
      fireEvent.click(screen.getByRole('button', { name: `「take ${number}」を比較に追加` }))
    }
    expect(screen.getByText('比較 4 / 4')).toBeInTheDocument()

    const fifth = screen.getByRole('button', { name: '「take 5」を比較に追加' })
    expect(fifth).toBeDisabled()
  })
})
