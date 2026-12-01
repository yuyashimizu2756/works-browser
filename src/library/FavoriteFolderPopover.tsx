/**
 * #57 / #88: お気に入りの所属フォルダを選ぶポップオーバー。
 *
 * Civitai の「Add to collection」と同じ**複数選択チェックボックス**。チェックの
 * 付け外しは即保存する（親の `onChange` が全量を受け取り、差分 API を呼ぶ）。
 * 「未分類にする」はすべてのチェックを外す（お気に入り自体は外さない）。
 *
 * 右クリック（またはメニューキー / Shift+F10）で開く。★の 1 クリックは従来どおり
 * 追加 / 解除なので、このポップオーバーは通らない。
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Folder, FolderPlus, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ToastMessage, pushToast } from '@/components/ToastStack'
import { api } from '../api'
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
  anchor: FavoriteFolderAnchor
  /** パネルの見出し（既定は「保存先」）。移動先を選ぶときは「移動先」。 */
  title?: string
  /**
   * チェックを保存する。**選択後のフォルダ id 全量**を受け取る（空配列 = 未分類）。
   * 失敗したら throw（親がトーストし、こちらはチェックを戻す）。
   */
  onChange: (folderIds: number[]) => Promise<void>
  onClose: () => void
  /** 閉じたあとにフォーカスを戻す（トリガーの ref）。 */
  returnFocus?: () => void
}

const PANEL_WIDTH = 260
const PANEL_HEIGHT = 340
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
  anchor,
  title = '保存先',
  onChange,
  onClose,
  returnFocus,
}: Props) {
  const { folders, loaded } = useFavoriteFolders()
  /** チェック中のフォルダ。`null` は読み込み中。 */
  const [selected, setSelected] = useState<number[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [createBusy, setCreateBusy] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const focusedRef = useRef(false)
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
    // 開くたびにフォルダ一覧と、このファイルの所属を読み直す。
    void refreshFavoriteFolders()
    let cancelled = false
    void api
      .listFileFolders(fileId)
      .then((ids) => {
        if (!cancelled) setSelected(ids)
      })
      .catch(() => {
        // Tauri なし（ブラウザ単体）では空 = 未分類で開く。保存時に親が知らせる。
        if (!cancelled) setSelected([])
      })
    return () => {
      cancelled = true
    }
  }, [fileId])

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
    // 最初の 1 回だけ先頭へフォーカスする（チェックのたびに奪わない）。
    if (focusedRef.current || !loaded || selected === null) return
    focusedRef.current = true
    rootRef.current?.querySelector<HTMLElement>('[data-favorite-folder-item]')?.focus()
  }, [loaded, selected])

  /** チェックを保存する（楽観更新。失敗したら元へ戻す）。 */
  const save = async (next: number[]) => {
    if (selected === null || busy) return false
    const previous = selected
    setSelected(next)
    setBusy(true)
    try {
      await onChange(next)
      return true
    } catch {
      // 親が失敗理由をトースト済み。開いたまま再試行できる。
      setSelected(previous)
      return false
    } finally {
      setBusy(false)
    }
  }

  const toggle = (folderId: number) => {
    if (selected === null || busy) return
    const has = selected.includes(folderId)
    void save(
      has ? selected.filter((id) => id !== folderId) : [...selected, folderId],
    )
  }

  const flattened = flattenFavoriteFolders(folders)

  const submitNewFolder = async () => {
    const trimmed = name.trim()
    if (trimmed === '' || createBusy || selected === null) return
    setCreateBusy(true)
    try {
      const folder = await createFavoriteFolder(trimmed)
      setName('')
      setCreating(false)
      // 作ったフォルダをそのままチェックする（他の所属は残す）。
      await save([...selected, folder.id])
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
  const loading = selected === null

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
        <div
          className="max-h-[220px] overflow-y-auto"
          role="group"
          aria-label="フォルダ"
        >
          {loading ? (
            <p className="m-0 flex items-center gap-1.5 px-2 py-2 text-xs text-[var(--text-tertiary)]">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              読み込み中…
            </p>
          ) : (
            flattened.map((folder) => {
              const checked = selected?.includes(folder.id) ?? false
              const path = favoriteFolderPath(folders, folder.id) ?? folder.name
              return (
                <button
                  key={folder.id}
                  type="button"
                  data-favorite-folder-item
                  data-favorite-folder-id={folder.id}
                  role="checkbox"
                  aria-checked={checked}
                  aria-label={folder.name}
                  title={path}
                  disabled={busy}
                  onClick={() => toggle(folder.id)}
                  style={{ paddingLeft: `${8 + folder.depth * 14}px` }}
                  className="flex w-full items-center gap-2 rounded-[var(--radius-control)] py-1.5 pr-2 text-left transition-colors hover:bg-[var(--surface)] focus-visible:bg-[var(--surface)] focus-visible:outline-none disabled:opacity-40"
                >
                  <span
                    aria-hidden="true"
                    className={
                      checked
                        ? 'flex size-3.5 flex-none items-center justify-center rounded-[3px] border border-[var(--brand)] bg-[var(--brand)] text-[var(--on-brand)]'
                        : 'flex size-3.5 flex-none items-center justify-center rounded-[3px] border border-[var(--border-strong)]'
                    }
                  >
                    {checked && <Check className="size-2.5" />}
                  </span>
                  <Folder className="size-3.5 flex-none text-[var(--text-tertiary)]" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  {folder.count > 0 && (
                    <span className="flex-none text-xs text-[var(--text-tertiary)] tabular-nums">
                      {folder.count}
                    </span>
                  )}
                </button>
              )
            })
          )}
          {!loading && flattened.length === 0 && (
            <p className="m-0 px-2 py-1.5 text-xs text-[var(--text-tertiary)]">
              フォルダはまだありません
            </p>
          )}
        </div>

        <div className="mt-1 border-t border-[var(--line)] pt-1">
          <button
            type="button"
            data-favorite-folder-uncategorized
            disabled={busy || loading || (selected?.length ?? 0) === 0}
            onClick={() => void save([])}
            className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:bg-[var(--surface)] focus-visible:outline-none disabled:opacity-40"
          >
            <Folder className="size-3.5 flex-none" aria-hidden="true" />
            未分類にする
          </button>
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
                disabled={name.trim() === '' || createBusy || loading}
              >
                {createBusy ? <Loader2 className="animate-spin" aria-hidden="true" /> : '作成'}
              </Button>
            </form>
          ) : (
            <button
              type="button"
              data-favorite-folder-new
              disabled={busy || loading}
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
