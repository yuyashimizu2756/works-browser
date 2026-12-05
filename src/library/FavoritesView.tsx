/**
 * #59: お気に入りの管理画面（フォルダツリー＋一覧）。
 *
 * #62: ライブラリ内の 1 モードから、ヘッダーの「ブックマーク」タブの中身へ昇格した。
 * `App` が直接描画し、タブの切り替えは履歴（`NavRoute`）に載る。
 *
 * ブラウザのブックマークマネージャー相当。左に「すべて」「未分類」とフォルダの
 * ツリー、右に既存の `FileGrid` を置く。フォルダの作成・名前変更・削除、
 * ファイル / フォルダのドラッグ&ドロップ、検索・種類・並び順に対応する。
 *
 * データ操作は #57 の `favoriteFolders`（作成・名前変更・削除）と
 * `api.moveFavoriteFolder` / `api.setFileFavorite` を使う。実ファイルは触らない。
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Inbox,
  Loader2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Star,
  Trash2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ToastMessage, pushToast } from '@/components/ToastStack'
import type {
  FavoriteFolder,
  FileKindFilter,
  FileSortKey,
  FileSummary,
  MissingFavoritePath,
  RootInfo,
} from '../api'
import { api } from '../api'
import { favoriteFolderName, favoriteFolderPath, favoriteToastMessage, flattenFavoriteFolders } from '../lib/favorite'
import type { FavoriteFolderNode } from '../lib/favorite'
import {
  favoriteFolderInSubtree,
  favoriteFolderRemovedCount,
  favoriteFolderSubtreeIds,
  favoriteScopeKey,
  favoriteScopeLabel,
  favoriteScopeQuery,
  favoriteSiblings,
  favoriteTreeRows,
} from '../lib/favorites'
import type { FavoriteScope } from '../lib/favorites'
import { useBackLayer } from '../lib/backLayer'
import { describeError, formatBytes, formatCount } from '../lib/format'
import { clampLightboxIndex, lightboxIndexAfterDelete } from '../lib/lightbox'
import { selectAllWorks, selectWorks } from '../lib/selection'
import type { SelectModifiers } from '../lib/selection'
import { matchesShortcut } from '../lib/shortcuts'
import { FILE_KIND_FILTERS, FILE_SORTS } from '../lib/viewMode'
import { FavoriteFolderPopover } from './FavoriteFolderPopover'
import { FileGrid } from './FileGrid'
import { FolderNameDialog } from './FolderNameDialog'
import { focusGridItem } from './listFocus'
import { useListShortcuts } from './useListShortcuts'
import type { FolderNameDialogMode } from './FolderNameDialog'
import {
  createFavoriteFolder,
  deleteFavoriteFolder,
  ensureFavoriteFolders,
  favoriteFoldersState,
  refreshFavoriteFolders,
  renameFavoriteFolder,
  saveFileFavorite,
  saveFileFolders,
  useFavoriteFolders,
} from './favoriteFolders'
import { benchFavoriteCounts, createBenchFavoriteFolders } from './bench'
import type { SortDir } from './sortPrefs'
import { useThumbnailVisibility } from './thumbnailVisibility'
import type { ActiveFilterChip } from './Toolbar'
import {
  FilterChipBar,
  FilterChoice,
  FilterMenu,
  FilterSection,
  SortMenu,
  ThumbnailToggle,
  ToolbarCount,
  ToolbarSearch,
  ToolbarShell,
} from './Toolbar'
import type { FilePageSource } from './useFileFeed'
import { useFileFeed } from './useFileFeed'

/** #64: 一覧の並び（お気に入り / 絞り込み結果）のまま開くライトボックス。 */
const Lightbox = lazy(() =>
  import('./Lightbox').then((module) => ({ default: module.Lightbox })),
)

/**
 * #67: 「すべて」「未分類」は固定項目で、名前変更・削除の対象にしない。
 * ただし右クリック / `⋯` には反応させ、新しいフォルダだけを作れるようにする。
 */
type FixedFavoriteScope = Exclude<FavoriteScope, number>

type FolderMenuTarget =
  | { kind: 'folder'; folder: FavoriteFolder }
  | { kind: 'fixed'; scope: FixedFavoriteScope }

type FolderMenu = { target: FolderMenuTarget; x: number; y: number }

type Props = {
  roots: RootInfo[]
  rootAccents: Map<number, string>
  source?: FilePageSource
  refreshToken: number
  thumbnailsVisible: boolean
  onToggleThumbnails: () => void
  bench: boolean
  benchCount: number
  searchRef: RefObject<HTMLInputElement | null>
  initialSearch?: string
  /** #22: シールド中は画像・動画を描画しない。 */
  shielded?: boolean
  /** #64: ライトボックスが開いている間、App 側の確認ダイアログを前面に出す。 */
  onLightboxOpenChange?: (open: boolean) => void
  /** #64: ライトボックスの「ゴミ箱へ」（実ファイルの削除は App の確認フロー）。 */
  onDeleteFile?: (file: FileSummary) => void
  onOpenRoots: () => void
  /** #62: 空状態からライブラリのファイル一覧へ移る（タブを跨ぐ）。 */
  onOpenFiles: () => void
  selectionResetToken?: number
  onCompareSelected?: (files: FileSummary[]) => void
  /** ★が変わったら作品カードの「★ N」だけを更新する（#51 / #61）。 */
  onFileFavoriteChanged?: (file: FileSummary, next: boolean) => void
  restoreScrollTop?: number
}

function toast(message: string) {
  pushToast({
    key: 'favorites-toast',
    content: <ToastMessage message={message} />,
    duration: 2800,
  })
}

/** 右クリックメニュー（フォルダ / 固定項目）。画面外へはみ出さない位置に出す。 */
function FolderContextMenu({
  target,
  x,
  y,
  busy,
  cutCount,
  canMoveUp,
  canMoveDown,
  onRename,
  onNewFolder,
  onDelete,
  onMoveHere,
  onMoveUp,
  onMoveDown,
  onChangeParent,
  onClose,
}: {
  target: FolderMenuTarget
  x: number
  y: number
  busy: boolean
  cutCount: number
  canMoveUp: boolean
  canMoveDown: boolean
  onRename?: () => void
  onNewFolder: () => void
  onDelete?: () => void
  onMoveHere?: () => void
  onMoveUp?: () => void
  onMoveDown?: () => void
  onChangeParent?: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  // #74: 右クリックメニューも「戻る」で閉じる（開いている間だけ登録）。
  useBackLayer(true, onClose)
  const fixed = target.kind === 'fixed'
  const label =
    target.kind === 'folder'
      ? `「${target.folder.name}」の操作`
      : `「${target.scope === 'all' ? 'すべて' : '未分類'}」の操作`
  const width = 210
  const height = fixed ? 112 : 300
  const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - height - 8))

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const item =
    'flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-[var(--surface)] focus-visible:bg-[var(--surface)] focus-visible:outline-none disabled:opacity-40'

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-favorite-folder-menu
      data-favorite-fixed-menu={fixed ? '' : undefined}
      style={{ left, top }}
      className="fixed z-[130] w-[210px] rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-1.5 text-[var(--text-primary)] shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
    >
      {target.kind === 'folder' && (
        <button
          type="button"
          role="menuitem"
          className={item}
          disabled={busy}
          onClick={onRename}
        >
          <Pencil className="size-3.5 flex-none" aria-hidden="true" />
          名前を変更
        </button>
      )}
      {target.kind === 'folder' && (
        <>
          <button
            type="button"
            role="menuitem"
            data-move-here
            className={item}
            disabled={busy || cutCount === 0}
            onClick={onMoveHere}
          >
            <Folder className="size-3.5 flex-none" aria-hidden="true" />
            {cutCount > 0 ? `ここへ移動（${cutCount} 件）` : 'ここへ移動'}
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={busy || !canMoveUp}
            onClick={onMoveUp}
          >
            上へ移動
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={busy || !canMoveDown}
            onClick={onMoveDown}
          >
            下へ移動
          </button>
          <button
            type="button"
            role="menuitem"
            className={item}
            disabled={busy}
            onClick={onChangeParent}
          >
            親フォルダを変更…
          </button>
        </>
      )}
      <button
        type="button"
        role="menuitem"
        className={item}
        disabled={busy}
        onClick={onNewFolder}
      >
        <FolderPlus className="size-3.5 flex-none" aria-hidden="true" />
        新しいフォルダ
      </button>
      {target.kind === 'folder' ? (
        <button
          type="button"
          role="menuitem"
          className={`${item} text-[var(--danger)]`}
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 className="size-3.5 flex-none" aria-hidden="true" />
          削除
        </button>
      ) : (
        <p
          role="note"
          data-favorite-fixed-note
          className="m-0 mt-1 border-t border-[var(--line)] px-2 pt-2 text-[11px] leading-relaxed text-[var(--text-tertiary)]"
        >
          固定の項目です。名前変更・削除はできません。
        </p>
      )}
    </div>,
    document.body,
  )
}

/** #86 / #88: ファイルの右クリックメニュー（ブックマークの「フォルダ…」）。 */
function FileContextMenu({
  file,
  x,
  y,
  onMove,
  onClose,
}: {
  file: FileSummary
  x: number
  y: number
  onMove: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useBackLayer(true, onClose)
  const left = Math.max(8, Math.min(x, window.innerWidth - 190 - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - 80 - 8))

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={`「${file.name}」の操作`}
      data-file-context-menu
      style={{ left, top }}
      className="fixed z-[130] w-[190px] rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-1.5 text-[var(--text-primary)] shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
    >
      <button
        type="button"
        role="menuitem"
        onClick={onMove}
        className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-[var(--surface)] focus-visible:bg-[var(--surface)] focus-visible:outline-none"
      >
        <Folder className="size-3.5 flex-none" aria-hidden="true" />
        フォルダ…
      </button>
    </div>,
    document.body,
  )
}

/** #86: フォルダの親を選ぶポップオーバー（自分自身の子孫は出さない）。 */
function FolderParentPicker({
  folder,
  folders,
  x,
  y,
  busy,
  onSelect,
  onClose,
}: {
  folder: FavoriteFolder
  folders: readonly FavoriteFolderNode[]
  x: number
  y: number
  busy: boolean
  onSelect: (parentId: number | null) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useBackLayer(true, onClose)
  const width = 240
  const height = 320
  const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - height - 8))
  const candidates = flattenFavoriteFolders(folders).filter(
    (item) => !favoriteFolderInSubtree(folders, folder.id, item.id),
  )

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const item =
    'flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-[var(--surface)] focus-visible:bg-[var(--surface)] focus-visible:outline-none disabled:opacity-40'

  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={`「${folder.name}」の親フォルダ`}
      data-folder-parent-picker
      style={{ left, top }}
      className="fixed z-[130] w-[240px] rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-1.5 text-[13px] text-[var(--text-primary)] shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
    >
      <p className="m-0 px-2 pt-1 pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-[var(--text-secondary)] uppercase">
        親フォルダ
      </p>
      <div className="max-h-[270px] overflow-y-auto">
        <button
          type="button"
          role="menuitem"
          disabled={busy}
          onClick={() => onSelect(null)}
          className={item}
        >
          <Folder className="size-3.5 flex-none text-[var(--text-tertiary)]" aria-hidden="true" />
          最上位
        </button>
        {candidates.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            role="menuitem"
            title={favoriteFolderPath(folders, candidate.id) ?? candidate.name}
            disabled={busy}
            onClick={() => onSelect(candidate.id)}
            style={{ paddingLeft: `${8 + candidate.depth * 14}px` }}
            className={item}
          >
            <Folder className="size-3.5 flex-none text-[var(--text-tertiary)]" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{candidate.name}</span>
          </button>
        ))}
        {candidates.length === 0 && (
          <p className="m-0 px-2 py-1.5 text-xs text-[var(--text-tertiary)]">
            移動できる親フォルダがありません
          </p>
        )}
      </div>
    </div>,
    document.body,
  )
}

export function FavoritesView({
  roots,
  rootAccents,
  source,
  refreshToken,
  thumbnailsVisible,
  onToggleThumbnails,
  bench,
  benchCount,
  searchRef,
  initialSearch,
  shielded = false,
  onLightboxOpenChange,
  onDeleteFile,
  onOpenRoots,
  onOpenFiles,
  selectionResetToken = 0,
  onCompareSelected,
  onFileFavoriteChanged,
  restoreScrollTop,
}: Props) {
  const store = useFavoriteFolders()
  const benchFolders = useMemo(
    () => (bench ? createBenchFavoriteFolders(benchCount) : []),
    [bench, benchCount],
  )
  const folders: FavoriteFolder[] = bench ? benchFolders : store.folders
  const nodes = folders as unknown as FavoriteFolderNode[]

  const [scope, setScope] = useState<FavoriteScope>('all')
  const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(() => new Set())
  const [treeOpen, setTreeOpen] = useState(true)
  const [search, setSearch] = useState(initialSearch ?? '')
  const [kind, setKind] = useState<FileKindFilter>('all')
  const [sort, setSort] = useState<FileSortKey>('mtime')
  const [dir, setDir] = useState<SortDir>('desc')
  const [counts, setCounts] = useState({ all: 0, uncategorized: 0 })
  /** #149: ルート削除・移動で索引から見つからないお気に入り（記録は残っている）。 */
  const [missingPaths, setMissingPaths] = useState<MissingFavoritePath[]>([])
  const [busy, setBusy] = useState(false)
  /** #61: フォルダの新規作成・名前変更はアプリ内ダイアログで行う。 */
  const [folderDialog, setFolderDialog] = useState<
    | { mode: Extract<FolderNameDialogMode, 'create'>; parentId: number | null }
    | { mode: Extract<FolderNameDialogMode, 'rename'>; folder: FavoriteFolder }
    | null
  >(null)
  const [menu, setMenu] = useState<FolderMenu | null>(null)
  const [cutFiles, setCutFiles] = useState<FileSummary[]>([])
  /** #88: カットしたときの移動元フォルダ（「すべて」/ 未分類は null）。 */
  const [cutSource, setCutSource] = useState<number | null>(null)
  const [fileMenu, setFileMenu] = useState<{
    file: FileSummary
    x: number
    y: number
  } | null>(null)
  const [fileMovePicker, setFileMovePicker] = useState<{
    file: FileSummary
    x: number
    y: number
  } | null>(null)
  const [parentPicker, setParentPicker] = useState<{
    folder: FavoriteFolder
    x: number
    y: number
  } | null>(null)

  useEffect(() => {
    if (bench) return
    void ensureFavoriteFolders()
  }, [bench])

  const reloadCounts = useCallback(async () => {
    if (bench) {
      setCounts(benchFavoriteCounts(benchCount))
      return
    }
    try {
      setCounts(await api.favoriteFileCounts())
    } catch {
      // ブラウザ単体（Tauri なし）では 0 のまま。ツリーは動く。
    }
  }, [bench, benchCount])

  useEffect(() => {
    void reloadCounts()
  }, [reloadCounts, refreshToken, store.folders])

  const reloadMissingPaths = useCallback(async () => {
    if (bench) {
      setMissingPaths([])
      return
    }
    try {
      setMissingPaths(await api.listMissingFavoritePaths())
    } catch {
      // ブラウザ単体（Tauri なし）ではバナーを出さない。
    }
  }, [bench])

  useEffect(() => {
    void reloadMissingPaths()
  }, [reloadMissingPaths, refreshToken, store.folders])

  const reloadFoldersAndCounts = useCallback(async () => {
    if (!bench) await refreshFavoriteFolders()
    await Promise.all([reloadCounts(), reloadMissingPaths()])
  }, [bench, reloadCounts, reloadMissingPaths])

  const scopeQuery = favoriteScopeQuery(scope)
  const feed = useFileFeed({
    query: {
      search,
      kind,
      rootId: null,
      sort,
      dir,
      favorite: true,
      favoriteFolderId: scopeQuery.favoriteFolderId,
      favoriteUncategorized: scopeQuery.favoriteUncategorized,
    },
    source,
    refreshToken,
  })

  /**
   * #64: ライトボックスはこの画面のフィード（お気に入り / フォルダ / 検索 / 種類）を
   * そのまま受け取る。作品詳細を挟まないので、次 / 前は一覧の中だけを回る。
   */
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const openLightbox = useCallback(
    (file: FileSummary) => {
      const index = feed.files.findIndex((item) => item.id === file.id)
      if (index >= 0) setLightboxIndex(index)
    },
    [feed.files],
  )
  const closeLightbox = useCallback(() => setLightboxIndex(null), [])

  // フィードが読み直し / ★解除で縮んだら位置を丸める（0 件になったら閉じる）。
  useEffect(() => {
    if (lightboxIndex === null || feed.status === 'loading') return
    const clamped = clampLightboxIndex(lightboxIndex, feed.files.length)
    if (clamped !== lightboxIndex) setLightboxIndex(clamped)
  }, [feed.files.length, feed.status, lightboxIndex])

  // #64: App はこの画面のライトボックスを知らない。開いている間だけ前面表示を頼む。
  useEffect(() => {
    onLightboxOpenChange?.(lightboxIndex !== null)
    return () => onLightboxOpenChange?.(false)
  }, [lightboxIndex, onLightboxOpenChange])

  // #74: 一覧のライトボックスも「戻る」で閉じる層として登録する（#73 の token 方式を統合）。
  useBackLayer(lightboxIndex !== null, closeLightbox)

  /** #64: ライトボックスで★を外したら、この一覧からもすぐに外す。 */
  const handleLightboxFavoriteChange = useCallback(
    (fileId: number, favorite: boolean) => {
      if (favorite) {
        feed.updateFile(fileId, { favorite })
        return
      }
      setLightboxIndex((current) =>
        current === null
          ? current
          : lightboxIndexAfterDelete({
              files: feed.files,
              index: current,
              deletedIds: [fileId],
            }),
      )
      feed.removeFile(fileId)
    },
    [feed],
  )

  // 選択中のフォルダが消えたら「すべて」へ戻す
  useEffect(() => {
    if (typeof scope !== 'number') return
    if (folders.some((folder) => folder.id === scope)) return
    setScope('all')
  }, [folders, scope])

  const [selection, setSelection] = useState<Map<number, FileSummary>>(new Map())
  const [selectAllBusy, setSelectAllBusy] = useState(false)
  const anchorRef = useRef<number | null>(null)
  const selectedIds = useMemo(() => new Set(selection.keys()), [selection])
  const selectedFiles = useMemo(() => [...selection.values()], [selection])
  const selectedBytes = useMemo(
    () => selectedFiles.reduce((total, file) => total + file.bytes, 0),
    [selectedFiles],
  )
  const clearSelection = useCallback(() => {
    setSelection(new Map())
    anchorRef.current = null
  }, [])

  useEffect(() => {
    if (selectionResetToken > 0) clearSelection()
  }, [selectionResetToken, clearSelection])

  const handleToggle = useCallback(
    (file: FileSummary, modifiers: SelectModifiers) => {
      const next = selectWorks(selection, file, modifiers, feed.files, anchorRef.current)
      setSelection(next.selection)
      anchorRef.current = next.anchorId
    },
    [feed.files, selection],
  )

  /** #86: Ctrl+A でこの一覧（フォルダ / 検索の絞り込み結果）の全件を選択する。 */
  const handleSelectAll = useCallback(async () => {
    if (selectAllBusy || feed.total === 0) return
    setSelectAllBusy(true)
    toast('全件を読み込み中…')
    try {
      const all = await feed.loadAll()
      setSelection(selectAllWorks(all))
      anchorRef.current = all[0]?.id ?? null
      toast(`${formatCount(all.length)} 件を選択しました`)
    } catch (cause) {
      toast(`全選択に失敗しました: ${describeError(cause)}`)
    } finally {
      setSelectAllBusy(false)
    }
  }, [feed.loadAll, feed.total, selectAllBusy])

  /**
   * 星を外す / 付ける（この画面ではほぼ「外す」）。
   * #61: 一覧はページごと読み直さない。変更した 1 件だけをローカルで差し替え、
   * お気に入り絞り込みから外れるときだけ一覧から除く。
   */
  const handleToggleFavorite = useCallback(
    async (file: FileSummary, next: boolean, folderId: number | null) => {
      if (bench) {
        toast('ベンチモードでは保存されません')
        throw new Error('bench')
      }
      try {
        await saveFileFavorite(file.id, next, folderId)
        const scopeFolderId = scopeQuery.favoriteFolderId
        const outOfScope =
          !next ||
          (scopeFolderId !== null && folderId !== scopeFolderId) ||
          (scopeQuery.favoriteUncategorized && folderId !== null)
        if (outOfScope) {
          // 絞り込み（この画面は常にお気に入り）から外れた分だけローカル除去。
          feed.removeFile(file.id)
          setSelection((current) => {
            if (!current.has(file.id)) return current
            const updated = new Map(current)
            updated.delete(file.id)
            return updated
          })
        } else {
          feed.updateFile(file.id, { favorite: next })
        }
        onFileFavoriteChanged?.(file, next)
        toast(
          favoriteToastMessage({
            wasFavorite: file.favorite,
            next,
            folderName: favoriteFolderName(favoriteFoldersState().folders, folderId),
          }),
        )
        await reloadFoldersAndCounts()
      } catch (cause) {
        toast(`お気に入りを保存できませんでした: ${describeError(cause)}`)
        throw cause
      }
    },
    [
      bench,
      feed,
      onFileFavoriteChanged,
      reloadFoldersAndCounts,
      scopeQuery.favoriteFolderId,
      scopeQuery.favoriteUncategorized,
    ],
  )

  /**
   * #88: ★ポップオーバーの複数選択。空配列は未分類で、お気に入りは維持する。
   * 選択中のフォルダから外れたら、この一覧からもローカルで除く。
   */
  const handleSetFavoriteFolders = useCallback(
    async (file: FileSummary, folderIds: number[]) => {
      if (bench) {
        toast('ベンチモードでは保存されません')
        throw new Error('bench')
      }
      try {
        await saveFileFolders(file.id, folderIds)
        const scopeFolderId = scopeQuery.favoriteFolderId
        const outOfScope =
          (scopeFolderId !== null && !folderIds.includes(scopeFolderId)) ||
          (scopeQuery.favoriteUncategorized && folderIds.length > 0)
        if (outOfScope) {
          feed.removeFile(file.id)
          setSelection((current) => {
            if (!current.has(file.id)) return current
            const updated = new Map(current)
            updated.delete(file.id)
            return updated
          })
        } else {
          feed.updateFile(file.id, { favorite: true })
        }
        onFileFavoriteChanged?.(file, true)
        toast(
          folderIds.length === 0
            ? '未分類にしました'
            : 'お気に入りのフォルダを変更しました',
        )
        await reloadFoldersAndCounts()
      } catch (cause) {
        toast(`お気に入りを保存できませんでした: ${describeError(cause)}`)
        throw cause
      }
    },
    [
      bench,
      feed,
      onFileFavoriteChanged,
      reloadFoldersAndCounts,
      scopeQuery.favoriteFolderId,
      scopeQuery.favoriteUncategorized,
    ],
  )

  /** 選択したファイルをお気に入りから外す（ファイルは消さない）。 */
  const removeSelected = useCallback(async () => {
    if (selectedFiles.length === 0) return
    if (bench) {
      toast('ベンチモードでは保存されません')
      return
    }
    const ok = window.confirm(
      `${selectedFiles.length} 件をお気に入りから外しますか？\n（ファイルは削除されません）`,
    )
    if (!ok) return
    setBusy(true)
    try {
      await Promise.all(selectedFiles.map((file) => api.setFileFavorite(file.id, false)))
      clearSelection()
      feed.retry()
      for (const file of selectedFiles) onFileFavoriteChanged?.(file, false)
      await reloadFoldersAndCounts()
      toast(`${formatCount(selectedFiles.length)} 件をお気に入りから外しました`)
    } catch (cause) {
      toast(`お気に入りを外せませんでした: ${describeError(cause)}`)
    } finally {
      setBusy(false)
    }
  }, [
    bench,
    clearSelection,
    feed,
    onFileFavoriteChanged,
    reloadFoldersAndCounts,
    selectedFiles,
  ])

  /**
   * #61: 名前変更もダイアログで行う（行内 input + onBlur は入力が失われやすかった）。
   * #67: ダブルクリック / `F2` / 行の `⋯` からも呼ぶ。
   */
  const openRenameFolder = useCallback(
    (folder: FavoriteFolder) => {
      if (bench) {
        toast('ベンチモードでは保存できません')
        return
      }
      if (busy) return
      setMenu(null)
      setFolderDialog({ mode: 'rename', folder })
    },
    [bench, busy],
  )

  // #86: グリッドの矢印フォーカス（押しっぱなしで連続移動。選択は変えない）。
  useListShortcuts({
    enabled: lightboxIndex === null,
    onFocusGrid: (direction) => {
      focusGridItem({ selector: '[data-file-id]', direction })
    },
  })

  // -------------------------------------------------------------------------
  // フォルダ操作
  // -------------------------------------------------------------------------

  /** #61: 新規作成はダイアログで名前を入力してから作る。 */
  const openCreateFolder = useCallback(
    (parentId: number | null) => {
      if (bench) {
        toast('ベンチモードでは保存できません')
        return
      }
      if (busy) return
      setMenu(null)
      setFolderDialog({ mode: 'create', parentId })
    },
    [bench, busy],
  )

  /**
   * ダイアログの確定。成功したら閉じ（`FolderNameDialog` 側）、失敗は理由を
   * ダイアログに出すため throw する（トーストは出さない）。
   */
  const submitFolderName = useCallback(
    async (name: string) => {
      const dialog = folderDialog
      if (!dialog) return
      if (dialog.mode === 'create') {
        const parentId = dialog.parentId
        const folder = await createFavoriteFolder(name, parentId)
        if (parentId !== null) {
          setCollapsed((current) => {
            const next = new Set(current)
            next.delete(parentId)
            return next
          })
        }
        setScope(folder.id)
        await reloadCounts()
        toast(`フォルダ「${folder.name}」を作成しました`)
        return
      }
      await renameFavoriteFolder(dialog.folder.id, name)
      await reloadCounts()
      toast(`フォルダ名を「${name}」に変更しました`)
    },
    [folderDialog, reloadCounts],
  )

  const removeFolder = useCallback(
    async (folder: FavoriteFolder) => {
      if (bench) {
        toast('ベンチモードでは保存できません')
        return
      }
      const removedCount = favoriteFolderRemovedCount(nodes, folder.id)
      const ok = window.confirm(
        `「${folder.name}」を削除しますか？\n` +
          `中の ${removedCount} 件は未分類に移動します（ファイルは削除されません）。`,
      )
      if (!ok) return
      setBusy(true)
      try {
        const deleted = new Set(favoriteFolderSubtreeIds(nodes, folder.id))
        await deleteFavoriteFolder(folder.id)
        if (typeof scope === 'number' && deleted.has(scope)) setScope('all')
        setMenu(null)
        await reloadCounts()
        feed.retry()
        toast(`「${folder.name}」を削除しました（中の ${removedCount} 件は未分類）`)
      } catch (cause) {
        toast(`フォルダを削除できませんでした: ${describeError(cause)}`)
      } finally {
        setBusy(false)
      }
    },
    [bench, feed, nodes, reloadCounts, scope],
  )

  const moveFolder = useCallback(
    async (draggedId: number, parentId: number | null, index: number) => {
      if (bench) {
        toast('ベンチモードでは保存できません')
        return
      }
      if (busy) return
      setBusy(true)
      try {
        const folder = await api.moveFavoriteFolder(draggedId, parentId, index)
        await refreshFavoriteFolders()
        if (parentId !== null) {
          setCollapsed((current) => {
            const next = new Set(current)
            next.delete(parentId)
            return next
          })
        }
        toast(
          parentId === null
            ? `「${folder.name}」を最上位へ移動しました`
            : `「${folder.name}」を「${favoriteFolderName(nodes, parentId) ?? 'フォルダ'}」へ移動しました`,
        )
      } catch (cause) {
        toast(`フォルダを移動できませんでした: ${describeError(cause)}`)
      } finally {
        setBusy(false)
      }
    },
    [bench, busy, nodes],
  )

  /**
   * #88: カット＆ペースト /「ここへ移動」。
   *
   * 移動先へ**追加**し、移動元のフォルダ（`sourceFolderId`）から**外す**。
   * 複数フォルダに所属していても、外すのは移動元の 1 つだけ。未分類からは
   * 追加だけ、未分類へは削除だけになる。
   */
  const moveFiles = useCallback(
    async (
      files: FileSummary[],
      folderId: number | null,
      sourceFolderId: number | null = null,
    ): Promise<boolean> => {
      if (bench) {
        toast('ベンチモードでは保存できません')
        return false
      }
      if (files.length === 0 || busy) return false
      setBusy(true)
      try {
        await Promise.all(
          files.map(async (file) => {
            if (folderId !== null) await api.addFileToFolders(file.id, [folderId])
            if (sourceFolderId !== null && sourceFolderId !== folderId) {
              await api.removeFileFromFolders(file.id, [sourceFolderId])
            }
          }),
        )
        clearSelection()
        feed.retry()
        await reloadFoldersAndCounts()
        const label = folderId === null ? '未分類' : (favoriteFolderName(nodes, folderId) ?? 'フォルダ')
        toast(
          files.length === 1
            ? `「${files[0].name}」を「${label}」へ移動しました`
            : `${formatCount(files.length)} 件を「${label}」へ移動しました`,
        )
        return true
      } catch (cause) {
        toast(`移動できませんでした: ${describeError(cause)}`)
        return false
      } finally {
        setBusy(false)
      }
    },
    [bench, busy, clearSelection, feed, nodes, reloadFoldersAndCounts],
  )

  // -------------------------------------------------------------------------
  // カット & ペースト / 右クリックでの移動
  // -------------------------------------------------------------------------

  /** 選択中のファイルを「移動待ち」にする（Ctrl+X）。 */
  const cutSelected = useCallback(() => {
    if (bench) {
      toast('ベンチモードでは移動できません')
      return
    }
    if (selectedFiles.length === 0) return
    setCutFiles(selectedFiles)
    setCutSource(typeof scope === 'number' ? scope : null)
    toast(
      `${formatCount(selectedFiles.length)} 件を移動する準備ができました。` +
        '移動先のフォルダを選んで Ctrl+V してください',
    )
  }, [bench, scope, selectedFiles])

  const clearCut = useCallback(() => {
    setCutFiles([])
    setCutSource(null)
  }, [])

  /** 現在のフォルダ（未分類を含む）へ移動待ちのファイルを移す（Ctrl+V）。 */
  const pasteCut = useCallback(async () => {
    if (cutFiles.length === 0) return
    if (bench) {
      toast('ベンチモードでは移動できません')
      return
    }
    if (scope === 'all') {
      toast('移動先のフォルダを選んでから Ctrl+V してください')
      return
    }
    const moved = await moveFiles(
      cutFiles,
      scope === 'uncategorized' ? null : scope,
      cutSource,
    )
    if (moved) {
      setCutFiles([])
      setCutSource(null)
    }
  }, [bench, cutFiles, cutSource, moveFiles, scope])

  /** 右クリックの「ここへ移動」。 */
  const moveCutToFolder = useCallback(
    async (folder: FavoriteFolder) => {
      if (cutFiles.length === 0) return
      const moved = await moveFiles(cutFiles, folder.id, cutSource)
      if (moved) {
        setCutFiles([])
        setCutSource(null)
      }
    },
    [cutFiles, cutSource, moveFiles],
  )

  /** 右クリックの「上へ移動」「下へ移動」。 */
  const moveFolderBy = useCallback(
    (folder: FavoriteFolder, delta: -1 | 1) => {
      const siblings = favoriteSiblings(nodes, folder.parent_id)
      const index = siblings.findIndex((item) => item.id === folder.id)
      const next = index + delta
      if (index < 0 || next < 0 || next >= siblings.length) {
        toast('これ以上移動できません')
        return
      }
      void moveFolder(folder.id, folder.parent_id, next)
    },
    [moveFolder, nodes],
  )

  /** 右クリックの「親フォルダを変更…」。 */
  const moveFolderToParent = useCallback(
    async (folder: FavoriteFolder, parentId: number | null) => {
      if (parentId !== null && favoriteFolderInSubtree(nodes, folder.id, parentId)) {
        toast('自分自身の子フォルダへは移動できません')
        return
      }
      const index = favoriteSiblings(nodes, parentId, folder.id).length
      await moveFolder(folder.id, parentId, index)
      setParentPicker(null)
    },
    [moveFolder, nodes],
  )

  // Delete / Esc / Ctrl+A / Ctrl+X / Ctrl+V / F2（入力中とダイアログ表示中は奪わない）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // #64: ライトボックス表示中は一覧側の Delete / Ctrl+A / Esc を動かさない
      if (lightboxIndex !== null) return
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable)
      ) {
        return
      }
      if (document.querySelector('[role="dialog"]')) return
      // #67: フォルダを選んだ状態（「すべて」「未分類」以外）で F2 → 名前変更。
      // 行にフォーカスがあるときは行側の keydown が先に処理する（stopPropagation）。
      if (matchesShortcut('rename-folder', event)) {
        if (typeof scope !== 'number') return
        const folder = folders.find((item) => item.id === scope)
        if (!folder) return
        event.preventDefault()
        openRenameFolder(folder)
        return
      }
      if (event.key === 'Delete' && selection.size > 0) {
        event.preventDefault()
        void removeSelected()
        return
      }
      if (event.key === 'Escape') {
        if (cutFiles.length > 0) {
          clearCut()
          toast('移動をキャンセルしました')
          return
        }
        clearSelection()
        return
      }
      if (event.ctrlKey && !event.altKey && !event.metaKey) {
        if (event.key.toLowerCase() === 'x' && selection.size > 0) {
          event.preventDefault()
          cutSelected()
          return
        }
        if (event.key.toLowerCase() === 'v' && cutFiles.length > 0) {
          event.preventDefault()
          void pasteCut()
          return
        }
      }
      if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        void handleSelectAll()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    clearCut,
    clearSelection,
    cutFiles.length,
    cutSelected,
    folders,
    handleSelectAll,
    lightboxIndex,
    openRenameFolder,
    pasteCut,
    removeSelected,
    scope,
    selection.size,
  ])

  // -------------------------------------------------------------------------
  // 表示
  // -------------------------------------------------------------------------

  const rows = useMemo(() => favoriteTreeRows(nodes, collapsed), [nodes, collapsed])
  const hasFilters = search.trim() !== '' || kind !== 'all'
  const resetFilters = () => {
    setSearch('')
    setKind('all')
  }
  const activeChips: ActiveFilterChip[] = []
  if (kind !== 'all') {
    activeChips.push({
      key: 'kind',
      label: FILE_KIND_FILTERS.find((option) => option.key === kind)?.label ?? '種類',
      onRemove: () => setKind('all'),
    })
  }

  const scopeLabel = favoriteScopeLabel(scope, folders)

  const empty: ReactNode = hasFilters ? (
    <div className="flex max-w-[420px] flex-col items-center gap-2.5 text-center">
      <p className="text-base font-semibold">条件に一致するお気に入りがありません</p>
      <p className="m-0 text-xs text-muted-foreground">
        検索語や種類の絞り込みを変えてみてください。
      </p>
      <Button variant="outline" size="sm" onClick={resetFilters}>
        条件をクリア
      </Button>
    </div>
  ) : counts.all === 0 ? (
    <div className="flex max-w-[420px] flex-col items-center gap-2.5 text-center">
      <Star className="size-8 text-[var(--highlight)]" aria-hidden="true" />
      <p className="text-base font-semibold">お気に入りはまだありません</p>
      <p className="m-0 text-xs text-muted-foreground">
        ファイル一覧や作品詳細の★を押すと、ここに集まります。
      </p>
      <Button variant="outline" size="sm" onClick={onOpenFiles}>
        ファイル一覧を見る
      </Button>
    </div>
  ) : scope !== 'all' ? (
    <div className="flex max-w-[420px] flex-col items-center gap-2.5 text-center">
      <Folder className="size-8 text-[var(--text-tertiary)]" aria-hidden="true" />
      <p className="text-base font-semibold">「{scopeLabel}」は空です</p>
      <p className="m-0 text-xs text-muted-foreground">
        お気に入りのファイルをこのフォルダへドラッグするか、★の右クリックから保存先を選べます。
      </p>
    </div>
  ) : (
    <div className="flex max-w-[420px] flex-col items-center gap-2.5 text-center">
      <Folder className="size-8 text-[var(--text-tertiary)]" aria-hidden="true" />
      <p className="text-base font-semibold">お気に入りを表示できません</p>
      <p className="m-0 text-xs text-muted-foreground">
        走査ルートが無効になっていないか確認してください。
      </p>
      <Button size="sm" onClick={onOpenRoots}>
        走査ルートを開く
      </Button>
    </div>
  )

  const rootLabels = new Map(roots.map(({ root }) => [root.id, root.label]))
  const thumbnailVisibility = useThumbnailVisibility()
  const thumbnailInheritedFrom =
    thumbnailVisibility?.inheritedFrom({ kind: 'global' }) ?? null

  const gridProps = {
    files: feed.files,
    total: feed.total,
    hasMore: feed.hasMore,
    loading: feed.status === 'loading',
    firstPageMs: feed.firstPageMs,
    onLoadMore: feed.loadMore,
    onOpen: openLightbox,
    onToggle: handleToggle,
    onToggleFavorite: handleToggleFavorite,
    onSetFavoriteFolders: handleSetFavoriteFolders,
    selectedIds,
    rootLabels,
    rootAccents,
    thumbnailVisible: thumbnailsVisible,
    resetKey: `${favoriteScopeKey(scope)}\u0000${search.trim()}\u0000${kind}\u0000${sort}\u0000${dir}`,
    restoreScrollTop,
    bench,
    empty,
    onThumbRetried: feed.retry,
    onFileContextMenu: (file: FileSummary, event: ReactMouseEvent<HTMLElement>) => {
      setFileMenu({ file, x: event.clientX, y: event.clientY })
    },
  }

  const toggleCollapsed = (id: number) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectScope = (next: FavoriteScope) => {
    setScope(next)
    clearSelection()
    setMenu(null)
  }

  const folderRow = (folder: FavoriteFolder) => {
    const active = scope === folder.id
    const children = nodes.some((row) => row.parent_id === folder.id)
    return (
      <div
        key={folder.id}
        role="treeitem"
        aria-level={1}
        aria-selected={active}
        aria-expanded={children ? !collapsed.has(folder.id) : undefined}
        data-favorite-folder-row={folder.id}
        tabIndex={0}
        onClick={() => selectScope(folder.id)}
        onDoubleClick={(event) => {
          // #67: ダブルクリックで名前変更（行内のボタンは自分の操作を優先）
          if ((event.target as HTMLElement).closest('button')) return
          openRenameFolder(folder)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            selectScope(folder.id)
          } else if (matchesShortcut('rename-folder', event)) {
            // #67: フォーカス中のフォルダ行を F2 で名前変更
            event.preventDefault()
            event.stopPropagation()
            openRenameFolder(folder)
          } else if (event.key === 'ArrowRight' && children) {
            event.preventDefault()
            if (collapsed.has(folder.id)) toggleCollapsed(folder.id)
          } else if (event.key === 'ArrowLeft') {
            event.preventDefault()
            if (children && !collapsed.has(folder.id)) toggleCollapsed(folder.id)
            else if (folder.parent_id !== null) selectScope(folder.parent_id)
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setMenu({ target: { kind: 'folder', folder }, x: event.clientX, y: event.clientY })
        }}
        onKeyDownCapture={(event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            setMenu({ target: { kind: 'folder', folder }, x: rect.left, y: rect.bottom })
          }
        }}
        style={{ paddingLeft: `${8 + Math.min(rows.find((row) => row.id === folder.id)?.depth ?? 0, 8) * 14}px` }}
        className={[
          'group flex min-h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] py-1 pr-2 text-[13px] transition-colors',
          active
            ? 'bg-[color-mix(in_srgb,var(--brand)_16%,transparent)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
        ].join(' ')}
      >
        {children ? (
          <button
            type="button"
            aria-label={collapsed.has(folder.id) ? `${folder.name} を開く` : `${folder.name} を閉じる`}
            onClick={(event) => {
              event.stopPropagation()
              toggleCollapsed(folder.id)
            }}
            className="flex size-4 flex-none items-center justify-center rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
          >
            {collapsed.has(folder.id) ? (
              <ChevronRight className="size-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="size-3.5" aria-hidden="true" />
            )}
          </button>
        ) : (
          <span className="size-4 flex-none" aria-hidden="true" />
        )}
        <Folder className="size-3.5 flex-none" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
        {folder.count > 0 && (
          <span className="flex-none text-xs text-[var(--text-tertiary)] tabular-nums">
            {folder.count}
          </span>
        )}
        {/* #67: ホバー / フォーカスで出す「⋯」。右クリックと同じメニューを開く。 */}
        <button
          type="button"
          aria-label={`「${folder.name}」のメニューを開く`}
          aria-haspopup="menu"
          aria-expanded={menu?.target.kind === 'folder' && menu.target.folder.id === folder.id}
          title="フォルダの操作"
          data-favorite-folder-menu-button={folder.id}
          onClick={(event) => {
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            setMenu({ target: { kind: 'folder', folder }, x: rect.left, y: rect.bottom })
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="ml-0.5 flex size-6 flex-none items-center justify-center rounded-[var(--radius-control)] text-[var(--text-tertiary)] opacity-0 transition-opacity hover:bg-[var(--raised)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <MoreHorizontal className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    )
  }

  const menuTarget = menu?.target ?? null
  const menuFolder = menuTarget?.kind === 'folder' ? menuTarget.folder : null
  const menuSiblings = menuFolder ? favoriteSiblings(nodes, menuFolder.parent_id) : []
  const menuIndex = menuFolder
    ? menuSiblings.findIndex((item) => item.id === menuFolder.id)
    : -1
  const canMoveUp = menuIndex > 0
  const canMoveDown = menuIndex >= 0 && menuIndex < menuSiblings.length - 1

  return (
    <div className="flex min-h-0 flex-1" data-favorites-view>
      {treeOpen ? (
        <aside
          aria-label="お気に入りのフォルダ"
          className="flex w-[248px] flex-none flex-col border-r border-[var(--line)] bg-[var(--surface)]"
        >
          <div className="flex items-center gap-1 border-b border-[var(--line)] px-2 py-2">
            <p className="m-0 min-w-0 flex-1 truncate text-xs font-semibold tracking-[0.04em] text-[var(--text-secondary)]">
              フォルダ
            </p>
            <button
              type="button"
              aria-label="新しいフォルダ"
              title="新しいフォルダ"
              disabled={busy}
              onClick={() => openCreateFolder(typeof scope === 'number' ? scope : null)}
              className="flex size-7 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <Plus className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="フォルダツリーを閉じる"
              title="フォルダツリーを閉じる"
              onClick={() => setTreeOpen(false)}
              className="flex size-7 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
            >
              <PanelLeftClose className="size-4" aria-hidden="true" />
            </button>
          </div>

          <div
            role="tree"
            aria-label="お気に入りのフォルダツリー"
            className="min-h-0 flex-1 overflow-y-auto p-1.5"
          >
            <div
              className="group/fixed relative"
              onKeyDown={(event) => {
                if (!matchesShortcut('rename-folder', event)) return
                event.preventDefault()
                event.stopPropagation()
                toast('「すべて」は固定の項目です。名前は変更できません')
              }}
            >
              <button
                type="button"
                data-favorite-scope="all"
                aria-pressed={scope === 'all'}
                title="固定の項目です。名前は変更できません"
                onClick={() => selectScope('all')}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setMenu({
                    target: { kind: 'fixed', scope: 'all' },
                    x: event.clientX,
                    y: event.clientY,
                  })
                }}
                onKeyDownCapture={(event) => {
                  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                    event.preventDefault()
                    const rect = event.currentTarget.getBoundingClientRect()
                    setMenu({
                      target: { kind: 'fixed', scope: 'all' },
                      x: rect.left,
                      y: rect.bottom,
                    })
                  }
                }}
                className={[
                  'flex min-h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 pr-7 text-left text-[13px] transition-colors',
                  scope === 'all'
                    ? 'bg-[color-mix(in_srgb,var(--brand)_16%,transparent)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
                ].join(' ')}
              >
                <Star className="size-3.5 flex-none text-[var(--highlight)]" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">すべて</span>
                <span className="flex-none text-xs text-[var(--text-tertiary)] tabular-nums">
                  {counts.all}
                </span>
              </button>
              <button
                type="button"
                aria-label="「すべて」のメニューを開く"
                aria-haspopup="menu"
                aria-expanded={menu?.target.kind === 'fixed' && menu.target.scope === 'all'}
                title="固定の項目です。名前は変更できません"
                data-favorite-fixed-menu-button="all"
                onClick={(event) => {
                  event.stopPropagation()
                  const rect = event.currentTarget.getBoundingClientRect()
                  setMenu({
                    target: { kind: 'fixed', scope: 'all' },
                    x: rect.left,
                    y: rect.bottom,
                  })
                }}
                className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-tertiary)] opacity-0 transition-opacity hover:bg-[var(--raised)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none group-hover/fixed:opacity-100 group-focus-within/fixed:opacity-100"
              >
                <MoreHorizontal className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            <div
              className="group/fixed relative mt-0.5"
              onKeyDown={(event) => {
                if (!matchesShortcut('rename-folder', event)) return
                event.preventDefault()
                event.stopPropagation()
                toast('「未分類」は固定の項目です。名前は変更できません')
              }}
            >
              <button
                type="button"
                data-favorite-scope="uncategorized"
                aria-pressed={scope === 'uncategorized'}
                title="固定の項目です。名前は変更できません"
                onClick={() => selectScope('uncategorized')}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setMenu({
                    target: { kind: 'fixed', scope: 'uncategorized' },
                    x: event.clientX,
                    y: event.clientY,
                  })
                }}
                onKeyDownCapture={(event) => {
                  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                    event.preventDefault()
                    const rect = event.currentTarget.getBoundingClientRect()
                    setMenu({
                      target: { kind: 'fixed', scope: 'uncategorized' },
                      x: rect.left,
                      y: rect.bottom,
                    })
                  }
                }}
                className={[
                  'flex min-h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 pr-7 text-left text-[13px] transition-colors',
                  scope === 'uncategorized'
                    ? 'bg-[color-mix(in_srgb,var(--brand)_16%,transparent)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
                ].join(' ')}
              >
                <Inbox className="size-3.5 flex-none" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">未分類</span>
                <span className="flex-none text-xs text-[var(--text-tertiary)] tabular-nums">
                  {counts.uncategorized}
                </span>
              </button>
              <button
                type="button"
                aria-label="「未分類」のメニューを開く"
                aria-haspopup="menu"
                aria-expanded={
                  menu?.target.kind === 'fixed' && menu.target.scope === 'uncategorized'
                }
                title="固定の項目です。名前は変更できません"
                data-favorite-fixed-menu-button="uncategorized"
                onClick={(event) => {
                  event.stopPropagation()
                  const rect = event.currentTarget.getBoundingClientRect()
                  setMenu({
                    target: { kind: 'fixed', scope: 'uncategorized' },
                    x: rect.left,
                    y: rect.bottom,
                  })
                }}
                className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-tertiary)] opacity-0 transition-opacity hover:bg-[var(--raised)] hover:text-[var(--text-primary)] focus-visible:opacity-100 focus-visible:outline-none group-hover/fixed:opacity-100 group-focus-within/fixed:opacity-100"
              >
                <MoreHorizontal className="size-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="my-1.5 border-t border-[var(--line)]" />

            {rows.map((row) => {
              const folder = folders.find((item) => item.id === row.id)
              return folder ? folderRow(folder) : null
            })}

            {folders.length === 0 ? (
              <div className="mx-1 mt-2 rounded-[var(--radius-control)] border border-dashed border-[var(--line)] p-2.5 text-xs text-[var(--text-secondary)]">
                <p className="m-0 mb-2 font-medium text-[var(--text-primary)]">
                  フォルダはまだありません
                </p>
                <p className="m-0 mb-2 leading-relaxed">
                  「新しいフォルダ」で作れます。ドラッグ&ドロップで整理できます。
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => openCreateFolder(null)}
                >
                  <FolderPlus aria-hidden="true" />
                  新しいフォルダ
                </Button>
              </div>
            ) : null}
          </div>
        </aside>
      ) : (
        <div className="flex w-10 flex-none flex-col items-center border-r border-[var(--line)] bg-[var(--surface)] py-2">
          <button
            type="button"
            aria-label="フォルダツリーを開く"
            title="フォルダツリーを開く"
            onClick={() => setTreeOpen(true)}
            className="flex size-7 items-center justify-center rounded-[var(--radius-control)] text-[var(--text-secondary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
          >
            <PanelLeftOpen className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}

      <section className="flex min-h-0 flex-1 flex-col" aria-label="お気に入り一覧">
        {selection.size > 0 && (
          <div
            className="flex flex-none flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--surface)] px-4 py-2 lg:px-6"
            role="region"
            aria-label="選択中のお気に入り"
          >
            <Badge
              variant="secondary"
              className="border border-[color-mix(in_srgb,var(--brand)_40%,transparent)] bg-[color-mix(in_srgb,var(--brand)_12%,transparent)] text-[var(--brand)] tabular-nums"
            >
              {formatCount(selection.size)} 件選択
            </Badge>
            <span className="text-xs text-[var(--text-secondary)] tabular-nums">
              {formatBytes(selectedBytes)}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <Button variant="ghost" size="xs" onClick={clearSelection}>
                選択解除
              </Button>
              {onCompareSelected && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onCompareSelected(selectedFiles)}
                  disabled={selectedFiles.length < 2 || selectedFiles.length > 4}
                  title="選択した 2〜4 件を並べて比較（#71）"
                >
                  比較
                </Button>
              )}
              <Button
                variant="destructive"
                size="xs"
                disabled={busy}
                onClick={() => void removeSelected()}
                title="お気に入りから外す（ファイルは削除しません）"
              >
                お気に入りから外す
              </Button>
            </div>
          </div>
        )}

        {missingPaths.length > 0 && (
          <div
            data-favorite-missing-paths
            className="flex flex-none flex-col gap-1 border-b border-[color-mix(in_srgb,var(--brand)_40%,transparent)] bg-[color-mix(in_srgb,var(--brand)_10%,transparent)] px-4 py-2 text-xs lg:px-6"
            role="status"
          >
            <p className="m-0 flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <AlertTriangle className="size-3.5 flex-none" aria-hidden="true" />
              お気に入り {formatCount(missingPaths.length)} 件のファイルが見つかりません
            </p>
            <p className="m-0 text-[var(--text-secondary)]">
              記録は消していません。同じパスのルートを戻して再スキャンすると、自動で再リンクします。
            </p>
            <details className="m-0">
              <summary className="cursor-pointer text-[var(--text-secondary)]">
                パスを表示
              </summary>
              <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
                {missingPaths.slice(0, 20).map((missing) => (
                  <li key={missing.path} className="break-all text-[var(--text-tertiary)]">
                    <code>{missing.path}</code>
                  </li>
                ))}
              </ul>
              {missingPaths.length > 20 && (
                <p className="m-0 mt-1 text-[var(--text-tertiary)]">
                  ほか {formatCount(missingPaths.length - 20)} 件
                </p>
              )}
            </details>
          </div>
        )}

        <ToolbarShell
          label="お気に入りのツールバー"
          chips={<FilterChipBar chips={activeChips} onClear={resetFilters} />}
        >
          <ToolbarSearch
            value={search}
            onChange={setSearch}
            inputRef={searchRef}
            placeholder="お気に入りを検索"
            ariaLabel="お気に入りを検索"
            searching={feed.isSearching}
            dataAttr={{ 'data-favorite-search': true }}
          />

          <FilterMenu count={kind === 'all' ? 0 : 1} onClear={resetFilters}>
            {() => (
              <FilterSection label="種類">
                <div className="flex flex-wrap gap-1.5">
                  {FILE_KIND_FILTERS.map((option) => (
                    <FilterChoice
                      key={option.key}
                      active={option.key === kind}
                      onClick={() => setKind(option.key)}
                    >
                      {option.label}
                    </FilterChoice>
                  ))}
                </div>
              </FilterSection>
            )}
          </FilterMenu>

          <SortMenu
            options={FILE_SORTS}
            value={sort}
            onChange={(key) => {
              setSort(key)
              setDir(key === 'name' ? 'asc' : 'desc')
            }}
            dir={dir}
            onToggleDir={() => setDir((current) => (current === 'asc' ? 'desc' : 'asc'))}
          />

          <div className="ml-auto flex flex-none items-center gap-3">
            {cutFiles.length > 0 && (
              <span
                data-cut-count
                className="flex items-center gap-1 rounded-[var(--radius-control)] border border-[color-mix(in_srgb,var(--brand)_35%,transparent)] bg-[color-mix(in_srgb,var(--brand)_10%,transparent)] px-2 py-1 text-xs text-[var(--brand)] tabular-nums"
                title="移動先のフォルダを選んで Ctrl+V"
              >
                {formatCount(cutFiles.length)} 件を移動待ち
                <button
                  type="button"
                  aria-label="カットを解除"
                  title="カットを解除（Esc）"
                  onClick={clearCut}
                  className="ml-0.5 rounded px-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  ×
                </button>
              </span>
            )}
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void handleSelectAll()}
              disabled={selectAllBusy || feed.total === 0}
              title="すべて選択（Ctrl+A）"
              data-select-all
            >
              全選択
            </Button>
            <ToolbarCount total={feed.total} unit="ファイル" />
            <ThumbnailToggle
              visible={thumbnailsVisible}
              onToggle={onToggleThumbnails}
              scope="global"
              inheritedFrom={thumbnailInheritedFrom}
            />
          </div>
        </ToolbarShell>

        {bench && (
          <p
            className="m-0 flex-none bg-[var(--surface)] px-4 py-1.5 text-xs text-[var(--warning)] lg:px-6"
            role="note"
          >
            ベンチモード: 合成のお気に入り（Tauri 未接続）を表示しています。
          </p>
        )}

        {busy && (
          <p
            className="m-0 flex flex-none items-center gap-1.5 bg-[var(--surface)] px-4 py-1 text-xs text-[var(--text-secondary)] lg:px-6"
            role="status"
          >
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            保存しています…
          </p>
        )}

        {feed.status === 'error' ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-5 py-10 text-center">
            <p className="text-base font-semibold">お気に入りを取得できませんでした</p>
            <p className="m-0 text-xs text-muted-foreground">{feed.error}</p>
            <Button size="sm" onClick={feed.retry}>
              再試行
            </Button>
          </div>
        ) : (
          <FileGrid {...gridProps} />
        )}
      </section>

      {menu && menuTarget?.kind === 'fixed' && (
        <FolderContextMenu
          target={menuTarget}
          x={menu.x}
          y={menu.y}
          busy={busy}
          cutCount={0}
          canMoveUp={false}
          canMoveDown={false}
          onNewFolder={() => openCreateFolder(null)}
          onClose={() => setMenu(null)}
        />
      )}
      {menu && menuTarget?.kind === 'folder' && (
        <FolderContextMenu
          target={menuTarget}
          x={menu.x}
          y={menu.y}
          busy={busy}
          cutCount={cutFiles.length}
          canMoveUp={canMoveUp}
          canMoveDown={canMoveDown}
          onRename={() => openRenameFolder(menuTarget.folder)}
          onNewFolder={() => openCreateFolder(menuTarget.folder.id)}
          onDelete={() => void removeFolder(menuTarget.folder)}
          onMoveHere={() => {
            const folder = menuTarget.folder
            setMenu(null)
            void moveCutToFolder(folder)
          }}
          onMoveUp={() => {
            const folder = menuTarget.folder
            setMenu(null)
            moveFolderBy(folder, -1)
          }}
          onMoveDown={() => {
            const folder = menuTarget.folder
            setMenu(null)
            moveFolderBy(folder, 1)
          }}
          onChangeParent={() => {
            const folder = menuTarget.folder
            setMenu(null)
            setParentPicker({ folder, x: menu.x, y: menu.y })
          }}
          onClose={() => setMenu(null)}
        />
      )}

      {fileMenu && (
        <FileContextMenu
          file={fileMenu.file}
          x={fileMenu.x}
          y={fileMenu.y}
          onMove={() => {
            setFileMovePicker({ file: fileMenu.file, x: fileMenu.x, y: fileMenu.y })
            setFileMenu(null)
          }}
          onClose={() => setFileMenu(null)}
        />
      )}
      {fileMovePicker && (
        <FavoriteFolderPopover
          fileId={fileMovePicker.file.id}
          anchor={{ x: fileMovePicker.x, y: fileMovePicker.y }}
          title="フォルダ"
          onChange={async (folderIds) => {
            await handleSetFavoriteFolders(fileMovePicker.file, folderIds)
          }}
          onClose={() => setFileMovePicker(null)}
        />
      )}
      {parentPicker && (
        <FolderParentPicker
          folder={parentPicker.folder}
          folders={nodes}
          x={parentPicker.x}
          y={parentPicker.y}
          busy={busy}
          onSelect={(parentId) => void moveFolderToParent(parentPicker.folder, parentId)}
          onClose={() => setParentPicker(null)}
        />
      )}

      {folderDialog && (
        <FolderNameDialog
          open
          mode={folderDialog.mode}
          initialName={folderDialog.mode === 'rename' ? folderDialog.folder.name : ''}
          siblingNames={
            folderDialog.mode === 'create'
              ? favoriteSiblings(nodes, folderDialog.parentId).map((folder) => folder.name)
              : favoriteSiblings(
                  nodes,
                  folderDialog.folder.parent_id,
                  folderDialog.folder.id,
                ).map((folder) => folder.name)
          }
          onSubmit={submitFolderName}
          onClose={() => setFolderDialog(null)}
        />
      )}

      {/* #64: 開いた一覧（お気に入り / フォルダ / 絞り込み）のフィードをそのまま渡す。 */}
      {lightboxIndex !== null && feed.files.length > 0 && (
        <Suspense fallback={null}>
          <Lightbox
            files={feed.files}
            index={clampLightboxIndex(lightboxIndex, feed.files.length) ?? 0}
            hasMore={feed.hasMore}
            loadingMore={feed.status === 'loading'}
            onRequestMore={feed.loadMore}
            onIndexChange={setLightboxIndex}
            onClose={closeLightbox}
            bench={bench}
            shielded={shielded}
            thumbnailVisible={thumbnailsVisible}
            workId={bench ? undefined : feed.files[lightboxIndex]?.work_id}
            onDeleteFile={onDeleteFile}
            onFileFavoriteChange={handleLightboxFavoriteChange}
          />
        </Suspense>
      )}
    </div>
  )
}
