import { useState } from 'react'
import type { FormEvent } from 'react'
import { Bookmark, Check, Pencil, RotateCcw, Trash2, X } from 'lucide-react'
import type { PromptBookmark } from './bookmarks'

/**
 * 工房のブクマ一覧（#122）。
 *
 * - 行の「復元」で現在の構成へ戻す（ブクマ本体は変更しない）
 * - 鉛筆で改名、ゴミ箱で削除
 * - 画面側で構成を上書きしても、この一覧の内容は変わらない
 */
export function PromptBookmarksPanel({
  open,
  bookmarks,
  activeId,
  unresolvedIds,
  onRestore,
  onRename,
  onDelete,
}: {
  open: boolean
  bookmarks: readonly PromptBookmark[]
  activeId: string | null
  /** #147: 参照先が見つからないブクマ。行は消さず、その旨を出す。 */
  unresolvedIds?: ReadonlySet<string>
  onRestore: (id: string) => void
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  if (!open) return null

  const startEditing = (bookmark: PromptBookmark) => {
    setEditingId(bookmark.id)
    setDraft(bookmark.name)
  }

  const stopEditing = () => {
    setEditingId(null)
    setDraft('')
  }

  const submitRename = (event: FormEvent, id: string) => {
    event.preventDefault()
    const name = draft.trim()
    if (!name) return
    onRename(id, name)
    stopEditing()
  }

  return (
    <section
      aria-label="ブクマ一覧"
      className="flex max-h-44 flex-none flex-col border-b border-[var(--line)] bg-[var(--surface)]"
    >
      <div className="flex flex-none items-center gap-2 px-4 py-2">
        <Bookmark className="size-3.5 text-[var(--text-tertiary)]" aria-hidden="true" />
        <h2 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">ブクマ</h2>
        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {bookmarks.length}
        </span>
        <span className="truncate text-[11px] text-[var(--text-tertiary)]">
          画面で構成を変えてもブクマは消えません
        </span>
      </div>

      {bookmarks.length === 0 ? (
        <p className="m-0 px-4 pb-3 text-xs text-[var(--text-tertiary)]">
          保存した構成はまだありません。「構成を保存」で現在のチップを残せます。
        </p>
      ) : (
        <ul className="m-0 flex min-h-0 list-none flex-col gap-0.5 overflow-y-auto px-2 pb-2">
          {bookmarks.map((bookmark) => {
            const editing = editingId === bookmark.id
            const chipCount = bookmark.composition.adopted.length
            const negativeCount = bookmark.composition.negative.length
            const dialogueCount = bookmark.composition.dialogue?.length ?? 0
            return (
              <li
                key={bookmark.id}
                data-prompt-bookmark={bookmark.id}
                data-active={bookmark.id === activeId ? 'true' : undefined}
                className="flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-[var(--bg)]"
              >
                <button
                  type="button"
                  aria-label={`「${bookmark.name}」を復元`}
                  title={`「${bookmark.name}」を復元`}
                  onClick={() => onRestore(bookmark.id)}
                  className="flex size-7 flex-none items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                </button>

                {editing ? (
                  <form
                    className="flex min-w-0 flex-1 items-center gap-1"
                    onSubmit={(event) => submitRename(event, bookmark.id)}
                  >
                    <input
                      autoFocus
                      value={draft}
                      maxLength={120}
                      aria-label={`「${bookmark.name}」の新しい名前`}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault()
                          stopEditing()
                        }
                      }}
                      className="h-7 min-w-0 flex-1 rounded-md border border-[var(--line-strong)] bg-[var(--bg)] px-2 text-xs text-[var(--text-primary)] outline-none focus-visible:border-[var(--brand)]"
                    />
                    <button
                      type="submit"
                      aria-label="名前を決定"
                      title="名前を決定"
                      className="flex size-7 flex-none items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                    >
                      <Check className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label="改名をやめる"
                      title="改名をやめる"
                      onClick={stopEditing}
                      className="flex size-7 flex-none items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </form>
                ) : (
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="min-w-0 truncate text-xs text-[var(--text-primary)]">
                      {bookmark.name}
                    </span>
                    {unresolvedIds?.has(bookmark.id) && (
                      <span
                        data-prompt-bookmark-missing
                        title="参照先のファイルが見つかりません。ブクマは消さずに残しています。"
                        className="flex-none text-[11px] text-[var(--warning)]"
                      >
                        参照先が見つかりません
                      </span>
                    )}
                    <span className="flex-none text-[11px] text-[var(--text-tertiary)]">
                      {chipCount} チップ
                      {dialogueCount > 0 ? ` / セリフ ${dialogueCount}` : ''}
                      {negativeCount > 0 ? ` / ネガ ${negativeCount}` : ''}
                    </span>
                  </span>
                )}

                {!editing && (
                  <>
                    <button
                      type="button"
                      aria-label={`「${bookmark.name}」を改名`}
                      title={`「${bookmark.name}」を改名`}
                      onClick={() => startEditing(bookmark)}
                      className="flex size-7 flex-none items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={`「${bookmark.name}」を削除`}
                      title={`「${bookmark.name}」を削除`}
                      onClick={() => {
                        if (editingId === bookmark.id) stopEditing()
                        onDelete(bookmark.id)
                      }}
                      className="flex size-7 flex-none items-center justify-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--warning)]"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
