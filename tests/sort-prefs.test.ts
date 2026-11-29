/**
 * #39: 並び順の保存（`works-browser.sort`）のテスト。
 *
 * - 既定はすべて「更新日（新しい順）」
 * - 旧形式（`{ sort, dir }`）は作品モードとして読む
 * - 画面ごと（作品 / ファイル / 作品詳細）に覚え、作品詳細は作品ごとにも覚える
 * - 壊れた値・未知のキー・`null` でも例外を投げず既定へ落ちる
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_WORK_PREFS,
  defaultDirFor,
  defaultFileDirFor,
  defaultFileSortPreference,
  defaultSortPreference,
  flipDir,
  isFileSortKey,
  isSortDir,
  isSortKey,
  readFileSortPreference,
  readSortPreference,
  readWorkSortPreference,
  writeFileSortPreference,
  writeSortPreference,
  writeWorkSortPreference,
} from '../src/library/sortPrefs'

const STORAGE_KEY = 'works-browser.sort'

function stored(): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(STORAGE_KEY)
  return raw === null ? null : (JSON.parse(raw) as Record<string, unknown>)
}

function storedWork(): Record<string, { sort: string; dir: string; at: number }> {
  return (stored()?.work ?? {}) as Record<string, { sort: string; dir: string; at: number }>
}

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('#59 並び順の設定', () => {
  it('キーごとの既定の向き', () => {
    expect(defaultDirFor('mtime')).toBe('desc')
    expect(defaultDirFor('created')).toBe('desc')
    expect(defaultDirFor('title')).toBe('asc')
  })

  it('保存した並び順を復元できる（作品モード）', () => {
    writeSortPreference('size', 'asc')
    const pref = readSortPreference()
    expect(pref.sort).toBe('size')
    expect(pref.dir).toBe('asc')
  })

  it('壊れた値は既定にフォールバックする', () => {
    window.localStorage.setItem(STORAGE_KEY, '{oops')
    const pref = readSortPreference()
    expect(pref.sort).toBe('mtime')
    expect(pref.dir).toBe('desc')
  })

  it('未知のキーは無効として扱う', () => {
    expect(isSortKey('nope')).toBe(false)
    expect(isSortKey('created')).toBe(true)
    expect(isFileSortKey('mtime')).toBe(true)
    expect(isFileSortKey('title')).toBe(false)
    expect(isSortDir('up')).toBe(false)
  })

  it('向きを反転できる', () => {
    expect(flipDir('asc')).toBe('desc')
    expect(flipDir('desc')).toBe('asc')
  })

  it('ファイルモードもキーごとの既定の向きを持つ（#87）', () => {
    expect(defaultFileDirFor('mtime')).toBe('desc')
    expect(defaultFileDirFor('name')).toBe('asc')
    expect(defaultFileDirFor('size')).toBe('desc')
    expect(defaultFileDirFor('duration')).toBe('desc')
  })
})

describe('#39 既定は更新日の新しい順', () => {
  it('localStorage が空なら作品一覧・ファイル一覧・作品詳細のすべてが更新日 新しい順', () => {
    expect(readSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
    expect(readFileSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
    expect(readWorkSortPreference(3)).toEqual({ sort: 'mtime', dir: 'desc' })
    // 明示の既定値も同じ
    expect(defaultSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
    expect(defaultFileSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
  })
})

describe('#39 保存形式 v2 と移行', () => {
  it('書き込みは v2 の形（works / files / work）で保存する', () => {
    writeSortPreference('title', 'asc')
    writeFileSortPreference('size', 'desc')
    writeWorkSortPreference(7, 'name', 'asc')

    const raw = stored()
    expect(raw).toMatchObject({
      v: 2,
      works: { sort: 'title', dir: 'asc' },
      files: { sort: 'size', dir: 'desc' },
      work: { 7: { sort: 'name', dir: 'asc' } },
    })
    expect(typeof storedWork()['7'].at).toBe('number')
  })

  it('旧形式（フラットな {sort, dir}）は作品モードとして読む', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ sort: 'size', dir: 'asc' }))

    expect(readSortPreference()).toEqual({ sort: 'size', dir: 'asc' })
    // 旧形式に無いセクションは既定
    expect(readFileSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
    expect(readWorkSortPreference(1)).toEqual({ sort: 'mtime', dir: 'desc' })
  })

  it('旧形式の向きが壊れていてもキーごとの既定へ落ちる', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ sort: 'title', dir: null }))
    expect(readSortPreference()).toEqual({ sort: 'title', dir: 'asc' })
  })

  it('旧形式に無効なキーがあれば既定（更新日）へ落ちる', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ sort: 'name', dir: 'asc' }))
    expect(readSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
  })

  it('移行後の書き込みでもほかの画面の記憶を消さない', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ sort: 'size', dir: 'asc' }))

    writeFileSortPreference('duration', 'desc')
    expect(readSortPreference()).toEqual({ sort: 'size', dir: 'asc' })
    expect(readFileSortPreference()).toEqual({ sort: 'duration', dir: 'desc' })
  })
})

describe('#39 画面ごと・作品ごとの記憶', () => {
  it('作品モードとファイルモードは独立して覚える', () => {
    writeSortPreference('title', 'asc')
    writeFileSortPreference('duration', 'desc')

    expect(readSortPreference()).toEqual({ sort: 'title', dir: 'asc' })
    expect(readFileSortPreference()).toEqual({ sort: 'duration', dir: 'desc' })

    writeFileSortPreference('name', 'asc')
    expect(readSortPreference()).toEqual({ sort: 'title', dir: 'asc' })
  })

  it('作品 A は名前順、作品 B は更新日で開き直せる', () => {
    writeWorkSortPreference(3, 'name', 'asc')
    writeWorkSortPreference(4, 'mtime', 'desc')

    expect(readWorkSortPreference(3)).toEqual({ sort: 'name', dir: 'asc' })
    expect(readWorkSortPreference(4)).toEqual({ sort: 'mtime', dir: 'desc' })
    // 保存していない作品は既定
    expect(readWorkSortPreference(5)).toEqual({ sort: 'mtime', dir: 'desc' })
    // 作品モード / ファイルモードには影響しない
    expect(readSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
    expect(readFileSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
  })

  it('同じ作品を保存し直すと上書きされる', () => {
    writeWorkSortPreference(3, 'name', 'asc')
    writeWorkSortPreference(3, 'size', 'desc')
    expect(readWorkSortPreference(3)).toEqual({ sort: 'size', dir: 'desc' })
    expect(Object.keys(storedWork())).toEqual(['3'])
  })
})

describe('#39 作品ごとの記憶の上限', () => {
  it(`直近 ${MAX_WORK_PREFS} 作品だけ残し、古いものから捨てる`, () => {
    const total = MAX_WORK_PREFS + 5
    for (let workId = 1; workId <= total; workId += 1) {
      writeWorkSortPreference(workId, 'name', 'asc')
    }

    const keys = Object.keys(storedWork())
      .map(Number)
      .sort((a, b) => a - b)
    expect(keys).toHaveLength(MAX_WORK_PREFS)
    expect(keys[0]).toBe(6)
    expect(keys[keys.length - 1]).toBe(total)
    // 捨てられた作品は既定へ戻る
    expect(readWorkSortPreference(1)).toEqual({ sort: 'mtime', dir: 'desc' })
    expect(readWorkSortPreference(total)).toEqual({ sort: 'name', dir: 'asc' })
  })

  it('開き直した作品は新しい扱いになり、次に古いものが捨てられる', () => {
    for (let workId = 1; workId <= MAX_WORK_PREFS; workId += 1) {
      writeWorkSortPreference(workId, 'name', 'asc')
    }
    // いちばん古い 1 を開き直す（記憶の時刻が最新になる）
    writeWorkSortPreference(1, 'size', 'desc')
    // もう 1 作品増やす → 次に古い 2 が捨てられる
    writeWorkSortPreference(MAX_WORK_PREFS + 1, 'mtime', 'desc')

    const keys = Object.keys(storedWork()).map(Number)
    expect(keys).toHaveLength(MAX_WORK_PREFS)
    expect(keys).toContain(1)
    expect(keys).not.toContain(2)
    expect(readWorkSortPreference(1)).toEqual({ sort: 'size', dir: 'desc' })
  })
})

describe('#39 壊れた値からのフォールバック', () => {
  const brokenValues: { label: string; raw: string }[] = [
    { label: '不正な JSON', raw: '{oops' },
    { label: 'null', raw: 'null' },
    { label: '配列', raw: '[1, 2, 3]' },
    { label: '文字列', raw: '"mtime"' },
    { label: '数値', raw: '42' },
    { label: '空オブジェクト', raw: '{}' },
    {
      label: '未知のキーだけ',
      raw: JSON.stringify({ sort: 'unknown', dir: 'sideways', v: 99 }),
    },
    {
      label: 'v2 だが中身が壊れている',
      raw: JSON.stringify({ v: 2, works: null, files: 'x', work: [] }),
    },
  ]

  for (const { label, raw } of brokenValues) {
    it(`${label} でも例外を投げず既定へ落ちる`, () => {
      window.localStorage.setItem(STORAGE_KEY, raw)

      expect(() => readSortPreference()).not.toThrow()
      expect(() => readFileSortPreference()).not.toThrow()
      expect(() => readWorkSortPreference(1)).not.toThrow()

      expect(readSortPreference().sort).toBe('mtime')
      expect(readSortPreference().dir).toBe('desc')
      expect(readFileSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
      expect(readWorkSortPreference(1)).toEqual({ sort: 'mtime', dir: 'desc' })
    })
  }

  it('v2 の壊れた work は捨て、正しいセクションは保つ', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 2,
        works: { sort: 'title', dir: 'asc' },
        files: { sort: 'name', dir: 'asc' },
        work: { abc: { sort: 'name', dir: 'asc' }, 5: 'nope', 6: { sort: 'size' } },
      }),
    )

    expect(readSortPreference()).toEqual({ sort: 'title', dir: 'asc' })
    expect(readFileSortPreference()).toEqual({ sort: 'name', dir: 'asc' })
    // 向きが無い項目はキーの既定へ、作品 id でないキーは読まない
    expect(readWorkSortPreference(6)).toEqual({ sort: 'size', dir: 'desc' })
    expect(readWorkSortPreference(5)).toEqual({ sort: 'mtime', dir: 'desc' })

    // 次に書き込むと、不正なキーは保存から消える
    writeWorkSortPreference(9, 'name', 'asc')
    expect(Object.keys(storedWork()).sort()).toEqual(['6', '9'])
  })

  it('localStorage が読み書きできなくても既定で動く', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(readSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
    expect(readFileSortPreference()).toEqual({ sort: 'mtime', dir: 'desc' })
    vi.restoreAllMocks()

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => writeSortPreference('size', 'asc')).not.toThrow()
    expect(() => writeFileSortPreference('size', 'asc')).not.toThrow()
    expect(() => writeWorkSortPreference(1, 'size', 'asc')).not.toThrow()
  })
})
