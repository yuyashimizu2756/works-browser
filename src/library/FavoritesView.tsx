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
import type { DragEvent as ReactDragEvent, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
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
import type { FavoriteFolder, FileKindFilter, FileSortKey, FileSummary, RootInfo } from '../api'
import { api } from '../api'
import { favoriteFolderName, favoriteToastMessage } from '../lib/favorite'
import type { FavoriteFolderNode } from '../lib/favorite'
import {
  favoriteDropPosition,
  favoriteFolderDrop,
  favoriteFolderRemovedCount,
  favoriteFolderSubtreeIds,
  favoriteScopeKey,
  favoriteScopeLabel,
  favoriteScopeQuery,
  favoriteSiblings,
  favoriteTreeRows,
} from '../lib/favorites'
import type { FavoriteDropPosition, FavoriteScope } from '../lib/favorites'
import { useBackLayer } from '../lib/backLayer'
import { describeError, formatBytes, formatCount } from '../lib/format'
import { clampLightboxIndex, lightboxIndexAfterDelete } from '../lib/lightbox'
import { selectAllWorks, selectWorks } from '../lib/selection'
import type { SelectModifiers } from '../lib/selection'
import { matchesShortcut } from '../lib/shortcuts'
import { FILE_KIND_FILTERS, FILE_SORTS } from '../lib/viewMode'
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

const FILE_DRAG_TYPE = 'application/x-works-favorite-files'
const FOLDER_DRAG_TYPE = 'application/x-works-favorite-folder'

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
  onRename,
  onNewFolder,
  onDelete,
  onClose,
}: {
  target: FolderMenuTarget
  x: number
  y: number
  busy: boolean
  onRename?: () => void
  onNewFolder: () => void
  onDelete?: () => void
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
  const width = 190
  const height = fixed ? 112 : 132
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
      className="fixed z-[130] w-[190px] rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-1.5 text-[var(--text-primary)] shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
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
  const [busy, setBusy] = useState(false)
  /** #61: フォルダの新規作成・名前変更はアプリ内ダイアログで行う。 */
  const [folderDialog, setFolderDialog] = useState<
    | { mode: Extract<FolderNameDialogMode, 'create'>; parentId: number | null }
    | { mode: Extract<FolderNameDialogMode, 'rename'>; folder: FavoriteFolder }
    | null
  >(null)
  const [menu, setMenu] = useState<FolderMenu | null>(null)
  const [draggingFiles, setDraggingFiles] = useState<FileSummary[]>([])
  /**
   * #86: dataTransfer.types は WebView2 / 環境によって dragstart で setData した
   * カスタム MIME が見えないことがある。types に頼らず同じ origin のドラッグを
   * 判定できるよう、dragstart で同期更新する ref も持つ。
   */
  const dragKindRef = useRef<'files' | 'folder' | null>(null)
  const draggingFilesRef = useRef<FileSummary[]>([])
  const draggingFolderRef = useRef<number | null>(null)
  const [dropTarget, setDropTarget] = useState<{
    id: number | null | 'root'
    position: FavoriteDropPosition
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

  const reloadFoldersAndCounts = useCallback(async () => {
    if (!bench) await refreshFavoriteFolders()
    await reloadCounts()
  }, [bench, reloadCounts])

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
          feed.updateFile(file.id, {
            favorite: next,
            favorite_folder_id: next ? folderId : null,
          })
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

  // Delete / Esc / Ctrl+A / F2（入力中とダイアログ表示中は奪わない）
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
        clearSelection()
        return
      }
      if (event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        void handleSelectAll()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    clearSelection,
    folders,
    handleSelectAll,
    lightboxIndex,
    openRenameFolder,
    removeSelected,
    scope,
    selection.size,
  ])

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

  const moveFiles = useCallback(
    async (files: FileSummary[], folderId: number | null) => {
      if (bench) {
        toast('ベンチモードでは保存できません')
        return
      }
      if (files.length === 0 || busy) return
      setBusy(true)
      try {
        await Promise.all(
          files.map((file) => saveFileFavorite(file.id, true, folderId)),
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
      } catch (cause) {
        toast(`移動できませんでした: ${describeError(cause)}`)
      } finally {
        setBusy(false)
      }
    },
    [bench, busy, clearSelection, feed, nodes, reloadFoldersAndCounts],
  )

  // -------------------------------------------------------------------------
  // ドラッグ&ドロップ
  // -------------------------------------------------------------------------

  const handleFileDragStart = useCallback(
    (file: FileSummary, event: ReactDragEvent<HTMLElement>) => {
      const files = selection.has(file.id) ? selectedFiles : [file]
      dragKindRef.current = 'files'
      draggingFilesRef.current = files
      draggingFolderRef.current = null
      setDraggingFiles(files)
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(FILE_DRAG_TYPE, JSON.stringify(files.map((item) => item.id)))
      event.dataTransfer.setData('text/plain', files.map((item) => item.name).join('\n'))
    },
    [selectedFiles, selection],
  )

  const handleFolderDragStart = useCallback(
    (folder: FavoriteFolder, event: ReactDragEvent<HTMLElement>) => {
      dragKindRef.current = 'folder'
      draggingFilesRef.current = []
      draggingFolderRef.current = folder.id
      setDraggingFiles([])
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(FOLDER_DRAG_TYPE, String(folder.id))
      event.dataTransfer.setData('text/plain', folder.name)
    },
    [],
  )

  const clearDrag = useCallback(() => {
    dragKindRef.current = null
    draggingFilesRef.current = []
    draggingFolderRef.current = null
    setDraggingFiles([])
    setDropTarget(null)
  }, [])

  const handleDropOnFolder = useCallback(
    (event: ReactDragEvent<HTMLElement>, target: number | null | 'root') => {
      event.preventDefault()
      event.stopPropagation()
      const position = dropTarget?.position ?? 'inside'
      setDropTarget(null)
      const rawFiles =
        event.dataTransfer.getData(FILE_DRAG_TYPE) ||
        (dragKindRef.current === 'files' && draggingFilesRef.current.length > 0
          ? JSON.stringify(draggingFilesRef.current.map((item) => item.id))
          : '')
      if (rawFiles) {
        // 「すべて」はフォルダではないので、ファイルは動かさない
        if (target === 'root') return
        const ids = new Set<number>(JSON.parse(rawFiles) as number[])
        const files = draggingFiles.length > 0
          ? draggingFiles
          : draggingFilesRef.current.length > 0
            ? draggingFilesRef.current
            : feed.files.filter((file) => ids.has(file.id))
        void moveFiles(files, target)
        return
      }
      const rawFolder =
        event.dataTransfer.getData(FOLDER_DRAG_TYPE) ||
        (dragKindRef.current === 'folder' && draggingFolderRef.current !== null
          ? String(draggingFolderRef.current)
          : '')
      if (!rawFolder) return
      if (target === null) {
        toast('フォルダは未分類へは移動できません')
        return
      }
      const draggedId = Number(rawFolder)
      if (target === 'root') {
        // 「すべて」へ落としたら最上位の末尾へ
        const drop = favoriteFolderDrop({
          folders: nodes,
          draggedId,
          targetId: null,
          position: 'inside',
        })
        void moveFolder(draggedId, drop.parentId, drop.index)
        return
      }
      const drop = favoriteFolderDrop({
        folders: nodes,
        draggedId,
        targetId: target,
        position,
      })
      if (!drop.valid) {
        toast(drop.reason ?? '移動できません')
        return
      }
      void moveFolder(draggedId, drop.parentId, drop.index)
    },
    [draggingFiles, dropTarget, feed.files, moveFiles, moveFolder, nodes],
  )

  const handleDragOver = useCallback(
    (event: ReactDragEvent<HTMLElement>, target: number | null | 'root') => {
      const types = Array.from(event.dataTransfer.types)
      const kind =
        dragKindRef.current ??
        (types.includes(FOLDER_DRAG_TYPE)
          ? 'folder'
          : types.includes(FILE_DRAG_TYPE)
            ? 'files'
            : null)
      const hasFile = kind === 'files'
      const hasFolder = kind === 'folder'

      // #86: まず常に dragover を受け入れる。無効な組み合わせだけ dropEffect を
      // `none` にして禁止カーソルを出す（types が見えない環境でも判定できる）。
      event.preventDefault()
      event.stopPropagation()

      const valid =
        (hasFile && target !== 'root') || (hasFolder && target !== null)
      if (!valid) {
        event.dataTransfer.dropEffect = 'none'
        setDropTarget(null)
        return
      }

      event.dataTransfer.dropEffect = 'move'
      if (hasFolder && typeof target === 'number') {
        setDropTarget({
          id: target,
          position: favoriteDropPosition(event, event.currentTarget),
        })
      } else {
        setDropTarget({ id: target, position: 'inside' })
      }
    },
    [],
  )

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
    selectedIds,
    rootLabels,
    rootAccents,
    thumbnailVisible: thumbnailsVisible,
    resetKey: `${favoriteScopeKey(scope)}\u0000${search.trim()}\u0000${kind}\u0000${sort}\u0000${dir}`,
    restoreScrollTop,
    bench,
    empty,
    onThumbRetried: feed.retry,
    onFileDragStart: handleFileDragStart,
    onFileDragEnd: clearDrag,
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
    const drop = dropTarget?.id === folder.id ? dropTarget.position : null
    const children = nodes.some((row) => row.parent_id === folder.id)
    return (
      <div
        key={folder.id}
        role="treeitem"
        aria-level={1}
        aria-selected={active}
        aria-expanded={children ? !collapsed.has(folder.id) : undefined}
        data-favorite-folder-row={folder.id}
        data-drop-position={drop ?? undefined}
        draggable={!bench}
        onDragStart={(event) => handleFolderDragStart(folder, event)}
        onDragEnd={clearDrag}
        onDragOver={(event) => handleDragOver(event, folder.id)}
        onDrop={(event) => handleDropOnFolder(event, folder.id)}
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
          drop === 'inside' ? 'ring-2 ring-inset ring-[var(--brand)]' : '',
          drop === 'before' ? 'shadow-[inset_0_2px_0_var(--brand)]' : '',
          drop === 'after' ? 'shadow-[inset_0_-2px_0_var(--brand)]' : '',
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
            onDragOver={(event) => handleDragOver(event, 'root')}
            onDrop={(event) => handleDropOnFolder(event, 'root')}
            onDragLeave={() => setDropTarget(null)}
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
                onDragOver={(event) => handleDragOver(event, 'root')}
                onDrop={(event) => handleDropOnFolder(event, 'root')}
                className={[
                  'flex min-h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 pr-7 text-left text-[13px] transition-colors',
                  scope === 'all'
                    ? 'bg-[color-mix(in_srgb,var(--brand)_16%,transparent)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
                  dropTarget?.id === 'root' ? 'ring-2 ring-inset ring-[var(--brand)]' : '',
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
                onDragOver={(event) => handleDragOver(event, null)}
                onDrop={(event) => handleDropOnFolder(event, null)}
                className={[
                  'flex min-h-8 w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 pr-7 text-left text-[13px] transition-colors',
                  scope === 'uncategorized'
                    ? 'bg-[color-mix(in_srgb,var(--brand)_16%,transparent)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
                  dropTarget?.id === null ? 'ring-2 ring-inset ring-[var(--brand)]' : '',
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
          onRename={() => openRenameFolder(menuTarget.folder)}
          onNewFolder={() => openCreateFolder(menuTarget.folder.id)}
          onDelete={() => void removeFolder(menuTarget.folder)}
          onClose={() => setMenu(null)}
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
