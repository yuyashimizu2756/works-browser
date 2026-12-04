import { describe, expect, it } from 'vitest'
import {
  buildPositivePrompt,
  escapePromptText,
  wrapWeight,
} from '../src/promptlab/weight'
import {
  MAX_PROMPT_WEIGHT,
  MIN_PROMPT_WEIGHT,
  normalizePromptWeight,
} from '../src/promptlab/composition'

/**
 * #120: 変換結果はプロトタイプ `prototype/public/app.js` の `wrapWeight` /
 * `buildPositive` と同一でなければならない。ここでは境界値（括弧・weight 1.0・
 * 空文字・バックスラッシュ）を固定する。
 */
describe('#120 weight 変換（プロトタイプ同一）', () => {
  it('weight 1.00 は括弧を付けず、括弧だけエスケープする', () => {
    expect(wrapWeight({ text: 'Soft daylight.', weight: 1 })).toBe('Soft daylight.')
    expect(wrapWeight({ text: 'A (quiet) room.', weight: 1 })).toBe('A \\(quiet\\) room.')
  })

  it('weight は常に 2 桁で (text:1.25) になる', () => {
    expect(wrapWeight({ text: 'Soft daylight.', weight: 1.25 })).toBe(
      '(Soft daylight.:1.25)',
    )
    expect(wrapWeight({ text: 'Soft daylight.', weight: MIN_PROMPT_WEIGHT })).toBe(
      '(Soft daylight.:0.50)',
    )
    expect(wrapWeight({ text: 'Soft daylight.', weight: MAX_PROMPT_WEIGHT })).toBe(
      '(Soft daylight.:1.50)',
    )
  })

  it('テキスト中の 括弧 と バックスラッシュ をエスケープする', () => {
    expect(wrapWeight({ text: 'A (quiet) room.', weight: 1.25 })).toBe(
      '(A \\(quiet\\) room.:1.25)',
    )
    expect(escapePromptText('shots\\day\\01.png')).toBe('shots\\\\day\\\\01.png')
    expect(wrapWeight({ text: 'shots\\day\\01.png', weight: 1 })).toBe(
      'shots\\\\day\\\\01.png',
    )
  })

  it('空文字は weight 1 なら空、それ以外は (:1.25)（プロトタイプと同じ）', () => {
    expect(wrapWeight({ text: '', weight: 1 })).toBe('')
    expect(wrapWeight({ text: '', weight: 1.25 })).toBe('(:1.25)')
  })

  it('数値でない weight は 1 として扱う', () => {
    expect(wrapWeight({ text: 'x', weight: Number.NaN })).toBe('x')
  })

  it('チップ全体は半角スペースで連結し、連続空白を畳んで trim する', () => {
    expect(
      buildPositivePrompt([
        { text: 'A (quiet) room.', weight: 1.25 },
        { text: '', weight: 1 },
        { text: '  B  ', weight: 1 },
      ]),
    ).toBe('(A \\(quiet\\) room.:1.25) B')
    expect(buildPositivePrompt([])).toBe('')
  })

  it('0.5–1.5 の範囲は composition 側の正規化に従う', () => {
    expect(normalizePromptWeight(0.2)).toBe(MIN_PROMPT_WEIGHT)
    expect(normalizePromptWeight(2)).toBe(MAX_PROMPT_WEIGHT)
    expect(normalizePromptWeight(1.25)).toBe(1.25)
    expect(normalizePromptWeight(Number.NaN)).toBe(1)
  })
})
