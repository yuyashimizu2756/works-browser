import { describe, expect, it } from 'vitest'
import type { H3Job } from '../src/api'
import {
  H3_DEFAULT_HEIGHT,
  H3_DEFAULT_WIDTH,
  clampInt,
  formatDurationMs,
  formatElapsed,
  h3Percent,
  isH3Busy,
  randomSeed,
  takeSrc,
  takeTimestamp,
} from '../src/lib/h3'
import { composePromptText } from '../src/promptlab/H3GenerationPanel'

function job(overrides: Partial<H3Job> = {}): H3Job {
  return {
    id: 'job_1',
    prompt_id: null,
    state: 'running',
    phase: 'running',
    progress: 33,
    stage: 'サンプリング',
    queue_ahead: null,
    step: null,
    step_total: null,
    node: null,
    node_name: null,
    node_index: null,
    node_total: null,
    cached_count: 0,
    queue_remaining: null,
    queue_total: null,
    elapsed_secs: 12,
    eta_secs: null,
    error: null,
    demo: true,
    positive: 'a',
    negative: '',
    width: H3_DEFAULT_WIDTH,
    height: H3_DEFAULT_HEIGHT,
    frames: 124,
    steps: 4,
    seed: 1,
    results: [],
    created_at: 0,
    finished_at: null,
    ...overrides,
  }
}

describe('H3 生成の表示（#123）', () => {
  it('進捗は 0–100 に丸め、実行中だけ busy にする', () => {
    expect(h3Percent(job({ progress: 42.4 }))).toBe(42)
    expect(h3Percent(job({ progress: 140 }))).toBe(100)
    expect(h3Percent(job({ progress: -5 }))).toBe(0)
    expect(h3Percent(null)).toBe(0)

    expect(isH3Busy(job({ state: 'queued' }))).toBe(true)
    expect(isH3Busy(job({ state: 'running' }))).toBe(true)
    for (const state of ['done', 'cancelled', 'error'] as const) {
      expect(isH3Busy(job({ state }))).toBe(false)
    }
    expect(isH3Busy(null)).toBe(false)
  })

  it('経過と残りは m:ss で出す', () => {
    expect(formatElapsed(0)).toBe('0:00')
    expect(formatElapsed(83)).toBe('1:23')
    expect(formatElapsed(3_725)).toBe('62:05')
    expect(formatElapsed(null)).toBe('—')
    expect(formatElapsed(-1)).toBe('—')
  })

  it('#169: 履歴の所要時間はミリ秒から m:ss にする', () => {
    expect(formatDurationMs(0)).toBe('0:00')
    expect(formatDurationMs(62_400)).toBe('1:02')
    expect(formatDurationMs(125_000)).toBe('2:05')
    expect(formatDurationMs(null)).toBe('—')
    expect(formatDurationMs(-1)).toBe('—')
  })

  it('数値入力は範囲に丸め、空は既定値にする', () => {
    expect(clampInt('576', 64, 4096, 576)).toBe(576)
    expect(clampInt('99999', 64, 4096, 576)).toBe(4096)
    expect(clampInt('0', 1, 1000, 124)).toBe(1)
    expect(clampInt('', 1, 1000, 124)).toBe(124)
    expect(clampInt('abc', 1, 1000, 124)).toBe(124)
    expect(clampInt(12.6, 1, 100, 4)).toBe(13)
  })

  it('seed は 1 以上 2^31-1 以下', () => {
    for (let index = 0; index < 20; index += 1) {
      const seed = randomSeed()
      expect(seed).toBeGreaterThanOrEqual(1)
      expect(seed).toBeLessThan(2_147_483_648)
    }
  })

  it('Tauri の外では結果 URL を作らない', () => {
    expect(takeSrc('job_1/a.mp4')).toBeNull()
    expect(takeSrc(null)).toBeNull()
  })

  it('テイクの日時は短い月日と時刻', () => {
    const at = new Date(2026, 11, 4, 14, 5).getTime()
    expect(takeTimestamp(at)).toBe('12/4 14:05')
    expect(takeTimestamp(0)).toBe('—')
  })

  it('構成のチップを weight 付きの 1 本のプロンプトにする', () => {
    expect(
      composePromptText([
        { text: 'a woman', role: 'identity', weight: 1.25 },
        { text: 'camera pans', role: 'camera', weight: 1 },
      ]),
    ).toBe('(a woman:1.25) camera pans')
    expect(composePromptText([])).toBe('')
    expect(
      composePromptText([{ text: 'blurry', role: 'action', weight: 1 }], ', '),
    ).toBe('blurry')
  })
})
