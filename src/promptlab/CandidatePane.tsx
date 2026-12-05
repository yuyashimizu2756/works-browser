/**
 * #133: 候補ペイン。
 *
 * - #206: 「見た目 / セリフ」の系列タブ。既定は見た目で、`role = dialogue`
 *   はセリフ側にだけ出す（混在表示はしない）。フィルタも系列ごとに独立。
 * - 検索（`⌘K` / `Ctrl+K`、全角半角・大小文字を正規化）
 * - 見た目側は役割・種類・言語・お気に入り・未使用のフィルタチップ、
 *   セリフ側は検索・お気に入り・未使用の最小限。
 * - 選択テキスト / 入力した単語をそのまま候補へ追加
 * - 候補 → 採用（クリック / Enter / ドラッグ）、採用 → 候補（採用チップの
 *   クリック / Enter / 候補一覧へのドラッグ。採用側は #122 の composition が持つ）
 * - 採用先はドラッグ元の系列で決める（見た目 → 本文、セリフ → 音声枠）
 * - 削除は論理削除で「削除済み」から復元
 * - JSON の一括インポート（#193。重複は正規化テキストでスキップ）
 * - 1,000 件でも滑らかなように一覧は `@tanstack/react-virtual` で仮想化
 *
 * 候補の保存先は #132 が入るまで `useCandidateBoard`（localStorage）のモック。
 * 採用中のチップは `PromptComposition` を親（PromptLabView）が持つ。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent, FormEvent, KeyboardEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { cn } from 'cn'
import {
  CornerDownLeft,
  Layers,
  Loader2,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  Star,
  Tags,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react'
import {
  CANDIDATE_FILTER_MODE_LABELS,
  normalizeForFilterMode,
  readCandidateFilterMode,
  saveCandidateFilterMode,
  toggleFilterChoice,
  type CandidateFilterMode,
} from './candidateFilterMode'
import {
  formatImportResult,
  importPromptUnits,
  pickPromptUnitsFile,
} from './importUnits'
import {
  CANDIDATE_KINDS,
  CANDIDATE_LANGUAGES,
  KIND_LABELS,
  LANGUAGE_LABELS,
  ROLE_COLORS,
  ROLE_LABELS,
  candidateCategory,
  cleanCandidateText,
  filterCandidates,
  inferKind,
  inferLanguage,
  inferRole,
  normalizeForSearch,
  type AddCandidateResult,
  type CandidateBoard,
  type CandidateCategory,
  type CandidateFilters,
  type CandidateKind,
  type CandidateLanguage,
  type CandidateRole,
  type NewCandidateInput,
  type PromptCandidate,
} from './candidateModel'
import {
  CANDIDATE_SERIES,
  CANDIDATE_SERIES_DRAG_TYPE,
  CANDIDATE_SERIES_LABELS,
  candidateCategoriesFor,
  candidateSeriesOf,
  type CandidateSeries,
} from './candidateSeries'

const ROW_HEIGHT = 64
const ADOPTED_DRAG_TYPE = 'application/x-promptlab-adopted'

export type CandidatePaneProps = {
  board: CandidateBoard
  /** 正規化済みの採用中テキスト。候補一覧からは外して重複表示しない。 */
  adoptedTexts: ReadonlySet<string>
  onAdd: (input: NewCandidateInput) => AddCandidateResult
  onAdopt: (candidate: PromptCandidate) => void
  /** 採用チップを候補へ戻す（index は composition.adopted 内の位置）。 */
  onDemote: (index: number) => void
  onDelete: (id: string) => void
  onRestore: (id: string) => void
  onToggleFavorite: (id: string) => void
  /** #121: 同じバッチの他クリップから候補を抽出する。未指定ならボタンを出さない。 */
  onExtractBatch?: () => void | Promise<void>
  /** #121: 抽出中（ボタンをスピナーにして二重実行を防ぐ）。 */
  extracting?: boolean
  /** #121: 抽出できる状態か（対象クリップを選び、同じバッチに他のクリップがある）。 */
  canExtractBatch?: boolean
  /** #121: 抽出対象になる他クリップの数（ボタンの補足表示）。 */
  batchSiblingCount?: number
  /**
   * #195: 検索語が変わったことを知らせる。指定すると親（DB）が
   * 150ms 待ってから候補を引き直す。省略時は従来どおり一覧を手元で絞る。
   */
  onSearchQueryChange?: (query: string) => void
  /** #205: 既存の候補をカテゴリ分類し直す。未指定ならメニューに出さない。 */
  onReclassify?: () => void | Promise<void>
}

/** 画面の外（クリップやプロンプト）で選んだテキストを拾う。 */
function readSelectionText(): string {
  if (typeof window === 'undefined') return ''
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return ''
  const text = selection.toString().replace(/\s+/g, ' ').trim()
  if (!text) return ''

  const anchor = selection.anchorNode
  const element = anchor instanceof Element ? anchor : anchor?.parentElement
  if (
    element?.closest(
      'input, textarea, [contenteditable="true"], [data-promptlab-ignore-selection]',
    )
  ) {
    return ''
  }
  return text.slice(0, 500)
}

function shortText(text: string, max = 28): string {
  const singleLine = text.replace(/\s+/g, ' ').trim()
  return singleLine.length > max ? `${singleLine.slice(0, max)}…` : singleLine
}

function hasDragType(event: DragEvent<HTMLElement>, type: string): boolean {
  const types = event.dataTransfer.types
  if (!types) return false
  return Array.from(types).includes(type)
}

/** #206: 系列ごとに独立したフィルタ状態。見た目とセリフで混ぜない。 */
type SeriesFilters = {
  roles: CandidateRole[]
  kinds: CandidateKind[]
  languages: CandidateLanguage[]
  favoriteOnly: boolean
  unusedOnly: boolean
}

const EMPTY_SERIES_FILTERS: SeriesFilters = {
  roles: [],
  kinds: [],
  languages: [],
  favoriteOnly: false,
  unusedOnly: false,
}

function normalizeSeriesFilters(
  filters: SeriesFilters,
  mode: CandidateFilterMode,
): SeriesFilters {
  return {
    ...filters,
    roles: normalizeForFilterMode(filters.roles, mode),
    kinds: normalizeForFilterMode(filters.kinds, mode),
    languages: normalizeForFilterMode(filters.languages, mode),
    unusedOnly: mode === 'single' && filters.favoriteOnly ? false : filters.unusedOnly,
  }
}

export function CandidatePane({
  board,
  adoptedTexts,
  onAdd,
  onAdopt,
  onDemote,
  onDelete,
  onRestore,
  onToggleFavorite,
  onExtractBatch,
  extracting = false,
  canExtractBatch = false,
  batchSiblingCount = 0,
  onSearchQueryChange,
  onReclassify,
}: CandidatePaneProps) {
  const [query, setQuery] = useState('')
  // #206: 「見た目 / セリフ」の系列。既定は見た目。
  const [series, setSeries] = useState<CandidateSeries>('visual')
  const [visualFilters, setVisualFilters] = useState<SeriesFilters>(EMPTY_SERIES_FILTERS)
  const [dialogueFilters, setDialogueFilters] =
    useState<SeriesFilters>(EMPTY_SERIES_FILTERS)
  // #207: チップは既定で単独選択。モードは保存し、再起動後も維持する。
  const [filterMode, setFilterMode] = useState<CandidateFilterMode>(readCandidateFilterMode)
  const [showDeleted, setShowDeleted] = useState(false)
  const [draft, setDraft] = useState('')
  const [selectedText, setSelectedText] = useState('')
  const [status, setStatus] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [dropActive, setDropActive] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [reclassifying, setReclassifying] = useState(false)

  const currentFilters = series === 'visual' ? visualFilters : dialogueFilters
  const updateFilters = useCallback(
    (update: (current: SeriesFilters) => SeriesFilters) => {
      if (series === 'visual') setVisualFilters(update)
      else setDialogueFilters(update)
    },
    [series],
  )

  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)

  const attachScroll = useCallback((element: HTMLDivElement | null) => {
    listRef.current = element
    setScrollElement(element)
  }, [])

  const filters: CandidateFilters = useMemo(
    () => ({
      query,
      roles: currentFilters.roles,
      kinds: currentFilters.kinds,
      languages: currentFilters.languages,
      favoriteOnly: currentFilters.favoriteOnly,
      unusedOnly: currentFilters.unusedOnly,
    }),
    [query, currentFilters],
  )

  // 採用中・削除済みを除いた全候補。系列の件数はここから数える。
  const activeAll = useMemo(
    () =>
      board.candidates.filter(
        (candidate) =>
          candidate.deletedAt === null &&
          !adoptedTexts.has(normalizeForSearch(candidate.text)),
      ),
    [board.candidates, adoptedTexts],
  )
  const deletedAll = useMemo(
    () => board.candidates.filter((candidate) => candidate.deletedAt !== null),
    [board.candidates],
  )

  // #206: 一覧は選択中の系列だけ。混在表示はしない。
  const activePool = useMemo(
    () => activeAll.filter((candidate) => candidateSeriesOf(candidate) === series),
    [activeAll, series],
  )
  const deletedPool = useMemo(
    () => deletedAll.filter((candidate) => candidateSeriesOf(candidate) === series),
    [deletedAll, series],
  )

  const active = useMemo(() => filterCandidates(activePool, filters), [activePool, filters])
  const deleted = useMemo(() => filterCandidates(deletedPool, filters), [deletedPool, filters])
  const visible = showDeleted ? deleted : active
  const deletedCount = deletedPool.length

  // #206: 系列ごとの件数（削除済み・採用中は除く）。タブの数字に使う。
  const seriesCounts = useMemo(() => {
    const counts: Record<CandidateSeries, number> = { visual: 0, dialogue: 0 }
    for (const candidate of activeAll) counts[candidateSeriesOf(candidate)] += 1
    return counts
  }, [activeAll])

  // #205: カテゴリごとの件数。合計は activePool（削除済み・採用中を除く）と一致する。
  const categoryCounts = useMemo(() => {
    const counts = new Map<CandidateCategory, number>()
    for (const category of candidateCategoriesFor(series)) counts.set(category, 0)
    for (const candidate of activePool) {
      const category = candidateCategory(candidate.role)
      counts.set(category, (counts.get(category) ?? 0) + 1)
    }
    return counts
  }, [activePool, series])

  const filterKey = [
    series,
    query,
    currentFilters.roles.join(','),
    currentFilters.kinds.join(','),
    currentFilters.languages.join(','),
    currentFilters.favoriteOnly ? '1' : '0',
    currentFilters.unusedOnly ? '1' : '0',
  ].join('|')

  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    getItemKey: (index) => visible[index]?.id ?? index,
  })

  /* --------------------------------------------------------------- search */

  // アプリ共通の K は「前へフォーカス」なので、修飾キー付きだけを拾う。
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      if (event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])

  // #195: DB が保存先のときは、検索語を親へ渡して FTS5 で引き直してもらう。
  useEffect(() => {
    onSearchQueryChange?.(query)
  }, [onSearchQueryChange, query])

  useEffect(() => {
    const update = () => setSelectedText(readSelectionText())
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [])

  // 条件が変わったら先頭へ戻す。
  useEffect(() => {
    setActiveIndex(0)
    // テストの virtualizer モックは最小限の API しか持たないことがある。
    if (typeof virtualizer.scrollToOffset === 'function') virtualizer.scrollToOffset(0)
  }, [filterKey, showDeleted, virtualizer])

  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(0, visible.length - 1)))
  }, [visible.length])

  useEffect(() => {
    if (visible.length === 0) return
    if (typeof virtualizer.scrollToIndex === 'function') {
      virtualizer.scrollToIndex(activeIndex, { align: 'auto' })
    }
  }, [activeIndex, visible.length, virtualizer])

  /* ---------------------------------------------------------- mutations */

  /** #193: JSON を選んでまとめて取り込む（件数はステータス行に出す）。 */
  const handleImport = useCallback(async () => {
    setMenuOpen(false)
    if (importing) return
    setImporting(true)
    setStatus('インポートする JSON を選んでください…')
    try {
      const path = await pickPromptUnitsFile()
      if (!path) {
        setStatus('インポートをキャンセルしました')
        return
      }
      setStatus('インポートしています…')
      const result = await importPromptUnits(path)
      setStatus(formatImportResult(result))
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setImporting(false)
    }
  }, [importing])

  const applyAdd = useCallback(
    (raw: string) => {
      const text = cleanCandidateText(raw)
      if (!text) return
      const normalized = normalizeForSearch(text)

      if (adoptedTexts.has(normalized)) {
        setStatus(`「${shortText(text)}」は既に採用中です`)
        setDraft('')
        setSelectedText('')
        return
      }

      const existing = board.candidates.find(
        (candidate) => normalizeForSearch(candidate.text) === normalized,
      )
      // #206: セリフ側で追加したものはセリフ候補として保存する。
      onAdd({
        text,
        ...(series === 'dialogue' ? { role: 'dialogue' as const } : {}),
      })

      if (existing && existing.deletedAt !== null) {
        setStatus(`「${shortText(text)}」を削除済みから復元しました`)
      } else if (existing) {
        setStatus(`「${shortText(text)}」は既に候補にあります`)
      } else {
        setStatus(`「${shortText(text)}」を候補に追加しました`)
      }

      setDraft('')
      setSelectedText('')
      setShowDeleted(false)
      setActiveIndex(0)
    },
    [adoptedTexts, board.candidates, onAdd, series],
  )

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      applyAdd(draft)
    },
    [applyAdd, draft],
  )

  const handleAddSelection = useCallback(() => {
    const text = readSelectionText() || selectedText
    if (!text) return
    applyAdd(text)
    window.getSelection()?.removeAllRanges()
  }, [applyAdd, selectedText])

  const handleAdopt = useCallback(
    (candidate: PromptCandidate) => {
      onAdopt(candidate)
      setStatus(`「${shortText(candidate.text)}」を採用しました`)
    },
    [onAdopt],
  )

  const handleListDelete = useCallback(
    (candidate: PromptCandidate) => {
      onDelete(candidate.id)
      setStatus(`「${shortText(candidate.text)}」を削除しました（削除済みから復元できます）`)
    },
    [onDelete],
  )

  const handleListRestore = useCallback(
    (candidate: PromptCandidate) => {
      onRestore(candidate.id)
      setStatus(`「${shortText(candidate.text)}」を復元しました`)
    },
    [onRestore],
  )

  /* ------------------------------------------------------------ keyboard */

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      // 行内のアイコンボタンにフォーカスがあるときは、そのボタンの操作を優先する。
      if (event.target !== event.currentTarget) return
      if (visible.length === 0) return

      const last = visible.length - 1
      const current = Math.min(activeIndex, last)

      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault()
          setActiveIndex(Math.min(last, current + 1))
          return
        case 'ArrowUp':
          event.preventDefault()
          setActiveIndex(Math.max(0, current - 1))
          return
        case 'Home':
          event.preventDefault()
          setActiveIndex(0)
          return
        case 'End':
          event.preventDefault()
          setActiveIndex(last)
          return
        case 'Enter': {
          event.preventDefault()
          const candidate = visible[current]
          if (showDeleted) handleListRestore(candidate)
          else handleAdopt(candidate)
          return
        }
        case 'Delete':
        case 'Backspace': {
          if (showDeleted) return
          event.preventDefault()
          handleListDelete(visible[current])
          return
        }
        case 'f':
        case 'F': {
          if (showDeleted) return
          event.preventDefault()
          onToggleFavorite(visible[current].id)
          return
        }
        case 'Escape':
          event.preventDefault()
          searchRef.current?.focus()
          return
        default:
          return
      }
    },
    [
      activeIndex,
      handleAdopt,
      handleListDelete,
      handleListRestore,
      onToggleFavorite,
      showDeleted,
      visible,
    ],
  )

  const handleSearchKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (query) setQuery('')
        else event.currentTarget.blur()
        return
      }
      if (event.key === 'ArrowDown' && visible.length > 0) {
        event.preventDefault()
        setActiveIndex(0)
        listRef.current?.focus()
      }
    },
    [query, visible.length],
  )

  /* ---------------------------------------------------------- drag/drop */

  const handleCandidateDragStart = useCallback(
    (event: DragEvent<HTMLElement>, candidate: PromptCandidate) => {
      event.dataTransfer.effectAllowed = 'copy'
      try {
        event.dataTransfer.setData('text/plain', candidate.id)
        event.dataTransfer.setData('application/x-promptlab-candidate', candidate.id)
        // #206: 採用先はドラッグ元の系列で決める。
        event.dataTransfer.setData(
          CANDIDATE_SERIES_DRAG_TYPE,
          candidateSeriesOf(candidate),
        )
      } catch {
        // jsdom など dataTransfer が最小限でも、データは親の採用ゾーンで使える。
      }
    },
    [],
  )

  // 採用チップ（PromptCompositionView）を候補一覧へ落とすと候補へ戻る。
  const handleListDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!hasDragType(event, ADOPTED_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropActive(true)
  }, [])

  const handleListDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!hasDragType(event, ADOPTED_DRAG_TYPE)) return
      event.preventDefault()
      const raw = event.dataTransfer.getData(ADOPTED_DRAG_TYPE)
      const index = Number(raw)
      setDropActive(false)
      if (Number.isInteger(index) && index >= 0) onDemote(index)
    },
    [onDemote],
  )

  /* ------------------------------------------------------------- filters */

  const multiMode = filterMode === 'multi'

  const toggleFilterMode = useCallback(() => {
    const next: CandidateFilterMode = filterMode === 'single' ? 'multi' : 'single'
    setFilterMode(next)
    saveCandidateFilterMode(next)
    if (next === 'single') {
      // 複数モードで重ねていた条件は、単独へ戻すときに先頭の 1 つだけ残す。
      setVisualFilters((current) => normalizeSeriesFilters(current, 'single'))
      setDialogueFilters((current) => normalizeSeriesFilters(current, 'single'))
    }
  }, [filterMode])

  const toggleRole = useCallback(
    (role: CandidateRole) =>
      updateFilters((current) => ({
        ...current,
        roles: toggleFilterChoice(current.roles, role, filterMode),
      })),
    [filterMode, updateFilters],
  )

  const toggleKind = useCallback(
    (kind: CandidateKind) =>
      updateFilters((current) => ({
        ...current,
        kinds: toggleFilterChoice(current.kinds, kind, filterMode),
      })),
    [filterMode, updateFilters],
  )

  const toggleLanguage = useCallback(
    (language: CandidateLanguage) =>
      updateFilters((current) => ({
        ...current,
        languages: toggleFilterChoice(current.languages, language, filterMode),
      })),
    [filterMode, updateFilters],
  )

  // 「お気に入り」と「未使用」は同じ系列（状態）として扱う。
  const toggleFavoriteOnly = useCallback(
    () =>
      updateFilters((current) => {
        const next = !current.favoriteOnly
        return {
          ...current,
          favoriteOnly: next,
          unusedOnly: next && filterMode === 'single' ? false : current.unusedOnly,
        }
      }),
    [filterMode, updateFilters],
  )

  const toggleUnusedOnly = useCallback(
    () =>
      updateFilters((current) => {
        const next = !current.unusedOnly
        return {
          ...current,
          unusedOnly: next,
          favoriteOnly: next && filterMode === 'single' ? false : current.favoriteOnly,
        }
      }),
    [filterMode, updateFilters],
  )

  const clearFilters = useCallback(() => {
    updateFilters(() => ({ ...EMPTY_SERIES_FILTERS }))
  }, [updateFilters])

  /* -------------------------------------------------------------- render */

  const roleCount = currentFilters.roles.length
  const kindCount = currentFilters.kinds.length
  const languageCount = currentFilters.languages.length
  const hasFilters =
    roleCount +
      kindCount +
      languageCount +
      (currentFilters.favoriteOnly ? 1 : 0) +
      (currentFilters.unusedOnly ? 1 : 0) >
    0

  return (
    <div className="flex h-full min-h-0 flex-col" data-promptlab-candidates>
      <div className="flex h-9 flex-none items-center gap-2 border-b border-[var(--line)] px-3">
        <h2 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">候補</h2>
        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {showDeleted
            ? `${deleted.length} / ${deletedCount}`
            : `${active.length} / ${activePool.length}`}
        </span>
        <button
          type="button"
          aria-pressed={showDeleted}
          onClick={() => setShowDeleted((current) => !current)}
          className={cn(
            'ml-1 inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors',
            showDeleted
              ? 'border-[var(--brand)] text-[var(--text-primary)]'
              : 'border-transparent text-[var(--text-tertiary)] hover:border-[var(--line-strong)] hover:text-[var(--text-secondary)]',
          )}
        >
          <Trash2 className="size-3" aria-hidden="true" />
          削除済み
          <span className="tabular-nums">{deletedCount}</span>
        </button>
        <div className="relative ml-1 flex-none">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="候補メニュー"
            title="候補メニュー"
            onClick={() => setMenuOpen((current) => !current)}
            className={cn(
              'grid size-6 place-items-center rounded border transition-colors',
              menuOpen
                ? 'border-[var(--brand)] text-[var(--text-primary)]'
                : 'border-transparent text-[var(--text-tertiary)] hover:border-[var(--line-strong)] hover:text-[var(--text-secondary)]',
            )}
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
          </button>
          {menuOpen ? (
            <>
              <div
                className="fixed inset-0 z-30"
                aria-hidden="true"
                onClick={() => setMenuOpen(false)}
              />
              <div
                role="menu"
                aria-label="候補メニュー"
                className="absolute top-7 left-0 z-40 min-w-40 rounded-md border border-[var(--line-strong)] bg-[var(--surface)] p-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleImport()}
                  disabled={importing}
                  className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-[var(--text-secondary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-50"
                >
                  {importing ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="size-3.5" aria-hidden="true" />
                  )}
                  インポート…
                </button>
                {onReclassify ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      setReclassifying(true)
                      void Promise.resolve(onReclassify())
                        .then(() => setStatus('カテゴリを再分類しました'))
                        .catch(() => setStatus('カテゴリを再分類できませんでした'))
                        .finally(() => setReclassifying(false))
                    }}
                    disabled={reclassifying}
                    className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-[var(--text-secondary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-50"
                  >
                    {reclassifying ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Tags className="size-3.5" aria-hidden="true" />
                    )}
                    カテゴリを再分類
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
        <kbd className="ml-auto rounded border border-[var(--line)] px-1 font-mono text-[10px] text-[var(--text-tertiary)]">
          ⌘K / Ctrl+K
        </kbd>
      </div>

      {/* #206: 見た目とセリフは混ぜず、系列ごとの一覧にする。 */}
      <div
        role="tablist"
        aria-label="候補の系列"
        className="flex flex-none items-center gap-1 border-b border-[var(--line)] px-3 py-1.5"
      >
        {CANDIDATE_SERIES.map((value) => {
          const selected = series === value
          return (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={selected}
              data-candidate-series={value}
              onClick={() => setSeries(value)}
              className={cn(
                'inline-flex h-6 flex-none items-center gap-1 rounded-md border px-2 text-[11px] transition-colors',
                selected
                  ? 'border-[var(--brand)] bg-[var(--raised)] text-[var(--text-primary)]'
                  : 'border-transparent text-[var(--text-tertiary)] hover:border-[var(--line-strong)] hover:text-[var(--text-secondary)]',
              )}
            >
              {CANDIDATE_SERIES_LABELS[value]}
              <span className="tabular-nums opacity-70">{seriesCounts[value]}</span>
            </button>
          )
        })}
      </div>

      <div className="flex-none px-3 pt-2" data-promptlab-ignore-selection="search">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-[var(--text-tertiary)]"
            aria-hidden="true"
          />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="候補を検索（全角半角・大小文字は自動で吸収）"
            aria-label="候補を検索"
            className="h-8 w-full rounded-md border border-[var(--line-strong)] bg-[var(--surface)] pr-8 pl-7 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:border-[var(--brand)] [&::-webkit-search-cancel-button]:hidden"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="検索をクリア"
              className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {onExtractBatch ? (
        <div className="flex-none px-3 pt-2">
          <button
            type="button"
            onClick={() => void onExtractBatch()}
            disabled={extracting || !canExtractBatch}
            aria-label="このバッチから候補を追加"
            title={
              canExtractBatch
                ? '選んだクリップと同じバッチの他のカットから、未使用のチャンクを候補に追加します'
                : 'クリップを選ぶと、同じバッチの他のカットから候補を抽出できます'
            }
            className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-[var(--line-strong)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
          >
            {extracting ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Layers className="size-3.5" aria-hidden="true" />
            )}
            {extracting ? '抽出しています…' : 'このバッチから候補を追加'}
            {batchSiblingCount > 0 ? (
              <span className="text-[10px] text-[var(--text-tertiary)]">
                他の {batchSiblingCount} カット
              </span>
            ) : null}
          </button>
        </div>
      ) : null}

      <div
        className="flex flex-none flex-nowrap items-center gap-1 overflow-x-auto px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="group"
        aria-label="候補の絞り込み"
      >
        {series === 'visual' ? (
          <>
            {candidateCategoriesFor(series).map((category) => (
              <FilterChip
                key={category}
                label={ROLE_LABELS[category]}
                count={categoryCounts.get(category) ?? 0}
                active={currentFilters.roles.some(
                  (role) => candidateCategory(role) === category,
                )}
                onClick={() => toggleRole(category)}
                color={ROLE_COLORS[category]}
              />
            ))}
            <span className="mx-0.5 h-4 w-px flex-none bg-[var(--line)]" aria-hidden="true" />
            {CANDIDATE_KINDS.map((kind) => (
              <FilterChip
                key={kind}
                label={KIND_LABELS[kind]}
                active={currentFilters.kinds.includes(kind)}
                onClick={() => toggleKind(kind)}
              />
            ))}
            <span className="mx-0.5 h-4 w-px flex-none bg-[var(--line)]" aria-hidden="true" />
            {CANDIDATE_LANGUAGES.map((language) => (
              <FilterChip
                key={language}
                label={LANGUAGE_LABELS[language]}
                active={currentFilters.languages.includes(language)}
                onClick={() => toggleLanguage(language)}
              />
            ))}
            <span className="mx-0.5 h-4 w-px flex-none bg-[var(--line)]" aria-hidden="true" />
          </>
        ) : null}
        <FilterChip
          label="★ お気に入り"
          active={currentFilters.favoriteOnly}
          onClick={toggleFavoriteOnly}
        />
        <FilterChip
          label="未使用"
          active={currentFilters.unusedOnly}
          onClick={toggleUnusedOnly}
        />
        <span className="mx-0.5 h-4 w-px flex-none bg-[var(--line)]" aria-hidden="true" />
        <div className="ml-auto flex flex-none items-center gap-1">
          {hasFilters ? (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex h-6 items-center rounded-full px-2 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              すべて解除
            </button>
          ) : null}
          {/* #207: 既定は単独。オンにすると従来の加算式になる（保存される）。 */}
          <button
            type="button"
            aria-pressed={multiMode}
            data-candidate-filter-mode
            title={
              multiMode
                ? '複数モード: 条件を重ねて絞り込みます'
                : '単独モード: 1 つの条件だけを選びます（ここで複数に切り替え）'
            }
            onClick={toggleFilterMode}
            className={cn(
              'inline-flex h-6 flex-none items-center rounded-full border px-2 text-[11px] transition-colors',
              multiMode
                ? 'border-[var(--brand)] bg-[var(--raised)] text-[var(--text-primary)]'
                : 'border-dashed border-[var(--line-strong)] text-[var(--text-tertiary)] hover:border-[var(--brand)] hover:text-[var(--text-secondary)]',
            )}
          >
            {CANDIDATE_FILTER_MODE_LABELS.multi}
          </button>
        </div>
      </div>

      {selectedText ? (
        <div className="mx-3 mb-2 flex flex-none items-center gap-2 rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-2 py-1.5">
          <Wand2 className="size-3.5 flex-none text-[var(--brand)]" aria-hidden="true" />
          <p className="m-0 min-w-0 flex-1 truncate text-[11px] text-[var(--text-secondary)]">
            選択中「{shortText(selectedText, 48)}」
          </p>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleAddSelection}
            className="inline-flex h-6 flex-none items-center gap-1 rounded border border-[var(--line-strong)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
          >
            <Plus className="size-3" aria-hidden="true" />
            候補に追加
          </button>
          <button
            type="button"
            onClick={() => setSelectedText('')}
            aria-label="選択のプレビューを閉じる"
            className="grid size-5 flex-none place-items-center rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="flex flex-none items-center gap-1.5 px-3 pb-2"
        data-promptlab-ignore-selection="composer"
      >
        <div className="relative min-w-0 flex-1">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            aria-label="新しい候補のテキスト"
            placeholder={
              series === 'dialogue'
                ? 'セリフを追加（例: ……ん…… / Enter）'
                : '単語でも文でも追加（Enter）'
            }
            className="h-8 w-full rounded-md border border-[var(--line)] bg-[var(--raised)] px-2 pr-24 text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:border-[var(--brand)]"
          />
          {draft.trim() ? (
            <span
              className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded bg-[var(--surface)] px-1 text-[10px] text-[var(--text-tertiary)]"
              data-testid="candidate-infer"
            >
              {series === 'dialogue' ? 'セリフ' : ROLE_LABELS[inferRole(draft)]}・
              {KIND_LABELS[inferKind(draft)]}・
              {LANGUAGE_LABELS[inferLanguage(draft)]}
            </span>
          ) : null}
        </div>
        <button
          type="submit"
          disabled={!draft.trim()}
          className="inline-flex h-8 flex-none items-center gap-1 rounded-md border border-[var(--line-strong)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          追加
        </button>
      </form>

      <div
        className={cn(
          'relative min-h-0 flex-1',
          dropActive ? 'ring-1 ring-[var(--brand)] ring-inset' : '',
        )}
      >
        <div
          ref={attachScroll}
          role="listbox"
          aria-label={showDeleted ? '削除済みの候補' : '候補'}
          aria-activedescendant={
            visible[activeIndex] ? `candidate-option-${visible[activeIndex].id}` : undefined
          }
          tabIndex={0}
          onKeyDown={handleListKeyDown}
          onDragOver={handleListDragOver}
          onDragLeave={() => setDropActive(false)}
          onDrop={handleListDrop}
          data-promptlab-candidate-list
          className="absolute inset-0 overflow-x-hidden overflow-y-auto p-1.5 outline-none focus-visible:ring-1 focus-visible:ring-[var(--brand)] focus-visible:ring-inset [scrollbar-color:var(--line-strong)_transparent] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--line-strong)]"
        >
          {visible.length === 0 ? (
            <EmptyState
              showDeleted={showDeleted}
              series={series}
              query={query}
              hasFilters={hasFilters}
              onAddQuery={() => applyAdd(query)}
            />
          ) : (
            <div
              style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const candidate = visible[virtualRow.index]
                if (!candidate) return null
                const isActive = virtualRow.index === activeIndex
                return (
                  <div
                    key={virtualRow.key}
                    id={`candidate-option-${candidate.id}`}
                    role="option"
                    aria-selected={isActive}
                    data-candidate-row
                    data-candidate-index={virtualRow.index}
                    draggable={!showDeleted}
                    onDragStart={(event) => handleCandidateDragStart(event, candidate)}
                    onMouseEnter={() => setActiveIndex(virtualRow.index)}
                    onClick={() =>
                      showDeleted ? handleListRestore(candidate) : handleAdopt(candidate)
                    }
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: virtualRow.size,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className={cn(
                      'group flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5',
                      isActive
                        ? 'border-[var(--line-strong)] bg-[var(--surface)]'
                        : 'border-transparent hover:border-[var(--line)] hover:bg-[var(--surface)]/60',
                      showDeleted ? 'opacity-70' : '',
                    )}
                  >
                    <span
                      className="w-12 flex-none text-[8px] font-bold tracking-[0.06em]"
                      style={{ color: ROLE_COLORS[candidate.role] }}
                    >
                      {ROLE_LABELS[candidate.role]}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p
                        className={cn(
                          'm-0 line-clamp-2 text-[11px] leading-snug break-words text-[var(--text-primary)]',
                          showDeleted ? 'line-through decoration-[var(--line-strong)]' : '',
                        )}
                      >
                        {candidate.text}
                      </p>
                      <p className="m-0 mt-0.5 truncate text-[10px] text-[var(--text-tertiary)]">
                        {KIND_LABELS[candidate.kind]}・{LANGUAGE_LABELS[candidate.language]}
                        {showDeleted
                          ? '・削除済み'
                          : `・使用 ${candidate.usage} 回${candidate.favorite ? '・★' : ''}`}
                      </p>
                    </div>
                    <div className="flex flex-none items-center gap-0.5">
                      {showDeleted ? (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            handleListRestore(candidate)
                          }}
                          aria-label={`「${candidate.text}」を復元`}
                          className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
                        >
                          <RotateCcw className="size-3" aria-hidden="true" />
                          復元
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation()
                              handleAdopt(candidate)
                            }}
                            aria-label={`「${candidate.text}」を採用`}
                            title="採用する"
                            className="grid size-6 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
                          >
                            <Plus className="size-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation()
                              onToggleFavorite(candidate.id)
                            }}
                            aria-label={
                              candidate.favorite
                                ? `「${candidate.text}」をお気に入りから外す`
                                : `「${candidate.text}」をお気に入りに追加`
                            }
                            aria-pressed={candidate.favorite}
                            className={cn(
                              'grid size-6 place-items-center rounded hover:bg-[var(--raised)]',
                              candidate.favorite
                                ? 'text-[var(--brand)]'
                                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
                            )}
                          >
                            <Star
                              className="size-3.5"
                              fill={candidate.favorite ? 'currentColor' : 'none'}
                              aria-hidden="true"
                            />
                          </button>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation()
                              handleListDelete(candidate)
                            }}
                            aria-label={`「${candidate.text}」を削除`}
                            className="grid size-6 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </button>
                          <span
                            className="ml-0.5 hidden items-center gap-0.5 text-[10px] text-[var(--text-tertiary)] group-hover:inline-flex"
                            aria-hidden="true"
                          >
                            <CornerDownLeft className="size-3" />
                            採用
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <div className="flex h-8 flex-none items-center gap-2 border-t border-[var(--line)] px-3 text-[11px] text-[var(--text-tertiary)]">
        <span className="flex-none tabular-nums">
          {showDeleted ? `削除済み ${deleted.length} 件` : `${active.length} 件`}
        </span>
        <span className="min-w-0 truncate text-[var(--text-secondary)]" aria-live="polite">
          {status}
        </span>
        <span className="ml-auto hidden flex-none items-center gap-2 sm:flex">
          <span>↑↓ 移動</span>
          <span>Enter {showDeleted ? '復元' : '採用'}</span>
          {showDeleted ? null : <span>Del 削除</span>}
        </span>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------- sub views */

function FilterChip({
  label,
  count,
  active,
  onClick,
  color,
}: {
  label: string
  /** 件数。読み上げ名には含めない（同じ系列のチップを名前で選びやすくする）。 */
  count?: number
  active: boolean
  onClick: () => void
  color?: string
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] whitespace-nowrap transition-colors',
        active
          ? 'border-[var(--brand)] bg-[var(--raised)] text-[var(--text-primary)]'
          : 'border-[var(--line)] text-[var(--text-tertiary)] hover:border-[var(--line-strong)] hover:text-[var(--text-secondary)]',
      )}
    >
      {color ? (
        <span
          className="size-1.5 flex-none rounded-full"
          style={{ backgroundColor: color }}
          aria-hidden="true"
        />
      ) : null}
      {label}
      {count === undefined ? null : (
        <span className="tabular-nums opacity-70" aria-hidden="true">
          {' '}
          {count}
        </span>
      )}
    </button>
  )
}

function EmptyState({
  showDeleted,
  series,
  query,
  hasFilters,
  onAddQuery,
}: {
  showDeleted: boolean
  series: CandidateSeries
  query: string
  hasFilters: boolean
  onAddQuery: () => void
}) {
  const label = series === 'dialogue' ? 'セリフ' : ''
  if (showDeleted) {
    return (
      <p className="m-0 px-3 py-8 text-center text-[11px] leading-relaxed text-[var(--text-tertiary)]">
        削除済みの{label}候補はありません。
        <br />
        候補を削除すると、ここから復元できます。
      </p>
    )
  }

  if (query.trim()) {
    return (
      <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
        <p className="m-0 text-[11px] text-[var(--text-tertiary)]">
          「{shortText(query, 40)}」に一致する{label}候補はありません。
        </p>
        <button
          type="button"
          onClick={onAddQuery}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-[var(--line-strong)] px-2 text-[11px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
        >
          <Plus className="size-3" aria-hidden="true" />
          そのまま候補に追加
        </button>
      </div>
    )
  }

  return (
    <p className="m-0 px-3 py-8 text-center text-[11px] leading-relaxed text-[var(--text-tertiary)]">
      {hasFilters
        ? `条件に一致する${label}候補はありません。`
        : series === 'dialogue'
          ? 'セリフの候補はまだありません。'
          : '候補がまだありません。'}
      <br />
      {series === 'dialogue'
        ? '上の入力欄にセリフを入れるか、候補をここへ戻すと音声枠へ採用できます。'
        : '上の入力欄に単語を入れるか、本文を選択して追加してください。'}
    </p>
  )
}
