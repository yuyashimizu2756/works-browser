/**
 * サムネイルの状態表示（#42）。
 *
 * 「未生成 / 生成中 / 失敗」は色だけでなく**文字ラベル**でも示す。
 * 色覚に依存せず、ツールチップ（`title`）で理由も読めるようにする。
 *
 * 生成を始める条件（表示 ON のときだけ・#22）はここでは変えない。
 */
import type { ThumbState } from '../api'

/** タイル / カードに出す短いラベル。 */
export const THUMB_STATE_LABEL: Record<ThumbState, string> = {
  ready: '生成済み',
  pending: '未生成',
  failed: '失敗',
}

/** 状態のラベル（`ready` はバッジを出さないので主に pending / failed 用）。 */
export function thumbStateLabel(state: ThumbState): string {
  return THUMB_STATE_LABEL[state]
}

/** タイルのツールチップ。失敗時は理由（`thumb_error`）を添える。 */
export function thumbStateTooltip(state: ThumbState, error?: string | null): string {
  if (state === 'failed') {
    const reason = error?.trim()
    return reason ? `サムネイル生成に失敗しました: ${reason}` : 'サムネイル生成に失敗しました'
  }
  if (state === 'pending') return 'サムネイルはまだ生成されていません'
  return 'サムネイル生成済み'
}

/**
 * 作品カードのバッジ文字（不要なら `null`）。
 *
 * 例: `未生成 12 / 失敗 2`、生成中は `カバー生成中` を先頭に足す。
 * `pending` / `failed` が 0 なら何も出さない（レイアウトを動かさない）。
 */
export function workThumbBadge(input: {
  coverState: ThumbState
  coverGenerating: boolean
  pending: number
  failed: number
}): string | null {
  const parts: string[] = []
  if (input.coverGenerating) parts.push('カバー生成中')
  // カバーが未生成 / 失敗なら、それが件数に含まれていることはラベルで伝わる。
  if (input.pending > 0) parts.push(`未生成 ${input.pending}`)
  if (input.failed > 0) parts.push(`失敗 ${input.failed}`)
  if (parts.length === 0) return null
  return parts.join(' / ')
}

/** 作品カードのバッジのツールチップ。 */
export function workThumbTooltip(input: {
  coverState: ThumbState
  coverGenerating: boolean
  pending: number
  failed: number
}): string {
  const cover = input.coverGenerating
    ? 'カバーは生成中です'
    : input.coverState === 'failed'
      ? 'カバーの生成に失敗しています'
      : input.coverState === 'pending'
        ? 'カバーはまだ生成されていません'
        : 'カバーは生成済みです'
  return `${cover}\n未生成 ${input.pending} 件 / 失敗 ${input.failed} 件`
}

/** ツールバーの内訳（生成済み / 未生成 / 生成中 / 失敗）。 */
export function thumbStatusBreakdown(input: {
  ready: number
  pending: number
  inFlight: number
  failed: number
}): string {
  return [
    `生成済み ${input.ready}`,
    `未生成 ${input.pending}`,
    `生成中 ${input.inFlight}`,
    `失敗 ${input.failed}`,
  ].join(' / ')
}
