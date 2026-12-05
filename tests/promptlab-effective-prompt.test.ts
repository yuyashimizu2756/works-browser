import { describe, expect, it } from 'vitest'
import {
  EMPTY_PROMPT_COMPOSITION,
  type PromptChip,
  type PromptComposition,
} from '../src/promptlab/composition'
import {
  buildEffectivePrompt,
  composeChipsPrompt,
  effectiveNegativePrompt,
  effectivePositivePrompt,
  finalPromptText,
} from '../src/promptlab/effectivePrompt'

/**
 * #203: 最終プロンプトの組み立ては 1 か所（effectivePrompt.ts）だけ。
 * 画面・コピー・生成はすべてこの純関数の結果を使う。
 */

function chip(text: string, weight = 1): PromptChip {
  return { text, role: 'action', weight }
}

function composition(
  adopted: readonly PromptChip[],
  negative: readonly PromptChip[] = [],
): PromptComposition {
  return { adopted: [...adopted], negative: [...negative] }
}

describe('#203 最終プロンプトの純関数', () => {
  it('チップから weight 付きの 1 本を作る（空白は 1 つ）', () => {
    expect(
      composeChipsPrompt([chip('a woman', 1.25), chip('camera pans')], ' '),
    ).toBe('(a woman:1.25) camera pans')
    expect(composeChipsPrompt([])).toBe('')
    expect(composeChipsPrompt([chip('blurry')], ', ')).toBe('blurry')
  })

  it('ポジティブとネガティブを別々に組み立てる', () => {
    const value = composition(
      [chip('a woman'), chip('soft light', 1.25)],
      [chip('blurry'), chip('extra fingers')],
    )
    expect(effectivePositivePrompt(value)).toBe('a woman (soft light:1.25)')
    expect(effectiveNegativePrompt(value)).toBe('blurry, extra fingers')
  })

  it('最終プロンプトはネガティブを Avoid: で末尾に付ける', () => {
    expect(finalPromptText('a woman walks', 'blurry')).toBe('a woman walks\nAvoid: blurry')
    expect(finalPromptText(' a woman ', '  ')).toBe('a woman')
    expect(finalPromptText('a', 'b\nc')).toBe('a\nAvoid: b\nc')
  })

  it('buildEffectivePrompt は生成用と表示用を同じ組み立てで返す', () => {
    const value = composition([chip('a woman', 1.25)], [chip('blurry')])
    expect(buildEffectivePrompt(value)).toEqual({
      positive: '(a woman:1.25)',
      negative: 'blurry',
      text: '(a woman:1.25)\nAvoid: blurry',
    })
    expect(buildEffectivePrompt(EMPTY_PROMPT_COMPOSITION)).toEqual({
      positive: '',
      negative: '',
      text: '',
    })
  })
})
