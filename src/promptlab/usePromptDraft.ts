/**
 * #120: チップ編集の状態フック。
 *
 * 初期値は保存済みの下書き（無ければクリップの元プロンプト）。
 * 変更のたびに下書きを保存するので、再起動後も並び順と weight が残る。
 * コンポーネント側はクリップごとに `key` を付けて作り直す（クリップ切替で読み直す）。
 */
import { useCallback, useEffect, useState } from 'react'
import {
  clearPromptDraft,
  isPromptDraftPristine,
  loadPromptDraft,
  moveChipBeside,
  moveChipBy,
  moveChipToIndex,
  removeChip,
  saveBookmarkSnapshot,
  savePromptDraft,
  setChipWeight,
} from './model'
import type { PromptBookmark, PromptChip, PromptClip, PromptDraft } from './model'

export type PromptDraftController = {
  draft: PromptDraft
  /** 元のプロンプトから何か変わっているか（「元に戻す」の有効判定）。 */
  dirty: boolean
  moveBy: (id: string, delta: number) => void
  moveToIndex: (id: string, index: number) => void
  moveBeside: (id: string, targetId: string, after: boolean) => void
  changeWeight: (id: string, weight: number) => void
  moveToCandidate: (id: string) => void
  adoptCandidate: (id: string) => void
  remove: (id: string) => void
  reset: () => void
  saveBookmark: () => PromptBookmark
}

export function usePromptDraft(clip: PromptClip): PromptDraftController {
  const [draft, setDraft] = useState<PromptDraft>(() => loadPromptDraft(clip))

  // 変更をそのまま下書きへ。元に戻したときは savePromptDraft 側が保存を消す。
  useEffect(() => {
    savePromptDraft(clip, draft)
  }, [clip, draft])

  const moveBy = useCallback((id: string, delta: number) => {
    setDraft((current) => ({
      ...current,
      adopted: moveChipBy(current.adopted, id, delta),
    }))
  }, [])

  const moveToIndex = useCallback((id: string, index: number) => {
    setDraft((current) => ({
      ...current,
      adopted: moveChipToIndex(current.adopted, id, index),
    }))
  }, [])

  const moveBeside = useCallback((id: string, targetId: string, after: boolean) => {
    setDraft((current) => ({
      ...current,
      adopted: moveChipBeside(current.adopted, id, targetId, after),
    }))
  }, [])

  const changeWeight = useCallback((id: string, weight: number) => {
    setDraft((current) => ({
      ...current,
      adopted: setChipWeight(current.adopted, id, weight),
      candidates: setChipWeight(current.candidates, id, weight),
    }))
  }, [])

  const moveToCandidate = useCallback((id: string) => {
    setDraft((current) => {
      const chip = current.adopted.find((candidate) => candidate.id === id)
      if (!chip) return current
      return {
        adopted: removeChip(current.adopted, id),
        candidates: [chip, ...removeChip(current.candidates, id)],
      }
    })
  }, [])

  const adoptCandidate = useCallback((id: string) => {
    setDraft((current) => {
      const chip = current.candidates.find((candidate) => candidate.id === id)
      if (!chip) return current
      return {
        adopted: [...current.adopted, chip],
        candidates: removeChip(current.candidates, id),
      }
    })
  }, [])

  const remove = useCallback((id: string) => {
    setDraft((current) => ({
      adopted: removeChip(current.adopted, id),
      candidates: removeChip(current.candidates, id),
    }))
  }, [])

  const reset = useCallback(() => {
    clearPromptDraft(clip.id)
    setDraft({ adopted: clip.chunks.map((chip) => ({ ...chip })), candidates: [] })
  }, [clip])

  const saveBookmark = useCallback(() => {
    return saveBookmarkSnapshot({
      clipId: clip.id,
      clipName: clip.name,
      chunks: draft.adopted,
    })
  }, [clip.id, clip.name, draft.adopted])

  return {
    draft,
    dirty: !isPromptDraftPristine(clip, draft),
    moveBy,
    moveToIndex,
    moveBeside,
    changeWeight,
    moveToCandidate,
    adoptCandidate,
    remove,
    reset,
    saveBookmark,
  }
}

/** テスト・呼び出し側でチップの表示名を組み立てる。 */
export function chipAriaLabel(chip: PromptChip, label: string): string {
  return `${label} ${chip.text} weight ${chip.weight.toFixed(2)}`
}
