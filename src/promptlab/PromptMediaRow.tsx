import { Eye, EyeOff } from 'lucide-react'
import { cn } from 'cn'
import { PromptLabThumb } from './PromptLabThumb'
import type { PromptLabThumbnails } from './usePromptLabThumbnails'

export type PromptMediaItem = {
  id: number | string
  name: string
  /** 変換済みのサムネ URL。非表示中は `<img>` に渡さない。 */
  thumbSrc: string | null
  detail?: string
  /** 参照元の絶対パス（#147 のブクマ紐づけ）。分かる場合だけ入る。 */
  path?: string | null
}

/**
 * 工房の一覧 1 行（クリップ / 生成結果）。行末の目で 1 件だけ表示できる（#122）。
 * 全体が非表示のときだけ目アイコンを出す（ライブラリの #52 と同じ作法）。
 */
export function PromptMediaRow({
  item,
  thumbnails,
  kind,
  selected = false,
  onSelect,
}: {
  item: PromptMediaItem
  thumbnails: PromptLabThumbnails
  kind: 'クリップ' | 'テイク'
  selected?: boolean
  onSelect?: (item: PromptMediaItem) => void
}) {
  const revealed = thumbnails.isRevealed(item.id)
  const label = `「${item.name}」のサムネイルを${revealed ? '隠す' : '表示'}`
  return (
    <li
      data-prompt-media={kind === 'クリップ' ? 'clip' : 'take'}
      data-prompt-media-id={String(item.id)}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'group flex items-center gap-2 rounded-md px-1.5 py-1.5',
        selected ? 'bg-[var(--surface)]' : 'hover:bg-[var(--surface)]',
      )}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        onClick={() => onSelect?.(item)}
        title={item.name}
      >
        <PromptLabThumb
          src={item.thumbSrc}
          alt={`${item.name} のサムネイル`}
          visible={thumbnails.visibleFor(item.id)}
        />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-xs text-[var(--text-primary)]">{item.name}</span>
          {item.detail && (
            <span className="truncate text-[11px] text-[var(--text-tertiary)]">
              {item.detail}
            </span>
          )}
        </span>
      </button>

      {thumbnails.hidden && (
        <button
          type="button"
          data-prompt-lab-reveal
          aria-pressed={revealed}
          aria-label={label}
          title={label}
          onClick={() => thumbnails.toggleReveal(item.id)}
          className={cn(
            'flex size-6 flex-none items-center justify-center rounded-md border border-[var(--line)] transition-colors',
            revealed
              ? 'bg-[var(--surface)] text-[var(--text-primary)]'
              : 'text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
          )}
        >
          {revealed ? (
            <EyeOff className="size-3.5" aria-hidden="true" />
          ) : (
            <Eye className="size-3.5" aria-hidden="true" />
          )}
        </button>
      )}
    </li>
  )
}
