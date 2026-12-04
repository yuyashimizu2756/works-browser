/**
 * #120: 採用チップの編集ペイン。
 *
 * - ロール色つきのチップ一覧（プロトタイプと同じ ID / CAM / STYLE / LIGHT / SAY / AUD / ACT）
 * - ドラッグ並べ替え + Alt+↑↓ のキーボード並べ替え
 * - クリックでポップオーバー（全文・weight 0.5–1.5・候補へ移動・ブクマ保存）
 * - 変更は localStorage の下書きへ自動保存し、「元に戻す」で元プロンプトへ戻す
 *
 * チップの weight 変換のプレビューもここに出す（生成側は #123 がこの純関数を使う）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent } from 'react'
import { RotateCcw } from 'lucide-react'
import { ToastMessage, pushToast } from '../components/ToastStack'
import { ChipPopover } from './ChipPopover'
import type { PromptChip, PromptClip } from './model'
import { ROLE_COLORS, roleLabel } from './roles'
import { usePromptDraft } from './usePromptDraft'
import { buildPositivePrompt } from './weight'

type OpenChip = {
  id: string
  zone: 'adopted' | 'candidate'
  anchor: DOMRect | null
}

export function PromptEditor({ clip }: { clip: PromptClip }) {
  const controller = usePromptDraft(clip)
  const { draft, dirty } = controller
  const [openChip, setOpenChip] = useState<OpenChip | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null)
  const [focusRequest, setFocusRequest] = useState<string | null>(null)
  const chipRefs = useRef(new Map<string, HTMLButtonElement>())
  const positive = buildPositivePrompt(draft.adopted)

  // キーボードで並べ替えたあと、同じチップにフォーカスを残す。
  useEffect(() => {
    if (!focusRequest) return
    chipRefs.current.get(focusRequest)?.focus()
    setFocusRequest(null)
  }, [focusRequest, draft.adopted])

  const openAt = useCallback((chip: PromptChip, zone: OpenChip['zone'], element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    setOpenChip((current) => (current?.id === chip.id ? null : { id: chip.id, zone, anchor: rect }))
  }, [])

  /** Esc・外側クリックで閉じたときは、開いたチップへフォーカスを戻す。 */
  const closePopover = useCallback(() => {
    const id = openChip?.id
    setOpenChip(null)
    if (id) chipRefs.current.get(id)?.focus()
  }, [openChip?.id])

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>, chip: PromptChip) => {
      if (!event.altKey) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      controller.moveBy(chip.id, event.key === 'ArrowUp' ? -1 : 1)
      setFocusRequest(chip.id)
    },
    [controller],
  )

  const handleDragStart = useCallback((event: DragEvent<HTMLElement>, chip: PromptChip) => {
    setDraggingId(chip.id)
    setOpenChip(null)
    event.dataTransfer.effectAllowed = 'move'
    try {
      event.dataTransfer.setData('text/plain', chip.id)
    } catch {
      // jsdom など dataTransfer が最小限の環境でも並べ替えは動かす。
    }
  }, [])

  const clearDrag = useCallback(() => {
    setDraggingId(null)
    setDropTarget(null)
  }, [])

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLElement>, chip: PromptChip) => {
      if (!draggingId || draggingId === chip.id) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      const after = event.clientY > rect.top + rect.height / 2
      setDropTarget((current) =>
        current?.id === chip.id && current.after === after ? current : { id: chip.id, after },
      )
    },
    [draggingId],
  )

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>, chip: PromptChip) => {
      if (!draggingId || draggingId === chip.id) return
      event.preventDefault()
      event.stopPropagation()
      const rect = event.currentTarget.getBoundingClientRect()
      controller.moveBeside(draggingId, chip.id, event.clientY > rect.top + rect.height / 2)
      clearDrag()
    },
    [clearDrag, controller, draggingId],
  )

  const handleDropAtEnd = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!draggingId) return
      if ((event.target as HTMLElement).closest('[data-promptlab-chip]')) return
      event.preventDefault()
      controller.moveToIndex(draggingId, draft.adopted.length)
      clearDrag()
    },
    [clearDrag, controller, draft.adopted.length, draggingId],
  )

  const handleReset = useCallback(() => {
    if (!dirty) return
    controller.reset()
    setOpenChip(null)
    pushToast({
      key: 'promptlab-toast',
      content: <ToastMessage message="元のプロンプトに戻しました" />,
      duration: 2200,
    })
  }, [controller, dirty])

  const handleBookmark = useCallback(() => {
    const bookmark = controller.saveBookmark()
    setOpenChip(null)
    pushToast({
      key: 'promptlab-toast',
      content: <ToastMessage message={`「${bookmark.name}」をブクマに保存しました`} />,
      duration: 2600,
    })
  }, [controller])

  const open = openChip
    ? (draft.adopted.find((chip) => chip.id === openChip.id) ??
      draft.candidates.find((chip) => chip.id === openChip.id) ??
      null)
    : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 flex-none items-center gap-2 border-b border-[var(--line)] px-3">
        <h2 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">採用プロンプト</h2>
        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {draft.adopted.length}
        </span>
        <span className="truncate text-[11px] text-[var(--text-tertiary)]">
          {clip.batch} / {clip.name}
        </span>
        <span className="ml-auto hidden text-[11px] text-[var(--text-tertiary)] sm:inline">
          ドラッグ / Alt+↑↓ で並べ替え
        </span>
        <button
          type="button"
          onClick={handleReset}
          disabled={!dirty}
          className="ml-2 inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          元に戻す
        </button>
      </div>

      <div
        className="min-h-0 flex-1 overflow-auto p-2.5"
        data-promptlab-adopted
        onDragOver={(event) => {
          if (draggingId) event.preventDefault()
        }}
        onDrop={handleDropAtEnd}
      >
        {draft.adopted.length === 0 ? (
          <p className="m-0 rounded-lg border border-dashed border-[var(--line-strong)] px-3 py-6 text-center text-xs text-[var(--text-tertiary)]">
            採用チップがありません。
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="採用チップ">
            {draft.adopted.map((chip) => (
              <li key={chip.id} className="m-0">
                <ChipButton
                  chip={chip}
                  dragging={draggingId === chip.id}
                  dropTarget={dropTarget?.id === chip.id ? dropTarget.after : null}
                  buttonRef={(element) => {
                    if (element) chipRefs.current.set(chip.id, element)
                    else chipRefs.current.delete(chip.id)
                  }}
                  onClick={(element) => openAt(chip, 'adopted', element)}
                  onKeyDown={(event) => handleKeyDown(event, chip)}
                  onDragStart={(event) => handleDragStart(event, chip)}
                  onDragOver={(event) => handleDragOver(event, chip)}
                  onDragLeave={() =>
                    setDropTarget((current) => (current?.id === chip.id ? null : current))
                  }
                  onDrop={(event) => handleDrop(event, chip)}
                  onDragEnd={clearDrag}
                />
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 flex items-center gap-2">
          <h3 className="m-0 text-[11px] font-semibold text-[var(--text-secondary)]">候補</h3>
          <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
            {draft.candidates.length}
          </span>
          <span className="text-[10px] text-[var(--text-tertiary)]">採用から移動したチップ</span>
        </div>
        {draft.candidates.length === 0 ? (
          <p className="mt-1.5 mb-0 text-[11px] text-[var(--text-tertiary)]">
            候補はありません。
          </p>
        ) : (
          <ul
            className="mt-1.5 mb-0 grid list-none grid-cols-2 gap-1.5 p-0"
            aria-label="候補チップ"
          >
            {draft.candidates.map((chip) => (
              <li key={chip.id} className="m-0 min-w-0">
                <ChipButton
                  chip={chip}
                  candidate
                  dragging={false}
                  dropTarget={null}
                  buttonRef={undefined}
                  onClick={(element) => openAt(chip, 'candidate', element)}
                  onKeyDown={(event) => handleKeyDown(event, chip)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex-none border-t border-[var(--line)] p-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
            生成されるプロンプト
          </span>
          <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
            {positive.length.toLocaleString()} 文字
          </span>
        </div>
        <output
          data-testid="positive-preview"
          className="mt-1.5 block max-h-24 overflow-auto rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--text-secondary)] select-text"
        >
          {positive || '（採用チップがありません）'}
        </output>
      </div>

      {open && openChip ? (
        <ChipPopover
          chip={open}
          anchor={openChip.anchor}
          zone={openChip.zone}
          onClose={closePopover}
          onChangeWeight={(weight) => controller.changeWeight(open.id, weight)}
          onMove={() => {
            if (openChip.zone === 'adopted') controller.moveToCandidate(open.id)
            else controller.adoptCandidate(open.id)
            setOpenChip(null)
          }}
          onBookmark={handleBookmark}
          onRemove={() => {
            controller.remove(open.id)
            setOpenChip(null)
          }}
        />
      ) : null}
    </div>
  )
}

type ChipButtonProps = {
  chip: PromptChip
  candidate?: boolean
  dragging: boolean
  dropTarget: boolean | null
  buttonRef: ((element: HTMLButtonElement | null) => void) | undefined
  onClick: (element: HTMLElement) => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  onDragStart?: (event: DragEvent<HTMLElement>) => void
  onDragOver?: (event: DragEvent<HTMLElement>) => void
  onDragLeave?: () => void
  onDrop?: (event: DragEvent<HTMLElement>) => void
  onDragEnd?: () => void
}

function ChipButton({
  chip,
  candidate = false,
  dragging,
  dropTarget,
  buttonRef,
  onClick,
  onKeyDown,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}: ChipButtonProps) {
  const style = {
    '--chip-color': ROLE_COLORS[chip.role],
    borderLeftColor: ROLE_COLORS[chip.role],
  } as CSSProperties
  const dropClass =
    dropTarget === null
      ? ''
      : dropTarget
        ? 'shadow-[inset_0_-2px_0_var(--brand)]'
        : 'shadow-[inset_0_2px_0_var(--brand)]'

  return (
    <button
      ref={buttonRef}
      type="button"
      data-promptlab-chip={chip.id}
      draggable={!candidate}
      onClick={(event) => onClick(event.currentTarget)}
      onKeyDown={onKeyDown}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      style={style}
      className={[
        'grid w-full min-w-0 cursor-grab grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-0.5 rounded-md border border-[var(--line)] border-l-2 bg-[var(--raised)] p-1.5 text-left transition-colors hover:border-[var(--line-strong)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]',
        candidate ? 'cursor-pointer' : '',
        dragging ? 'opacity-40' : '',
        dropClass,
      ].join(' ')}
    >
      <span
        className="truncate text-[9px] font-bold tracking-[0.06em] uppercase"
        style={{ color: ROLE_COLORS[chip.role] }}
      >
        {roleLabel(chip.role)}
      </span>
      <span
        className={[
          'font-mono text-[10px] tabular-nums',
          Math.abs(chip.weight - 1) > 0.001
            ? 'font-bold text-[var(--brand)]'
            : 'text-[var(--text-tertiary)]',
        ].join(' ')}
      >
        {chip.weight.toFixed(2)}
      </span>
      <span className="col-span-2 line-clamp-3 text-[11px] leading-relaxed break-words text-[var(--text-secondary)]">
        {chip.text}
      </span>
    </button>
  )
}
