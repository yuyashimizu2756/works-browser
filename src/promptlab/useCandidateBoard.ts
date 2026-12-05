/**
 * #195: 候補ボードの保存先を DB（`prompt_units`）へ切り替える。
 *
 * - デスクトップ（Tauri）では起動時に DB から読み、変更は楽観更新して
 *   失敗したら元へ戻す。
 * - 検索は入力のデバウンス（150ms）＋正規化。本文は FTS5 trigram で引き、
 *   ロール・種類・言語の日本語名は読み込み済みの一覧から補う。
 * - 論理削除のまま「削除済み」から復元できる。
 * - 旧 localStorage があれば初回だけ DB へ移す（`candidateMigration.ts`）。
 * - テストやブラウザ単体（`npm run dev`）では `initialBoard` か localStorage で
 *   従来どおり動く。画面は `PromptCandidate` の配列だけを見ればよい。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import {
  addCandidate,
  addCandidates,
  cleanCandidateText,
  createCandidate,
  matchesQuery,
  normalizeForSearch,
  recordCandidateUsage,
  restoreCandidate,
  seedBoard,
  softDeleteCandidate,
  toggleCandidateFavorite,
  type AddCandidateResult,
  type AddCandidatesResult,
  type CandidateBoard,
  type NewCandidateInput,
  type PromptCandidate,
} from './candidateModel'
import { PROMPT_UNITS_IMPORTED_EVENT } from './candidateEvents'
import {
  CANDIDATE_STORAGE_KEY,
  migrateLegacyCandidates,
  readLegacyBoard,
} from './candidateMigration'
import {
  createCandidateStore,
  type CandidateCollection,
  type CandidatePatch,
  type CandidateStore,
  type NewCandidateRecord,
} from './candidateStore'
import { describeError } from '../lib/format'

export { CANDIDATE_STORAGE_KEY }

/** 入力が止まってから DB へ問い合わせるまで。 */
export const CANDIDATE_SEARCH_DEBOUNCE_MS = 150

/** 一覧・検索で一度に読む上限（Rust 側の clamp と同じ）。 */
const CANDIDATE_PAGE_LIMIT = 1000

type UseCandidateBoardOptions = {
  /** テスト用の初期値。渡すと DB へは接続しない（#133 のまま）。 */
  initialBoard?: CandidateBoard
  /** false にすると localStorage へ書かない（テスト用）。 */
  persist?: boolean
  storageKey?: string
  /** テスト用の DB アダプタ。渡すとデスクトップ判定を飛ばして DB モードになる。 */
  store?: CandidateStore
  /** 旧 localStorage の移行を行うか（既定 true）。 */
  migrateLegacy?: boolean
}

function numericId(id: string): number | null {
  const value = Number(id)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function replaceIn(
  candidates: readonly PromptCandidate[],
  next: PromptCandidate,
): PromptCandidate[] {
  return candidates.map((candidate) => (candidate.id === next.id ? next : candidate))
}

/** 楽観更新の仮 id を、DB が返した行へ差し替える。 */
function replaceById(
  candidates: readonly PromptCandidate[],
  id: string,
  next: PromptCandidate,
): PromptCandidate[] {
  return candidates.map((candidate) => (candidate.id === id ? next : candidate))
}

function removeFrom(candidates: readonly PromptCandidate[], id: string): PromptCandidate[] {
  return candidates.filter((candidate) => candidate.id !== id)
}

/**
 * DB の本文検索に、画面側の日本語名（ロール・種類・言語）の一致を足す。
 *
 * FTS は本文だけを見るため、「照明」「フレーズ」「日本語」のような語は
 * 読み込み済みの一覧から拾う。同じ本文は 1 行にまとめる。
 */
function mergeLabelMatches(
  fromDatabase: readonly PromptCandidate[],
  snapshot: readonly PromptCandidate[],
  query: string,
): PromptCandidate[] {
  if (!query) return [...fromDatabase]
  const merged = [...fromDatabase]
  const seen = new Set(merged.map((candidate) => normalizeForSearch(candidate.text)))

  for (const candidate of snapshot) {
    const key = normalizeForSearch(candidate.text)
    if (seen.has(key)) continue
    if (!matchesQuery(candidate, query)) continue
    seen.add(key)
    merged.push(candidate)
  }
  return merged
}

function newRecordFrom(candidate: PromptCandidate): NewCandidateRecord {
  return {
    kind: candidate.kind,
    text: candidate.text,
    language: candidate.language,
    role: candidate.role,
    favorite: candidate.favorite,
  }
}

/** 既存行へ足す変更だけを取り出す（表示用の推測で DB の値を壊さない）。 */
function changedPatch(existing: PromptCandidate, input: NewCandidateInput): CandidatePatch {
  const patch: CandidatePatch = {}
  if (input.role !== undefined && input.role !== existing.role) patch.role = input.role
  if (input.kind !== undefined && input.kind !== existing.kind) patch.kind = input.kind
  if (input.language !== undefined && input.language !== existing.language) {
    patch.language = input.language
  }
  if (input.favorite === true && !existing.favorite) patch.favorite = true
  return patch
}

export function useCandidateBoard(options: UseCandidateBoardOptions = {}) {
  const {
    initialBoard,
    persist = true,
    storageKey = CANDIDATE_STORAGE_KEY,
    store: injectedStore,
    migrateLegacy = true,
  } = options

  // DB か localStorage かは最初の描画で決める（途中で入れ替えない）。
  const [store] = useState<CandidateStore | null>(() => {
    if (injectedStore) return injectedStore
    if (initialBoard !== undefined) return null
    return isTauri() ? createCandidateStore() : null
  })

  const [board, setBoard] = useState<CandidateBoard>(
    () => initialBoard ?? (store ? { candidates: [] } : (readLegacyBoard(storageKey) ?? seedBoard())),
  )
  const [loading, setLoading] = useState(store !== null)
  const [error, setError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [ready, setReady] = useState(store === null)
  const [reloadToken, setReloadToken] = useState(0)
  const [collections, setCollections] = useState<CandidateCollection[]>([])

  // 検索中でも「日本語名で引く」ために、全件読み込み時の一覧を覚えておく。
  const snapshotRef = useRef<PromptCandidate[]>(initialBoard?.candidates ?? [])
  const requestRef = useRef(0)

  /* --------------------------------------------------------- localStorage */

  useEffect(() => {
    if (store || !persist || typeof window === 'undefined') return
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(board))
    } catch {
      // 容量超過などで保存できなくても、その場の操作は続けられるようにする。
    }
  }, [board, persist, storageKey, store])

  /* ------------------------------------------------------------------ load */

  useEffect(() => {
    if (!store) return
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        if (migrateLegacy) await migrateLegacyCandidates(store, storageKey)
      } catch (cause) {
        if (!cancelled) setError(describeError(cause))
      } finally {
        if (!cancelled) setReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [store, storageKey, migrateLegacy])

  const loadCandidates = useCallback(
    async (query: string) => {
      if (!store) return
      const request = requestRef.current + 1
      requestRef.current = request
      try {
        if (query) {
          const page = await store.search(query, {
            includeDeleted: true,
            limit: CANDIDATE_PAGE_LIMIT,
          })
          if (requestRef.current !== request) return
          setBoard({
            candidates: mergeLabelMatches(page.candidates, snapshotRef.current, query),
          })
        } else {
          const page = await store.list({
            includeDeleted: true,
            limit: CANDIDATE_PAGE_LIMIT,
          })
          if (requestRef.current !== request) return
          snapshotRef.current = page.candidates
          setBoard({ candidates: page.candidates })
        }
        setError(null)
      } catch (cause) {
        if (requestRef.current !== request) return
        setError(describeError(cause))
        // DB が落ちていても、読み込み済みの一覧で検索は続けられるようにする。
        if (query) {
          setBoard({
            candidates: snapshotRef.current.filter((candidate) => matchesQuery(candidate, query)),
          })
        }
      } finally {
        if (requestRef.current === request) setLoading(false)
      }
    },
    [store],
  )

  // 入力のデバウンス。空になったとき（起動直後・クリア）はすぐ読む。
  useEffect(() => {
    if (!store || !ready) return
    const query = normalizeForSearch(searchQuery)
    const delay = query ? CANDIDATE_SEARCH_DEBOUNCE_MS : 0
    const timer = window.setTimeout(() => {
      void loadCandidates(query)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [store, ready, searchQuery, reloadToken, loadCandidates])

  // #193: インポート完了イベントで一覧を読み直す（画面側は待たない）。
  useEffect(() => {
    if (!store || typeof window === 'undefined') return
    const onImported = () => setReloadToken((current) => current + 1)
    window.addEventListener(PROMPT_UNITS_IMPORTED_EVENT, onImported)
    return () => window.removeEventListener(PROMPT_UNITS_IMPORTED_EVENT, onImported)
  }, [store])

  const reload = useCallback(() => {
    setReloadToken((current) => current + 1)
  }, [])

  /* -------------------------------------------------------------- actions */

  const add = useCallback(
    (input: NewCandidateInput): AddCandidateResult => {
      if (!store) {
        const result = addCandidate(board, input)
        setBoard(result.board)
        return result
      }

      const text = cleanCandidateText(input.text)
      const now = input.now ?? Date.now()
      if (!text) {
        const candidate = createCandidate({ ...input, text, now })
        return { board, candidate, created: false }
      }

      const normalized = normalizeForSearch(text)
      const existing = board.candidates.find(
        (candidate) => normalizeForSearch(candidate.text) === normalized,
      )

      if (existing) {
        const merged: PromptCandidate = {
          ...existing,
          deletedAt: null,
          favorite: existing.favorite || Boolean(input.favorite),
          role: input.role ?? existing.role,
          kind: input.kind ?? existing.kind,
          language: input.language ?? existing.language,
          updatedAt: now,
        }
        setBoard((current) => ({ candidates: replaceIn(current.candidates, merged) }))

        const id = numericId(existing.id)
        if (id !== null) {
          const patch = changedPatch(existing, input)
          void (async () => {
            try {
              if (existing.deletedAt !== null) await store.restore(id)
              if (Object.keys(patch).length > 0) {
                const saved = await store.update(id, patch)
                setBoard((current) => ({ candidates: replaceIn(current.candidates, saved) }))
              }
              setError(null)
            } catch (cause) {
              setBoard((current) => ({ candidates: replaceIn(current.candidates, existing) }))
              setError(describeError(cause))
            }
          })()
        }

        return {
          board: { candidates: replaceIn(board.candidates, merged) },
          candidate: merged,
          created: false,
        }
      }

      const optimistic = createCandidate({ ...input, text, now })
      setBoard((current) => ({ candidates: [optimistic, ...current.candidates] }))

      void (async () => {
        try {
          const saved = await store.create(newRecordFrom(optimistic))
          setBoard((current) => {
            const hasOptimistic = current.candidates.some(
              (candidate) => candidate.id === optimistic.id,
            )
            if (!hasOptimistic) return current
            return { candidates: replaceById(current.candidates, optimistic.id, saved) }
          })
          setError(null)
        } catch (cause) {
          setBoard((current) => ({ candidates: removeFrom(current.candidates, optimistic.id) }))
          setError(describeError(cause))
        }
      })()

      return {
        board: { candidates: [optimistic, ...board.candidates] },
        candidate: optimistic,
        created: true,
      }
    },
    [board, store],
  )

  /** #121: バッチ抽出など、まとめて追加する操作向け。 */
  const addMany = useCallback(
    (inputs: readonly NewCandidateInput[]): AddCandidatesResult => {
      if (!store) {
        const result = addCandidates(board, inputs)
        setBoard(result.board)
        return result
      }

      const now = Date.now()
      let working = board
      let added = 0
      let merged = 0
      const created: PromptCandidate[] = []
      const updates: { previous: PromptCandidate; patch: CandidatePatch }[] = []

      for (const input of inputs) {
        const text = cleanCandidateText(input.text)
        if (!text) continue
        const normalized = normalizeForSearch(text)
        const existing = working.candidates.find(
          (candidate) => normalizeForSearch(candidate.text) === normalized,
        )

        if (existing) {
          merged += 1
          const next: PromptCandidate = {
            ...existing,
            deletedAt: null,
            favorite: existing.favorite || Boolean(input.favorite),
            role: input.role ?? existing.role,
            kind: input.kind ?? existing.kind,
            language: input.language ?? existing.language,
            updatedAt: now,
          }
          working = { candidates: replaceIn(working.candidates, next) }
          const patch = changedPatch(existing, input)
          if (numericId(existing.id) !== null && (existing.deletedAt !== null || Object.keys(patch).length > 0)) {
            updates.push({ previous: existing, patch })
          }
          continue
        }

        added += 1
        const candidate = createCandidate({ ...input, text, now })
        working = { candidates: [candidate, ...working.candidates] }
        created.push(candidate)
      }

      setBoard(working)

      void (async () => {
        for (const candidate of created) {
          try {
            const saved = await store.create(newRecordFrom(candidate))
            setBoard((current) => ({
              candidates: replaceById(current.candidates, candidate.id, saved),
            }))
          } catch (cause) {
            setBoard((current) => ({ candidates: removeFrom(current.candidates, candidate.id) }))
            setError(describeError(cause))
          }
        }

        for (const { previous, patch } of updates) {
          const id = numericId(previous.id)
          if (id === null) continue
          try {
            if (previous.deletedAt !== null) await store.restore(id)
            if (Object.keys(patch).length > 0) {
              const saved = await store.update(id, patch)
              setBoard((current) => ({ candidates: replaceIn(current.candidates, saved) }))
            }
          } catch (cause) {
            setBoard((current) => ({ candidates: replaceIn(current.candidates, previous) }))
            setError(describeError(cause))
          }
        }
      })()

      return { board: working, added, merged }
    },
    [board, store],
  )

  const adopt = useCallback(
    (id: string) => {
      setBoard((current) => recordCandidateUsage(current, id))
      if (!store) return
      const numeric = numericId(id)
      if (numeric === null) return
      void store
        .recordUse(numeric)
        .then((saved) => {
          setBoard((current) => ({ candidates: replaceIn(current.candidates, saved) }))
        })
        .catch((cause) => {
          setBoard((current) => ({
            candidates: current.candidates.map((candidate) =>
              candidate.id === id
                ? { ...candidate, usage: Math.max(0, candidate.usage - 1) }
                : candidate,
            ),
          }))
          setError(describeError(cause))
        })
    },
    [store],
  )

  const softDelete = useCallback(
    (id: string) => {
      setBoard((current) => softDeleteCandidate(current, id))
      if (!store) return
      const numeric = numericId(id)
      if (numeric === null) return
      void store
        .softDelete(numeric)
        .then((saved) => {
          setBoard((current) => ({ candidates: replaceIn(current.candidates, saved) }))
        })
        .catch((cause) => {
          setBoard((current) => restoreCandidate(current, id))
          setError(describeError(cause))
        })
    },
    [store],
  )

  const restore = useCallback(
    (id: string) => {
      setBoard((current) => restoreCandidate(current, id))
      if (!store) return
      const numeric = numericId(id)
      if (numeric === null) return
      void store
        .restore(numeric)
        .then((saved) => {
          setBoard((current) => ({ candidates: replaceIn(current.candidates, saved) }))
        })
        .catch((cause) => {
          setBoard((current) => softDeleteCandidate(current, id))
          setError(describeError(cause))
        })
    },
    [store],
  )

  const toggleFavorite = useCallback(
    (id: string) => {
      const target = board.candidates.find((candidate) => candidate.id === id)
      setBoard((current) => toggleCandidateFavorite(current, id))
      if (!store || !target) return
      const numeric = numericId(id)
      if (numeric === null) return
      void store
        .update(numeric, { favorite: !target.favorite })
        .then((saved) => {
          setBoard((current) => ({ candidates: replaceIn(current.candidates, saved) }))
        })
        .catch((cause) => {
          setBoard((current) => toggleCandidateFavorite(current, id))
          setError(describeError(cause))
        })
    },
    [board, store],
  )

  /** 本文・分類の更新。本文が変わったときだけ DB 側で版が増える。 */
  const update = useCallback(
    (id: string, patch: CandidatePatch) => {
      const current = board.candidates.find((candidate) => candidate.id === id)
      if (!current) return
      const next: PromptCandidate = {
        ...current,
        ...(patch.text !== undefined ? { text: cleanCandidateText(patch.text) } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
        ...(patch.language !== undefined ? { language: patch.language } : {}),
        ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
        updatedAt: Date.now(),
      }
      setBoard((boardState) => ({ candidates: replaceIn(boardState.candidates, next) }))
      if (!store) return
      const numeric = numericId(id)
      if (numeric === null) return
      void store
        .update(numeric, patch)
        .then((saved) => {
          setBoard((boardState) => ({ candidates: replaceIn(boardState.candidates, saved) }))
          setError(null)
        })
        .catch((cause) => {
          setBoard((boardState) => ({ candidates: replaceIn(boardState.candidates, current) }))
          setError(describeError(cause))
        })
    },
    [board, store],
  )

  /* ----------------------------------------------------------- collections */

  const refreshCollections = useCallback(async () => {
    if (!store) return []
    try {
      const rows = await store.listCollections(false)
      setCollections(rows)
      return rows
    } catch (cause) {
      setError(describeError(cause))
      return []
    }
  }, [store])

  useEffect(() => {
    if (!store || !ready) return
    void refreshCollections()
  }, [store, ready, refreshCollections])

  const createCollection = useCallback(
    async (name: string) => {
      if (!store) return null
      try {
        const created = await store.createCollection(name)
        setCollections((current) => [created, ...current])
        return created
      } catch (cause) {
        setError(describeError(cause))
        return null
      }
    },
    [store],
  )

  const renameCollection = useCallback(
    async (id: number, name: string) => {
      if (!store) return null
      try {
        const renamed = await store.renameCollection(id, name)
        setCollections((current) =>
          current.map((collection) => (collection.id === id ? renamed : collection)),
        )
        return renamed
      } catch (cause) {
        setError(describeError(cause))
        return null
      }
    },
    [store],
  )

  const deleteCollection = useCallback(
    async (id: number) => {
      if (!store) return null
      try {
        const deleted = await store.deleteCollection(id)
        setCollections((current) => current.filter((collection) => collection.id !== id))
        return deleted
      } catch (cause) {
        setError(describeError(cause))
        return null
      }
    },
    [store],
  )

  const restoreCollection = useCallback(
    async (id: number) => {
      if (!store) return null
      try {
        const restored = await store.restoreCollection(id)
        setCollections((current) => {
          const exists = current.some((collection) => collection.id === id)
          return exists
            ? current.map((collection) => (collection.id === id ? restored : collection))
            : [restored, ...current]
        })
        return restored
      } catch (cause) {
        setError(describeError(cause))
        return null
      }
    },
    [store],
  )

  const collectionUnits = useCallback(
    async (id: number, includeDeleted = false) => {
      if (!store) return []
      try {
        return await store.listCollectionUnits(id, includeDeleted)
      } catch (cause) {
        setError(describeError(cause))
        return []
      }
    },
    [store],
  )

  const addToCollection = useCallback(
    async (collectionId: number, unitId: number) => {
      if (!store) return false
      try {
        await store.addCollectionItem(collectionId, unitId)
        await refreshCollections()
        return true
      } catch (cause) {
        setError(describeError(cause))
        return false
      }
    },
    [store, refreshCollections],
  )

  const removeFromCollection = useCallback(
    async (collectionId: number, unitId: number) => {
      if (!store) return false
      try {
        await store.removeCollectionItem(collectionId, unitId)
        await refreshCollections()
        return true
      } catch (cause) {
        setError(describeError(cause))
        return false
      }
    },
    [store, refreshCollections],
  )

  const reorderCollection = useCallback(
    async (collectionId: number, unitIds: number[]) => {
      if (!store) return false
      try {
        await store.reorderCollectionItems(collectionId, unitIds)
        return true
      } catch (cause) {
        setError(describeError(cause))
        return false
      }
    },
    [store],
  )

  const actions = useMemo(
    () => ({
      add,
      addMany,
      adopt,
      softDelete,
      restore,
      toggleFavorite,
      update,
    }),
    [add, addMany, adopt, softDelete, restore, toggleFavorite, update],
  )

  return {
    board,
    loading,
    error,
    /** DB モードの検索語。150ms 待ってから一覧を引き直す。 */
    searchQuery,
    setSearchQuery,
    reload,
    ...actions,
    collections,
    refreshCollections,
    createCollection,
    renameCollection,
    deleteCollection,
    restoreCollection,
    collectionUnits,
    addToCollection,
    removeFromCollection,
    reorderCollection,
  }
}
