/**
 * #166: 工房の行から採用 / 却下を記録し、バッチごとに一括退避・取り消しできる。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../src/api'
import type { PromptScanSummary, RetreatResult, TakeStatus } from '../src/api'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { PromptLabView } from '../src/promptlab/PromptLabView'
import { resetPromptScanForTests } from '../src/promptlab/promptScan'

const BATCH = 'X:/prompts/batch-01'

function clip(overrides: Partial<PromptLabClip> = {}): PromptLabClip {
  return {
    id: `${BATCH}/clips/p01_a.mp4`,
    name: 'batch-01 / p01',
    title: 'batch-01 / p01',
    thumbSrc: null,
    batch: 'batch-01',
    batchPath: BATCH,
    takeId: 'p01',
    status: 'neutral',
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

function retreatResult(): RetreatResult {
  return {
    op: '1',
    moved: [{ id: 'p02', from: 'clips/p02_a.mp4', to: 'clips/_old/p02_a.mp4' }],
    skipped: [],
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  resetPromptScanForTests()
  vi.spyOn(api, 'scanPromptRoots').mockResolvedValue(emptyScan())
})

describe('#166 テイクの採用 / 却下と一括退避', () => {
  it('バッチ見出しに採用◯ / 却下◯を出し、行から状態を保存する', async () => {
    const setStatus = vi
      .spyOn(api, 'setTakeStatus')
      .mockResolvedValue('adopted' satisfies TakeStatus)

    render(
      <PromptLabView
        clips={[
          clip({ status: 'adopted' }),
          clip({
            id: `${BATCH}/clips/p02_a.mp4`,
            name: 'batch-01 / p02',
            title: 'batch-01 / p02',
            takeId: 'p02',
            status: 'rejected',
          }),
        ]}
      />,
    )

    const counts = document.querySelector('[data-promptlab-take-counts]')
    expect(counts).toHaveTextContent('採用 1')
    expect(counts).toHaveTextContent('却下 1')

    fireEvent.click(screen.getByRole('button', { name: '「batch-01 / p02」を採用' }))

    await waitFor(() =>
      expect(setStatus).toHaveBeenCalledWith(BATCH, 'p02', 'adopted'),
    )
    expect(screen.getByRole('status')).toHaveTextContent('「batch-01 / p02」を採用にしました')
  })

  it('「却下をすべてまとめて退避」で API を呼び、1 段階の取り消しを出す', async () => {
    const retreat = vi
      .spyOn(api, 'retreatRejectedTakes')
      .mockResolvedValue(retreatResult())
    const undo = vi.spyOn(api, 'undoRetreat').mockResolvedValue(retreatResult())

    render(
      <PromptLabView
        clips={[
          clip(),
          clip({
            id: `${BATCH}/clips/p02_a.mp4`,
            name: 'batch-01 / p02',
            title: 'batch-01 / p02',
            takeId: 'p02',
            status: 'rejected',
          }),
        ]}
      />,
    )

    fireEvent.click(
      screen.getByRole('button', { name: '「batch-01」の却下をすべてまとめて退避' }),
    )

    await waitFor(() => expect(retreat).toHaveBeenCalledWith(BATCH))
    expect(screen.getByRole('status')).toHaveTextContent(
      '「batch-01」の却下 1 本を clips/_old へ退避しました',
    )

    fireEvent.click(screen.getByRole('button', { name: '退避を取り消す' }))

    await waitFor(() => expect(undo).toHaveBeenCalledWith(BATCH))
    expect(screen.getByRole('status')).toHaveTextContent('退避を 1 本取り消しました')
    expect(screen.queryByRole('button', { name: '退避を取り消す' })).toBeNull()
  })
})
