/**
 * #199: プロンプトタブの 2 カラム比率（保存値の読み書き）。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_ADOPT_RATIO,
  MAX_ADOPT_RATIO,
  MIN_ADOPT_RATIO,
  PROMPT_SPLIT_STORAGE_KEY,
  SPLIT_MIN_WIDTH,
  clampAdoptRatio,
  isSplitWidth,
  parseAdoptRatio,
  readAdoptRatio,
  saveAdoptRatio,
  serializeAdoptRatio,
} from '../src/promptlab/splitLayout'

beforeEach(() => {
  window.localStorage.clear()
})

describe('#199 2 カラム比率', () => {
  it('既定は 55:45 で、範囲外は 30〜70 に丸める', () => {
    expect(DEFAULT_ADOPT_RATIO).toBe(55)
    expect(clampAdoptRatio(55)).toBe(55)
    expect(clampAdoptRatio(10)).toBe(MIN_ADOPT_RATIO)
    expect(clampAdoptRatio(95)).toBe(MAX_ADOPT_RATIO)
    expect(clampAdoptRatio(Number.NaN)).toBe(DEFAULT_ADOPT_RATIO)
  })

  it('幅 1100px 未満では上下に積む', () => {
    expect(isSplitWidth(SPLIT_MIN_WIDTH - 1)).toBe(false)
    expect(isSplitWidth(SPLIT_MIN_WIDTH)).toBe(true)
    expect(isSplitWidth(1400)).toBe(true)
  })

  it('壊れた保存値・範囲外は既定へ戻す', () => {
    expect(parseAdoptRatio(null)).toBe(DEFAULT_ADOPT_RATIO)
    expect(parseAdoptRatio('not json')).toBe(DEFAULT_ADOPT_RATIO)
    expect(parseAdoptRatio('{}')).toBe(DEFAULT_ADOPT_RATIO)
    expect(parseAdoptRatio(JSON.stringify({ adopt: 999 }))).toBe(MAX_ADOPT_RATIO)
    expect(parseAdoptRatio(JSON.stringify({ adopt: 62 }))).toBe(62)
    // 素の数値（旧形式）も受け付ける。
    expect(parseAdoptRatio('47')).toBe(47)
  })

  it('保存した比率を読み直せる', () => {
    saveAdoptRatio(63)
    expect(JSON.parse(window.localStorage.getItem(PROMPT_SPLIT_STORAGE_KEY) ?? '{}')).toEqual({
      adopt: 63,
    })
    expect(readAdoptRatio()).toBe(63)
    expect(serializeAdoptRatio(63)).toBe('{"adopt":63}')
  })
})
