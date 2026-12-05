/**
 * #121: 同じバッチの他クリップからの候補抽出。
 *
 * - 同じバッチの他クリップだけを使う（対象クリップ・別バッチは含めない）
 * - 採用中と既存候補を除く
 * - 同じ本文が複数のクリップに出ても 1 件にまとめる
 * - 空のバッチ・空プロンプトでも空配列を返す
 */
import { describe, expect, it } from 'vitest'
import type { PromptChunk } from '../src/api'
import {
  batchSiblingClips,
  collectUnusedChunks,
  promptBatchKey,
  type ChunkedClip,
} from '../src/promptlab/batchCandidates'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { normalizeForSearch } from '../src/promptlab/candidateModel'

function clip(
  id: string,
  overrides: Partial<PromptLabClip> = {},
): PromptLabClip {
  return { id, name: id, thumbSrc: null, ...overrides }
}

function chunk(text: string, role: PromptChunk['role'] = 'style'): PromptChunk {
  return { text, role }
}

function normalized(values: readonly string[]): Set<string> {
  return new Set(values.map((value) => normalizeForSearch(value)))
}

describe('#121 同じバッチの他クリップ', () => {
  it('同じバッチの他のクリップだけを返す（対象自身は除く）', () => {
    const target = clip('a', { batch: 'batch_01', batchPath: 'D:/out/batch_01', prompt: 'A' })
    const clips = [
      target,
      clip('b', { batch: 'batch_01', batchPath: 'D:/out/batch_01', prompt: 'B' }),
      clip('c', { batch: 'batch_01', batchPath: 'D:/out/batch_01', prompt: 'C' }),
    ]

    expect(batchSiblingClips(clips, target).map((row) => row.id)).toEqual(['b', 'c'])
  })

  it('別のバッチは含めない（同じバッチ名でもパスが違えば別扱い）', () => {
    const target = clip('a', { batch: 'batch_01', batchPath: 'D:/out/batch_01', prompt: 'A' })
    const clips = [
      target,
      clip('b', { batch: 'batch_01', batchPath: 'D:/out/batch_01', prompt: 'B' }),
      clip('c', { batch: 'batch_02', batchPath: 'D:/out/batch_02', prompt: 'C' }),
      clip('d', { batch: 'batch_01', batchPath: 'D:/other/batch_01', prompt: 'D' }),
    ]

    expect(batchSiblingClips(clips, target).map((row) => row.id)).toEqual(['b'])
    // パスが無いクリップはバッチ名で比較する（テスト用・手動の一覧向け）。
    expect(promptBatchKey({ batch: 'Batch_01' })).toBe('name:batch_01')
  })

  it('プロンプトが空・欠損のクリップは抽出対象にしない', () => {
    const target = clip('a', { batch: 'batch_01', prompt: 'A' })
    const clips = [
      target,
      clip('b', { batch: 'batch_01', prompt: '' }),
      clip('c', { batch: 'batch_01', prompt: null }),
      clip('d', { batch: 'batch_01', prompt: '   ' }),
      clip('e', { batch: 'batch_01', prompt: 'E' }),
    ]

    expect(batchSiblingClips(clips, target).map((row) => row.id)).toEqual(['e'])
  })

  it('バッチが特定できないクリップは対象なし', () => {
    const target = clip('flat', { prompt: 'A' })
    expect(batchSiblingClips([target, clip('other', { prompt: 'B' })], target)).toEqual([])
  })
})

describe('#121 未使用チャンクの収集', () => {
  it('ロールを保ったまま候補入力を返す', () => {
    const chunked: ChunkedClip[] = [
      {
        clipId: 'b',
        chunks: [chunk('A lamp casts a warm light.', 'light'), chunk('She waits by the door.', 'action')],
      },
    ]

    expect(collectUnusedChunks(chunked, { adoptedTexts: new Set() })).toEqual([
      { text: 'A lamp casts a warm light.', role: 'light' },
      { text: 'She waits by the door.', role: 'action' },
    ])
  })

  it('採用中と既に候補にある本文は除く', () => {
    const chunked: ChunkedClip[] = [
      {
        clipId: 'b',
        chunks: [
          chunk('cinematic lighting'),
          chunk('low angle close-up'),
          chunk('paper lantern glow'),
        ],
      },
    ]

    const collected = collectUnusedChunks(chunked, {
      adoptedTexts: normalized(['CINEMATIC  LIGHTING']),
      existingTexts: normalized(['low angle close-up']),
    })

    expect(collected.map((input) => input.text)).toEqual(['paper lantern glow'])
  })

  it('メタ情報や不完全な断片は候補にしない', () => {
    const chunked: ChunkedClip[] = [
      {
        clipId: 'b',
        chunks: [
          chunk('(still 149858861 left)'),
          chunk('defines her face'),
          chunk('and define her face'),
          chunk('cinematic lighting'),
        ],
      },
    ]

    expect(
      collectUnusedChunks(chunked, { adoptedTexts: new Set() }).map((input) => input.text),
    ).toEqual(['cinematic lighting'])
  })

  it('複数のクリップに同じ本文があっても 1 件にまとめる', () => {
    const chunked: ChunkedClip[] = [
      { clipId: 'b', chunks: [chunk('soft rim light'), chunk('neon sign')] },
      { clipId: 'c', chunks: [chunk('Soft  Rim Light'), chunk('neon sign')] },
    ]

    const collected = collectUnusedChunks(chunked, { adoptedTexts: new Set() })
    expect(collected.map((input) => input.text)).toEqual(['soft rim light', 'neon sign'])
  })

  it('空のバッチ・空プロンプトは空配列（表示を壊さない）', () => {
    expect(collectUnusedChunks([], { adoptedTexts: new Set() })).toEqual([])
    expect(collectUnusedChunks([{ clipId: 'b', chunks: [] }], { adoptedTexts: new Set() })).toEqual([])
    expect(
      collectUnusedChunks(
        [{ clipId: 'b', chunks: [chunk('   '), chunk('')] }],
        { adoptedTexts: new Set() },
      ),
    ).toEqual([])
  })
})
