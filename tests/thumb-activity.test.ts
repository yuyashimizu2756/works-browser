/**
 * #53: サムネイル非表示中の進捗表示の純粋ロジック。
 *
 * - ラベルは「サムネ 45 / 361」の形で、対象 0 件なら null
 * - 開始直後はイベントが無いので `thumb_status` の未生成件数を使う
 * - ポーリングは 5 秒。非アクティブ時は 30 秒に延ばす（過剰に叩かない）
 */
import { describe, expect, it } from 'vitest'
import type { ThumbProgress, ThumbQueueStats } from '../src/api'
import {
  THUMB_POLL_HIDDEN_INTERVAL_MS,
  THUMB_POLL_INTERVAL_MS,
  thumbActivityActive,
  thumbActivityCounts,
  thumbActivityLabel,
  thumbActivityTooltip,
  thumbPollInterval,
} from '../src/lib/thumbActivity'

const queue: ThumbQueueStats = { pending: 361, ready: 957, total: 1318 }

describe('thumbActivity（#53）', () => {
  it('生成中だけアクティブになる', () => {
    expect(thumbActivityActive({ generating: false, progress: null })).toBe(false)
    expect(thumbActivityActive({ generating: true, progress: null })).toBe(true)
    expect(
      thumbActivityActive({
        generating: false,
        progress: { done: 1, total: 2, in_flight: [] },
      }),
    ).toBe(true)
  })

  it('開始直後は未生成件数を対象として 0 から数える', () => {
    expect(thumbActivityCounts({ queue }, null)).toEqual({ done: 0, total: 361 })
  })

  it('イベントが来たらその回の done / total を使う', () => {
    const progress: ThumbProgress = { done: 45, total: 361, in_flight: [1, 2] }
    expect(thumbActivityCounts({ queue }, progress)).toEqual({ done: 45, total: 361 })
  })

  it('ラベルは処理済み / 対象。0 件なら出さない', () => {
    expect(thumbActivityLabel(45, 361)).toBe('サムネ 45 / 361')
    expect(thumbActivityLabel(0, 1200)).toBe('サムネ 0 / 1,200')
    expect(thumbActivityLabel(45, 0)).toBeNull()
    expect(thumbActivityLabel(45, Number.NaN)).toBeNull()
  })

  it('ツールチップに未生成・生成中・失敗・並列数を出す', () => {
    const tooltip = thumbActivityTooltip({
      done: 45,
      total: 361,
      pending: 316,
      inFlight: 2,
      failed: 3,
      parallelism: 8,
    })
    expect(tooltip).toContain('45 / 361')
    expect(tooltip).toContain('未生成 316')
    expect(tooltip).toContain('生成中 2')
    expect(tooltip).toContain('失敗 3')
    expect(tooltip).toContain('並列 8')
  })

  it('ポーリングは 5 秒、非アクティブ時は 30 秒に延ばす', () => {
    expect(THUMB_POLL_INTERVAL_MS).toBe(5000)
    expect(thumbPollInterval('visible')).toBe(5000)
    expect(thumbPollInterval('hidden')).toBe(30000)
    expect(THUMB_POLL_HIDDEN_INTERVAL_MS).toBeGreaterThanOrEqual(THUMB_POLL_INTERVAL_MS * 2)
  })
})
