import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearPromptDraft,
  loadPromptDraft,
  moveChipBeside,
  moveChipBy,
  moveChipToIndex,
  promptDraftKey,
  readPromptBookmarks,
  saveBookmarkSnapshot,
  savePromptDraft,
  setChipWeight,
} from '../src/promptlab/model'
import type { PromptChip, PromptClip } from '../src/promptlab/model'

function chip(id: string, weight = 1): PromptChip {
  return { id, text: `text ${id}`, role: 'action', weight }
}

function clip(): PromptClip {
  return {
    id: 'clip-1',
    batch: 'batch',
    name: '01_shot',
    chunks: [chip('a'), chip('b'), chip('c')],
  }
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#120 チップの並べ替え（純関数）', () => {
  it('moveChipBy は隣と入れ替わり、端では動かない', () => {
    const chips = [chip('a'), chip('b'), chip('c')]
    expect(moveChipBy(chips, 'b', -1).map((c) => c.id)).toEqual(['b', 'a', 'c'])
    expect(moveChipBy(chips, 'b', 1).map((c) => c.id)).toEqual(['a', 'c', 'b'])
    expect(moveChipBy(chips, 'a', -1).map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(moveChipBy(chips, 'c', 1).map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(moveChipBy(chips, 'missing', 1).map((c) => c.id)).toEqual(['a', 'b', 'c'])
  })

  it('moveChipToIndex は範囲外を端へ丸める', () => {
    const chips = [chip('a'), chip('b'), chip('c')]
    expect(moveChipToIndex(chips, 'a', 2).map((c) => c.id)).toEqual(['b', 'c', 'a'])
    expect(moveChipToIndex(chips, 'c', 0).map((c) => c.id)).toEqual(['c', 'a', 'b'])
    expect(moveChipToIndex(chips, 'a', 99).map((c) => c.id)).toEqual(['b', 'c', 'a'])
  })

  it('moveChipBeside は対象の前後へ移す（前後で位置がずれない）', () => {
    const chips = [chip('a'), chip('b'), chip('c'), chip('d')]
    expect(moveChipBeside(chips, 'a', 'c', false).map((c) => c.id)).toEqual([
      'b',
      'a',
      'c',
      'd',
    ])
    expect(moveChipBeside(chips, 'a', 'c', true).map((c) => c.id)).toEqual([
      'b',
      'c',
      'a',
      'd',
    ])
    expect(moveChipBeside(chips, 'd', 'b', false).map((c) => c.id)).toEqual([
      'a',
      'd',
      'b',
      'c',
    ])
    expect(moveChipBeside(chips, 'a', 'a', true)).toBe(chips)
  })

  it('setChipWeight は 0.5–1.5 に丸める', () => {
    const chips = [chip('a'), chip('b')]
    expect(setChipWeight(chips, 'a', 1.25)[0].weight).toBe(1.25)
    expect(setChipWeight(chips, 'a', 9)[0].weight).toBe(1.5)
    // プロトタイプは `Number(w) || 1` なので 0 は 1（スライダーは 0.5 未満を出さない）。
    expect(setChipWeight(chips, 'a', 0)[0].weight).toBe(1)
    expect(setChipWeight(chips, 'a', 0.1)[0].weight).toBe(0.5)
  })
})

describe('#120 下書きの保存と復元', () => {
  it('保存が無ければ元のクリップを返す', () => {
    const draft = loadPromptDraft(clip())
    expect(draft.adopted.map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(draft.candidates).toEqual([])
  })

  it('並び順と weight が localStorage から復元される', () => {
    const source = clip()
    const reordered = moveChipBy(source.chunks, 'c', -1)
    const weighted = setChipWeight(reordered, 'c', 1.25)
    savePromptDraft(source, { adopted: weighted, candidates: [chip('x')] })

    const restored = loadPromptDraft(source)
    expect(restored.adopted.map((c) => c.id)).toEqual(['a', 'c', 'b'])
    expect(restored.adopted[1].weight).toBe(1.25)
    expect(restored.candidates.map((c) => c.text)).toEqual(['text x'])
  })

  it('クリップごとに別の下書きを持つ', () => {
    const first = clip()
    const second: PromptClip = { ...clip(), id: 'clip-2', chunks: [chip('z')] }
    savePromptDraft(first, {
      adopted: [chip('a', 0.8), chip('b'), chip('c')],
      candidates: [],
    })
    expect(loadPromptDraft(second).adopted.map((c) => c.id)).toEqual(['z'])
    expect(loadPromptDraft(first).adopted[0].weight).toBe(0.8)
  })

  it('元に戻す（clearPromptDraft）で保存が消える', () => {
    const source = clip()
    savePromptDraft(source, { adopted: [chip('c'), chip('a', 0.5)], candidates: [] })
    expect(window.localStorage.getItem(promptDraftKey(source.id))).not.toBeNull()

    clearPromptDraft(source.id)
    const restored = loadPromptDraft(source)
    expect(restored.adopted.map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(restored.adopted.every((c) => c.weight === 1)).toBe(true)
  })

  it('壊れた JSON は無視して元のクリップへ戻す', () => {
    const source = clip()
    window.localStorage.setItem(promptDraftKey(source.id), '{broken')
    expect(loadPromptDraft(source).adopted.map((c) => c.id)).toEqual(['a', 'b', 'c'])
  })

  it('元と同じ内容なら保存キーを残さない', () => {
    const source = clip()
    savePromptDraft(source, { adopted: source.chunks, candidates: [] })
    expect(window.localStorage.getItem(promptDraftKey(source.id))).toBeNull()
  })

  it('保存済みの未知ロール・範囲外 weight を補正する', () => {
    const source = clip()
    window.localStorage.setItem(
      promptDraftKey(source.id),
      JSON.stringify({
        adopted: [
          { text: 'unknown role', role: 'nope', weight: 9 },
          { id: 'dup', text: 'same id 1', role: 'camera', weight: 1 },
          { id: 'dup', text: 'same id 2', role: 'light', weight: 0.1 },
        ],
        candidates: [],
      }),
    )
    const restored = loadPromptDraft(source)
    expect(restored.adopted.map((c) => c.role)).toEqual(['action', 'camera', 'light'])
    expect(restored.adopted.map((c) => c.weight)).toEqual([1.5, 1, 0.5])
    expect(new Set(restored.adopted.map((c) => c.id)).size).toBe(3)
  })
})

describe('#120 ブクマのスナップショット', () => {
  it('現在の構成を 1 件保存し、名前を連番にする', () => {
    const source = clip()
    const first = saveBookmarkSnapshot({
      clipId: source.id,
      clipName: source.name,
      chunks: [chip('a', 1.25), chip('b')],
    })
    const second = saveBookmarkSnapshot({
      clipId: source.id,
      clipName: source.name,
      chunks: [chip('c')],
    })

    expect(first.name).toBe('01_shot #1')
    expect(second.name).toBe('01_shot #2')
    const stored = readPromptBookmarks()
    expect(stored).toHaveLength(2)
    expect(stored[0].chunks).toEqual([
      { text: 'text c', role: 'action', weight: 1 },
    ])
    expect(stored[1].chunks[0].weight).toBe(1.25)
  })
})
