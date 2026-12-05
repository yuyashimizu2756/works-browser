/**
 * #207: 候補フィルタの単独 / 複数モード。
 *
 * - 保存値の読み書き（既定は単独）
 * - チップをクリックしたときの選択値
 * - 単独へ戻すときの正規化
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  CANDIDATE_FILTER_MODE_STORAGE_KEY,
  DEFAULT_CANDIDATE_FILTER_MODE,
  normalizeForFilterMode,
  parseCandidateFilterMode,
  readCandidateFilterMode,
  saveCandidateFilterMode,
  toggleFilterChoice,
} from '../src/promptlab/candidateFilterMode'

beforeEach(() => {
  window.localStorage.clear()
})

describe('#207 チップの選択モード', () => {
  it('保存値が無ければ単独（既定）', () => {
    expect(DEFAULT_CANDIDATE_FILTER_MODE).toBe('single')
    expect(parseCandidateFilterMode(null)).toBe('single')
    expect(parseCandidateFilterMode('')).toBe('single')
    expect(parseCandidateFilterMode('not json')).toBe('single')
    expect(parseCandidateFilterMode('"unknown"')).toBe('single')
    expect(parseCandidateFilterMode('"multi"')).toBe('multi')
    expect(parseCandidateFilterMode('{"mode":"multi"}')).toBe('multi')
    expect(parseCandidateFilterMode('{"mode":"single"}')).toBe('single')
  })

  it('モードを保存し、読み直せる', () => {
    expect(readCandidateFilterMode()).toBe('single')
    saveCandidateFilterMode('multi')
    expect(window.localStorage.getItem(CANDIDATE_FILTER_MODE_STORAGE_KEY)).toBe('"multi"')
    expect(readCandidateFilterMode()).toBe('multi')
    saveCandidateFilterMode('single')
    expect(readCandidateFilterMode()).toBe('single')
  })

  it('単独は 1 つだけ選び、再クリックで解除する', () => {
    let values: string[] = []
    values = toggleFilterChoice(values, 'style', 'single')
    expect(values).toEqual(['style'])

    values = toggleFilterChoice(values, 'light', 'single')
    expect(values).toEqual(['light'])

    values = toggleFilterChoice(values, 'light', 'single')
    expect(values).toEqual([])
  })

  it('複数は加算し、再クリックでその値だけ外す', () => {
    let values: string[] = []
    values = toggleFilterChoice(values, 'style', 'multi')
    values = toggleFilterChoice(values, 'light', 'multi')
    expect(values).toEqual(['style', 'light'])

    values = toggleFilterChoice(values, 'style', 'multi')
    expect(values).toEqual(['light'])
  })

  it('単独へ戻すときは先頭の 1 つに畳む（複数モードではそのまま）', () => {
    expect(normalizeForFilterMode(['style', 'light'], 'single')).toEqual(['style'])
    expect(normalizeForFilterMode(['style', 'light'], 'multi')).toEqual(['style', 'light'])
    expect(normalizeForFilterMode(['style'], 'single')).toEqual(['style'])
    expect(normalizeForFilterMode([], 'single')).toEqual([])
  })
})
