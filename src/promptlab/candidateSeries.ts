/**
 * #206: 候補ペインの「見た目 / セリフ」系列。
 *
 * 候補は `role = dialogue`（#205）だけをセリフ側へ分け、それ以外は
 * 見た目側として扱う。混在表示は作らない（混ざることが今回の不満の原因）。
 *
 * ドラッグ＆ドロップでは、どちらの一覧から掴んだかを dataTransfer にも
 * 載せ、採用先（本文ブロック / 音声枠）をドラッグ元で決める。
 */
import {
  CANDIDATE_CATEGORIES,
  candidateCategory,
  type CandidateCategory,
  type PromptCandidate,
} from './candidateModel'

export const CANDIDATE_SERIES = ['visual', 'dialogue'] as const

export type CandidateSeries = (typeof CANDIDATE_SERIES)[number]

export const CANDIDATE_SERIES_LABELS: Record<CandidateSeries, string> = {
  visual: '見た目',
  dialogue: 'セリフ',
}

/** ドラッグ元の系列を載せる dataTransfer の型。 */
export const CANDIDATE_SERIES_DRAG_TYPE = 'application/x-promptlab-candidate-series'

export function isCandidateSeries(value: unknown): value is CandidateSeries {
  return (
    typeof value === 'string' && (CANDIDATE_SERIES as readonly string[]).includes(value)
  )
}

export function parseCandidateSeries(value: unknown): CandidateSeries | null {
  return isCandidateSeries(value) ? value : null
}

/** 候補がどちらの系列か。`dialogue` だけをセリフ側にする。 */
export function candidateSeriesOf(
  candidate: Pick<PromptCandidate, 'role'>,
): CandidateSeries {
  return candidateCategory(candidate.role) === 'dialogue' ? 'dialogue' : 'visual'
}

/** 見た目側のカテゴリ（セリフを除く）。セリフ側はカテゴリチップを出さない。 */
export function candidateCategoriesFor(series: CandidateSeries): CandidateCategory[] {
  return series === 'dialogue'
    ? []
    : CANDIDATE_CATEGORIES.filter((category) => category !== 'dialogue')
}
