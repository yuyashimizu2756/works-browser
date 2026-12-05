/**
 * #166: テイクの採用 / 却下。
 *
 * バッチごとの件数と、複数採用できること（排他にしないこと）を確認する。
 */
import { describe, expect, it } from 'vitest'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import {
  groupClipsByBatch,
  hasBatchHeader,
  nextTakeStatus,
} from '../src/promptlab/takes'

function clip(overrides: Partial<PromptLabClip> = {}): PromptLabClip {
  return {
    id: 'X:/prompts/batch-01/clips/p01_a.mp4',
    name: 'batch-01 / p01',
    thumbSrc: null,
    batch: 'batch-01',
    batchPath: 'X:/prompts/batch-01',
    takeId: 'p01',
    status: 'neutral',
    ...overrides,
  }
}

describe('#166 バッチごとの採用 / 却下', () => {
  it('バッチごとに件数を数え、走査順を保つ', () => {
    const groups = groupClipsByBatch([
      clip({ id: 'a', takeId: 'p01', status: 'adopted' }),
      clip({ id: 'b', takeId: 'p02', status: 'adopted' }),
      clip({ id: 'c', takeId: 'p03', status: 'rejected' }),
      clip({
        id: 'd',
        takeId: 'q01',
        batch: 'batch-02',
        batchPath: 'X:/prompts/batch-02',
        status: 'neutral',
      }),
    ])

    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({
      batch: 'batch-01',
      batchPath: 'X:/prompts/batch-01',
      adopted: 2,
      rejected: 1,
      neutral: 0,
    })
    expect(groups[0].clips.map((item) => item.takeId)).toEqual(['p01', 'p02', 'p03'])
    expect(groups[1]).toMatchObject({ batch: 'batch-02', adopted: 0, rejected: 0, neutral: 1 })
  })

  it('バッチ名が無いクリップには見出しを出さない', () => {
    const [group] = groupClipsByBatch([clip({ batch: undefined, batchPath: null })])
    expect(hasBatchHeader(group)).toBe(false)
    expect(hasBatchHeader(groupClipsByBatch([clip()])[0])).toBe(true)
  })

  it('採用は複数可（別の行の採用を解除しない）', () => {
    expect(nextTakeStatus('neutral', 'adopt')).toBe('adopted')
    expect(nextTakeStatus('rejected', 'adopt')).toBe('adopted')
    expect(nextTakeStatus('adopted', 'adopt')).toBe('neutral')
    expect(nextTakeStatus('neutral', 'reject')).toBe('rejected')
    expect(nextTakeStatus('adopted', 'reject')).toBe('rejected')
    expect(nextTakeStatus('rejected', 'reject')).toBe('neutral')
  })
})
