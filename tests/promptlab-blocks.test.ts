/**
 * #208: ブロック文書の純関数。
 *
 * - 旧チップ → ブロックの移行（1 チップ = 1 ブロック）
 * - 有効ブロックだけの effectivePrompt（1 スペース / Avoid）
 * - 分割・結合・挿入・並べ替え・複製・無効化
 * - クリップ本文の文単位分割
 * - 旧下書きの読み込み
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  blocksFromChips,
  chipsFromBlocks,
  isEmptyPromptComposition,
  materializePromptComposition,
  normalizePromptComposition,
  promptCompositionFromText,
  promptCompositionSignature,
  splitPromptSentences,
  type PromptBlock,
  type PromptChip,
} from '../src/promptlab/composition'
import {
  blocksEqual,
  duplicateBlock,
  effectivePrompt,
  effectivePromptText,
  insertBlockAt,
  mergeBlockIntoPrevious,
  moveBlockBeside,
  moveBlockBy,
  moveBlockToIndex,
  removeBlock,
  setBlockEnabled,
  setBlockWeight,
  splitBlock,
  updateBlockText,
} from '../src/promptlab/blocks'
import { loadBlockDraft, saveBlockDraft } from '../src/promptlab/blockDraft'
import { promptDraftKey } from '../src/promptlab/editing'

function block(id: string, text: string, weight = 1, enabled = true): PromptBlock {
  return { id, text, role: 'action', weight, enabled }
}

function chips(): PromptChip[] {
  return [
    { text: 'a woman walks', role: 'identity', weight: 1 },
    { text: 'camera pans', role: 'camera', weight: 1.25 },
  ]
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#208 旧チップからの移行', () => {
  it('1 チップ = 1 ブロックにし、有効なブロックをチップへ戻せる', () => {
    const blocks = blocksFromChips(chips())
    expect(blocks.map((entry) => entry.text)).toEqual(['a woman walks', 'camera pans'])
    expect(blocks.map((entry) => entry.role)).toEqual(['identity', 'camera'])
    expect(blocks.every((entry) => entry.enabled)).toBe(true)
    expect(chipsFromBlocks(blocks)).toEqual(chips())
  })

  it('無効なブロックはチップ（生成対象）に含めない', () => {
    const blocks = [block('a', 'keep'), block('b', 'drop', 1, false)]
    expect(chipsFromBlocks(blocks)).toEqual([{ text: 'keep', role: 'action', weight: 1 }])
  })

  it('旧構成は blocks を持たず、materialize でブロック化される', () => {
    const legacy = { adopted: chips(), negative: [] }
    expect(normalizePromptComposition(legacy)).toEqual(legacy)

    const materialized = materializePromptComposition(legacy)
    expect(materialized.blocks?.map((entry) => entry.text)).toEqual([
      'a woman walks',
      'camera pans',
    ])
    expect(materialized.adopted).toEqual(chips())
  })

  it('blocks を持つ構成は有効分から adopted を揃える', () => {
    const normalized = normalizePromptComposition({
      blocks: [
        { id: 'a', text: 'keep', role: 'action', enabled: true, weight: 1 },
        { id: 'b', text: 'drop', role: 'style', enabled: false, weight: 1 },
      ],
      negative: [],
    })
    expect(normalized.adopted).toEqual([{ text: 'keep', role: 'action', weight: 1 }])
    expect(normalized.blocks).toHaveLength(2)
  })

  it('空の構成は blocks が空でも空と判定する', () => {
    expect(isEmptyPromptComposition({ adopted: [], negative: [], blocks: [] })).toBe(true)
    expect(
      isEmptyPromptComposition({ adopted: [], negative: [], blocks: [block('a', 'x')] }),
    ).toBe(false)
  })
})

describe('#208 effectivePrompt', () => {
  it('有効なブロックを本文順に 1 スペースでつなぐ', () => {
    const blocks = [
      block('a', 'first'),
      block('b', 'second', 1.25),
      block('c', 'disabled', 1, false),
      block('d', ''),
    ]
    expect(effectivePromptText(blocks)).toBe('first (second:1.25)')
  })

  it('ネガティブは末尾に Avoid: で付ける', () => {
    const text = effectivePrompt({
      adopted: [],
      negative: [
        { text: 'blurry', role: 'action', weight: 1 },
        { text: 'lowres', role: 'action', weight: 1 },
      ],
      blocks: [block('a', 'a woman walks')],
    })
    expect(text).toBe('a woman walks\nAvoid: blurry, lowres')
  })

  it('旧構成（blocks 無し）でもチップから本文を作る', () => {
    expect(effectivePromptText([])).toBe('')
    expect(
      effectivePrompt({ adopted: chips(), negative: [] }),
    ).toBe('a woman walks (camera pans:1.25)')
  })

  it('無効化・weight の変更が反映される', () => {
    let blocks = [block('a', 'one'), block('b', 'two')]
    blocks = setBlockEnabled(blocks, 'a', false)
    blocks = setBlockWeight(blocks, 'b', 0.75)
    expect(effectivePromptText(blocks)).toBe('(two:0.75)')
  })
})

describe('#208 編集操作（純関数）', () => {
  it('splitBlock はカーソル位置で割り、後半へフォーカスする', () => {
    const result = splitBlock([block('a', 'hello world')], 'a', 5)!
    expect(result.blocks.map((entry) => entry.text)).toEqual(['hello', 'world'])
    expect(result.blocks[1].role).toBe('action')
    expect(result.focus.id).toBe(result.blocks[1].id)
    expect(result.focus.offset).toBe(0)
    expect(splitBlock([], 'missing', 0)).toBeNull()
  })

  it('mergeBlockIntoPrevious は空行を前の行へ結合する', () => {
    const result = mergeBlockIntoPrevious(
      [block('a', 'hello'), block('b', ''), block('c', 'world')],
      'b',
    )!
    expect(result.blocks.map((entry) => entry.text)).toEqual(['hello', 'world'])
    expect(result.focus).toEqual({ id: 'a', offset: 5 })
    expect(mergeBlockIntoPrevious([block('a', 'hello')], 'a')).toBeNull()
  })

  it('insertBlockAt は範囲外を端へ丸める', () => {
    const inserted = insertBlockAt([block('a', 'a')], 99, { text: 'b', role: 'camera' })
    expect(inserted.blocks.map((entry) => entry.text)).toEqual(['a', 'b'])
    expect(inserted.block.role).toBe('camera')

    const first = insertBlockAt([block('a', 'a')], -5, { text: 'z' })
    expect(first.blocks.map((entry) => entry.text)).toEqual(['z', 'a'])
  })

  it('moveBlockBy / moveBlockToIndex / moveBlockBeside が並べ替える', () => {
    const blocks = [block('a', 'a'), block('b', 'b'), block('c', 'c')]
    expect(moveBlockBy(blocks, 'b', -1).map((entry) => entry.id)).toEqual(['b', 'a', 'c'])
    expect(moveBlockBy(blocks, 'a', -1).map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(moveBlockToIndex(blocks, 'a', 2).map((entry) => entry.id)).toEqual(['b', 'c', 'a'])
    expect(moveBlockBeside(blocks, 'a', 'c', true).map((entry) => entry.id)).toEqual([
      'b',
      'c',
      'a',
    ])
    expect(moveBlockBeside(blocks, 'a', 'b', false).map((entry) => entry.id)).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('duplicateBlock / removeBlock / updateBlockText', () => {
    const source = [block('a', 'one'), block('b', 'two')]
    const duplicated = duplicateBlock(source, 'a')
    expect(duplicated.blocks.map((entry) => entry.text)).toEqual(['one', 'one', 'two'])
    expect(duplicated.block?.id).not.toBe('a')
    expect(source).toHaveLength(2)

    const edited = updateBlockText(source, 'b', 'changed')
    expect(edited[1].text).toBe('changed')
    expect(removeBlock(edited, 'a').map((entry) => entry.text)).toEqual(['changed'])
  })

  it('blocksEqual は ID を無視し、有効状態は比較する', () => {
    const a = [block('a', 'one')]
    const b = [block('b', 'one')]
    expect(blocksEqual(a, b)).toBe(true)
    expect(blocksEqual(a, [block('c', 'one', 1, false)])).toBe(false)
    expect(blocksEqual(a, [block('d', 'two')])).toBe(false)
  })
})

describe('#208 文単位の分割', () => {
  it('英文明は . ! ? の後ろの空白で割り、小数は割らない', () => {
    expect(splitPromptSentences('A woman walks. Camera pans! Is it 1.25?')).toEqual([
      'A woman walks.',
      'Camera pans!',
      'Is it 1.25?',
    ])
  })

  it('日本語の句点は空白が無くても割る', () => {
    expect(splitPromptSentences('猫が歩く。雨が降る！')).toEqual([
      '猫が歩く。',
      '雨が降る！',
    ])
  })

  it('改行・空行を畳み、クリップ本文をブロックにする', () => {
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
    expect(composition.negative.map((entry) => entry.text)).toEqual(['blurry', 'lowres'])
  })

  it('署名は有効 / 無効と並びを含む', () => {
    const a = { adopted: [], negative: [], blocks: [block('a', 'one')] }
    const b = { adopted: [], negative: [], blocks: [block('b', 'one', 1, false)] }
    expect(promptCompositionSignature(a)).not.toBe(promptCompositionSignature(b))
  })
})

describe('#208 下書きの移行', () => {
  it('旧チップ形式の下書きをブロックとして読み込む', () => {
    window.localStorage.setItem(
      promptDraftKey('legacy'),
      JSON.stringify({
        version: 1,
        adopted: [
          { id: 'c1', text: 'one', role: 'camera', weight: 1.25 },
          { id: 'c2', text: 'two', role: 'style', weight: 1 },
        ],
      }),
    )

    const loaded = loadBlockDraft('legacy', [])
    expect(loaded.map((entry) => entry.text)).toEqual(['one', 'two'])
    expect(loaded[0].role).toBe('camera')
    expect(loaded[0].weight).toBe(1.25)
    expect(loaded.every((entry) => entry.enabled)).toBe(true)
  })

  it('空行も保存し、元と同じならキーを消す', () => {
    const original = [block('a', 'one'), block('b', '')]
    saveBlockDraft('draft', original, original)
    expect(window.localStorage.getItem(promptDraftKey('draft'))).toBeNull()

    const changed = [block('a', 'one'), block('b', ''), block('c', 'three')]
    saveBlockDraft('draft', original, changed)
    expect(loadBlockDraft('draft', original).map((entry) => entry.text)).toEqual([
      'one',
      '',
      'three',
    ])
  })

  it('壊れた下書きは元のブロックへ戻す', () => {
    window.localStorage.setItem(promptDraftKey('broken'), '{broken')
    expect(loadBlockDraft('broken', [block('a', 'one')]).map((entry) => entry.text)).toEqual([
      'one',
    ])
  })
})
