/**
 * #120: チップのポップオーバー。
 *
 * 全文・weight スライダー（0.5–1.5）・候補への移動・ブクマ保存を出す。
 * 削除はこのチップだけ（全削除は issue の「全文」を表示する意図なので、
 * 一覧そのものを消す操作は置かない）。
 *
 * 位置はアンカーの矩形から決め、画面外へはみ出さないように丸める。
 * Esc・外側クリック・「戻る」（#74 の back layer）で閉じる。
 */
import { useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, MoveRight, Trash2, X } from 'lucide-react'
import { useBackLayer } from '../lib/backLayer'
import { MAX_PROMPT_WEIGHT, MIN_PROMPT_WEIGHT, type PromptChip } from './composition'
import { ROLE_COLORS, roleLabel } from './roleStyle'
import { WEIGHT_STEP } from './weight'

const PANEL_WIDTH = 348
const MARGIN = 12
const ESTIMATED_HEIGHT = 286

function panelPosition(anchor: DOMRect | null): { left: number; top: number } {
  if (typeof window === 'undefined') return { left: MARGIN, top: MARGIN }
  const width = window.innerWidth
  const height = window.innerHeight
  const left = anchor ? anchor.left : MARGIN
  const below = anchor ? anchor.bottom + 6 : MARGIN
  let top = below

  if (anchor && below + ESTIMATED_HEIGHT > height - MARGIN) {
    top = Math.max(MARGIN, anchor.top - ESTIMATED_HEIGHT - 6)
  }

  return {
    left: Math.max(MARGIN, Math.min(left, width - PANEL_WIDTH - MARGIN)),
    top,
  }
}

export type ChipPopoverProps = {
  chip: PromptChip
  /** 編集用の安定キー（表示 ID にだけ使う）。 */
  chipId: string
  anchor: DOMRect | null
  zone: 'adopted' | 'candidate'
  onClose: () => void
  onChangeWeight: (weight: number) => void
  onMove: () => void
  onBookmark: () => void
  onRemove: () => void
}

export function ChipPopover({
  chip,
  chipId,
  anchor,
  zone,
  onClose,
  onChangeWeight,
  onMove,
  onBookmark,
  onRemove,
}: ChipPopoverProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const style = useMemo(() => panelPosition(anchor), [anchor])
  const roleColor = ROLE_COLORS[chip.role]

  useBackLayer(true, onClose)

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      // アンカーのチップ自身はクリックで開閉を切り替えるので、ここでは閉じない。
      if (target?.closest('[data-promptlab-chip]')) return
      if (rootRef.current?.contains(target)) return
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
      ref={rootRef}
      role="dialog"
      aria-label="チップを編集"
      tabIndex={-1}
      style={{ left: style.left, top: style.top, width: PANEL_WIDTH }}
      className="fixed z-[130] rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-3 text-[13px] text-[var(--text-primary)] shadow-[var(--shadow-panel)] outline-none"
      data-promptlab-popover={chipId}
    >
      <div className="flex items-start justify-between gap-2">
        <p
          className="m-0 text-[11px] font-semibold tracking-[0.06em] uppercase"
          style={{ color: roleColor }}
        >
          {roleLabel(chip.role)} ・ {zone === 'adopted' ? '採用中' : '候補'}
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="閉じる"
          className="grid size-6 flex-none place-items-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      <p
        className="mt-2 mb-3 max-h-40 overflow-auto text-pretty text-xs leading-relaxed break-words text-[var(--text-secondary)] select-text"
        data-testid="chip-full-text"
      >
        {chip.text}
      </p>

      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={`weight-${chipId}`} className="text-xs text-[var(--text-secondary)]">
          強弱 (weight)
        </label>
        <b className="font-mono text-xs tabular-nums text-[var(--text-primary)]">
          {chip.weight.toFixed(2)}
        </b>
      </div>
      <input
        id={`weight-${chipId}`}
        type="range"
        min={MIN_PROMPT_WEIGHT}
        max={MAX_PROMPT_WEIGHT}
        step={WEIGHT_STEP}
        value={chip.weight}
        onChange={(event) => onChangeWeight(Number(event.target.value))}
        className="mt-1.5 w-full accent-[var(--brand)]"
      />
      <div className="mt-1 flex justify-between font-mono text-[10px] text-[var(--text-tertiary)] tabular-nums">
        <span>{MIN_PROMPT_WEIGHT.toFixed(2)}</span>
        <span>1.00</span>
        <span>{MAX_PROMPT_WEIGHT.toFixed(2)}</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onMove}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--line-strong)] px-2 text-xs text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
        >
          <MoveRight className="size-3.5" aria-hidden="true" />
          {zone === 'adopted' ? '候補へ移動' : '採用に戻す'}
        </button>
        <button
          type="button"
          onClick={onBookmark}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--line-strong)] px-2 text-xs text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
        >
          <Bookmark className="size-3.5" aria-hidden="true" />
          ブクマに保存
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label="このチップを削除"
          className="ml-auto inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          削除
        </button>
      </div>
    </div>,
    document.body,
  )
}
