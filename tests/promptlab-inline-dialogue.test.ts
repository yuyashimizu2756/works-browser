/**
 * #217: 1 行に本文と台詞タグが混ざるプロンプトの読み戻し。
 *
 * - 行内の `<d>[Japanese] …</d>` をすべて拾い、残りの本文はブロックに残す
 * - 時刻は各タグの直前の `At mm:ss.s`（無ければ 3.0 秒 + 5 秒刻み）
 * - 台詞の無いプロンプト・旧ブクマ移行の出力は従来どおり
 */
import { describe, expect, it } from 'vitest'
import {
  extractDialogueTags,
  promptCompositionFromText,
  splitDialogueFromBlocks,
  type PromptBlock,
} from '../src/promptlab/composition'
import { effectivePositivePrompt } from '../src/promptlab/effectivePrompt'

function block(id: string, text: string, role: PromptBlock['role'] = 'action'): PromptBlock {
  return { id, text, role, enabled: true, weight: 1 }
}

/** 比較用に空白の差を吸収する。 */
function normalized(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

const INLINE_PROMPT = [
  'A quiet room.',
  'At 00:01.5 she whispers under her breath: <d>[Japanese] ……ん……</d>',
  'The camera pans right.',
  'At 00:06.1 she murmurs again: <d>[Japanese] ……はぁ……</d>',
  'The end.',
].join(' ')

describe('#217 1 行の台詞タグ', () => {
  it('行内のタグをすべて抽出し、本文はブロックに残す', () => {
    const composition = promptCompositionFromText(INLINE_PROMPT)

    expect(composition.blocks?.map((entry) => entry.text)).toEqual([
      'A quiet room.',
      'The camera pans right.',
      'The end.',
    ])
    expect(composition.dialogue?.map(({ at, text }) => [at, text])).toEqual([
      ['00:01.5', '……ん……'],
      ['00:06.1', '……はぁ……'],
    ])
  })

  it('生成プロンプトが本文と台詞を再現する', () => {
    const composition = promptCompositionFromText(INLINE_PROMPT)
    const effective = effectivePositivePrompt(composition)

    expect(normalized(effective)).toBe(
      normalized(
        [
          'A quiet room.',
          'The camera pans right.',
          'The end.',
          'At 00:01.5 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
          'At 00:06.1 she whispers or murmurs, lips barely moving: <d>[Japanese] ……はぁ……</d>',
        ].join(' '),
      ),
    )
    expect(effective.match(/<d>\[Japanese\]/g)).toHaveLength(2)
  })

  it('時刻の無いタグは 3.0 秒から 5 秒刻み', () => {
    const composition = promptCompositionFromText(
      'A room. <d>[Japanese] ……</d> light fades. <d>[Japanese] ……</d>',
    )
    expect(composition.blocks?.map((entry) => entry.text)).toEqual([
      'A room.',
      'light fades.',
    ])
    expect(composition.dialogue?.map((entry) => entry.at)).toEqual(['00:03.0', '00:08.0'])
  })

  it('抽出器はタグの無い本文をそのまま返す', () => {
    const text = 'A woman walks.\n\nCamera pans left.\n'
    const extracted = extractDialogueTags(text)
    expect(extracted.lines).toEqual([])
    expect(extracted.text).toBe('A woman walks.\n\nCamera pans left.\n')
  })

  it('台詞の無いプロンプトは従来と同じ構成', () => {
    const composition = promptCompositionFromText(
      'a woman walks.\ncamera pans left.\n\nNo music.',
      'blurry, lowres',
    )
    expect(composition.blocks?.map((entry) => entry.text)).toEqual([
      'a woman walks.',
      'camera pans left.',
      'No music.',
    ])
    expect(composition.adopted.map((entry) => entry.text)).toEqual([
      'a woman walks.',
      'camera pans left.',
      'No music.',
    ])
    expect(composition.dialogue).toBeUndefined()
    expect(composition.negative.map((entry) => entry.text)).toEqual(['blurry', 'lowres'])
  })

  it('台詞行だけのプロンプトは従来どおりブロックを作らない', () => {
    const composition = promptCompositionFromText(
      [
        'a woman walks.',
        'At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
      ].join('\n'),
    )
    expect(composition.blocks?.map((entry) => entry.text)).toEqual(['a woman walks.'])
    expect(composition.dialogue?.map(({ at, text }) => [at, text])).toEqual([
      ['00:03.0', '……ん……'],
    ])
  })
})

describe('#217 旧ブクマ移行は変えない', () => {
  it('台詞だけのブロックは従来どおり dialogue へ移る', () => {
    const migrated = splitDialogueFromBlocks([
      block('a', 'a woman stands'),
      block('b', '……ん……'),
      block('c', '……はぁ……', 'dialogue'),
      block('d', '雨が降る。'),
    ])
    expect(migrated.blocks.map((entry) => entry.text)).toEqual([
      'a woman stands',
      '雨が降る。',
    ])
    expect(migrated.dialogue.map(({ at, text }) => [at, text])).toEqual([
      ['00:03.0', '……ん……'],
      ['00:08.0', '……はぁ……'],
    ])
  })

  it('タグ付きの旧ブロック 1 件は従来どおり 1 行の台詞になる', () => {
    const migrated = splitDialogueFromBlocks([
      block(
        'a',
        'At 00:12.5 she whispers or murmurs, lips barely moving: <d>[Japanese] ……まだ……</d>',
      ),
    ])
    expect(migrated.blocks).toEqual([])
    expect(migrated.dialogue.map(({ at, text }) => [at, text])).toEqual([
      ['00:12.5', '……まだ……'],
    ])
  })
})
