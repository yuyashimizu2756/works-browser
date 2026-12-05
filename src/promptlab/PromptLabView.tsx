import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from 'react'
import {
  Bookmark,
  BookmarkPlus,
  Boxes,
  ChevronDown,
  CircleAlert,
  Eye,
  EyeOff,
  FlaskConical,
  Inbox,
  LayoutGrid,
  LayoutTemplate,
  List,
  Loader2,
  PlaySquare,
  RotateCw,
  SearchX,
  Undo2,
} from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { ThumbnailToggle } from '../library/Toolbar'
import { CandidatePane } from './CandidatePane'
import {
  batchSiblingClips,
  collectUnusedChunks,
  type ChunkedClip,
} from './batchCandidates'
import { normalizeForSearch, type CandidateBoard, type PromptCandidate } from './candidateModel'
import {
  EMPTY_PROMPT_COMPOSITION,
  clonePromptComposition,
  isEmptyPromptComposition,
  normalizePromptComposition,
  promptCompositionFromText,
  type PromptChip,
  type PromptComposition,
} from './composition'
import { ClipPreview } from './ClipPreview'
import { ClipFilterBar } from './ClipFilterBar'
import {
  clipBatchOptions,
  defaultClipFilters,
  filterAndSortClips,
  hasActiveClipFilters,
  readClipFilters,
  saveClipFilters,
  type ClipFilters,
} from './clipFilters'
import { H3GenerationPanel } from './H3GenerationPanel'
import { H3HistoryPanel, type HistoryFilter } from './H3HistoryPanel'
import { lintEffectivePrompt, lintHighlights } from './lint'
import { PromptBookmarksPanel } from './PromptBookmarksPanel'
import { PromptEditor } from './PromptEditor'
import { PromptLintBar } from './PromptLintBar'
import { hasPromptDraft } from './editing'
import { PromptMediaRow, type PromptMediaItem, type PromptMediaVariant } from './PromptMediaRow'
import { TemplatePickerDialog } from './TemplatePickerDialog'
import { templateLabelForPath } from './templates'
import { useCandidateBoard } from './useCandidateBoard'
import { TakeList } from './TakeList'
import { TakeCompareView } from './TakeCompareView'
import {
  MAX_COMPARE_TAKES,
  MIN_COMPARE_TAKES,
  compareKeyForMedia,
  compareKeyForResult,
  compareTakeFromMedia,
  compareTakeFromResult,
  toggleCompareId,
} from './takeCompare'
import type { CompareTake } from './takeCompare'
import { groupClipsByBatch, hasBatchHeader, nextTakeStatus } from './takes'
import type { PromptBatchGroup } from './takes'
import { usePromptBookmarks } from './usePromptBookmarks'
import { usePromptLabThumbnails } from './usePromptLabThumbnails'
import {
  RIGHT_TABS,
  readPromptLabTabs,
  savePromptLabTabs,
  type CenterTab,
  type RightTab,
} from './viewLayout'
import {
  DEFAULT_ADOPT_RATIO,
  MAX_ADOPT_RATIO,
  MIN_ADOPT_RATIO,
  clampAdoptRatio,
  isSplitWidth,
  readAdoptRatio,
  saveAdoptRatio,
} from './splitLayout'
import { resolvePromptBookmarkTarget } from './bookmarks'
import { normalizePathForCompare } from './outputRoot'
import { refreshPromptScan } from './promptScan'
import { describeError } from '../lib/format'
import { THUMBNAIL_SHORTCUT } from '../lib/viewMode'
import type { H3HistoryEntry, H3Result, TemplateEntry } from '../api'
import { api } from '../api'
import type { PromptLabClip } from './clipModel'

export type { PromptLabClip } from './clipModel'
export type PromptLabTake = PromptMediaItem

export type PromptLabViewProps = {
  /** #116 / #119 が用意するクリップ一覧。未指定なら空の案内を出す。 */
  clips?: readonly PromptLabClip[]
  /** #152: 走査の状態。読み込み中・失敗を空の案内と分けて出す。 */
  scanStatus?: 'idle' | 'loading' | 'ready' | 'error'
  /** #152: 走査に失敗したときの理由。 */
  scanError?: string | null
  /** #152: クリップペインの「再走査」。未指定ならボタンを出さない。 */
  onRescan?: () => void
  /** #123 が積む生成結果。未指定なら空の案内を出す。 */
  takes?: readonly PromptLabTake[]
  /**
   * テスト / クリップ復元用の初期構成。ここから保存→復元の流れを確認できる。
   */
  initialComposition?: PromptComposition
  /** テスト用。省略時は localStorage → サンプル候補。 */
  initialCandidates?: CandidateBoard
}

const CANDIDATE_DRAG_TYPE = 'application/x-promptlab-candidate'

/** #154: 一覧の見た目（リスト / グリッド）の保存キー。 */
const LIST_VIEW_STORAGE_KEY = 'works-browser.promptlab-list-view'

function readListViewMode(): PromptMediaVariant {
  if (typeof window === 'undefined') return 'list'
  try {
    return window.localStorage.getItem(LIST_VIEW_STORAGE_KEY) === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

function saveListViewMode(mode: PromptMediaVariant) {
  try {
    window.localStorage.setItem(LIST_VIEW_STORAGE_KEY, mode)
  } catch {
    // 保存できなくても表示は切り替わる。
  }
}

function hasDragType(event: DragEvent<HTMLElement>, type: string): boolean {
  const types = event.dataTransfer.types
  if (!types) return false
  return Array.from(types).includes(type)
}

/** パスが同じファイルを指すか（区切り・大文字小文字を無視）。 */
function samePath(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(
    left && right && normalizePathForCompare(left) === normalizePathForCompare(right),
  )
}

/**
 * #115 / #122 / #123 / #133: プロンプト工房タブ。
 *
 * H3 のプロンプトを「文単位のチップ」に分けて組み替える画面。
 * 3 ペインの配置は #115 のまま。#189 で中央と右をタブ化した:
 *
 * - **左**: クリップ一覧。フィルタは常設で、見出しに件数（`12 / 395`）。
 * - **中央**: 「プロンプト / 生成」のタブ。
 *   プロンプトは採用チップ（横並び・折返し）＋エディタ（`Ctrl+E` で折りたたみ）
 *   ＋候補ボード。生成は H3 の設定（#180 のアコーディオン）。
 * - **右**: 「プレビュー / 結果 / 履歴」のタブ。
 * - **下部**: 中央 + 右にまたがる生成バー。状態・進捗・生成 / 中止を 1 か所に集約。
 *
 * ブクマと画像の表示 / 非表示は #122 の実装をそのまま使う。
 */
export function PromptLabView({
  clips = [],
  scanStatus = 'ready',
  scanError = null,
  onRescan,
  takes = [],
  initialComposition = EMPTY_PROMPT_COMPOSITION,
  initialCandidates,
}: PromptLabViewProps = {}) {
  const { bookmarks, activeId, save, rename, remove, restore } = usePromptBookmarks()
  const thumbnails = usePromptLabThumbnails()
  const candidates = useCandidateBoard({ initialBoard: initialCandidates })
  // 元に戻す先は最初に渡された構成。ブクマ復元で composition が変わっても残す。
  const [initial] = useState(() =>
    clonePromptComposition(normalizePromptComposition(initialComposition)),
  )
  const [composition, setComposition] = useState<PromptComposition>(() =>
    clonePromptComposition(initial),
  )
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [adoptDropActive, setAdoptDropActive] = useState(false)
  // #154: 一覧の見た目（リスト / グリッド）。
  const [listView, setListView] = useState<PromptMediaVariant>(readListViewMode)
  // #189: 中央 / 右ペインのタブ。選んだタブは再起動後も復元する。
  const [tabs, setTabs] = useState(readPromptLabTabs)
  const centerTab = tabs.center
  const rightTab = tabs.right
  const setCenterTab = useCallback((center: CenterTab) => {
    setTabs((current) => (current.center === center ? current : { ...current, center }))
  }, [])
  const setRightTab = useCallback((right: RightTab) => {
    setTabs((current) => (current.right === right ? current : { ...current, right }))
  }, [])
  useEffect(() => {
    savePromptLabTabs(tabs)
  }, [tabs])
  // #189: `Ctrl+E` でエディタを折りたたむ / 開く。プロンプトタブのときだけ。
  // 入力欄・ダイアログの中では奪わない（ブラウザ / OS の独自動作を残す）。
  useEffect(() => {
    if (centerTab !== 'prompt') return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'e' || event.repeat) return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.defaultPrevented) return
      const target = event.target as Element | null
      if (
        typeof target?.closest === 'function' &&
        target.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [data-promptlab-ignore-selection]',
        )
      ) {
        return
      }
      if (typeof document !== 'undefined' && document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      setEditorCollapsed((current) => !current)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [centerTab])
  // #189: プロンプトタブのエディタ折りたたみ（`Ctrl+E`）。セッション内だけ保持。
  const [editorCollapsed, setEditorCollapsed] = useState(false)
  // #199: プロンプトタブの 2 カラム（左: 採用 / 右: 候補）の比率と、
  // その比率で横に並べるか（狭い幅では上下）。比率は再起動後も復元する。
  const [adoptRatio, setAdoptRatio] = useState(readAdoptRatio)
  const [splitLayout, setSplitLayout] = useState(
    () => typeof window !== 'undefined' && isSplitWidth(window.innerWidth),
  )
  const splitContainerRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const update = () => setSplitLayout(isSplitWidth(window.innerWidth))
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  useEffect(() => {
    saveAdoptRatio(adoptRatio)
  }, [adoptRatio])
  const handleAdoptRatioChange = useCallback((next: number) => {
    setAdoptRatio((current) => {
      const clamped = clampAdoptRatio(next)
      return clamped === current ? current : clamped
    })
  }, [])
  // #189: 生成バー（中央 + 右ペインの下）を描く先。H3 パネルがここへ portal する。
  const [generationBarHost, setGenerationBarHost] = useState<HTMLDivElement | null>(null)
  // #170: クリップ一覧の検索・絞り込み・並び順（再起動後も復元）。
  const [clipFilters, setClipFilters] = useState<ClipFilters>(readClipFilters)
  const updateClipFilters = useCallback((patch: Partial<ClipFilters>) => {
    setClipFilters((current) => ({ ...current, ...patch }))
  }, [])
  const resetClipFilters = useCallback(() => setClipFilters(defaultClipFilters()), [])
  useEffect(() => {
    saveClipFilters(clipFilters)
  }, [clipFilters])
  // #169: 生成履歴（追記のみ）の一覧・フィルタ・検索。
  const [historyEntries, setHistoryEntries] = useState<H3HistoryEntry[]>([])
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all')
  const [historyQuery, setHistoryQuery] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  // #154: 選んだクリップの元プロンプト（「元に戻す」の戻り先）。
  const [clipOrigin, setClipOrigin] = useState<PromptChip[] | null>(null)
  // #121: 同じバッチの他クリップからの候補抽出中。
  const [extracting, setExtracting] = useState(false)
  // #166: 直前の退避（1 段階だけ取り消せる）。再走査で行が消えても
  // 取り消しボタンを残すため、バッチパスをビュー側で覚えておく。
  const [lastRetreat, setLastRetreat] = useState<{
    batchPath: string
    batch: string
    moved: number
  } | null>(null)
  // #165: 比較に選んだテイク（結果 / 一覧のキー）と、比較ビューの開閉。
  const [compareKeys, setCompareKeys] = useState<string[]>([])
  const [compareOpen, setCompareOpen] = useState(false)
  const [adoptingKey, setAdoptingKey] = useState<string | null>(null)

  // #170: 絞り込み + 並べ替えの結果。1,000 件でも入力のたびに作り直さないよう、
  // クリップ配列か条件が変わったときだけ計算する。
  const visibleClips = useMemo(
    () => filterAndSortClips(clips, clipFilters),
    [clips, clipFilters],
  )
  const clipBatches = useMemo(() => clipBatchOptions(clips), [clips])
  const clipFiltersActive = hasActiveClipFilters(clipFilters)

  // #166: バッチ単位の採用 / 却下件数と「まとめて退避」のまとまり。
  // #170: 絞り込んだ一覧に対して数える（表示中の行だけを見せる）。
  const batchGroups = useMemo(() => groupClipsByBatch(visibleClips), [visibleClips])

  const emptyComposition = isEmptyPromptComposition(composition)
  const selectedClip = clips.find((clip) => String(clip.id) === selectedClipId) ?? null
  // #164: 選んだクリップの参照画像（`index.json` の `ref` / `refs`）を lint に渡す。
  const lintRefs = useMemo(
    () =>
      selectedClip
        ? selectedClip.refs?.length
          ? [...selectedClip.refs]
          : selectedClip.reference
            ? [selectedClip.reference]
            : []
        : [],
    [selectedClip],
  )
  // #168: 選択中テイクが使った参照（`index.json` の記録）。差し替えとは別物。
  const takeRefs = lintRefs
  const lintFindings = useMemo(
    () => lintEffectivePrompt(composition, lintRefs),
    [composition, lintRefs],
  )
  const lintChips = useMemo(() => lintHighlights(lintFindings), [lintFindings])
  // #147: ブクマの参照先はパス優先で探す。移動・再スキャンで ID が変わっても追える。
  const bookmarkTargets = useMemo(() => [...clips, ...takes], [clips, takes])
  const unresolvedBookmarkIds = useMemo(() => {
    const unresolved = new Set<string>()
    // 一覧が 1 件も無いときは「未読み込み」と区別できないため、欠落表示はしない。
    if (bookmarkTargets.length === 0) return unresolved
    for (const bookmark of bookmarks) {
      if (!bookmark.sourcePath) continue
      if (!resolvePromptBookmarkTarget(bookmark, bookmarkTargets)) {
        unresolved.add(bookmark.id)
      }
    }
    return unresolved
  }, [bookmarkTargets, bookmarks])
  const draftId = selectedClip ? `clip:${selectedClip.id}` : 'composition'
  // 下書きだけが残っている場合も編集画面を出す（再起動後の並び・weight の復元）。
  const showEditor =
    !emptyComposition ||
    initial.adopted.length > 0 ||
    initial.negative.length > 0 ||
    (initial.manual && initial.raw.trim() !== '') ||
    hasPromptDraft(draftId)
  const adoptedTexts = useMemo(
    () => new Set(composition.adopted.map((chip) => normalizeForSearch(chip.text))),
    [composition.adopted],
  )
  // #121: 選んだクリップと同じバッチの他クリップ（抽出対象）。
  const batchSiblings = useMemo(
    () => (selectedClip ? batchSiblingClips(clips, selectedClip) : []),
    [clips, selectedClip],
  )
  const existingCandidateTexts = useMemo(
    () => new Set(candidates.board.candidates.map((candidate) => normalizeForSearch(candidate.text))),
    [candidates.board.candidates],
  )
  const [jobResults, setJobResults] = useState<H3Result[]>([])
  // #179: 生成が終わったら、結果ペインの新しいテイクへフォーカスする。
  // 保存直後と再読み込みで `id` が変わるため、`rel_path` で照合する。
  const [focusedTakePath, setFocusedTakePath] = useState<string | null>(null)
  const handleGenerationFinished = useCallback((results: H3Result[]) => {
    setRightTab('results')
    setFocusedTakePath(results[0]?.rel_path ?? null)
  }, [])
  // #165: 比較に選べるテイク。生成結果（`H3Result`）と一覧のクリップを、
  // 同じファイルなら重複させず 1 本として扱う。
  const compareCandidates = useMemo(() => {
    const list: CompareTake[] = []
    const seen = new Set<string>()
    const add = (candidate: CompareTake) => {
      const id = normalizePathForCompare(candidate.path ?? candidate.key)
      if (seen.has(id)) return
      seen.add(id)
      list.push(candidate)
    }
    for (const take of takes) {
      const clip =
        clips.find(
          (entry) => samePath(entry.path, take.path) || samePath(entry.clipPath, take.path),
        ) ?? null
      add(compareTakeFromMedia(take, clip))
    }
    for (const result of jobResults) {
      const clip =
        clips.find(
          (entry) =>
            samePath(entry.promptPath, result.prompt_path) ||
            samePath(entry.clipPath, result.path) ||
            samePath(entry.path, result.path),
        ) ?? null
      add(compareTakeFromResult(result, clip))
    }
    return list
  }, [clips, jobResults, takes])

  const selectedCompareTakes = useMemo(() => {
    const byKey = new Map(compareCandidates.map((take) => [take.key, take]))
    return compareKeys
      .map((key) => byKey.get(key))
      .filter((take): take is CompareTake => Boolean(take))
  }, [compareCandidates, compareKeys])

  // 一覧から消えたテイクの選択は落とす（4 本の枠を空費しない）。
  useEffect(() => {
    const valid = new Set(compareCandidates.map((take) => take.key))
    setCompareKeys((current) => {
      const next = current.filter((key) => valid.has(key))
      return next.length === current.length ? current : next
    })
  }, [compareCandidates])

  // 一覧が入れ替わって 2 本を切ったら比較ビューを閉じる（空の画面を残さない）。
  useEffect(() => {
    if (compareOpen && selectedCompareTakes.length < MIN_COMPARE_TAKES) {
      setCompareOpen(false)
    }
  }, [compareOpen, selectedCompareTakes.length])
  // #139: 生成ペイン上部のテンプレート選択。選択はモーダルが
  // `comfy_template_path` へ即保存する（ここは表示名の更新だけ）。
  const [templatePath, setTemplatePath] = useState('')
  const [templateEntries, setTemplateEntries] = useState<TemplateEntry[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    void api
      .loadConfig()
      .then((config) => {
        if (!cancelled) setTemplatePath(config.comfy_template_path)
      })
      .catch(() => undefined)
    void api
      .comfyTemplateList()
      .then((list) => {
        if (!cancelled) setTemplateEntries(list.templates)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const templateLabel = useMemo(
    () => templateLabelForPath(templatePath, templateEntries),
    [templateEntries, templatePath],
  )

  /**
   * #169: 履歴を読み直す。履歴タブを開いたとき・フィルタ / 検索を変えたときだけ
   * DB を読む（生成中に無駄な問い合わせをしない）。
   */
  const reloadHistory = useCallback(async () => {
    setHistoryLoading(true)
    try {
      const entries = await api.h3History(
        historyFilter === 'all' ? null : historyFilter,
        historyQuery.trim() || null,
      )
      setHistoryEntries(entries)
      setHistoryError(null)
    } catch (cause) {
      setHistoryError(describeError(cause))
    } finally {
      setHistoryLoading(false)
    }
  }, [historyFilter, historyQuery])

  useEffect(() => {
    if (rightTab !== 'history') return
    void reloadHistory()
  }, [rightTab, reloadHistory])

  /** 履歴の行を押したとき、当時のプロンプト（採用・ネガティブ）を構成へ戻す。 */
  const handleOpenHistoryPrompt = useCallback((entry: H3HistoryEntry) => {
    const loaded = promptCompositionFromText(entry.prompt, entry.negative)
    // #203: 直接編集で生成した履歴は、本文とモードごと戻す（チップは下書き）。
    setComposition(
      entry.params.prompt_mode === 'manual'
        ? { ...loaded, manual: true, raw: entry.prompt }
        : loaded,
    )
    setStatus('履歴のプロンプトを開きました')
  }, [])

  /** 失敗した履歴を、同じプロンプト・パラメータで新しく生成する。 */
  const handleRetryHistory = useCallback(async (entry: H3HistoryEntry) => {
    try {
      const job = await api.h3Retry(entry.id)
      if (job.demo) setJobResults([])
      setStatus(`同じ設定で再試行しました（${job.id}）`)
    } catch (cause) {
      setStatus(describeError(cause))
    }
  }, [])

  const handleTemplateSelected = (entry: TemplateEntry) => {
    setTemplatePath(entry.path)
    setTemplateEntries((current) =>
      current.some((item) => item.path === entry.path) ? current : [...current, entry],
    )
  }

  /**
   * #154: 行を選ぶ＝プロンプトの読み込みと再生をまとめて行う。
   *
   * 画像（サムネイル）の表示 ON/OFF とは別扱いで、明示的に選んだクリップは
   * そのまま再生する。右ペインはプレビューへ切り替える。
   */
  const handleSelectClip = (item: PromptMediaItem) => {
    const clip = clips.find((entry) => String(entry.id) === String(item.id)) ?? null
    setSelectedClipId(String(item.id))
    setRightTab('preview')
    if (!clip) return
    const loaded = promptCompositionFromText(clip.prompt ?? '')
    if (loaded.adopted.length === 0) {
      setStatus(`「${clip.name}」にはプロンプトがありません`)
      return
    }
    setClipOrigin(loaded.adopted)
    setComposition(loaded)
    setStatus(`「${clip.name}」のプロンプトを読み込みました`)
  }

  /** #154 / #170: `J` / `K`。絞り込み後の一覧の順で次の / 前のクリップへ移る。 */
  const handleStepClip = (delta: number) => {
    if (visibleClips.length === 0) return
    const index = visibleClips.findIndex((clip) => String(clip.id) === selectedClipId)
    const from = index < 0 ? (delta > 0 ? -1 : 0) : index
    const next = visibleClips[(from + delta + visibleClips.length) % visibleClips.length]
    if (next) handleSelectClip(next)
  }

  const handleListViewChange = (mode: PromptMediaVariant) => {
    setListView(mode)
    saveListViewMode(mode)
  }

  /**
   * #166: 行の ★ / 却下を切り替え、`index.json` へ状態を追記する。
   * 採用は複数あってよい（ほかの行の採用を解除しない）。
   */
  const handleTakeStatus = async (clip: PromptLabClip, action: 'adopt' | 'reject') => {
    if (!clip.batchPath || !clip.takeId) {
      setStatus('このクリップはバッチ情報が無いため、状態を保存できません')
      return
    }
    const next = nextTakeStatus(clip.status, action)
    try {
      await api.setTakeStatus(clip.batchPath, clip.takeId, next)
      await refreshPromptScan()
      const label = next === 'adopted' ? '採用' : next === 'rejected' ? '却下' : '未分類'
      setStatus(`「${clip.title ?? clip.name}」を${label}にしました`)
    } catch (error) {
      setStatus(`状態を保存できませんでした: ${describeError(error)}`)
    }
  }

  /**
   * #165: 比較の選択を切り替える。4 本を超えるときは追加せずに案内する。
   */
  const handleToggleCompare = useCallback(
    (key: string) => {
      const next = toggleCompareId(compareKeys, key)
      if (next.blocked) {
        setStatus(`比較できるのは${MAX_COMPARE_TAKES}本までです`)
        return
      }
      setCompareKeys(next.ids)
    },
    [compareKeys],
  )

  /**
   * #165: 比較ビューからの「採用」。#166 と同じく `index.json` の status を
   * `adopted` にしてから一覧を走査し直す。
   */
  const handleCompareAdopt = useCallback(async (take: CompareTake) => {
    if (!take.batchPath || !take.takeId) {
      setStatus('このテイクはバッチ情報が無いため、採用を保存できません')
      return
    }
    setAdoptingKey(take.key)
    try {
      await api.setTakeStatus(take.batchPath, take.takeId, 'adopted')
      await refreshPromptScan()
      setStatus(`「${take.label}」を採用にしました`)
    } catch (error) {
      setStatus(`採用を保存できませんでした: ${describeError(error)}`)
    } finally {
      setAdoptingKey(null)
    }
  }, [])

  /**
   * #166: 却下したテイクのクリップを `clips/_old/` へまとめて移す。
   * 削除はしない。成功したら一覧を走査し直す（移動済みは消える）。
   */
  const handleRetreatBatch = async (group: PromptBatchGroup) => {
    if (!group.batchPath) {
      setStatus('このバッチは退避できません（フォルダのパスが不明です）')
      return
    }
    try {
      const result = await api.retreatRejectedTakes(group.batchPath)
      await refreshPromptScan()
      if (result.moved.length === 0) {
        setStatus('退避する却下クリップはありませんでした')
        return
      }
      setLastRetreat({
        batchPath: group.batchPath,
        batch: group.batch,
        moved: result.moved.length,
      })
      setStatus(
        `「${group.batch}」の却下 ${result.moved.length} 本を clips/_old へ退避しました`,
      )
    } catch (error) {
      setStatus(`退避できませんでした: ${describeError(error)}`)
    }
  }

  /** #166: 直前の退避を 1 回だけ取り消す。 */
  const handleUndoRetreat = async () => {
    if (!lastRetreat) return
    try {
      const result = await api.undoRetreat(lastRetreat.batchPath)
      await refreshPromptScan()
      if (result.moved.length === 0) {
        setStatus('取り消せる退避はありませんでした')
        return
      }
      setLastRetreat(null)
      setStatus(`「${lastRetreat.batch}」の退避を ${result.moved.length} 本取り消しました`)
    } catch (error) {
      setStatus(`退避を取り消せませんでした: ${describeError(error)}`)
    }
  }

  const handleSave = () => {
    // #147: 選択中のクリップがあれば、その絶対パスを参照元として必ず保存する。
    const saved = save(
      composition,
      undefined,
      selectedClip
        ? {
            sourceItemId:
              typeof selectedClip.id === 'number' ? selectedClip.id : null,
            sourcePath: selectedClip.path ?? null,
          }
        : undefined,
    )
    setBookmarksOpen(true)
    setStatus(`「${saved.name}」をブクマに保存しました`)
  }

  const handleRestore = (id: string) => {
    const bookmark = bookmarks.find((item) => item.id === id)
    const restored = restore(id)
    if (!bookmark || !restored) return
    // パスが一致する項目へ追従する（見つからなければ ID → 何も選ばない）。
    const target = resolvePromptBookmarkTarget(bookmark, bookmarkTargets)
    // テイクに一致した場合はクリップ選択を動かさない。
    const targetClip = target ? clips.find((clip) => clip === target) ?? null : null
    if (targetClip) setSelectedClipId(String(targetClip.id))
    setComposition(restored)
    const missing =
      Boolean(bookmark.sourcePath) &&
      bookmarkTargets.length > 0 &&
      target === null
    setStatus(
      missing
        ? `「${bookmark.name}」を復元しました（参照先が見つかりません）`
        : `「${bookmark.name}」を復元しました`,
    )
  }

  const handleRename = (id: string, name: string) => {
    rename(id, name)
    setStatus(`ブクマ名を「${name}」に変更しました`)
  }

  const handleDelete = (id: string) => {
    const name = bookmarks.find((item) => item.id === id)?.name
    remove(id)
    // 画面の構成は消さない。ブクマだけを消し、編集中の内容はそのまま残す。
    setStatus(name ? `「${name}」を削除しました` : 'ブクマを削除しました')
  }

  /**
   * #155: 生成結果の行から、対応するクリップ（`prompts/<id>.txt`）を開く。
   * まだ走査に無ければ 1 回だけ走査し直してから探す。
   */
  const handleOpenTakePrompt = useCallback(
    async (take: H3Result) => {
      const findClip = (list: readonly PromptLabClip[]) =>
        list.find(
          (clip) =>
            samePath(clip.promptPath, take.prompt_path) ||
            samePath(clip.clipPath, take.path) ||
            samePath(clip.path, take.path),
        )
      let clip = findClip(clips)
      if (!clip) {
        const next = await refreshPromptScan()
        clip = findClip(next.clips)
      }
      if (!clip) {
        setStatus('このテイクのクリップはまだ一覧にありません（再走査で更新されます）')
        return
      }
      setSelectedClipId(String(clip.id))
      if (clip.prompt) {
        setComposition(promptCompositionFromText(clip.prompt))
        setStatus(`「${clip.title ?? clip.name}」のプロンプトを開きました`)
      } else {
        setStatus(`「${clip.title ?? clip.name}」を選びました（プロンプトが空です）`)
      }
    },
    [clips],
  )

  /** 候補 → 採用。構成の末尾へ weight 1 で足す（#122 の形へ載せる）。 */
  const handleAdoptCandidate = (candidate: PromptCandidate) => {
    if (adoptedTexts.has(normalizeForSearch(candidate.text))) return
    candidates.adopt(candidate.id)
    setComposition((current) => ({
      ...current,
      adopted: [
        ...current.adopted,
        { text: candidate.text, role: candidate.role, weight: 1 },
      ],
    }))
    setStatus(
      composition.manual
        ? `「${candidate.text}」を採用しました（生成には直接編集の本文を使います）`
        : `「${candidate.text}」を採用しました`,
    )
  }

  /** 採用 → 候補。構成から外し、同じ本文を候補一覧へ戻す（重複は復元）。 */
  const handleDemoteChip = (index: number) => {
    const chip = composition.adopted[index]
    if (!chip) return
    candidates.add({ text: chip.text, role: chip.role })
    setComposition((current) => ({
      ...current,
      adopted: current.adopted.filter((_, chipIndex) => chipIndex !== index),
    }))
    setStatus(
      composition.manual
        ? `「${chip.text}」を候補へ戻しました（生成には直接編集の本文を使います）`
        : `「${chip.text}」を候補へ戻しました`,
    )
  }

  /**
   * #121: 同じバッチの他クリップのプロンプトを、#117 のチャンク分割で候補にする。
   *
   * 採用中（いまの構成）と同じ本文と、既に候補ボードにある本文は除く。
   * 分割は Rust の `chunk_prompt` に任せ、ここは集計だけを行う。
   */
  const handleExtractBatch = useCallback(async () => {
    if (!selectedClip) {
      setStatus('クリップを選ぶと、同じバッチの他のカットから候補を抽出できます')
      return
    }
    if (batchSiblings.length === 0) {
      setStatus('同じバッチに他のクリップがありません')
      return
    }

    setExtracting(true)
    try {
      const prompts = [
        ...new Set(
          batchSiblings
            .map((clip) => (clip.prompt ?? '').trim())
            .filter((prompt) => prompt.length > 0),
        ),
      ]
      const pairs = await Promise.all(
        prompts.map(async (prompt) => [prompt, await api.chunkPrompt(prompt)] as const),
      )
      const chunksByPrompt = new Map(pairs)
      const chunked: ChunkedClip[] = batchSiblings.map((clip) => {
        const prompt = (clip.prompt ?? '').trim()
        return { clipId: String(clip.id), chunks: chunksByPrompt.get(prompt) ?? [] }
      })

      const inputs = collectUnusedChunks(chunked, {
        adoptedTexts,
        existingTexts: existingCandidateTexts,
      })
      if (inputs.length === 0) {
        setStatus('同じバッチから追加できる候補はありませんでした')
        return
      }

      candidates.addMany(inputs)
      setStatus(`このバッチから ${inputs.length} 件を候補に追加しました`)
    } catch (error) {
      setStatus(`候補を抽出できませんでした: ${describeError(error)}`)
    } finally {
      setExtracting(false)
    }
  }, [adoptedTexts, batchSiblings, candidates, existingCandidateTexts, selectedClip])

  const handleAdoptDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasDragType(event, CANDIDATE_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setAdoptDropActive(true)
  }

  const handleAdoptDrop = (event: DragEvent<HTMLElement>) => {
    if (!hasDragType(event, CANDIDATE_DRAG_TYPE)) return
    event.preventDefault()
    setAdoptDropActive(false)
    const id = event.dataTransfer.getData(CANDIDATE_DRAG_TYPE)
    const candidate = candidates.board.candidates.find((row) => row.id === id)
    if (candidate) handleAdoptCandidate(candidate)
  }

  const resultCount = takes.length + jobResults.length
  // #152: 走査中は「まだ 0 件」ではなく読み込み中として見せる。
  const scanLoading = scanStatus === 'idle' || scanStatus === 'loading'

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-11 flex-none items-center gap-3 border-b border-[var(--line)] px-4">
        <FlaskConical className="size-4 text-[var(--text-tertiary)]" aria-hidden="true" />
        <h1 className="m-0 text-sm font-semibold text-[var(--text-primary)]">プロンプト工房</h1>
        <p className="m-0 truncate text-xs text-[var(--text-secondary)]">
          生成済みクリップのプロンプトを分解して組み替える
        </p>

        <div className="ml-auto flex flex-none items-center gap-1">
          <span
            role="status"
            aria-live="polite"
            data-prompt-status
            className="max-w-[28ch] truncate text-[11px] text-[var(--text-tertiary)]"
          >
            {status}
          </span>

          <ThumbnailToggle
            variant="labeled"
            visible={thumbnails.allVisible}
            onToggle={thumbnails.toggleAll}
            scope="global"
          />

          <Button
            size="xs"
            variant="outline"
            aria-label="現在の構成をブクマに保存"
            title="現在の構成をブクマに保存"
            onClick={handleSave}
          >
            <BookmarkPlus className="size-3.5" aria-hidden="true" />
            構成を保存
          </Button>

          <Button
            size="xs"
            variant="ghost"
            aria-pressed={bookmarksOpen}
            aria-label={bookmarksOpen ? 'ブクマ一覧を閉じる' : 'ブクマ一覧を表示'}
            title={bookmarksOpen ? 'ブクマ一覧を閉じる' : 'ブクマ一覧を表示'}
            onClick={() => setBookmarksOpen((open) => !open)}
          >
            <Bookmark className="size-3.5" aria-hidden="true" />
            ブクマ
            <span className="tabular-nums">{bookmarks.length}</span>
          </Button>
        </div>
      </div>

      <PromptBookmarksPanel
        open={bookmarksOpen}
        bookmarks={bookmarks}
        activeId={activeId}
        unresolvedIds={unresolvedBookmarkIds}
        onRestore={handleRestore}
        onRename={handleRename}
        onDelete={handleDelete}
      />

      <div className="flex min-h-0 flex-1 flex-col" data-promptlab-workspace>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(200px,260px)_minmax(0,1fr)_minmax(260px,340px)] divide-x divide-[var(--line)]">
        <section className="flex min-h-0 flex-col" aria-label="クリップ">
          <PaneHeader
            title="クリップ"
            count={visibleClips.length}
            total={clipFiltersActive ? clips.length : undefined}
            action={
              <div className="flex items-center gap-0.5">
                {lastRetreat && (
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label="退避を取り消す"
                    title={`「${lastRetreat.batch}」の直近の退避を戻す`}
                    onClick={() => void handleUndoRetreat()}
                  >
                    <Undo2 aria-hidden="true" />
                    取り消す
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="リスト表示"
                  title="リスト表示"
                  aria-pressed={listView === 'list'}
                  onClick={() => handleListViewChange('list')}
                  className={listView === 'list' ? 'bg-[var(--surface)]' : undefined}
                >
                  <List aria-hidden="true" />
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label="グリッド表示"
                  title="グリッド表示（サムネイル中心）"
                  aria-pressed={listView === 'grid'}
                  onClick={() => handleListViewChange('grid')}
                  className={listView === 'grid' ? 'bg-[var(--surface)]' : undefined}
                >
                  <LayoutGrid aria-hidden="true" />
                </Button>
                {onRescan && (
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label="プロンプトを再走査"
                    title="プロンプトのフォルダを走査し直す"
                    disabled={scanLoading}
                    onClick={onRescan}
                  >
                    <RotateCw
                      className={scanStatus === 'loading' ? 'animate-spin' : undefined}
                      aria-hidden="true"
                    />
                    再走査
                  </Button>
                )}
              </div>
            }
          />
          {clips.length > 0 ? (
            <ClipFilterBar
              filters={clipFilters}
              batches={clipBatches}
              onChange={updateClipFilters}
              onReset={resetClipFilters}
            />
          ) : null}
          {scanStatus === 'error' && clips.length === 0 ? (
            <PaneEmpty
              icon={<CircleAlert className="size-6" aria-hidden="true" />}
              title="クリップを読み込めませんでした"
              detail={scanError ?? '再走査でやり直してください。'}
            />
          ) : scanLoading && clips.length === 0 ? (
            <PaneLoading />
          ) : clips.length === 0 ? (
            <PaneEmpty
              icon={<Boxes className="size-6" aria-hidden="true" />}
              title="クリップがまだありません"
              detail="プロンプトのフォルダを追加すると、ここに一覧が出ます。"
            />
          ) : visibleClips.length === 0 ? (
            <PaneEmpty
              icon={<SearchX className="size-6" aria-hidden="true" />}
              title="条件に一致するクリップがありません"
              detail="検索語や絞り込みを変えるか、「解除」で元に戻してください。"
            />
          ) : (
            <div className="m-0 flex min-h-0 flex-col gap-1 overflow-y-auto p-1.5">
              {batchGroups.map((group) => (
                <section
                  key={group.key || 'no-batch'}
                  data-promptlab-batch={group.batchPath ?? group.batch ?? ''}
                  className="min-w-0"
                >
                  {hasBatchHeader(group) && (
                    <BatchHeader
                      group={group}
                      onRetreat={() => void handleRetreatBatch(group)}
                    />
                  )}
                  <ul
                    className={cn(
                      'm-0 flex list-none flex-col gap-0.5 p-0',
                      listView === 'grid' &&
                        'grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] items-start gap-1.5',
                    )}
                  >
                    {group.clips.map((clip) => (
                      <PromptMediaRow
                        key={clip.id}
                        item={clip}
                        kind="クリップ"
                        variant={listView}
                        thumbnails={thumbnails}
                        fact={
                          clip.durationMs == null && clip.width == null && clip.height == null
                            ? null
                            : {
                                durationMs: clip.durationMs ?? null,
                                width: clip.width ?? null,
                                height: clip.height ?? null,
                              }
                        }
                        selected={selectedClipId === String(clip.id)}
                        status={clip.status ?? 'neutral'}
                        onSelect={handleSelectClip}
                        onToggleAdopt={() => void handleTakeStatus(clip, 'adopt')}
                        onToggleReject={() => void handleTakeStatus(clip, 'reject')}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </section>

        <section className="flex min-h-0 flex-col" aria-label="プロンプトと生成">
          {/* #189: 中央は「プロンプト / 生成」のタブ。縦に積まず、切り替えで広く使う。 */}
          <PaneTabs
            label="中央ペイン"
            active={centerTab}
            onChange={(id) => setCenterTab(id as CenterTab)}
            tabs={[
              { id: 'prompt', label: 'プロンプト', count: composition.adopted.length },
              { id: 'gen', label: '生成' },
            ]}
          />
          <div
            role="tabpanel"
            id="promptlab-panel-prompt"
            aria-labelledby="promptlab-tab-prompt"
            className={cn(
              'min-h-0 flex-1 flex-col',
              centerTab === 'prompt' ? 'flex' : 'hidden',
            )}
          >
            <PromptLintBar findings={lintFindings} />
            {/*
              #199: 左に採用チップ＋エディタ、右に候補を並べる。`SPLIT_MIN_WIDTH`
              未満では上下に積む（狭いウィンドウで横並びが潰れないように）。
            */}
            <div
              ref={splitContainerRef}
              className={cn(
                'flex min-h-0 flex-1',
                splitLayout ? 'flex-row' : 'flex-col',
              )}
              data-promptlab-chips-layout
              data-layout={splitLayout ? 'split' : 'stacked'}
            >
              <div
                className={cn(
                  'flex min-h-0 flex-col',
                  splitLayout
                    ? 'min-w-0 flex-none'
                    : 'flex-none border-b border-[var(--line)]',
                )}
                style={
                  splitLayout
                    ? { flexBasis: `${adoptRatio}%`, flexGrow: 0, flexShrink: 0 }
                    : undefined
                }
                data-promptlab-adopt-zone
                onDragOver={handleAdoptDragOver}
                onDragLeave={() => setAdoptDropActive(false)}
                onDrop={handleAdoptDrop}
              >
                {editorCollapsed ? (
                  <div
                    data-promptlab-editor-collapsed
                    className="flex flex-none items-center gap-2 border-b border-[var(--line)] px-3 py-1.5 text-[11px] text-[var(--text-tertiary)]"
                  >
                    <Inbox className="size-3.5 flex-none" aria-hidden="true" />
                    <span className="min-w-0 truncate">
                      エディタは折りたたみ中（採用 {composition.adopted.length} チップ）
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      className="ml-auto flex-none"
                      aria-label="エディタを表示（Ctrl+E）"
                      title="エディタを表示（Ctrl+E）"
                      onClick={() => setEditorCollapsed(false)}
                    >
                      <ChevronDown aria-hidden="true" />
                      エディタを表示
                    </Button>
                  </div>
                ) : showEditor ? (
                  <div
                    className={cn(
                      'min-h-0 overflow-hidden',
                      splitLayout
                        ? 'flex-1'
                        : 'h-[44%] flex-none border-b border-[var(--line)]',
                      adoptDropActive
                        ? 'bg-[color-mix(in_srgb,var(--brand)_8%,transparent)]'
                        : '',
                    )}
                  >
                    <PromptEditor
                      key={draftId}
                      adopted={composition.adopted}
                      negative={composition.negative}
                      original={clipOrigin ?? initial.adopted}
                      draftId={draftId}
                      manual={composition.manual}
                      raw={composition.raw}
                      chipLayout="wrap"
                      onCollapse={() => setEditorCollapsed(true)}
                      onAdoptedChange={(adopted) =>
                        setComposition((current) => ({ ...current, adopted }))
                      }
                      onManualChange={(raw) =>
                        setComposition((current) => ({ ...current, raw }))
                      }
                      onManualModeChange={(manual) =>
                        setComposition((current) => ({ ...current, manual }))
                      }
                      onDemote={handleDemoteChip}
                      onSaveBookmark={handleSave}
                      onStatus={setStatus}
                      lintChips={lintChips}
                    />
                  </div>
                ) : (
                  <div className="flex flex-none items-center gap-2 border-b border-[var(--line)] px-3 py-2 text-[11px] text-[var(--text-tertiary)]">
                    <Inbox className="size-3.5" aria-hidden="true" />
                    <span>
                      左のクリップを選ぶか、
                      {splitLayout ? '右' : '下'}
                      の候補をクリックするとここへ採用されます。
                    </span>
                  </div>
                )}
              </div>

              {splitLayout && (
                <SplitHandle
                  ratio={adoptRatio}
                  onRatioChange={handleAdoptRatioChange}
                  containerRef={splitContainerRef}
                />
              )}

              <div
                className={cn(
                  'min-h-0 flex-1',
                  splitLayout
                    ? 'border-l border-[var(--line)]'
                    : 'border-t border-[var(--line)]',
                  adoptDropActive ? 'ring-1 ring-[var(--brand)] ring-inset' : '',
                )}
                data-promptlab-adopt-list
              >
                <CandidatePane
                  board={candidates.board}
                  adoptedTexts={adoptedTexts}
                  onAdd={candidates.add}
                  onAdopt={handleAdoptCandidate}
                  onDemote={handleDemoteChip}
                  onDelete={candidates.softDelete}
                  onRestore={candidates.restore}
                  onToggleFavorite={candidates.toggleFavorite}
                  onExtractBatch={handleExtractBatch}
                  extracting={extracting}
                  canExtractBatch={Boolean(selectedClip) && batchSiblings.length > 0}
                  batchSiblingCount={batchSiblings.length}
                  onSearchQueryChange={candidates.setSearchQuery}
                />
              </div>
            </div>
          </div>
          {/* #189: 生成タブ。設定だけを出し、生成 / 中止は下部の全幅バーへ移す。 */}
          <div
            role="tabpanel"
            id="promptlab-panel-gen"
            aria-labelledby="promptlab-tab-gen"
            className={cn('min-h-0 flex-1 flex-col', centerTab === 'gen' ? 'flex' : 'hidden')}
          >
            <H3GenerationPanel
              composition={composition}
              onResults={setJobResults}
              onFinished={handleGenerationFinished}
              templatePath={templatePath}
              templateEntries={templateEntries}
              onTemplateSelected={handleTemplateSelected}
              lintFindings={lintFindings}
              thumbnails={thumbnails}
              takeLabel={selectedClip?.title ?? selectedClip?.name}
              takeRefs={takeRefs}
              barHost={generationBarHost}
              templateButton={
                <Button
                  variant="outline"
                  size="sm"
                  className="max-w-full"
                  aria-label="テンプレートを選ぶ"
                  title="テンプレートを選択（検索・傾向・サンプル）"
                  onClick={() => setPickerOpen(true)}
                >
                  <LayoutTemplate data-icon="inline-start" aria-hidden="true" />
                  <span className="text-[var(--text-tertiary)]">テンプレ:</span>
                  <span className="max-w-[14ch] truncate text-[var(--text-primary)]">
                    {templateLabel}
                  </span>
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                </Button>
              }
            />
          </div>
        </section>

        <section className="flex min-h-0 flex-col" aria-label="プレビューと生成結果">
          {/* #189: 右は「プレビュー / 結果 / 履歴」。クリップを選ぶとプレビューへ。 */}
          <PaneTabs
            label="右ペイン"
            active={rightTab}
            onChange={(id) => setRightTab(id as RightTab)}
            tabs={RIGHT_TABS.map((id) => ({
              id,
              label: id === 'preview' ? 'プレビュー' : id === 'results' ? '結果' : '履歴',
              count: id === 'results' ? resultCount : undefined,
            }))}
            trailing={
              /* #187: プレビュー（ClipPreview / 生成結果）の表示切替。 */
              <button
                type="button"
                data-preview-toggle
                aria-pressed={thumbnails.allVisible}
                aria-label={
                  thumbnails.allVisible
                    ? 'プレビューを非表示にする'
                    : 'プレビューを表示する'
                }
                title={`プレビューの表示 / 非表示（${THUMBNAIL_SHORTCUT}）`}
                onClick={thumbnails.toggleAll}
                className="ml-auto flex size-7 flex-none items-center justify-center rounded-md border border-transparent text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
              >
                {thumbnails.allVisible ? (
                  <Eye className="size-3.5" aria-hidden="true" />
                ) : (
                  <EyeOff className="size-3.5" aria-hidden="true" />
                )}
              </button>
            }
          />
          {rightTab === 'results' && (
            <div
              role="tabpanel"
              id="promptlab-panel-results"
              aria-labelledby="promptlab-tab-results"
              className="flex min-h-0 flex-1 flex-col"
            >
              {resultCount === 0 ? (
                <PaneEmpty
                  icon={<PlaySquare className="size-6" aria-hidden="true" />}
                  title="まだ生成していません"
                  detail="生成したテイクがここに積まれます。"
                />
              ) : (
                <>
                  <div
                    data-promptlab-compare-bar
                    className="flex flex-none flex-wrap items-center gap-2 border-b border-[var(--line)] px-2 py-1.5"
                  >
                    <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
                      比較 {selectedCompareTakes.length} / {MAX_COMPARE_TAKES}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label="比較ビューを開く"
                      title="選んだ 2〜4 本を同じ位置で見比べる"
                      disabled={selectedCompareTakes.length < MIN_COMPARE_TAKES}
                      onClick={() => setCompareOpen(true)}
                    >
                      比較ビュー
                    </Button>
                    {selectedCompareTakes.length > 0 && (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label="比較の選択を解除"
                        onClick={() => setCompareKeys([])}
                      >
                        選択解除
                      </Button>
                    )}
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1.5">
                    {takes.length > 0 && (
                      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                        {takes.map((take) => (
                          <PromptMediaRow
                            key={take.id}
                            item={take}
                            kind="テイク"
                            thumbnails={thumbnails}
                            compareSelected={compareKeys.includes(compareKeyForMedia(take))}
                            compareDisabled={
                              compareKeys.length >= MAX_COMPARE_TAKES &&
                              !compareKeys.includes(compareKeyForMedia(take))
                            }
                            onToggleCompare={() =>
                              handleToggleCompare(compareKeyForMedia(take))
                            }
                          />
                        ))}
                      </ul>
                    )}
                    {jobResults.length > 0 && (
                      <TakeList
                        results={jobResults}
                        focusPath={focusedTakePath}
                        onOpenPrompt={(take) => void handleOpenTakePrompt(take)}
                        compareSelected={compareKeys}
                        onToggleCompare={(take) =>
                          handleToggleCompare(compareKeyForResult(take))
                        }
                        compareLimitReached={compareKeys.length >= MAX_COMPARE_TAKES}
                        previewVisible={thumbnails.allVisible}
                        onTogglePreview={thumbnails.toggleAll}
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          )}
          {rightTab === 'preview' && (
            <div
              role="tabpanel"
              id="promptlab-panel-preview"
              aria-labelledby="promptlab-tab-preview"
              className="flex min-h-0 flex-1 flex-col"
            >
              <ClipPreview
                clip={selectedClip}
                onStep={handleStepClip}
                previewVisible={thumbnails.allVisible}
                onTogglePreview={thumbnails.toggleAll}
              />
            </div>
          )}
          {rightTab === 'history' && (
            <div
              role="tabpanel"
              id="promptlab-panel-history"
              aria-labelledby="promptlab-tab-history"
              className="flex min-h-0 flex-1 flex-col"
            >
              {historyError ? (
                <p
                  role="alert"
                  className="m-0 border-b border-[var(--line)] px-3 py-2 text-[11px] text-destructive"
                >
                  {historyError}
                </p>
              ) : null}
              <H3HistoryPanel
                entries={historyEntries}
                filter={historyFilter}
                onFilterChange={setHistoryFilter}
                query={historyQuery}
                onQueryChange={setHistoryQuery}
                onOpenPrompt={handleOpenHistoryPrompt}
                onRetry={(entry) => void handleRetryHistory(entry)}
                onRefresh={() => void reloadHistory()}
                loading={historyLoading}
              />
            </div>
          )}
        </section>
        </div>

        {/*
          #189: 生成バー。中央と右ペインの下にまたがる全幅で、左ペインは含めない。
          中身は H3 パネルがここへ portal する（タブを切り替えても同じ位置に残る）。
        */}
        <div
          data-promptlab-gen-bar-row
          className="grid flex-none grid-cols-[minmax(200px,260px)_minmax(0,1fr)_minmax(260px,340px)]"
        >
          <div aria-hidden="true" />
          <div
            ref={setGenerationBarHost}
            data-promptlab-gen-bar
            className="col-span-2 min-w-0"
          />
        </div>
      </div>

      {compareOpen && selectedCompareTakes.length >= MIN_COMPARE_TAKES && (
        <TakeCompareView
          takes={selectedCompareTakes}
          adoptingKey={adoptingKey}
          onAdopt={(take) => void handleCompareAdopt(take)}
          onClose={() => setCompareOpen(false)}
        />
      )}

      <TemplatePickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        selectedPath={templatePath}
        onSelected={handleTemplateSelected}
      />
    </div>
  )
}

/** #189: ペイン上部のタブ（中央 / 右で同じ見た目を使う）。 */
function PaneTabs({
  label,
  tabs,
  active,
  onChange,
  trailing,
}: {
  label: string
  tabs: readonly { id: string; label: string; count?: number }[]
  active: string
  onChange: (id: string) => void
  /** 右端に置く操作（プレビューの目など）。 */
  trailing?: ReactNode
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex h-9 flex-none items-center gap-1 overflow-x-auto border-b border-[var(--line)] px-2"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={`promptlab-tab-${tab.id}`}
          aria-selected={active === tab.id}
          aria-controls={`promptlab-panel-${tab.id}`}
          onClick={() => onChange(tab.id)}
          className={cn(
            'flex flex-none items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold',
            active === tab.id
              ? 'bg-[var(--surface)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
          )}
        >
          {tab.label}
          {tab.count !== undefined && (
            <span className="text-[11px] font-normal tabular-nums text-[var(--text-tertiary)]">
              {tab.count}
            </span>
          )}
        </button>
      ))}
      {trailing}
    </div>
  )
}

/**
 * #199: 採用（左）と候補（右）の幅を動かす仕切り。
 *
 * ポインタのドラッグで比率を変え、`←` / `→`（Shift で 10%）と
 * ダブルクリックでも操作できる。値は `handleAdoptRatioChange` が保存する。
 */
function SplitHandle({
  ratio,
  onRatioChange,
  containerRef,
}: {
  ratio: number
  onRatioChange: (next: number) => void
  containerRef: RefObject<HTMLDivElement | null>
}) {
  // ドラッグ中だけ window に付けるリスナー。アンマウント時に必ず外す。
  const detachRef = useRef<(() => void) | null>(null)
  useEffect(() => () => detachRef.current?.(), [])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus()
    const pointerId = event.pointerId
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      onRatioChange(((moveEvent.clientX - rect.left) / rect.width) * 100)
    }
    const stop = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      detachRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    detachRef.current = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 10 : 2
    switch (event.key) {
      case 'ArrowLeft':
        onRatioChange(ratio - step)
        break
      case 'ArrowRight':
        onRatioChange(ratio + step)
        break
      case 'Home':
        onRatioChange(DEFAULT_ADOPT_RATIO)
        break
      default:
        return
    }
    event.preventDefault()
  }

  const rounded = Math.round(ratio)

  return (
    <div
      role="separator"
      aria-label="採用と候補の幅を調整"
      aria-orientation="vertical"
      aria-valuemin={MIN_ADOPT_RATIO}
      aria-valuemax={MAX_ADOPT_RATIO}
      aria-valuenow={rounded}
      aria-valuetext={`採用 ${rounded}% / 候補 ${100 - rounded}%`}
      tabIndex={0}
      data-promptlab-split-handle
      title="ドラッグで幅を調整（←→ / ダブルクリックで 55:45）"
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => onRatioChange(DEFAULT_ADOPT_RATIO)}
      className="group relative flex w-1.5 flex-none cursor-col-resize touch-none select-none items-stretch justify-center outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] focus-visible:ring-inset"
    >
      <span
        className="my-2 w-px rounded-full bg-[var(--line-strong)] transition-colors group-hover:bg-[var(--brand)] group-focus-visible:bg-[var(--brand)]"
        aria-hidden="true"
      />
    </div>
  )
}

/** 各ペインの見出し（タイトル + 件数 + 任意の操作）。 */
function PaneHeader({
  title,
  count,
  total,
  action,
}: {
  title: string
  count: number
  /** #170: 絞り込み中の総件数。指定すると `12 / 395` の形で出す。 */
  total?: number
  action?: ReactNode
}) {
  return (
    <div className="flex h-9 flex-none items-center gap-2 border-b border-[var(--line)] px-3">
      <h2 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">{title}</h2>
      <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
        {total === undefined ? count : `${count} / ${total}`}
      </span>
      {action && <div className="ml-auto flex flex-none items-center">{action}</div>}
    </div>
  )
}

/** #166: バッチごとの見出し（採用 / 却下の件数と一括退避）。 */
function BatchHeader({
  group,
  onRetreat,
}: {
  group: PromptBatchGroup
  onRetreat: () => void
}) {
  const title = group.batch || 'バッチ'
  return (
    <div
      data-promptlab-batch-header
      className="mb-0.5 flex flex-wrap items-center gap-2 rounded-md bg-[var(--surface)] px-2 py-1"
    >
      <span className="min-w-0 truncate text-[11px] font-semibold text-[var(--text-primary)]">
        {title}
      </span>
      <span
        data-promptlab-take-counts
        className="text-[11px] tabular-nums text-[var(--text-tertiary)]"
      >
        採用 <span className="font-semibold text-[var(--text-primary)]">{group.adopted}</span>
        {' / '}
        却下 <span className="font-semibold text-[var(--text-primary)]">{group.rejected}</span>
      </span>
      <Button
        size="xs"
        variant="outline"
        className="ml-auto"
        disabled={group.rejected === 0 || !group.batchPath}
        aria-label={`「${title}」の却下をすべてまとめて退避`}
        title="却下にしたクリップを clips/_old へ移す（削除しません）"
        onClick={onRetreat}
      >
        却下をすべてまとめて退避
      </Button>
    </div>
  )
}

/** #152: 走査中のクリップペイン。 */
function PaneLoading() {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center"
      role="status"
      aria-live="polite"
    >
      <Loader2 className="size-5 animate-spin text-[var(--text-tertiary)]" aria-hidden="true" />
      <p className="m-0 text-xs text-[var(--text-secondary)]">クリップを読み込んでいます…</p>
    </div>
  )
}

/** 中身がまだ無いペインの案内。 */
function PaneEmpty({
  icon,
  title,
  detail,
}: {
  icon: ReactNode
  title: string
  detail: string
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <span className="text-[var(--text-tertiary)]" aria-hidden="true">
        {icon}
      </span>
      <p className="m-0 text-xs font-medium text-[var(--text-secondary)]">{title}</p>
      <p className="m-0 max-w-[34ch] text-pretty text-[11px] leading-relaxed text-[var(--text-tertiary)]">
        {detail}
      </p>
    </div>
  )
}
