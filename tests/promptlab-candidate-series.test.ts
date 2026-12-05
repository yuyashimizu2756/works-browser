/**
 * #206: 候補の「見た目 / セリフ」系列。
 *
 * - `role = dialogue` だけをセリフ側へ分ける
 * - 見た目側のカテゴリ一覧に `dialogue` を出さない
 * - ドラッグ元の系列（dataTransfer）を読み取れる
 */
import { describe, expect, it } from 'vitest'
import {
  CANDIDATE_SERIES,
  CANDIDATE_SERIES_DRAG_TYPE,
  CANDIDATE_SERIES_LABELS,
  candidateCategoriesFor,
  candidateSeriesOf,
  isCandidateSeries,
  parseCandidateSeries,
} from '../src/promptlab/candidateSeries'
import { createCandidate, type CandidateRole } from '../src/promptlab/candidateModel'

function role(value: CandidateRole): { role: CandidateRole } {
  return { role: value }
}

describe('#206 候補の系列', () => {
  it('dialogue だけをセリフ側、それ以外は見た目側にする', () => {
    expect(CANDIDATE_SERIES).toEqual(['visual', 'dialogue'])
    expect(CANDIDATE_SERIES_LABELS).toEqual({ visual: '見た目', dialogue: 'セリフ' })
    expect(candidateSeriesOf(role('dialogue'))).toBe('dialogue')
    expect(candidateSeriesOf(role('light'))).toBe('visual')
    expect(candidateSeriesOf(role('audio'))).toBe('visual')
    expect(
      candidateSeriesOf(createCandidate({ text: '……ん……', role: 'dialogue', now: 1 })),
    ).toBe('dialogue')
  })

  it('見た目側のカテゴリから dialogue を除く', () => {
    const visual = candidateCategoriesFor('visual')
    expect(visual).not.toContain('dialogue')
    expect(visual).toContain('identity')
    expect(candidateCategoriesFor('dialogue')).toEqual([])
  })

  it('ドラッグ元の系列を読み取れる', () => {
    expect(parseCandidateSeries('visual')).toBe('visual')
    expect(parseCandidateSeries('dialogue')).toBe('dialogue')
    expect(parseCandidateSeries('other')).toBeNull()
    expect(parseCandidateSeries(undefined)).toBeNull()
    expect(isCandidateSeries('dialogue')).toBe(true)
    expect(CANDIDATE_SERIES_DRAG_TYPE).toBe('application/x-promptlab-candidate-series')
  })
})
