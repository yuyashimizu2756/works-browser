import { describe, expect, it } from 'vitest'
import type { PromptChip, PromptComposition } from '../src/promptlab/composition'
import {
  LINT_RULES,
  hasLintErrors,
  lintComposition,
  lintHighlights,
} from '../src/promptlab/lint'

/**
 * #164: プロンプトの lint。
 *
 * 完了条件は「代表例の矛盾 5 種で警告」「正常なプロンプト 3 種では警告なし」
 * 「既存プロンプト（クリップ）10 本で警告ゼロ」。誤検知を抑える線引きも
 * ここで固定する。
 */

function chip(text: string, weight = 1): PromptChip {
  return { text, role: 'action', weight }
}

function composition(adopted: readonly string[]): PromptComposition {
  return { adopted: adopted.map((text) => chip(text)), negative: [] }
}

function levels(findings: ReturnType<typeof lintComposition>): string[] {
  return findings.map((finding) => finding.level)
}

describe('#164 lint: 代表例の矛盾を検出する', () => {
  it('nude と wearing（着衣）', () => {
    const findings = lintComposition(
      composition(['nude adult woman', 'wearing a silk scarf']),
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ level: 'error' })
    expect(findings[0].message).toContain('nude')
    expect(findings[0].chip).toBe('nude adult woman')
  })

  it('open と buttoned', () => {
    const findings = lintComposition(
      composition(['white shirt, open collar', 'buttoned cuffs']),
    )
    expect(levels(findings)).toEqual(['error'])
    expect(findings[0].message).toContain('open')
    expect(findings[0].message).toContain('buttoned')
  })

  it('short hair と long hair', () => {
    const findings = lintComposition(
      composition(['short hair, blue eyes', 'long hair flowing in the wind']),
    )
    expect(levels(findings)).toEqual(['error'])
    expect(findings[0].chip).toBe('short hair, blue eyes')
  })

  it('dry skin と wet skin', () => {
    const findings = lintComposition(
      composition(['dry skin, matte finish', 'wet skin, rain droplets']),
    )
    expect(levels(findings)).toEqual(['error'])
    expect(findings[0].message).toContain('dry skin')
    expect(findings[0].message).toContain('wet skin')
  })

  it('参照画像がボブなのに long hair / ponytail', () => {
    const findings = lintComposition(
      composition(['an adult woman with long hair']),
      ['refs/portrait_bob-ref.png'],
    )
    expect(findings).toHaveLength(1)
    expect(findings[0].level).toBe('warn')
    expect(findings[0].message).toContain('portrait_bob-ref.png')
    expect(findings[0].message).toContain('long hair')
  })
})

describe('#164 lint: 正常なプロンプトでは警告しない', () => {
  it('長さの対象が違う（short hair と long legs）', () => {
    expect(
      lintComposition(composition(['short hair, long legs, standing pose'])),
    ).toEqual([])
  })

  it('普通の上着は被覆の指定を要求しない', () => {
    expect(
      lintComposition(composition(['1girl, black coat, tired eyes', 'cinematic lighting'])),
    ).toEqual([])
  })

  it('参照画像と矛盾しない（ボブ参照 + bob cut）', () => {
    expect(
      lintComposition(
        composition(['an adult woman with a bob cut', 'soft daylight']),
        ['refs/bob_reference.jpg'],
      ),
    ).toEqual([])
  })

  it('dry と wet が別の対象なら警告しない', () => {
    expect(
      lintComposition(composition(['dry leaves on the ground', 'wet street reflections'])),
    ).toEqual([])
  })
})

describe('#164 lint: 衣装の被覆', () => {
  it('水着なのに被覆の指定が無ければ warn', () => {
    const findings = lintComposition(composition(['red bikini on the beach']))
    expect(findings).toHaveLength(1)
    expect(findings[0].level).toBe('warn')
    expect(findings[0].chip).toBe('red bikini on the beach')
  })

  it('covers completely があれば警告しない', () => {
    expect(
      lintComposition(
        composition(['red bikini on the beach, covers completely, modest pose']),
      ),
    ).toEqual([])
  })

  it('着替えのシーンでも被覆が無ければ warn', () => {
    const findings = lintComposition(composition(['she is getting dressed by the window']))
    expect(findings).toHaveLength(1)
    expect(findings[0].level).toBe('warn')
  })
})

describe('#164 lint: 重複と weight', () => {
  it('同じ本文の採用チップは error（全角半角・大文字小文字は無視）', () => {
    const findings = lintComposition(
      composition(['Cinematic lighting', 'cinematic  lighting']),
    )
    expect(findings).toHaveLength(1)
    expect(findings[0].level).toBe('error')
    expect(findings[0].message).toContain('重複')
  })

  it('ネガティブの重複は warn', () => {
    const findings = lintComposition({
      adopted: [],
      negative: [chip('blurry'), chip('BLURRY')],
    })
    expect(findings).toHaveLength(1)
    expect(findings[0].level).toBe('warn')
  })

  it('weight が 0.5–1.5 の外なら error', () => {
    const findings = lintComposition({
      adopted: [chip('soft light', 1.8)],
      negative: [chip('grain', Number.NaN)],
    })
    expect(levels(findings)).toEqual(['error', 'error'])
    expect(findings.map((finding) => finding.message)).toEqual([
      expect.stringContaining('範囲外'),
      expect.stringContaining('範囲外'),
    ])
  })
})

describe('#164 lint: 画面向けの補助', () => {
  it('error を先に返し、error があれば hasLintErrors が true', () => {
    const findings = lintComposition(
      composition(['red bikini', 'nude figure', 'wearing a coat']),
    )
    expect(levels(findings)[0]).toBe('error')
    expect(hasLintErrors(findings)).toBe(true)
    expect(hasLintErrors([])).toBe(false)
  })

  it('lintHighlights は同じ本文の warn を error で上書きする', () => {
    const highlights = lintHighlights([
      { level: 'warn', message: 'w', chip: 'x' },
      { level: 'error', message: 'e', chip: 'x' },
      { level: 'warn', message: 'w', chip: 'y' },
    ])
    expect(highlights).toEqual([
      { text: 'x', level: 'error' },
      { text: 'y', level: 'warn' },
    ])
  })

  it('ルールは配列で、ID が重複しない', () => {
    const ids = LINT_RULES.map((rule) => rule.id)
    expect(ids.length).toBeGreaterThanOrEqual(7)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('#164 lint: 既存プロンプトの誤検知', () => {
  it('工房のクリップで使われる 10 本は警告ゼロ', () => {
    const existing: PromptComposition[] = [
      composition(['1girl, silver hair, red eyes']),
      composition(['35mm photograph, shallow depth of field']),
      composition(['cinematic lighting, soft rim light']),
      composition(['low angle close-up, portrait, freckles, natural skin']),
      composition(['cell-shaded anime style, a quiet room at night']),
      composition(['1boy, black coat, tired eyes, walking in the rain']),
      composition(['wide establishing shot of a quiet station']),
      composition(['肩越しにこちらを見る、柔らかな朝の光']),
      composition(['watercolor texture, visible paper grain']),
      composition(['ネオンに滲む雨の路地、足音だけが響く廊下']),
    ]

    for (const prompt of existing) {
      expect(lintComposition(prompt), prompt.adopted.map((row) => row.text).join(' / ')).toEqual(
        [],
      )
    }
  })
})
