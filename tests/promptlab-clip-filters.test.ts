/**
 * #170: クリップ一覧の絞り込み・並べ替え・検索の純関数。
 *
 * - 条件の組み合わせ（バッチ / 日付 / 長さ / 解像度 / face_sim / 検索）
 * - 0 件・空条件
 * - 情報が無いクリップの扱い
 * - 保存 → 復元（壊れた値は既定へ）
 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import {
  CLIP_FILTER_STORAGE_KEY,
  clipBatchOptions,
  clipDateKey,
  clipFilterCount,
  defaultClipFilters,
  filterAndSortClips,
  hasActiveClipFilters,
  matchesClipFilters,
  parseClipFilters,
  readClipFilters,
  saveClipFilters,
  serializeClipFilters,
  sortClips,
  type ClipFilters,
} from '../src/promptlab/clipFilters'

/** 2026-01-15 12:00（ローカル）。日付の比較はローカル日付で行う。 */
function day(year: number, month: number, date: number): number {
  return new Date(year, month - 1, date, 12, 0, 0).getTime()
}

function clip(overrides: Partial<PromptLabClip> = {}): PromptLabClip {
  return {
    id: 'clip-1',
    name: 'batch / p01',
    title: 'batch / p01',
    thumbSrc: null,
    prompt: 'an adult woman with a bob',
    batch: 'batch',
    batchPath: 'C:/prompts/batch',
    faceSim: 0.5,
    modifiedMs: day(2026, 1, 15),
    durationMs: 3000,
    width: 576,
    height: 1024,
    ...overrides,
  }
}

const SAMPLE: PromptLabClip[] = [
  clip({
    id: 'a',
    title: 'batch / p01',
    name: 'batch / p01',
    batch: 'batch',
    batchPath: 'C:/prompts/batch',
    prompt: 'an adult woman with a bob',
    faceSim: 0.62,
    modifiedMs: day(2026, 1, 10),
    durationMs: 3000,
    width: 576,
    height: 1024,
  }),
  clip({
    id: 'b',
    title: 'batch / p02',
    name: 'batch / p02',
    prompt: 'ＡＤＵＬＴ woman in the rain',
    faceSim: 0.85,
    modifiedMs: day(2026, 1, 20),
    durationMs: 6500,
    width: 1080,
    height: 1920,
  }),
  clip({
    id: 'c',
    title: 'other / p01',
    name: 'other / p01',
    batch: 'other',
    batchPath: 'C:/prompts/other',
    prompt: 'a quiet room',
    faceSim: null,
    modifiedMs: null,
    durationMs: null,
    width: null,
    height: null,
  }),
]

function filtered(filters: Partial<ClipFilters>): PromptLabClip[] {
  return filterAndSortClips(SAMPLE, { ...defaultClipFilters(), ...filters })
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#170 クリップの絞り込み', () => {
  it('空条件は全件・既定は新しい順', () => {
    const filters = defaultClipFilters()
    expect(filters.sort).toBe('newest')
    expect(hasActiveClipFilters(filters)).toBe(false)
    expect(clipFilterCount(filters)).toBe(0)
    expect(filtered({}).map((item) => item.id)).toEqual(['b', 'a', 'c'])
  })

  it('検索はプロンプト本文の部分一致で、全角半角・大小文字を吸収する', () => {
    expect(filtered({ search: 'adult' }).map((item) => item.id)).toEqual(['b', 'a'])
    expect(filtered({ search: 'ＡＤＵＬＴ' }).map((item) => item.id)).toEqual(['b', 'a'])
    expect(filtered({ search: '  adu  ' }).map((item) => item.id)).toEqual(['b', 'a'])
    expect(filtered({ search: 'rain' }).map((item) => item.id)).toEqual(['b'])
    expect(filtered({ search: '一致しない語' })).toEqual([])
  })

  it('バッチで絞り込める（パスの区切り・大小文字は吸収）', () => {
    expect(filtered({ batchPath: 'c:/PROMPTS/batch/' }).map((item) => item.id)).toEqual([
      'b',
      'a',
    ])
    expect(filtered({ batchPath: 'C:/prompts/other' }).map((item) => item.id)).toEqual(['c'])
    expect(filtered({ batchPath: 'C:/prompts/missing' })).toEqual([])
  })

  it('日付範囲は両端を含み、更新日時が無いクリップは条件付きで外れる', () => {
    expect(filtered({ dateFrom: '2026-01-15' }).map((item) => item.id)).toEqual(['b'])
    expect(filtered({ dateTo: '2026-01-15' }).map((item) => item.id)).toEqual(['a'])
    expect(
      filtered({ dateFrom: '2026-01-10', dateTo: '2026-01-20' }).map((item) => item.id),
    ).toEqual(['b', 'a'])
    expect(filtered({ dateFrom: '2026-02-01' })).toEqual([])
  })

  it('長さの以上・以下で絞り込める', () => {
    expect(filtered({ minSeconds: 5 }).map((item) => item.id)).toEqual(['b'])
    expect(filtered({ maxSeconds: 5 }).map((item) => item.id)).toEqual(['a'])
    expect(filtered({ minSeconds: 3, maxSeconds: 7 }).map((item) => item.id)).toEqual([
      'b',
      'a',
    ])
    expect(filtered({ minSeconds: 100 })).toEqual([])
  })

  it('解像度は短辺で比べる（縦横どちらでも同じ基準）', () => {
    expect(filtered({ minShortSide: 600 }).map((item) => item.id)).toEqual(['b'])
    expect(filtered({ maxShortSide: 600 }).map((item) => item.id)).toEqual(['a'])
    expect(filtered({ minShortSide: 1000 }).map((item) => item.id)).toEqual(['b'])
  })

  it('face_sim は 0.8 以上を 1 操作で絞れる', () => {
    expect(filtered({ minFaceSim: 0.8 }).map((item) => item.id)).toEqual(['b'])
    expect(filtered({ maxFaceSim: 0.7 }).map((item) => item.id)).toEqual(['a'])
    expect(filtered({ minFaceSim: 0.6, maxFaceSim: 0.7 }).map((item) => item.id)).toEqual(['a'])
  })

  it('検索とほかの条件を組み合わせても壊れない', () => {
    expect(
      filtered({ search: 'adult', minFaceSim: 0.8, minSeconds: 5 }).map((item) => item.id),
    ).toEqual(['b'])
    expect(
      filtered({ search: 'adult', batchPath: 'C:/prompts/other' }),
    ).toEqual([])
  })

  it('情報が無い項目は、その条件を付けたときだけ外れる', () => {
    const without = clip({ id: 'none', faceSim: null, modifiedMs: null, durationMs: null, width: null, height: null })
    expect(matchesClipFilters(without, defaultClipFilters())).toBe(true)
    expect(matchesClipFilters(without, { ...defaultClipFilters(), minFaceSim: 0 })).toBe(false)
    expect(matchesClipFilters(without, { ...defaultClipFilters(), dateFrom: '2000-01-01' })).toBe(
      false,
    )
    expect(matchesClipFilters(without, { ...defaultClipFilters(), minSeconds: 0 })).toBe(false)
    expect(matchesClipFilters(without, { ...defaultClipFilters(), maxShortSide: 99_999 })).toBe(
      false,
    )
  })

  it('条件の数は絞り込みボタンのバッジに使える', () => {
    const filters: ClipFilters = {
      ...defaultClipFilters(),
      search: 'adult',
      batchPath: 'C:/prompts/batch',
      dateFrom: '2026-01-01',
      minFaceSim: 0.8,
    }
    expect(clipFilterCount(filters)).toBe(4)
    expect(hasActiveClipFilters(filters)).toBe(true)
  })
})

describe('#170 クリップの並べ替え', () => {
  it('新しい順・古い順（日時が無いものは末尾）', () => {
    expect(sortClips(SAMPLE, 'newest').map((item) => item.id)).toEqual(['b', 'a', 'c'])
    expect(sortClips(SAMPLE, 'oldest').map((item) => item.id)).toEqual(['a', 'b', 'c'])
  })

  it('face_sim の高い順（未設定は末尾）', () => {
    expect(sortClips(SAMPLE, 'faceSim').map((item) => item.id)).toEqual(['b', 'a', 'c'])
  })

  it('名前順は数字を数値として比べる', () => {
    const clips = [
      clip({ id: '1', title: 'b / p10', name: 'b / p10' }),
      clip({ id: '2', title: 'b / p2', name: 'b / p2' }),
      clip({ id: '3', title: 'a / p1', name: 'a / p1' }),
    ]
    expect(sortClips(clips, 'name').map((item) => item.id)).toEqual(['3', '2', '1'])
  })

  it('1,000 件でも全件が一度ずつ返る', () => {
    const many = Array.from({ length: 1000 }, (_, index) =>
      clip({
        id: `p${index}`,
        title: `batch / p${String(index).padStart(4, '0')}`,
        name: `batch / p${String(index).padStart(4, '0')}`,
        faceSim: (index % 100) / 100,
        modifiedMs: day(2026, 1, 1) + index * 60_000,
        durationMs: 1000 + index,
      }),
    )
    const result = filterAndSortClips(many, { ...defaultClipFilters(), minFaceSim: 0.5 })
    expect(result).toHaveLength(500)
    expect(new Set(result.map((item) => item.id)).size).toBe(500)
  })
})

describe('#170 絞り込みの保存', () => {
  it('保存 → 復元で同じ条件になる', () => {
    const filters: ClipFilters = {
      ...defaultClipFilters(),
      search: 'adult',
      batchPath: 'C:/prompts/batch',
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      minSeconds: 2,
      maxSeconds: 10,
      minShortSide: 500,
      maxShortSide: 1200,
      minFaceSim: 0.8,
      maxFaceSim: 0.95,
      sort: 'name',
    }
    saveClipFilters(filters)
    expect(readClipFilters()).toEqual(filters)
    expect(window.localStorage.getItem(CLIP_FILTER_STORAGE_KEY)).not.toBeNull()
    expect(parseClipFilters(serializeClipFilters(filters))).toEqual(filters)
  })

  it('壊れた JSON・範囲外の値は既定へ落とす（読める項目は残す）', () => {
    expect(parseClipFilters('{')).toEqual(defaultClipFilters())
    expect(parseClipFilters('null')).toEqual(defaultClipFilters())
    expect(
      parseClipFilters(
        JSON.stringify({
          search: 42,
          batchPath: 7,
          dateFrom: '2026-13-40',
          minSeconds: -1,
          maxSeconds: 999_999,
          minFaceSim: 2,
          sort: 'unknown',
        }),
      ),
    ).toEqual(defaultClipFilters())
    const parsed = parseClipFilters(
      JSON.stringify({ search: 'ok', minFaceSim: 0.8, sort: 'oldest' }),
    )
    expect(parsed.search).toBe('ok')
    expect(parsed.minFaceSim).toBe(0.8)
    expect(parsed.sort).toBe('oldest')
  })

  it('更新日はローカル日付で比較する（タイムゾーンでずれない）', () => {
    expect(clipDateKey(day(2026, 1, 15))).toBe('2026-01-15')
    expect(clipDateKey(new Date(2026, 0, 15, 23, 59).getTime())).toBe('2026-01-15')
    expect(clipDateKey(new Date(2026, 0, 16, 0, 1).getTime())).toBe('2026-01-16')
  })
})

describe('#170 バッチ選択の候補', () => {
  it('バッチごとに件数を出し、名前順に並べる', () => {
    expect(clipBatchOptions(SAMPLE)).toEqual([
      { path: 'C:/prompts/batch', label: 'batch', count: 2 },
      { path: 'C:/prompts/other', label: 'other', count: 1 },
    ])
  })

  it('バッチパスが無いクリップは候補にしない', () => {
    const optionless = [clip({ batchPath: null })]
    expect(clipBatchOptions(optionless)).toEqual([])
  })
})
