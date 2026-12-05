/**
 * #133: 候補の下書きストア（モック）。
 *
 * #132 の FTS5 / CRUD が入るまでは localStorage に `CandidateBoard` を丸ごと
 * 持つ。画面側はこのフックだけを使い、保存先を Tauri コマンドへ差し替えても
 * UI を変えずに済むようにする。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  addCandidate,
  addCandidates,
  recordCandidateUsage,
  restoreCandidate,
  seedBoard,
  softDeleteCandidate,
  toggleCandidateFavorite,
  type CandidateBoard,
  type NewCandidateInput,
} from './candidateModel'

export const CANDIDATE_STORAGE_KEY = 'works-browser.promptlab.candidates.v1'

type UseCandidateBoardOptions = {
  /** テストや将来の IPC から初期値を渡す。省略時は localStorage → サンプル。 */
  initialBoard?: CandidateBoard
  /** false にすると localStorage へ書かない（テスト用）。 */
  persist?: boolean
  storageKey?: string
}

function isBoard(value: unknown): value is CandidateBoard {
  if (!value || typeof value !== 'object') return false
  const board = value as Partial<CandidateBoard>
  if (!Array.isArray(board.candidates)) return false
  return board.candidates.every((candidate) => {
    if (!candidate || typeof candidate !== 'object') return false
    const row = candidate as Record<string, unknown>
    return (
      typeof row.id === 'string' &&
      typeof row.text === 'string' &&
      typeof row.role === 'string' &&
      typeof row.kind === 'string' &&
      typeof row.language === 'string' &&
      typeof row.favorite === 'boolean' &&
      typeof row.usage === 'number'
    )
  })
}

function loadBoard(storageKey: string): CandidateBoard | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isBoard(parsed) ? parsed : null
  } catch {
    return null
  }
}

function saveBoard(storageKey: string, board: CandidateBoard): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(board))
  } catch {
    // 容量超過などで保存できなくても、その場の操作は続けられるようにする。
  }
}

export function useCandidateBoard(options: UseCandidateBoardOptions = {}) {
  const { initialBoard, persist = true, storageKey = CANDIDATE_STORAGE_KEY } = options
  const [board, setBoard] = useState<CandidateBoard>(
    () => initialBoard ?? loadBoard(storageKey) ?? seedBoard(),
  )

  useEffect(() => {
    if (!persist) return
    saveBoard(storageKey, board)
  }, [board, persist, storageKey])

  const add = useCallback(
    (input: NewCandidateInput) => {
      // 追加はクリック / Enter の 1 操作ずつなので、その時点の board で計算する。
      const result = addCandidate(board, input)
      setBoard(result.board)
      return result
    },
    [board],
  )

  /** #121: バッチ抽出など、まとめて追加する操作向け。 */
  const addMany = useCallback(
    (inputs: readonly NewCandidateInput[]) => {
      const result = addCandidates(board, inputs)
      setBoard(result.board)
      return result
    },
    [board],
  )

  const adopt = useCallback((id: string) => {
    setBoard((current) => recordCandidateUsage(current, id))
  }, [])

  const softDelete = useCallback((id: string) => {
    setBoard((current) => softDeleteCandidate(current, id))
  }, [])

  const restore = useCallback((id: string) => {
    setBoard((current) => restoreCandidate(current, id))
  }, [])

  const toggleFavorite = useCallback((id: string) => {
    setBoard((current) => toggleCandidateFavorite(current, id))
  }, [])

  const actions = useMemo(
    () => ({ add, addMany, adopt, softDelete, restore, toggleFavorite }),
    [add, addMany, adopt, softDelete, restore, toggleFavorite],
  )

  return { board, ...actions }
}
