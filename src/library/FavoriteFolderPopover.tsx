/**
 * #57: お気に入りの保存先を選ぶポップオーバー。
 *
 * ブラウザの「保存先を選ぶ」と同じで、フォルダ一覧・未分類・新しいフォルダ…を出す。
 * 右クリック（またはメニューキー / Shift+F10）で開く。選んだフォルダは
 * 次回の 1 クリックの保存先になる（保存は `onSelect` 側 = 親が行う）。
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Folder, FolderPlus, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToastMessage, pushToast } from '@/components/ToastStack'
import { useBackLayer } from '../lib/backLayer'
import { flattenFavoriteFolders, favoriteFolderPath } from '../lib/favorite'
import { describeError } from '../lib/format'
import {
  createFavoriteFolder,
  refreshFavoriteFolders,
  useFavoriteFolders,
} from './favoriteFolders'

export type FavoriteFolderAnchor = { x: number; y: number }

type Props = {
  fileId: number
  /** いま入っているフォルダ（未分類なら null）。 */
  currentFolderId: number | null
  anchor: FavoriteFolderAnchor
  /** パネルの見出し（既定は「保存先」）。移動先を選ぶときは「移動先」。 */
  title?: string
  /** 選んだフォルダへ保存する。未分類は null。失敗したら throw（親がトースト）。 */
  onSelect: (folderId: number | null) => Promise<void>
  onClose: () => void
  /** 閉じたあとにフォーカスを戻す（トリガーの ref）。 */
  returnFocus?: () => void
}

const PANEL_WIDTH = 260
const PANEL_HEIGHT = 320
const MARGIN = 8

/** 画面外へはみ出さない位置。 */
function panelPosition(anchor: FavoriteFolderAnchor): { left: number; top: number } {
  const width = typeof window === 'undefined' ? PANEL_WIDTH : window.innerWidth
  const height = typeof window === 'undefined' ? PANEL_HEIGHT : window.innerHeight
  return {
    left: Math.max(MARGIN, Math.min(anchor.x, width - PANEL_WIDTH - MARGIN)),
    top: Math.max(MARGIN, Math.min(anchor.y + 6, height - PANEL_HEIGHT - MARGIN)),
  }
}

export function FavoriteFolderPopover({
  fileId,
  currentFolderId,
  anchor,
  title = '保存先',
  onSelect,
  onClose,
  returnFocus,
}: Props) {
  const { folders, loaded } = useFavoriteFolders()
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [createBusy, setCreateBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const style = useMemo(() => panelPosition(anchor), [anchor])

  // #74: 開いている間は「戻る」の最前面の層として登録する。Esc と同じく、
  // 閉じたらトリガー（★）へフォーカスを戻す。
  const closeWithFocus = useCallback(() => {
    onClose()
    returnFocus?.()
  }, [onClose, returnFocus])
  useBackLayer(true, closeWithFocus)

  useEffect(() => {
    // 開くたびに読み直す（別画面で作ったフォルダ・削除を反映する）。
    void refreshFavoriteFolders()
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeWithFocus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [closeWithFocus, onClose])

  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>('[data-favorite-folder-item]')?.focus()
  }, [loaded])

  const choose = async (folderId: number | null) => {
    if (busy) return
    setBusy(true)
    try {
      await onSelect(folderId)
      onClose()
    } catch {
      // 親が失敗理由をトースト済み。開いたまま再試行できる。
    } finally {
      setBusy(false)
    }
  }

  const flattened = flattenFavoriteFolders(folders)

  const submitNewFolder = async () => {
    const trimmed = name.trim()
    if (trimmed === '' || createBusy) return
    setCreateBusy(true)
    try {
      const folder = await createFavoriteFolder(trimmed)
      setName('')
      setCreating(false)
      await choose(folder.id)
    } catch (cause) {
      pushToast({
        key: 'favorite-folder',
        content: (
          <ToastMessage message={`フォルダを作成できませんでした: ${describeError(cause)}`} />
        ),
        duration: 3200,
      })
    } finally {
      setCreateBusy(false)
    }
  }

  const ariaLabel = title === '保存先' ? 'お気に入りの保存先' : title

  return createPortal(
    <>
      {/*
        #61: 背景のクリックを背面（ファイルタイル）へ通さないための透明な幕。
        幕の外＝パネルの外を押したときは閉じるが、タイルの click にはならない。
      */}
      <div
        data-favorite-folder-backdrop
        aria-hidden="true"
        className="fixed inset-0 z-[129]"
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
      />
      <div
        ref={rootRef}
        id={panelId}
        role="dialog"
        aria-label={ariaLabel}
        data-favorite-folder-panel
        data-favorite-folder-for={fileId}
        style={style}
        className="fixed z-[130] w-[260px] rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-1.5 text-[13px] text-[var(--text-primary)] shadow-[0_12px_32px_rgba(0,0,0,0.55)]"
        onContextMenu={(event) => event.preventDefault()}
      >
      <p className="m-0 px-2 pt-1 pb-1.5 text-[11px] font-semibold tracking-[0.08em] text-[var(--text-secondary)] uppercase">
        {title}
      </p>
      <div className="max-h-[220px] overflow-y-auto" role="listbox" aria-label="フォルダ">
        <button
          type="button"
          data-favorite-folder-item
          role="option"
          aria-selected={currentFolderId === null}
          disabled={busy}
          onClick={() => void choose(null)}
          className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--surface)] focus-visible:bg-[var(--surface)] focus-visible:outline-none disabled:opacity-40"
        >
          <Folder className="size-3.5 flex-none text-[var(--text-tertiary)]" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">未分類</span>
          {currentFolderId === null && (
            <Check className="size-3.5 flex-none text-[var(--brand)]" aria-hidden="true" />
          )}
        </button>
        {flattened.map((folder) => {
          const selected = currentFolderId === folder.id
          const path = favoriteFolderPath(folders, folder.id) ?? folder.name
          return (
            <button
              key={folder.id}
              type="button"
              data-favorite-folder-item
              role="option"
              aria-selected={selected}
              title={path}
              disabled={busy}
              onClick={() => void choose(folder.id)}
              style={{ paddingLeft: `${8 + folder.depth * 14}px` }}
              className="flex w-full items-center gap-2 rounded-[var(--radius-control)] py-1.5 pr-2 text-left transition-colors hover:bg-[var(--surface)] focus-visible:bg-[var(--surface)] focus-visible:outline-none disabled:opacity-40"
            >
              <Folder className="size-3.5 flex-none text-[var(--text-tertiary)]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{folder.name}</span>
              {folder.count > 0 && (
                <span className="flex-none text-xs text-[var(--text-tertiary)] tabular-nums">
                  {folder.count}
                </span>
              )}
              {selected && (
                <Check className="size-3.5 flex-none text-[var(--brand)]" aria-hidden="true" />
              )}
            </button>
          )
        })}
        {flattened.length === 0 && (
          <p className="m-0 px-2 py-1.5 text-xs text-[var(--text-tertiary)]">
            フォルダはまだありません
          </p>
        )}
      </div>

      <div className="mt-1 border-t border-[var(--line)] pt-1">
        {creating ? (
          <form
            className="flex items-center gap-1.5 px-1 py-1"
            onSubmit={(event) => {
              event.preventDefault()
              void submitNewFolder()
            }}
          >
            <Input
              autoFocus
              value={name}
              maxLength={60}
              placeholder="新しいフォルダ名"
              aria-label="新しいフォルダ名"
              className="h-7 min-w-0 flex-1 text-xs"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  setCreating(false)
                  setName('')
                }
              }}
            />
            <Button
              type="submit"
              size="xs"
              variant="ghost"
              disabled={name.trim() === '' || createBusy}
            >
              {createBusy ? <Loader2 className="animate-spin" aria-hidden="true" /> : '作成'}
            </Button>
          </form>
        ) : (
          <button
            type="button"
            data-favorite-folder-new
            disabled={busy}
            onClick={() => setCreating(true)}
            className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:bg-[var(--surface)] focus-visible:outline-none"
          >
            <FolderPlus className="size-3.5 flex-none" aria-hidden="true" />
            新しいフォルダ…
          </button>
        )}
      </div>
      </div>
    </>,
    document.body,
  )
}
