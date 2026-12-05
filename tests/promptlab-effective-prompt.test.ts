import { beforeEach, describe, expect, it } from 'vitest'
import {
  EMPTY_PROMPT_COMPOSITION,
  clonePromptComposition,
  isEmptyPromptComposition,
  normalizePromptComposition,
  promptCompositionFromText,
  type PromptChip,
  type PromptComposition,
} from '../src/promptlab/composition'
import {
  composeChipsPrompt,
  effectiveNegativePrompt,
  effectivePositivePrompt,
  estimatePromptTokens,
  promptModeOf,
  regenerateRawFromChips,
} from '../src/promptlab/effectivePrompt'
import {
  createPromptBookmark,
  normalizePromptBookmark,
  restorePromptBookmark,
} from '../src/promptlab/bookmarks'
import { lintComposition, lintEffectivePrompt } from '../src/promptlab/lint'

/**
 * #203: チップと手動本文の二重管理を避ける。
 *
 * 生成に使う文字列は `effectivePositivePrompt` だけで決まり、`manual === true`
 * なら `raw` をそのまま（trim せず）返す。ブクマ・履歴・lint も同じ本文を見る。
 */

function chip(text: string, weight = 1): PromptChip {
  return { text, role: 'action', weight }
}

function composition(
  adopted: readonly PromptChip[],
  options: Partial<Pick<PromptComposition, 'manual' | 'raw' | 'negative'>> = {},
): PromptComposition {
  return {
    adopted: [...adopted],
    negative: options.negative ?? [],
    manual: options.manual ?? false,
    raw: options.raw ?? '',
  }
}

describe('#203 effective prompt', () => {
  it('チップモードはチップから組み立てる（weight 記法は従来どおり）', () => {
    const value = composition([chip('a woman', 1.25), chip('camera pans')])
    expect(effectivePositivePrompt(value)).toBe('(a woman:1.25) camera pans')
    expect(promptModeOf(value)).toBe('chips')
    expect(effectivePositivePrompt(EMPTY_PROMPT_COMPOSITION)).toBe('')
  })

  it('直接編集モードは raw をそのまま使う（改行・空行・前後の空白を保持）', () => {
    const raw = '  a woman walks\n\ncamera pans slowly  \n\n(soft light:1.25) '
    const value = composition([chip('ignored chip')], { manual: true, raw })
    expect(effectivePositivePrompt(value)).toBe(raw)
    expect(promptModeOf(value)).toBe('manual')
  })

  it('ネガティブはモードに依存せずチップから作る', () => {
    const value = composition([chip('a woman')], {
      manual: true,
      raw: 'raw body',
      negative: [chip('blurry'), chip('extra fingers')],
    })
    expect(effectiveNegativePrompt(value)).toBe('blurry, extra fingers')
  })

  it('チップから本文を作り直す初期値は生成文字列と一致する', () => {
    const value = composition([chip('a woman'), chip('soft light', 1.25)])
    expect(regenerateRawFromChips(value)).toBe('a woman (soft light:1.25)')
    expect(regenerateRawFromChips(value)).toBe(effectivePositivePrompt(value))
  })

  it('トークン数は CJK と英数字の目安を返す', () => {
    expect(estimatePromptTokens('')).toBe(0)
    expect(estimatePromptTokens('abcd')).toBe(1)
    expect(estimatePromptTokens('あいう')).toBe(3)
  })
})

describe('#203 保存・復元と正規化', () => {
  it('旧データ（manual / raw 無し）はチップモードとして読む', () => {
    const restored = normalizePromptComposition({
      adopted: [{ text: 'a woman', role: 'identity', weight: 1 }],
      negative: [],
    })
    expect(restored.manual).toBe(false)
    expect(restored.raw).toBe('')
    expect(effectivePositivePrompt(restored)).toBe('a woman')
  })

  it('直接編集の本文は trim せず複製する', () => {
    const value = composition([], { manual: true, raw: ' line 1\n\n line 2 ' })
    expect(clonePromptComposition(value).raw).toBe(' line 1\n\n line 2 ')
  })

  it('空判定は直接編集の本文も見る', () => {
    expect(isEmptyPromptComposition(composition([], { manual: true, raw: '' }))).toBe(true)
    expect(
      isEmptyPromptComposition(composition([], { manual: true, raw: 'a woman' })),
    ).toBe(false)
  })

  it('ブクマは manual / raw も保存し、復元でモードごと戻す', () => {
    const raw = 'a woman walks\n\n(soft light:1.25)\n'
    const source = composition([chip('a woman')], {
      manual: true,
      raw,
      negative: [chip('blurry')],
    })
    const { bookmark } = createPromptBookmark([], { composition: source })

    expect(bookmark.composition.manual).toBe(true)
    expect(bookmark.composition.raw).toBe(raw)

    const restored = restorePromptBookmark(bookmark)
    expect(restored.manual).toBe(true)
    expect(restored.raw).toBe(raw)
    expect(effectivePositivePrompt(restored)).toBe(raw)

    // 保存値を経由しても同じ（旧形式の欠損はチップモードへ丸める）。
    expect(normalizePromptBookmark(bookmark)?.composition.raw).toBe(raw)
  })

  it('チップへ戻しても raw は下書きとして残る', () => {
    const raw = 'manual body'
    const toChips: PromptComposition = { ...composition([chip('a')]), manual: false, raw }
    expect(effectivePositivePrompt(toChips)).toBe('a')
    const backToManual: PromptComposition = { ...toChips, manual: true }
    expect(effectivePositivePrompt(backToManual)).toBe(raw)
  })

  it('履歴から戻すときは本文とモードを渡す', () => {
    const loaded = promptCompositionFromText('raw line 1\nraw line 2', 'blurry')
    const manual: PromptComposition = { ...loaded, manual: true, raw: 'raw line 1\nraw line 2' }
    expect(effectivePositivePrompt(manual)).toBe('raw line 1\nraw line 2')
    expect(manual.negative.map((entry) => entry.text)).toEqual(['blurry'])
  })
})

describe('#203 lint は effective prompt に対して効く', () => {
  it('直接編集の本文の矛盾を検出する（括弧は分解しない）', () => {
    const value = composition([], {
      manual: true,
      raw: '(nude:1.25) adult woman, wearing a silk scarf',
    })
    const findings = lintEffectivePrompt(value)
    expect(findings.some((finding) => finding.level === 'error')).toBe(true)
    expect(findings[0].message).toContain('nude')
    // チップが無いのでハイライト対象は付かない。
    expect(findings[0].chip).toBeUndefined()
    // 本文そのものは書き換えない。
    expect(value.raw).toBe('(nude:1.25) adult woman, wearing a silk scarf')
  })

  it('チップモードは従来どおりチップの lint と同じ結果', () => {
    const value = composition([chip('nude adult woman'), chip('wearing a scarf')])
    expect(lintEffectivePrompt(value)).toEqual(lintComposition(value))
  })

  it('直接編集でもネガティブの重複は検査する', () => {
    const value = composition([], {
      manual: true,
      raw: 'a woman walks',
      negative: [chip('blurry'), chip('BLURRY')],
    })
    const findings = lintEffectivePrompt(value)
    expect(findings.some((finding) => finding.message.includes('ネガティブ'))).toBe(true)
  })
})

beforeEach(() => {
  window.localStorage.clear()
})
