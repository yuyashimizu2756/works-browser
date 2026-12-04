import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearPromptDraft,
  hasPromptDraft,
  isPromptDraftPristine,
  loadPromptDraft,
  moveChipBeside,
  moveChipBy,
  moveChipToIndex,
  promptDraftKey,
  savePromptDraft,
  setChipWeight,
  toEditableChips,
  toPromptChips,
} from '../src/promptlab/editing'
import type { EditableChip } from '../src/promptlab/editing'
import type { PromptChip } from '../src/promptlab/composition'

function original(): PromptChip[] {
  return [
    { text: 'text a', role: 'action', weight: 1 },
    { text: 'text b', role: 'camera', weight: 1 },
    { text: 'text c', role: 'light', weight: 1 },
  ]
}

function editable(id: string, weight = 1): EditableChip {
  return { id, text: `text ${id}`, role: 'action', weight }
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#120 チップの並べ替え（純関数）', () => {
  it('moveChipBy は隣と入れ替わり、端では動かない', () => {
    const chips = [editable('a'), editable('b'), editable('c')]
    expect(moveChipBy(chips, 'b', -1).map((c) => c.id)).toEqual(['b', 'a', 'c'])
    expect(moveChipBy(chips, 'b', 1).map((c) => c.id)).toEqual(['a', 'c', 'b'])
    expect(moveChipBy(chips, 'a', -1).map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(moveChipBy(chips, 'c', 1).map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(moveChipBy(chips, 'missing', 1).map((c) => c.id)).toEqual(['a', 'b', 'c'])
  })

  it('moveChipToIndex は範囲外を端へ丸める', () => {
    const chips = [editable('a'), editable('b'), editable('c')]
    expect(moveChipToIndex(chips, 'a', 2).map((c) => c.id)).toEqual(['b', 'c', 'a'])
    expect(moveChipToIndex(chips, 'c', 0).map((c) => c.id)).toEqual(['c', 'a', 'b'])
    expect(moveChipToIndex(chips, 'a', 99).map((c) => c.id)).toEqual(['b', 'c', 'a'])
  })

  it('moveChipBeside は対象の前後へ移す（前後で位置がずれない）', () => {
    const chips = [editable('a'), editable('b'), editable('c'), editable('d')]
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
    expect(moveChipBeside(chips, 'a', 'a', true).map((c) => c.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
  })

  it('setChipWeight は composition の 0.5–1.5 へ丸める', () => {
    const chips = [editable('a'), editable('b')]
    expect(setChipWeight(chips, 'a', 1.25)[0].weight).toBe(1.25)
    expect(setChipWeight(chips, 'a', 9)[0].weight).toBe(1.5)
    expect(setChipWeight(chips, 'a', 0.1)[0].weight).toBe(0.5)
  })

  it('toPromptChips は編集用 ID を落とす', () => {
    expect(toPromptChips([editable('a', 1.25)])).toEqual([
      { text: 'text a', role: 'action', weight: 1.25 },
    ])
  })
})

describe('#120 下書きの保存と復元', () => {
  it('保存が無ければ元のプロンプトを編集可能な形で返す', () => {
    const source = original()
    const draft = loadPromptDraft('test', source)
    expect(draft.adopted.map((c) => c.text)).toEqual(['text a', 'text b', 'text c'])
    expect(draft.candidates).toEqual([])
    expect(hasPromptDraft('test')).toBe(false)
  })

  it('並び順と weight が localStorage から復元される', () => {
    const source = original()
    const draft = {
      adopted: [editable('c', 1.25), editable('a'), editable('b')],
      candidates: [editable('x')],
    }
    savePromptDraft('test', source, draft)
    expect(hasPromptDraft('test')).toBe(true)

    const restored = loadPromptDraft('test', source)
    expect(restored.adopted.map((c) => c.id)).toEqual(['c', 'a', 'b'])
    expect(restored.adopted[0].weight).toBe(1.25)
    expect(restored.candidates.map((c) => c.text)).toEqual(['text x'])
  })

  it('キーごとに別の下書きを持つ', () => {
    const source = original()
    savePromptDraft('first', source, {
      adopted: [editable('a', 0.8), editable('b'), editable('c')],
      candidates: [],
    })
    expect(loadPromptDraft('second', source).adopted.map((c) => c.text)).toEqual([
      'text a',
      'text b',
      'text c',
    ])
    expect(loadPromptDraft('first', source).adopted[0].weight).toBe(0.8)
  })

  it('元に戻す（clearPromptDraft）で保存が消える', () => {
    const source = original()
    savePromptDraft('test', source, {
      adopted: [editable('c'), editable('a', 0.5)],
      candidates: [],
    })
    expect(window.localStorage.getItem(promptDraftKey('test'))).not.toBeNull()

    clearPromptDraft('test')
    expect(hasPromptDraft('test')).toBe(false)
    expect(loadPromptDraft('test', source).adopted.map((c) => c.text)).toEqual([
      'text a',
      'text b',
      'text c',
    ])
  })

  it('壊れた JSON は無視して元のプロンプトへ戻す', () => {
    const source = original()
    window.localStorage.setItem(promptDraftKey('test'), '{broken')
    expect(loadPromptDraft('test', source).adopted.map((c) => c.text)).toEqual([
      'text a',
      'text b',
      'text c',
    ])
  })

  it('元と同じ内容なら保存キーを残さない', () => {
    const source = original()
    savePromptDraft('test', source, {
      adopted: toEditableChips(source),
      candidates: [],
    })
    expect(hasPromptDraft('test')).toBe(false)
  })

  it('保存済みの未知ロール・範囲外 weight・重複 ID を補正する', () => {
    const source = original()
    window.localStorage.setItem(
      promptDraftKey('test'),
      JSON.stringify({
        adopted: [
          { text: 'unknown role', role: 'nope', weight: 9 },
          { id: 'dup', text: 'same id 1', role: 'camera', weight: 1 },
          { id: 'dup', text: 'same id 2', role: 'light', weight: 0.1 },
        ],
        candidates: [],
      }),
    )
    const restored = loadPromptDraft('test', source)
    expect(restored.adopted.map((c) => c.role)).toEqual(['action', 'camera', 'light'])
    expect(restored.adopted.map((c) => c.weight)).toEqual([1.5, 1, 0.5])
    expect(new Set(restored.adopted.map((c) => c.id)).size).toBe(3)
  })

  it('候補だけが残っていれば「元に戻す」対象（未保存の変更）になる', () => {
    const source = original()
    const draft = { adopted: toEditableChips(source), candidates: [editable('x')] }
    expect(isPromptDraftPristine(source, draft)).toBe(false)
    savePromptDraft('test', source, draft)
    expect(hasPromptDraft('test')).toBe(true)
  })
})
