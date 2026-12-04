import { describe, expect, test } from 'vitest'
import type { TemplateEntry } from '../src/api'
import {
  fileNameFromPath,
  filterTemplates,
  nextIndex,
  templateLabelForPath,
  templatePathEquals,
  templateStemFromPath,
} from '../src/promptlab/templates'

const entries: TemplateEntry[] = [
  {
    name: '01_standard',
    label: '標準',
    tags: ['素肌', '768x1024'],
    note: '',
    samples: [],
    path: 'X:/templates/01_standard.json',
    group: 'root',
    meta_found: false,
    warning: null,
  },
  {
    name: '03_10eros_full',
    label: '標準・艶あり',
    tags: ['ツヤ肌'],
    note: '',
    samples: [],
    path: 'X:/templates/03_10eros_full.json',
    group: 'root',
    meta_found: true,
    warning: null,
  },
  {
    name: '06_refvideo',
    label: '参照動画',
    tags: ['動画'],
    note: '',
    samples: [],
    path: 'X:/templates/advanced/06_refvideo.json',
    group: 'advanced',
    meta_found: true,
    warning: null,
  },
]

describe('filterTemplates（#139）', () => {
  test('空の検索語は全件を返す', () => {
    expect(filterTemplates(entries, '   ')).toHaveLength(3)
  })

  test('名前・label・タグを大文字小文字を無視して部分一致する', () => {
    expect(filterTemplates(entries, '10EROS').map((entry) => entry.name)).toEqual([
      '03_10eros_full',
    ])
    expect(filterTemplates(entries, '艶').map((entry) => entry.name)).toEqual(['03_10eros_full'])
    expect(filterTemplates(entries, '動画').map((entry) => entry.name)).toEqual(['06_refvideo'])
    expect(filterTemplates(entries, '見つからない')).toEqual([])
  })
})

describe('ラベルのフォールバック（#139）', () => {
  test('パスの区切りは Windows / POSIX のどちらでもよい', () => {
    expect(fileNameFromPath('X:\\templates\\01.json')).toBe('01.json')
    expect(fileNameFromPath('X:/templates/01.json')).toBe('01.json')
    expect(templateStemFromPath('X:\\templates\\01.json')).toBe('01')
  })

  test('一覧にあれば meta の label、無ければファイル名、未選択は「未設定」', () => {
    expect(templateLabelForPath('X:/templates/03_10eros_full.json', entries)).toBe('標準・艶あり')
    expect(templateLabelForPath('X:/templates/99_unknown.json', entries)).toBe('99_unknown')
    expect(templateLabelForPath('', entries)).toBe('未設定')
  })

  test('パスの比較は大文字小文字と区切りを無視する', () => {
    expect(templatePathEquals('X:\\Templates\\03.JSON', 'x:/templates/03.json')).toBe(true)
    expect(templatePathEquals('', 'x:/templates/03.json')).toBe(false)
  })
})

describe('nextIndex（#139）', () => {
  test('端から端へ回り込む', () => {
    expect(nextIndex(0, 1, 3)).toBe(1)
    expect(nextIndex(2, 1, 3)).toBe(0)
    expect(nextIndex(0, -1, 3)).toBe(2)
    expect(nextIndex(1, -1, 3)).toBe(0)
  })

  test('件数 0 は 0、範囲外の添字も畳む', () => {
    expect(nextIndex(0, 1, 0)).toBe(0)
    expect(nextIndex(10, 0, 3)).toBe(1)
    expect(nextIndex(Number.NaN, 1, 3)).toBe(0)
  })
})
