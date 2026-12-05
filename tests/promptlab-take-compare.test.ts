/**
 * #165: テイク比較の純粋ロジック。
 *
 * 選択上限・同期のしきい値・コマ送り・A/B・パス解析を確認する。
 */
import { describe, expect, it } from 'vitest'
import type { H3Result } from '../src/api'
import {
  FRAME_STEP_SECONDS,
  MAX_COMPARE_TAKES,
  MIN_COMPARE_TAKES,
  SYNC_DRIFT_SECONDS,
  batchPathFromPromptPath,
  compareTakeFromResult,
  driftSeconds,
  formatSeed,
  needsSync,
  nextAbKey,
  parsePromptPath,
  stepTime,
  syncTarget,
  takeIdFromPromptPath,
  toggleCompareId,
} from '../src/promptlab/takeCompare'

function result(overrides: Partial<H3Result> = {}): H3Result {
  return {
    id: 'batch-01/p01',
    job_id: 'job_1',
    file_name: 'p01_00001_.mp4',
    rel_path: 'batch-01/clips/p01_00001_.mp4',
    path: 'X:/out/batch-01/clips/p01_00001_.mp4',
    bytes: 1024,
    label: 'take 1',
    at: new Date(2026, 11, 4, 14, 5).getTime(),
    batch: 'batch-01',
    prompt_path: 'X:/out/batch-01/prompts/p01.txt',
    seed: 12345,
    ...overrides,
  }
}

describe('#165 比較の選択', () => {
  it('2〜4 本まで選べ、4 本を超える追加は止める', () => {
    expect(MIN_COMPARE_TAKES).toBe(2)
    expect(MAX_COMPARE_TAKES).toBe(4)

    let state = toggleCompareId([], 'a')
    expect(state).toEqual({ ids: ['a'], blocked: false })
    state = toggleCompareId(state.ids, 'b')
    state = toggleCompareId(state.ids, 'c')
    state = toggleCompareId(state.ids, 'd')
    expect(state.ids).toEqual(['a', 'b', 'c', 'd'])

    const blocked = toggleCompareId(state.ids, 'e')
    expect(blocked.blocked).toBe(true)
    expect(blocked.ids).toEqual(['a', 'b', 'c', 'd'])

    // 選ばれているものを外すのは上限中でもできる。
    const removed = toggleCompareId(state.ids, 'b')
    expect(removed).toEqual({ ids: ['a', 'c', 'd'], blocked: false })
  })
})

describe('#165 シーク同期', () => {
  it('0.15 秒以内なら触らず、超えたら master の位置へ合わせる', () => {
    expect(SYNC_DRIFT_SECONDS).toBe(0.15)
    expect(needsSync(2, 2.15)).toBe(false)
    expect(needsSync(2, 2.16)).toBe(true)
    expect(syncTarget(2, 2.1)).toBeNull()
    expect(syncTarget(2, 2.3)).toBe(2)
    expect(driftSeconds(2, 1.5)).toBe(0.5)
    expect(driftSeconds(Number.NaN, 1)).toBe(Number.POSITIVE_INFINITY)
  })

  it('コマ送りは尺と 0 の範囲に丸める', () => {
    expect(stepTime(1, 1)).toBeCloseTo(1 + FRAME_STEP_SECONDS)
    expect(stepTime(1, -1)).toBeCloseTo(1 - FRAME_STEP_SECONDS)
    expect(stepTime(0, -1)).toBe(0)
    expect(stepTime(4.99, 1, 5)).toBe(5)
    expect(stepTime(Number.NaN, 1)).toBeCloseTo(FRAME_STEP_SECONDS)
  })

  it('A/B フリップは端で先頭へ戻る', () => {
    expect(nextAbKey(['a', 'b'], 'a')).toBe('b')
    expect(nextAbKey(['a', 'b'], 'b')).toBe('a')
    expect(nextAbKey(['a', 'b'], null)).toBe('a')
    expect(nextAbKey([], 'a')).toBeNull()
  })
})

describe('#165 比較タイルの情報', () => {
  it('Windows / POSIX の prompts パスからバッチと id を読む', () => {
    expect(parsePromptPath('C:\\out\\batch-01\\prompts\\p01.txt')).toEqual({
      batchPath: 'C:\\out\\batch-01',
      takeId: 'p01',
    })
    expect(parsePromptPath('/mnt/out/batch-01/prompts/p01.txt')).toEqual({
      batchPath: '/mnt/out/batch-01',
      takeId: 'p01',
    })
    expect(takeIdFromPromptPath('C:/out/batch-01/prompts/p01.txt')).toBe('p01')
    expect(batchPathFromPromptPath('C:/out/batch-01/prompts/p01.txt')).toBe('C:/out/batch-01')
    expect(parsePromptPath('C:/out/batch-01/clips/p01.mp4')).toBeNull()
    expect(parsePromptPath(null)).toBeNull()
  })

  it('seed は表示でき、無いときは —', () => {
    expect(formatSeed(12345)).toBe('seed 12345')
    expect(formatSeed(null)).toBe('seed —')
    expect(formatSeed(0)).toBe('seed —')
  })

  it('生成結果から seed / 生成時刻 / 採用状態を引き継ぐ', () => {
    const take = compareTakeFromResult(result(), {
      id: 'clip',
      name: 'batch-01 / p01',
      thumbSrc: null,
      status: 'adopted',
      batchPath: 'X:/out/batch-01',
      takeId: 'p01',
    })

    expect(take.key).toBe('result:batch-01/p01')
    expect(take.seed).toBe(12345)
    expect(take.status).toBe('adopted')
    expect(take.at).toBe(new Date(2026, 11, 4, 14, 5).getTime())
    expect(take.batchPath).toBe('X:/out/batch-01')
    expect(take.takeId).toBe('p01')
    // Tauri の外では URL を作らない。
    expect(take.src).toBeNull()
  })

  it('index.json の情報が無い結果でもプロンプトパスから採用先を出せる', () => {
    const take = compareTakeFromResult(result({ seed: undefined }))
    expect(take.seed).toBeNull()
    expect(take.status).toBe('neutral')
    expect(take.batchPath).toBe('X:/out/batch-01')
    expect(take.takeId).toBe('p01')
  })
})
