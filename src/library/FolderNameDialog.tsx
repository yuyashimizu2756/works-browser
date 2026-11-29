/**
 * #61: お気に入りフォルダの新規作成・名前変更ダイアログ。
 *
 * `window.prompt` は WebView で使えないため、アプリ内の `Dialog` で入力する。
 * 空名・同じ階層の同名はエラーをその場に出し、閉じない（Esc でキャンセル / Enter で確定）。
 * 保存に失敗したとき（API の同名エラーなど）も理由をここに出す。
 */
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { describeError } from '../lib/format'
import { favoriteFolderNameError } from '../lib/favorites'

export type FolderNameDialogMode = 'create' | 'rename'

type Props = {
  open: boolean
  mode: FolderNameDialogMode
  /** 名前変更の初期値。新規作成では空。 */
  initialName?: string
  /** 同じ階層の兄弟名（同名チェック用）。名前変更では自分を除いて渡す。 */
  siblingNames: readonly string[]
  /** 作成 / 改名を保存する。失敗したら throw（理由をダイアログに出す）。 */
  onSubmit: (name: string) => Promise<void>
  onClose: () => void
}

export function FolderNameDialog({
  open,
  mode,
  initialName = '',
  siblingNames,
  onSubmit,
  onClose,
}: Props) {
  const [name, setName] = useState(initialName)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // 開くたびに初期値へ戻す（前回の入力・エラーを残さない）。
  // #67: 開いた直後に名前を全選択し、すぐ打ち替えられるようにする。
  useEffect(() => {
    if (!open) return
    setName(initialName)
    setError(null)
    setBusy(false)
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [open, initialName])

  const submit = async () => {
    if (busy) return
    const validation = favoriteFolderNameError(
      name,
      siblingNames.map((sibling) => ({ name: sibling })),
      mode === 'rename' ? initialName : null,
    )
    if (validation) {
      setError(validation)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onSubmit(name.trim())
      onClose()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(false)
    }
  }

  const title = mode === 'create' ? '新しいフォルダ' : 'フォルダ名を変更'

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        className="max-w-sm"
        data-folder-name-dialog={mode}
        onOpenAutoFocus={(event) => {
          // #67: ダイアログを開いた直後は名前を全選択し、すぐ打ち替えられるようにする。
          event.preventDefault()
          const input = inputRef.current
          if (!input) return
          input.focus()
          input.select()
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {mode === 'create'
              ? '名前を入力して作成します（Enter で確定、Esc でキャンセル）。'
              : '新しい名前を入力して保存します（Enter で確定、Esc でキャンセル）。'}
          </DialogDescription>
        </DialogHeader>

        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Input
            ref={inputRef}
            value={name}
            maxLength={60}
            aria-label="フォルダ名"
            placeholder="フォルダ名"
            aria-invalid={error ? true : undefined}
            disabled={busy}
            onChange={(event) => {
              setName(event.target.value)
              if (error) setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void submit()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              }
            }}
          />

          {error && (
            <p className="m-0 text-xs text-destructive" role="alert" data-folder-name-error>
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>
              キャンセル
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
              {mode === 'create' ? '作成' : '保存'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
