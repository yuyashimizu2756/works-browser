import { Ban, Eye, EyeOff, Star } from 'lucide-react'
import { cn } from 'cn'
import type { TakeStatus } from '../api'
import { thumbSrc } from '../library/thumbSrc'
import { useClipThumb } from './clipThumbs'
import { useRowVisible } from './useRowVisible'
import { PromptLabThumb } from './PromptLabThumb'
import type { PromptLabThumbnails } from './usePromptLabThumbnails'
import type { ClipFact } from './clipFacts'
import { clipFactLabel, useClipFact } from './clipFacts'

export type PromptMediaItem = {
  id: number | string
  name: string
  /** 変換済みのサムネ URL。非表示中は `<img>` に渡さない。 */
  thumbSrc: string | null
  detail?: string
  /** 参照元の絶対パス（#147 のブクマ紐づけ）。分かる場合だけ入る。 */
  path?: string | null
}

/** 一覧の見た目（#154）。`grid` はサムネイル中心のカード。 */
export type PromptMediaVariant = 'list' | 'grid'

/**
 * 工房の一覧 1 行（クリップ / 生成結果）。行末の目で 1 件だけ表示できる（#122）。
 * 全体が非表示のときだけ目アイコンを出す（ライブラリの #52 と同じ作法）。
 *
 * #154: サムネイルは「画面に入っていて、かつ表示 ON」の行だけ遅延で要求する。
 * 非表示中は `convertFileSrc` も `thumb_for_path` も呼ばない。
 */
export function PromptMediaRow({
  item,
  thumbnails,
  kind,
  variant = 'list',
  fact,
  selected = false,
  status = 'neutral',
  compareSelected = false,
  compareDisabled = false,
  onSelect,
  onToggleAdopt,
  onToggleReject,
  onToggleCompare,
}: {
  item: PromptMediaItem
  thumbnails: PromptLabThumbnails
  kind: 'クリップ' | 'テイク'
  variant?: PromptMediaVariant
  /** #154: 尺・解像度（取れたときだけ出す）。 */
  fact?: ClipFact | null
  selected?: boolean
  /** #166: 採用 / 却下の状態。 */
  status?: TakeStatus
  /** #165: 比較に選ばれている。 */
  compareSelected?: boolean
  /** #165: 4 本選ばれている（追加だけ止める）。 */
  compareDisabled?: boolean
  onSelect?: (item: PromptMediaItem) => void
  /** #166: 採用（★）の切り替え。未指定ならボタンを出さない。 */
  onToggleAdopt?: () => void
  /** #166: 却下の切り替え。未指定ならボタンを出さない。 */
  onToggleReject?: () => void
  /** #165: 比較への追加 / 解除。未指定ならボタンを出さない。 */
  onToggleCompare?: () => void
}) {
  const revealed = thumbnails.isRevealed(item.id)
  const label = `「${item.name}」のサムネイルを${revealed ? '隠す' : '表示'}`
  const visible = thumbnails.visibleFor(item.id)
  const [rowRef, inView] = useRowVisible<HTMLLIElement>()
  // 表示 ON の行だけサムネイルを要求する（非表示中はリクエストを出さない）。
  const fetched = useClipThumb(item.path, visible && inView)
  // 尺・解像度は画像の表示状態と無関係に、見えている行だけ遅延で取る。
  // #170: 走査結果が値を持っている行は ffmpeg を呼ばない。
  const requestedFact = useClipFact(item.path, !fact && inView && Boolean(item.path))
  // `thumbSrc` は変換済みかパスのどちらか。渡された値はそのまま使う（既存の作法）。
  const src = visible ? (item.thumbSrc ?? thumbSrc(fetched)) : null
  const factLabel = clipFactLabel(fact ?? requestedFact)
  const grid = variant === 'grid'

  return (
    <li
      ref={rowRef}
      data-prompt-media={kind === 'クリップ' ? 'clip' : 'take'}
      data-prompt-media-id={String(item.id)}
      data-prompt-media-variant={variant}
      data-selected={selected ? 'true' : undefined}
      data-take-status={status}
      className={cn(
        '@container group',
        grid
          ? 'flex min-w-0 flex-col gap-1 rounded-md border border-[var(--line)] p-1.5'
          : 'flex items-center gap-2 rounded-md px-1.5 py-1.5',
        status === 'rejected' && 'opacity-60',
        selected ? 'bg-[var(--surface)]' : 'hover:bg-[var(--surface)]',
      )}
    >
      <button
        type="button"
        className={cn(
          'flex min-w-0 flex-1 gap-2 text-left',
          grid ? 'flex-col' : 'items-center',
        )}
        onClick={() => onSelect?.(item)}
        title={item.name}
      >
        <PromptLabThumb
          src={src}
          alt={`${item.name} のサムネイル`}
          visible={visible}
          className={grid ? 'aspect-video h-auto w-full' : 'size-8 @[14rem]:size-12'}
        />
        <span className={cn('flex min-w-0 flex-col', grid && 'w-full')}>
          <span className="truncate text-xs text-[var(--text-primary)]">{item.name}</span>
          {item.detail && (
            <span className="hidden truncate text-[11px] text-[var(--text-tertiary)] @[14rem]:inline">
              {item.detail}
            </span>
          )}
          {factLabel && (
            <span
              data-clip-fact
              className="hidden truncate text-[11px] tabular-nums text-[var(--text-tertiary)] @[14rem]:inline"
            >
              {factLabel}
            </span>
          )}
        </span>
      </button>

      {(onToggleAdopt || onToggleReject) && (
        <div className={cn('flex flex-none items-center gap-0.5', grid && 'self-end')}>
          {onToggleAdopt && (
            <button
              type="button"
              data-take-adopt
              aria-pressed={status === 'adopted'}
              aria-label={
                status === 'adopted'
                  ? `「${item.name}」の採用を解除`
                  : `「${item.name}」を採用`
              }
              title={status === 'adopted' ? '採用を解除' : '採用する'}
              onClick={onToggleAdopt}
              className={cn(
                'flex size-5 items-center justify-center rounded-md border border-[var(--line)] transition-colors @[12rem]:size-6',
                status === 'adopted'
                  ? 'bg-[var(--surface)] text-[var(--brand)]'
                  : 'text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
              )}
            >
              <Star
                className="size-3.5"
                fill={status === 'adopted' ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </button>
          )}
          {onToggleReject && (
            <button
              type="button"
              data-take-reject
              aria-pressed={status === 'rejected'}
              aria-label={
                status === 'rejected'
                  ? `「${item.name}」の却下を解除`
                  : `「${item.name}」を却下`
              }
              title={status === 'rejected' ? '却下を解除' : '却下する（退避の対象）'}
              onClick={onToggleReject}
              className={cn(
                'flex size-5 items-center justify-center rounded-md border border-[var(--line)] transition-colors @[12rem]:size-6',
                status === 'rejected'
                  ? 'bg-[var(--surface)] text-[var(--danger,var(--text-primary))]'
                  : 'text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
              )}
            >
              <Ban className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {onToggleCompare && (
        <button
          type="button"
          data-take-compare
          aria-pressed={compareSelected}
          aria-label={
            compareSelected
              ? `「${item.name}」を比較から外す`
              : `「${item.name}」を比較に追加`
          }
          title={compareSelected ? '比較から外す' : '比較に追加（2〜4 本）'}
          disabled={compareDisabled && !compareSelected}
          onClick={onToggleCompare}
          className={cn(
            'flex h-6 flex-none items-center justify-center rounded-md border border-[var(--line)] px-1.5 text-[10px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
            grid && 'self-end',
            compareSelected
              ? 'bg-[var(--surface)] text-[var(--brand)]'
              : 'text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]',
          )}
        >
          {compareSelected ? '比較中' : '比較'}
        </button>
      )}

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
            grid && 'self-end',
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
