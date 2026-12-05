/**
 * #206: セリフ・音声指示を「音声枠」として分離する純関数。
 *
 * - 時刻の正規化（`0:03` / `3` / `3.5` → `00:03.0`）
 * - 生成時の `<d>[Japanese] …</d>` 合成と時刻順の並び
 * - 旧ブクマ・下書きの台詞ブロックを `dialogue` へ振り分け
 * - セリフ 0 件なら従来と同じ出力
 */
import { describe, expect, it } from 'vitest'
import {
  blocksFromChips,
  dialogueSeconds,
  formatDialogueTime,
  isDialogueBlockText,
  normalizeDialogueTime,
  normalizePromptComposition,
  promptCompositionFromText,
  splitDialogueFromBlocks,
  withPromptBlocks,
  type PromptBlock,
  type PromptComposition,
} from '../src/promptlab/composition'
import { loadBlockDocument } from '../src/promptlab/blockDraft'
import { promptDraftKey } from '../src/promptlab/editing'
import {
  addDialogueLine,
  dialogueLineText,
  dialoguePromptText,
  moveDialogueLineBy,
  nextDialogueTime,
  sortDialogueLines,
  updateDialogueTime,
} from '../src/promptlab/dialogue'
import { buildEffectivePrompt } from '../src/promptlab/effectivePrompt'
import { createPromptBookmark, restorePromptBookmark } from '../src/promptlab/bookmarks'

function block(
  id: string,
  text: string,
  role: PromptBlock['role'] = 'action',
  enabled = true,
): PromptBlock {
  return { id, text, role, enabled, weight: 1 }
}

function dialogue(
  at: string,
  text: string,
): { id: string; at: string; text: string } {
  return { id: `d-${at}`, at, text }
}

describe('#206 時刻の正規化', () => {
  it('MM:SS.s へ揃える', () => {
    expect(formatDialogueTime(3)).toBe('00:03.0')
    expect(formatDialogueTime(65.5)).toBe('01:05.5')
    expect(formatDialogueTime(0)).toBe('00:00.0')
    expect(formatDialogueTime(-1)).toBeNull()
    expect(formatDialogueTime(Number.NaN)).toBeNull()
  })

  it('0:03 / 3 / 3.5 / 全角を受け付ける', () => {
    expect(normalizeDialogueTime('00:03.0')).toBe('00:03.0')
    expect(normalizeDialogueTime('0:03')).toBe('00:03.0')
    expect(normalizeDialogueTime('1:02.5')).toBe('01:02.5')
    expect(normalizeDialogueTime('3')).toBe('00:03.0')
    expect(normalizeDialogueTime('3.5')).toBe('00:03.5')
    expect(normalizeDialogueTime(8)).toBe('00:08.0')
    expect(normalizeDialogueTime('０：０３')).toBe('00:03.0')
  })

  it('解釈できない値は null（時刻は変えない）', () => {
    expect(normalizeDialogueTime('')).toBeNull()
    expect(normalizeDialogueTime('abc')).toBeNull()
    expect(normalizeDialogueTime('1:75')).toBeNull()
    expect(normalizeDialogueTime(-3)).toBeNull()
    expect(dialogueSeconds('00:03.0')).toBe(3)
    expect(dialogueSeconds('壊れ')).toBeNull()
  })
})

describe('#206 セリフの編集', () => {
  it('追加は 3.0 秒から 5 秒刻み', () => {
    const first = addDialogueLine([], { text: '……ん……' })
    expect(first.line.at).toBe('00:03.0')
    const second = addDialogueLine(first.lines, { text: '……はぁ……' })
    expect(second.line.at).toBe('00:08.0')
    expect(nextDialogueTime(second.lines)).toBe('00:13.0')
  })

  it('時刻の変更・並べ替えができる', () => {
    const lines = [dialogue('00:03.0', 'a'), dialogue('00:08.0', 'b')]
    expect(updateDialogueTime(lines, lines[0].id, '0:10')[0].at).toBe('00:10.0')
    expect(
      moveDialogueLineBy(lines, lines[1].id, -1).map((line) => line.text),
    ).toEqual(['b', 'a'])
  })

  it('生成時は時刻順に並べ、書式は既存スクリプトと同じ', () => {
    const lines = [dialogue('00:08.0', '……はぁ……'), dialogue('00:03.0', '……ん……')]
    expect(sortDialogueLines(lines).map((line) => line.at)).toEqual([
      '00:03.0',
      '00:08.0',
    ])
    expect(dialogueLineText(lines[1])).toBe(
      'At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
    )
    expect(dialoguePromptText(lines).split('\n')).toEqual([
      'At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
      'At 00:08.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……はぁ……</d>',
    ])
    expect(dialoguePromptText([])).toBe('')
  })
})

describe('#206 生成プロンプトの組み立て', () => {
  it('本文の末尾にセリフ、最後に Avoid を付ける', () => {
    const composition: PromptComposition = {
      adopted: [],
      negative: [{ text: 'blurry', role: 'action', weight: 1 }],
      blocks: [block('a', 'a woman walks')],
      dialogue: [dialogue('00:08.0', '……はぁ……'), dialogue('00:03.0', '……ん……')],
    }
    const effective = buildEffectivePrompt(composition)
    expect(effective.positive).toBe(
      [
        'a woman walks',
        'At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
        'At 00:08.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……はぁ……</d>',
      ].join('\n'),
    )
    expect(effective.text).toBe(`${effective.positive}\nAvoid: blurry`)
  })

  it('セリフ 0 件なら従来と同じ出力', () => {
    const legacy = buildEffectivePrompt({
      adopted: [],
      negative: [{ text: 'blurry', role: 'action', weight: 1 }],
      blocks: [block('a', 'a woman walks'), block('b', 'soft light', 'light')],
    })
    expect(legacy).toEqual({
      positive: 'a woman walks soft light',
      negative: 'blurry',
      text: 'a woman walks soft light\nAvoid: blurry',
    })
  })
})

describe('#206 旧データの移行', () => {
  it('台詞だけのブロックを dialogue へ振り分ける（3 秒 + 5 秒刻み）', () => {
    const blocks = [
      block('a', 'a woman stands'),
      block('b', '……ん……'),
      block('c', '……はぁ……', 'dialogue'),
      block('d', '雨が降る。'),
    ]
    const migrated = splitDialogueFromBlocks(blocks)
    expect(migrated.blocks.map((entry) => entry.text)).toEqual([
      'a woman stands',
      '雨が降る。',
    ])
    expect(migrated.dialogue.map(({ at, text }) => [at, text])).toEqual([
      ['00:03.0', '……ん……'],
      ['00:08.0', '……はぁ……'],
    ])
    expect(isDialogueBlockText('雨が降る。')).toBe(false)
    expect(isDialogueBlockText('……ん……')).toBe(true)
  })

  it('blocks を持つ旧ブクマを読み込むと dialogue が分かれる', () => {
    const normalized = normalizePromptComposition({
      blocks: [
        { id: 'a', text: 'a woman stands', role: 'identity', enabled: true, weight: 1 },
        { id: 'b', text: '……ん……', role: 'action', enabled: true, weight: 1 },
      ],
      negative: [],
    })
    expect(normalized.blocks?.map((entry) => entry.text)).toEqual(['a woman stands'])
    expect(normalized.adopted.map((entry) => entry.text)).toEqual(['a woman stands'])
    expect(normalized.dialogue?.map(({ at, text }) => [at, text])).toEqual([
      ['00:03.0', '……ん……'],
    ])
  })

  it('旧チップのみの構成も台詞を分ける', () => {
    const normalized = normalizePromptComposition({
      adopted: [
        { text: 'a woman stands', role: 'identity', weight: 1 },
        { text: '……ん……', role: 'action', weight: 1 },
      ],
      negative: [],
    })
    expect(normalized.blocks?.map((entry) => entry.text)).toEqual(['a woman stands'])
    expect(normalized.dialogue?.[0].text).toBe('……ん……')
  })

  it('明示的な dialogue はそのまま（時刻も保持）', () => {
    const normalized = normalizePromptComposition({
      blocks: [{ id: 'a', text: 'a woman stands', role: 'identity', enabled: true, weight: 1 }],
      negative: [],
      dialogue: [{ id: 'd', at: '00:12.0', text: '……まだ……' }],
    })
    expect(normalized.dialogue).toEqual([
      { id: 'd', at: '00:12.0', text: '……まだ……' },
    ])
    expect(normalized.blocks?.map((entry) => entry.text)).toEqual(['a woman stands'])
  })

  it('withPromptBlocks はセリフを落とさない', () => {
    const composition: PromptComposition = {
      adopted: [],
      negative: [],
      blocks: [block('a', 'one')],
      dialogue: [dialogue('00:03.0', '……ん……')],
    }
    const next = withPromptBlocks(composition, [block('a', 'changed')])
    expect(next.dialogue?.[0].text).toBe('……ん……')
    expect(next.blocks?.[0].text).toBe('changed')
  })

  it('ブクマ保存・復元の往復でセリフが残る', () => {
    const { bookmark } = createPromptBookmark([], {
      composition: {
        adopted: blocksFromChips([
          { text: 'a woman stands', role: 'identity', weight: 1 },
        ]),
        negative: [],
        blocks: [
          block('a', 'a woman stands', 'identity'),
          block('b', '……ん……'),
        ],
      },
    })
    const restored = restorePromptBookmark(bookmark)
    expect(restored.blocks?.map((entry) => entry.text)).toEqual(['a woman stands'])
    expect(restored.dialogue).toHaveLength(1)
    expect(restored.dialogue?.[0].at).toBe('00:03.0')
  })

  it('生成済みプロンプトの台詞タグを読み戻す', () => {
    const loaded = promptCompositionFromText(
      [
        'a woman walks.',
        'At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] ……ん……</d>',
      ].join('\n'),
    )
    expect(loaded.blocks?.map((entry) => entry.text)).toEqual(['a woman walks.'])
    expect(loaded.dialogue?.map(({ at, text }) => [at, text])).toEqual([
      ['00:03.0', '……ん……'],
    ])
  })

  it('旧下書き（v2）の台詞ブロックを dialogue へ移行する', () => {
    window.localStorage.setItem(
      promptDraftKey('old-dialogue-draft'),
      JSON.stringify({
        version: 2,
        blocks: [
          { id: 'a', text: 'a woman stands', role: 'identity', enabled: true, weight: 1 },
          { id: 'b', text: '……ん……', role: 'action', enabled: true, weight: 1 },
        ],
      }),
    )

    const loaded = loadBlockDocument('old-dialogue-draft', [])
    expect(loaded.blocks.map((entry) => entry.text)).toEqual(['a woman stands'])
    expect(loaded.dialogue.map(({ at, text }) => [at, text])).toEqual([
      ['00:03.0', '……ん……'],
    ])
    window.localStorage.clear()
  })
})
