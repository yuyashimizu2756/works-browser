import { describe, expect, it } from 'vitest'
import {
  CANDIDATE_CATEGORIES,
  EMPTY_FILTERS,
  ROLE_LABELS,
  addCandidate,
  addCandidates,
  cleanCandidateText,
  createCandidate,
  filterCandidates,
  inferKind,
  inferLanguage,
  inferRole,
  makeCandidates,
  normalizeForSearch,
  recordCandidateUsage,
  restoreCandidate,
  seedBoard,
  softDeleteCandidate,
  toggleCandidateFavorite,
  type CandidateBoard,
  type PromptCandidate,
} from '../src/promptlab/candidateModel'

function boardWith(...candidates: PromptCandidate[]): CandidateBoard {
  return { candidates }
}

function candidate(overrides: Partial<PromptCandidate> & { id: string; text: string }): PromptCandidate {
  return {
    role: 'style',
    kind: 'word',
    language: 'en',
    favorite: false,
    usage: 0,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    ...overrides,
  }
}

describe('#133 候補の検索', () => {
  it('全角半角・大小文字・連続空白を正規化する', () => {
    expect(normalizeForSearch('　ＮＥＯＮ　　Ｌｉｇｈｔ　')).toBe('neon light')
    expect(normalizeForSearch('ﾈｵﾝ')).toBe('ネオン')
    expect(normalizeForSearch('Soft  Rim   LIGHT')).toBe('soft rim light')
  })

  it('全角・大文字のクエリでも本文に当たる（AND 検索）', () => {
    const rows = [
      candidate({ id: '1', text: 'Neon light on a wet street', role: 'light' }),
      candidate({ id: '2', text: 'cinematic lighting', role: 'light' }),
      candidate({ id: '3', text: 'ネオンに滲む雨の路地', role: 'style' }),
    ]

    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: 'ＮＥＯＮ' })).toHaveLength(1)
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: 'ﾈｵﾝ' }).map((row) => row.id)).toEqual([
      '3',
    ])
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: 'NEON WET' }).map((row) => row.id)).toEqual([
      '1',
    ])
    // 空白で区切った語はすべて必要（OR ではない）。
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: 'neon 存在しない語' })).toHaveLength(0)
  })

  it('ロール・種類・言語の日本語名でも引ける', () => {
    const rows = [
      candidate({ id: '1', text: 'soft light', role: 'light', kind: 'phrase', language: 'en' }),
      candidate({ id: '2', text: '雨の路地', role: 'style', kind: 'word', language: 'ja' }),
    ]

    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: '照明' }).map((row) => row.id)).toEqual([
      '1',
    ])
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: 'フレーズ' }).map((row) => row.id)).toEqual([
      '1',
    ])
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: '日本語' }).map((row) => row.id)).toEqual([
      '2',
    ])
  })
})

describe('#133 候補の分類・フィルタ', () => {
  it('単語・フレーズ・文を推定する', () => {
    expect(inferKind('neon')).toBe('word')
    expect(inferKind('cinematic lighting')).toBe('phrase')
    expect(inferKind('a quiet room at dawn.')).toBe('sentence')
    expect(inferKind('ネオン')).toBe('word')
    expect(inferKind('ネオンに滲む雨の路地、静かな夜')).toBe('phrase')
    expect(inferKind('雨が降っている。')).toBe('sentence')
  })

  it('言語とロールを推定する', () => {
    expect(inferLanguage('ネオン')).toBe('ja')
    expect(inferLanguage('neon light')).toBe('en')
    expect(inferLanguage('★☆')).toBe('other')

    expect(inferRole('soft rim light from the left')).toBe('lighting')
    expect(inferRole('35mm close-up shot')).toBe('camera')
    expect(inferRole('1girl, silver hair')).toBe('hair')
    expect(inferRole('水彩のようなタッチ')).toBe('style')
    // #205 の見直し: camera / lighting が body / style に負けない。
    expect(inferRole('Handheld camera at chest height beside them')).toBe('camera')
    expect(inferRole('Handheld medium close-up from her right side')).toBe('camera')
    expect(inferRole('bright midday sun')).toBe('lighting')
    expect(inferRole('Everything is dry: no running water, no steam')).toBe('quality')
  })

  it('裸は専用カテゴリ nude になる（#221）', () => {
    expect(inferRole('nude')).toBe('nude')
    expect(inferRole('completely nude')).toBe('nude')
    expect(inferRole('barefoot on the wooden floor')).toBe('style')
    // カメラ言語が最優先のまま。
    expect(inferRole('Handheld camera at chest height, completely nude')).toBe('camera')
    // 表示側のカテゴリ・ラベルにも NUDE がある。
    expect(CANDIDATE_CATEGORIES).toContain('nude')
    expect(ROLE_LABELS.nude).toBe('NUDE')
  })

  it('役割・種類・言語・お気に入り・未使用を組み合わせて絞る', () => {
    const rows = [
      candidate({ id: '1', text: 'a', role: 'light', kind: 'word', language: 'en', favorite: true }),
      candidate({ id: '2', text: 'b', role: 'light', kind: 'phrase', language: 'en', usage: 3 }),
      candidate({ id: '3', text: 'c', role: 'style', kind: 'word', language: 'ja', usage: 0 }),
    ]

    expect(
      filterCandidates(rows, { ...EMPTY_FILTERS, roles: ['light'], kinds: ['phrase'] }).map(
        (row) => row.id,
      ),
    ).toEqual(['2'])
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, languages: ['ja'] })).toHaveLength(1)
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, favoriteOnly: true })).toHaveLength(1)
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, unusedOnly: true }).map((row) => row.id)).toEqual(
      ['1', '3'],
    )
    expect(
      filterCandidates(rows, {
        ...EMPTY_FILTERS,
        roles: ['light'],
        unusedOnly: true,
        query: 'a',
      }).map((row) => row.id),
    ).toEqual(['1'])
  })
})

describe('#133 追加・採用・論理削除', () => {
  it('本文を整えて追加し、同じ本文は重複させない', () => {
    const empty: CandidateBoard = { candidates: [] }
    const first = addCandidate(empty, { text: '  neon light  ', id: 'new', now: 10 })
    expect(first.created).toBe(true)
    expect(first.candidate.text).toBe('neon light')
    expect(first.board.candidates).toHaveLength(1)

    const second = addCandidate(first.board, { text: 'ＮＥＯＮ　ＬＩＧＨＴ', now: 20 })
    expect(second.created).toBe(false)
    expect(second.board.candidates).toHaveLength(1)
    expect(second.board.candidates[0].updatedAt).toBe(20)
  })

  it('削除済みと同じ本文を追加すると、新しい行を作らず復元する', () => {
    const removed = softDeleteCandidate(
      boardWith(candidate({ id: '1', text: 'neon light' })),
      '1',
      5,
    )
    const result = addCandidate(removed, { text: 'neon light', now: 9 })

    expect(result.created).toBe(false)
    expect(result.board.candidates).toHaveLength(1)
    expect(result.board.candidates[0].deletedAt).toBeNull()
  })

  it('採用したときに使用回数を 1 増やす（構成は composition.ts が持つ）', () => {
    const base = boardWith(candidate({ id: '1', text: 'neon light' }))
    const used = recordCandidateUsage(base, '1', 100)

    expect(used.candidates[0].usage).toBe(1)
    expect(recordCandidateUsage(used, 'unknown')).toBe(used)
  })

  it('論理削除は一覧から外れるだけで、復元で戻せる', () => {
    const base = boardWith(candidate({ id: '1', text: 'neon light' }))
    const removed = softDeleteCandidate(base, '1', 2)
    expect(removed.candidates[0].deletedAt).toBe(2)
    expect(removed.candidates[0].usage).toBe(0)

    const restored = restoreCandidate(removed, '1', 3)
    expect(restored.candidates[0].deletedAt).toBeNull()
    expect(restored.candidates[0].text).toBe('neon light')
  })

  it('お気に入りを切り替えられる', () => {
    const base = boardWith(candidate({ id: '1', text: 'neon light' }))
    expect(toggleCandidateFavorite(base, '1').candidates[0].favorite).toBe(true)
    expect(toggleCandidateFavorite(toggleCandidateFavorite(base, '1'), '1').candidates[0].favorite).toBe(
      false,
    )
  })

  it('サンプルと 1,000 件の生成が重複しない', () => {
    const seed = seedBoard()
    expect(seed.candidates.length).toBeGreaterThan(10)
    expect(seed.candidates.some((row) => row.deletedAt !== null)).toBe(true)

    const rows = makeCandidates(1000)
    expect(rows).toHaveLength(1000)
    expect(new Set(rows.map((row) => row.id)).size).toBe(1000)
    expect(new Set(rows.map((row) => normalizeForSearch(row.text))).size).toBe(1000)
    expect(filterCandidates(rows, { ...EMPTY_FILTERS, query: '#0500' })).toHaveLength(1)
  })
})

describe('#121 候補のまとめ追加', () => {
  it('複数件を 1 回で追加し、同じ本文は増やさない', () => {
    const board: CandidateBoard = { candidates: [] }
    const result = addCandidates(
      board,
      [
        { text: 'neon light', role: 'light' },
        { text: 'ＮＥＯＮ　ＬＩＧＨＴ', role: 'light' },
        { text: 'soft rim light', role: 'light' },
      ],
      10,
    )

    expect(result.added).toBe(2)
    expect(result.merged).toBe(1)
    expect(result.board.candidates).toHaveLength(2)
    expect(result.board.candidates[0].text).toBe('soft rim light')
    expect(result.board.candidates[1].updatedAt).toBe(10)
  })
})

describe('#133 入力の掃除', () => {
  it('前後の空白を落とし、3 連以上の改行を詰める', () => {
    expect(cleanCandidateText('  a\n\n\n\nb  ')).toBe('a\n\nb')
    expect(cleanCandidateText('\r\nline\r\n')).toBe('line')
  })

  it('生成時に推定値を入れる', () => {
    const row = createCandidate({ text: '柔らかな朝の光', now: 1 })
    expect(row.kind).toBe('word')
    expect(row.language).toBe('ja')
    expect(row.role).toBe('lighting')
    expect(row.deletedAt).toBeNull()
  })
})
