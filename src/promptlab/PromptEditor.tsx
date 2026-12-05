/**
 * #120: 採用チップの編集ペイン（#122 の構成・ブクマの上に載せる）。
 *
 * - ロール色つきのチップ一覧（ID / CAM / STYLE / LIGHT / SAY / AUD / ACT）
 * - ドラッグ並べ替え + Alt+↑↓ のキーボード並べ替え
 * - クリックでポップオーバー（全文・weight 0.5–1.5・候補へ移動・ブクマ保存）
 * - 行末の戻すボタン / ポップオーバー / 候補一覧へのドラッグで候補へ移動（#133）
 * - 編集状態は下書きとして保存し、「元に戻す」で元プロンプトへ戻す
 *
 * 保存先は #122 の `PromptComposition`（採用 + ネガティブ）で、下書きだけを
 * localStorage に持つ。ブクマの一覧・復元・改名・削除は #122 の担当。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent } from 'react'
import { ChevronUp, RotateCcw, Undo2 } from 'lucide-react'
import {
  formatPromptWeight,
  type PromptChip,
} from './composition'
import { ChipPopover } from './ChipPopover'
import {
  chipSignature,
  clearPromptDraft,
  hasPromptDraft,
  isPromptDraftPristine,
  loadPromptDraft,
  moveChipBeside,
  moveChipBy,
  moveChipToIndex,
  removeChip,
  savePromptDraft,
  setChipWeight,
  toEditableChips,
  toPromptChips,
  type EditableChip,
  type EditableDraft,
} from './editing'
import {
  composeChipsPrompt,
  estimatePromptTokens,
  regenerateRawFromChips,
} from './effectivePrompt'
import type { LintHighlight, LintLevel } from './lint'
import { ROLE_COLORS, roleLabel } from './roleStyle'
import { buildPositivePrompt } from './weight'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

export type PromptEditorProps = {
  /** 現在の採用チップ（#122 の構成）。 */
  adopted: readonly PromptChip[]
  /** ネガティブは表示のみ（編集は #120 の対象外）。 */
  negative?: readonly PromptChip[]
  /** 「元に戻す」の戻り先（クリップの元プロンプト）。 */
  original: readonly PromptChip[]
  /** 下書きの保存キー。未指定は構成全体の 1 本。 */
  draftId?: string
  /**
   * #203: 直接編集モードか。`true` のとき生成には `raw` が使われる。
   * 省略時はチップモード。
   */
  manual?: boolean
  /** #203: 直接編集した本文（改行・空行をそのまま保持）。 */
  raw?: string
  onAdoptedChange: (adopted: PromptChip[]) => void
  /** #203: 本文を編集したとき（親の構成へ反映する）。 */
  onManualChange?: (raw: string) => void
  /** #203: 「チップ / 直接編集」の切替。 */
  onManualModeChange?: (manual: boolean) => void
  /** 採用チップを候補へ戻す（#133 の候補ボードが受け取る）。 */
  onDemote: (index: number) => void
  /** 現在の構成をブクマへ保存する（#122）。 */
  onSaveBookmark: () => void
  /** 画面ヘッダーの status 表示に出す短い通知。 */
  onStatus?: (message: string) => void
  /** #164: lint の指摘があるチップ（本文とレベル）。 */
  lintChips?: readonly LintHighlight[]
  /**
   * #189: 採用チップの並べ方。`wrap` は横並び・折返し（工房のプロンプトタブ）、
   * 既定の `stack` は縦 1 列（単体利用）。
   */
  chipLayout?: 'stack' | 'wrap'
  /** #189: `Ctrl+E` の折りたたみ。指定するとヘッダーに折りたたむボタンを出す。 */
  onCollapse?: () => void
}

type OpenChip = {
  id: string
  anchor: DOMRect | null
}

export function PromptEditor({
  adopted,
  negative = [],
  original,
  draftId,
  manual = false,
  raw = '',
  onAdoptedChange,
  onManualChange,
  onManualModeChange,
  onDemote,
  onSaveBookmark,
  onStatus,
  lintChips = [],
  chipLayout = 'stack',
  onCollapse,
}: PromptEditorProps) {
  const storageKey = draftId ?? 'composition'
  const initialDraft = useRef<EditableDraft | null>(null)
  if (initialDraft.current === null) {
    initialDraft.current = loadPromptDraft(storageKey, adopted, { manual, raw })
  }

  const [draft, setDraft] = useState<EditableDraft>(() => initialDraft.current!)
  const [openChip, setOpenChip] = useState<OpenChip | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null)
  const [focusRequest, setFocusRequest] = useState<string | null>(null)
  const chipRefs = useRef(new Map<string, HTMLButtonElement>())
  const lastSignature = useRef(chipSignature(draft.adopted))
  const initialPropSignature = useRef<string | null>(chipSignature(adopted))
  const hasLocalEdit = useRef(false)
  const onAdoptedChangeRef = useRef(onAdoptedChange)
  const onStatusRef = useRef(onStatus)
  onAdoptedChangeRef.current = onAdoptedChange
  onStatusRef.current = onStatus
  // #203: 直接編集モードでチップを触ったときの確認（1 モードにつき 1 回）。
  const manualAck = useRef(false)
  const [confirm, setConfirm] = useState<{
    title: string
    body: string
    action: () => void
  } | null>(null)

  const dirty = !isPromptDraftPristine(original, draft)
  const positive = buildPositivePrompt(draft.adopted)
  // #164: 指摘のあるチップを本文で引く（テキストは編集されないので完全一致でよい）。
  const lintByText = new Map(lintChips.map((entry) => [entry.text, entry.level]))

  // #203: チップモードへ戻ったら、次の直接編集でもう一度確認する。
  useEffect(() => {
    if (!manual) manualAck.current = false
  }, [manual])

  // 保存済みの下書き（前回の並び・weight・本文）があれば、親の構成へ 1 回だけ反映する。
  useEffect(() => {
    if (chipSignature(draft.adopted) !== chipSignature(adopted)) {
      onAdoptedChangeRef.current(toPromptChips(draft.adopted))
    }
    // #203: 再起動後に直接編集の下書きが残っていれば、モードと本文も戻す。
    if (draft.manual === true && !manual) onManualModeChange?.(true)
    if (typeof draft.raw === 'string' && draft.raw !== raw) onManualChange?.(draft.raw)
    // マウント時だけ。以後は prop の変化を下の effect で拾う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // #203: 本文・モードの変更も下書きへ保存する（チップ操作を待たない）。
  const lastMode = useRef({ manual, raw })
  useEffect(() => {
    if (lastMode.current.manual === manual && lastMode.current.raw === raw) return
    lastMode.current = { manual, raw }
    if (!manual && raw === '' && !hasLocalEdit.current) return
    savePromptDraft(storageKey, original, {
      adopted: draft.adopted,
      manual,
      raw,
    })
  }, [draft.adopted, manual, original, raw, storageKey])

  // ブクマ復元など、外から構成が変わったら編集状態も差し替える。
  // マウント時の prop は下書き復元前の値なので、最初の 1 回だけ無視する。
  useEffect(() => {
    const signature = chipSignature(adopted)
    if (initialPropSignature.current !== null) {
      if (signature === initialPropSignature.current) return
      initialPropSignature.current = null
    }
    if (signature === lastSignature.current) return
    lastSignature.current = signature
    const next: EditableDraft = { adopted: toEditableChips(adopted) }
    setDraft(next)
    // 並べ替え・weight を編集した後なら、候補からの採用やドラッグ移動も下書きへ追随させる。
    if (hasLocalEdit.current) savePromptDraft(storageKey, original, next)
  }, [adopted])

  // キーボードで並べ替えたあと、同じチップにフォーカスを残す。
  useEffect(() => {
    if (!focusRequest) return
    chipRefs.current.get(focusRequest)?.focus()
    setFocusRequest(null)
  }, [focusRequest, draft.adopted])

  /**
   * #203: 直接編集モードでチップを触る前に一度だけ確認する。
   * 手動の本文は消さず、下書きとして残す（`raw` はそのまま）。
   */
  const runChipEdit = useCallback(
    (action: () => void) => {
      if (manual && !manualAck.current) {
        setConfirm({
          title: 'チップを編集しますか？',
          body: '直接編集の本文は生成に使われます。チップの変更は本文へ反映されません（手動編集は下書きとして保持されます）。',
          action,
        })
        return
      }
      action()
    },
    [manual],
  )

  const applyCommit = useCallback(
    (next: EditableDraft) => {
      setDraft(next)
      hasLocalEdit.current = true
      const plain = toPromptChips(next.adopted)
      lastSignature.current = chipSignature(plain)
      onAdoptedChangeRef.current(plain)
      // #203: モードと本文も一緒に下書きへ保存する（切替後も失わない）。
      savePromptDraft(storageKey, original, { ...next, manual, raw })
    },
    [manual, original, raw, storageKey],
  )

  const commit = useCallback(
    (next: EditableDraft) => {
      runChipEdit(() => applyCommit(next))
    },
    [applyCommit, runChipEdit],
  )

  const openAt = useCallback((chip: EditableChip, element: HTMLElement) => {
    const rect = element.getBoundingClientRect()
    setOpenChip((current) => (current?.id === chip.id ? null : { id: chip.id, anchor: rect }))
  }, [])

  /** Esc・外側クリックで閉じたときは、開いたチップへフォーカスを戻す。 */
  const closePopover = useCallback(() => {
    const id = openChip?.id
    setOpenChip(null)
    if (id) chipRefs.current.get(id)?.focus()
  }, [openChip?.id])

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>, chip: EditableChip) => {
      if (!event.altKey) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      commit({ ...draft, adopted: moveChipBy(draft.adopted, chip.id, event.key === 'ArrowUp' ? -1 : 1) })
      setFocusRequest(chip.id)
    },
    [commit, draft],
  )

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLElement>, chip: EditableChip, index: number) => {
      setDraggingId(chip.id)
      setOpenChip(null)
      event.dataTransfer.effectAllowed = 'move'
      try {
        event.dataTransfer.setData('text/plain', chip.text)
        // #133: 候補一覧へドロップされたら「候補へ戻す」に使う。
        event.dataTransfer.setData('application/x-promptlab-adopted', String(index))
      } catch {
        // jsdom など dataTransfer が最小限の環境でも並べ替えは動かす。
      }
    },
    [],
  )

  const clearDrag = useCallback(() => {
    setDraggingId(null)
    setDropTarget(null)
  }, [])

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLElement>, chip: EditableChip) => {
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
    (event: DragEvent<HTMLElement>, chip: EditableChip) => {
      if (!draggingId || draggingId === chip.id) return
      event.preventDefault()
      event.stopPropagation()
      const rect = event.currentTarget.getBoundingClientRect()
      commit({
        ...draft,
        adopted: moveChipBeside(
          draft.adopted,
          draggingId,
          chip.id,
          event.clientY > rect.top + rect.height / 2,
        ),
      })
      clearDrag()
    },
    [clearDrag, commit, draft, draggingId],
  )

  const handleDropAtEnd = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!draggingId) return
      if ((event.target as HTMLElement).closest('[data-promptlab-chip]')) return
      event.preventDefault()
      commit({
        ...draft,
        adopted: moveChipToIndex(draft.adopted, draggingId, draft.adopted.length),
      })
      clearDrag()
    },
    [clearDrag, commit, draft, draggingId],
  )

  const handleReset = useCallback(() => {
    if (!dirty) return
    const next: EditableDraft = { adopted: toEditableChips(original), manual: false, raw: '' }
    setDraft(next)
    lastSignature.current = chipSignature(next.adopted)
    hasLocalEdit.current = false
    onAdoptedChangeRef.current(toPromptChips(next.adopted))
    // #203: 元に戻すは直接編集の本文も捨て、チップモードへ戻す。
    onManualChange?.('')
    onManualModeChange?.(false)
    clearPromptDraft(storageKey)
    onStatusRef.current?.('元のプロンプトに戻しました')
    setOpenChip(null)
  }, [dirty, onManualChange, onManualModeChange, original, storageKey])

  const handleBookmark = useCallback(() => {
    setOpenChip(null)
    onSaveBookmark()
  }, [onSaveBookmark])

  /** #203: チップ → 直接編集。本文が空なら、今のチップから生成して初期値にする。 */
  const enterManualMode = useCallback(() => {
    if (manual) return
    if (raw.trim() === '') {
      const generated = regenerateRawFromChips({
        adopted: toPromptChips(draft.adopted),
        negative: [...negative],
        manual: false,
        raw: '',
      })
      onManualChange?.(generated)
      if (generated) onStatusRef.current?.('チップから本文を作りました')
    }
    onManualModeChange?.(true)
  }, [draft.adopted, manual, negative, onManualChange, onManualModeChange, raw])

  /** #203: 直接編集 → チップ。本文は消さず、下書きとして残す。 */
  const requestChipsMode = useCallback(() => {
    if (!manual) return
    if (raw !== '' && !manualAck.current) {
      setConfirm({
        title: 'チップに戻しますか？',
        body: 'チップに戻すと手動編集は生成に反映されません（本文は下書きとして保持され、再切替で戻せます）。',
        action: () => onManualModeChange?.(false),
      })
      return
    }
    onManualModeChange?.(false)
  }, [manual, onManualModeChange, raw])

  /** #203: 今のチップで本文を作り直す（確認あり）。 */
  const requestRebuildRaw = useCallback(() => {
    const generated = composeChipsPrompt(draft.adopted, ' ')
    setConfirm({
      title: 'チップから作り直しますか？',
      body: '直接編集した本文は、今のチップから作り直した内容で上書きされます。',
      action: () => {
        onManualChange?.(generated)
        onStatusRef.current?.('チップから本文を作り直しました')
      },
    })
  }, [draft.adopted, onManualChange])

  const confirmPending = useCallback(() => {
    const action = confirm?.action
    setConfirm(null)
    if (manual) manualAck.current = true
    action?.()
  }, [confirm, manual])

  const cancelConfirm = useCallback(() => {
    setConfirm(null)
  }, [])

  /**
   * 採用チップを候補へ戻す。#133 の候補ボードが正なので、削除は親の
   * `onDemote(index)` に任せ、こちらは下書きを先に更新する。
   */
  const handleDemote = useCallback(
    (index: number) => {
      const chip = draft.adopted[index]
      if (!chip) return
      // すでに編集下書きがあるときだけ追随させる。候補ボード（#133）へ移した
      // だけの状態で新しい下書きを作らない（再起動時に重複して戻さない）。
      const persistDraft = hasLocalEdit.current || hasPromptDraft(storageKey)
      runChipEdit(() => {
        const next: EditableDraft = { adopted: removeChip(draft.adopted, chip.id) }
        setDraft(next)
        hasLocalEdit.current = true
        lastSignature.current = chipSignature(next.adopted)
        if (persistDraft) savePromptDraft(storageKey, original, { ...next, manual, raw })
        onDemote(index)
        onStatusRef.current?.('候補へ移動しました')
      })
    },
    [draft.adopted, manual, onDemote, original, raw, runChipEdit, storageKey],
  )

  const open = openChip
    ? (draft.adopted.find((chip) => chip.id === openChip.id) ?? null)
    : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 flex-none items-center gap-2 border-b border-[var(--line)] px-3">
        <h2 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">チップ編集</h2>
        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {draft.adopted.length}
        </span>
        {/* #203: チップ / 直接編集の切替。生成に使う本文はどちらか一方だけ。 */}
        <div
          role="group"
          aria-label="プロンプトの編集モード"
          data-promptlab-mode-toggle
          className="ml-1 flex flex-none items-center rounded-md border border-[var(--line)] p-0.5"
        >
          <button
            type="button"
            aria-pressed={!manual}
            onClick={requestChipsMode}
            className={[
              'rounded px-1.5 py-0.5 text-[10px]',
              manual
                ? 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                : 'bg-[var(--surface)] font-semibold text-[var(--text-primary)]',
            ].join(' ')}
          >
            チップ
          </button>
          <button
            type="button"
            aria-pressed={manual}
            onClick={enterManualMode}
            className={[
              'rounded px-1.5 py-0.5 text-[10px]',
              manual
                ? 'bg-[var(--surface)] font-semibold text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
            ].join(' ')}
          >
            直接編集
          </button>
        </div>
        <span className="ml-auto hidden text-[11px] text-[var(--text-tertiary)] sm:inline">
          {manual ? '本文が生成に使われます' : 'ドラッグ / Alt+↑↓ で並べ替え'}
        </span>
        {onCollapse ? (
          <button
            type="button"
            onClick={onCollapse}
            aria-label="エディタを折りたたむ（Ctrl+E）"
            title="エディタを折りたたむ（Ctrl+E）"
            className="ml-2 inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
          >
            <ChevronUp className="size-3" aria-hidden="true" />
            折りたたむ
          </button>
        ) : null}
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
        {manual ? (
          <p
            data-promptlab-manual-notice
            className="m-0 mb-2 rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-[11px] leading-relaxed text-warning"
          >
            直接編集の本文を生成に使います。下のチップは下書きで、変更は本文へ反映されません。
          </p>
        ) : null}
        {draft.adopted.length === 0 ? (
          <p className="m-0 rounded-lg border border-dashed border-[var(--line-strong)] px-3 py-6 text-center text-xs text-[var(--text-tertiary)]">
            採用チップがありません。
          </p>
        ) : (
          <ul
            className={[
              'm-0 flex list-none gap-1.5 p-0',
              chipLayout === 'wrap' ? 'flex-row flex-wrap items-start' : 'flex-col',
            ].join(' ')}
            aria-label="採用チップ"
          >
            {draft.adopted.map((chip, index) => (
              <li key={chip.id} className="m-0 max-w-full">
                <ChipButton
                  chip={chip}
                  index={index}
                  compact={chipLayout === 'wrap'}
                  lintLevel={lintByText.get(chip.text)}
                  dragging={draggingId === chip.id}
                  dropTarget={dropTarget?.id === chip.id ? dropTarget.after : null}
                  buttonRef={(element) => {
                    if (element) chipRefs.current.set(chip.id, element)
                    else chipRefs.current.delete(chip.id)
                  }}
                  onClick={(element) => openAt(chip, element)}
                  onDemote={() => handleDemote(index)}
                  onKeyDown={(event) => handleKeyDown(event, chip)}
                  onDragStart={(event) => handleDragStart(event, chip, index)}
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

        {negative.length > 0 ? (
          <div className="mt-3">
            <h3 className="m-0 text-[11px] font-semibold text-[var(--text-secondary)]">
              ネガティブ
            </h3>
            <ul
              className="mt-1.5 mb-0 flex list-none flex-col gap-1 p-0"
              aria-label="ネガティブチップ"
            >
              {negative.map((chip, index) => (
                <li
                  key={`${chip.text}-${index}`}
                  className="flex items-start gap-2 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5"
                >
                  <span
                    className="mt-0.5 flex-none rounded-sm bg-[var(--bg)] px-1 text-[10px]"
                    style={{ color: ROLE_COLORS[chip.role] }}
                  >
                    {roleLabel(chip.role)}
                  </span>
                  <span className="min-w-0 flex-1 text-pretty text-xs leading-relaxed text-[var(--text-primary)]">
                    {chip.text}
                  </span>
                  {chip.weight !== 1 ? (
                    <span className="mt-0.5 flex-none text-[10px] tabular-nums text-[var(--text-tertiary)]">
                      {formatPromptWeight(chip.weight)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <div className="flex-none border-t border-[var(--line)] p-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
            {manual ? '最終プロンプト（直接編集）' : '生成されるプロンプト'}
          </span>
          <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
            {manual
              ? `${raw.length.toLocaleString()} 文字 · 約 ${estimatePromptTokens(raw).toLocaleString()} トークン`
              : `${positive.length.toLocaleString()} 文字`}
          </span>
        </div>
        {manual ? (
          <>
            <textarea
              data-testid="manual-prompt"
              aria-label="最終プロンプト（直接編集）"
              value={raw}
              onChange={(event) => onManualChange?.(event.target.value)}
              spellCheck={false}
              placeholder="ここを直接編集します。改行・空行はそのまま送られます。"
              className="mt-1.5 block h-40 w-full resize-y rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--text-primary)] select-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
            />
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={requestRebuildRaw}
                disabled={draft.adopted.length === 0}
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                チップから作り直す
              </button>
              <span className="min-w-0 flex-1 text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                ネガティブは末尾に <code>Avoid:</code> で付きます。括弧と weight はそのまま保持します。
              </span>
            </div>
          </>
        ) : (
          <div
            data-testid="positive-preview"
            className="mt-1.5 block max-h-24 overflow-auto rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--text-secondary)] select-text"
          >
            {positive || '（採用チップがありません）'}
          </div>
        )}
      </div>

      {open && openChip ? (
        <ChipPopover
          chip={open}
          chipId={open.id}
          anchor={openChip.anchor}
          onClose={closePopover}
          onChangeWeight={(weight) =>
            commit({
              ...draft,
              adopted: setChipWeight(draft.adopted, open.id, weight),
            })
          }
          onMove={() => {
            const index = draft.adopted.findIndex((chip) => chip.id === open.id)
            if (index >= 0) handleDemote(index)
            setOpenChip(null)
          }}
          onBookmark={handleBookmark}
          onRemove={() => {
            commit({ adopted: removeChip(draft.adopted, open.id) })
            setOpenChip(null)
            onStatusRef.current?.('チップを削除しました')
          }}
        />
      ) : null}

      {/* #203: チップ編集・モード切替・本文の作り直しの確認。 */}
      <Dialog
        open={confirm !== null}
        onOpenChange={(next) => {
          if (!next) cancelConfirm()
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm?.title}</DialogTitle>
            <DialogDescription>{confirm?.body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={cancelConfirm}>
              キャンセル
            </Button>
            <Button onClick={confirmPending}>続ける</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

type ChipButtonProps = {
  chip: EditableChip
  index: number
  /** #164: lint の指摘レベル（無ければハイライトしない）。 */
  lintLevel?: LintLevel
  /** #189: 横並びのときは内容幅に合わせる（縦 1 列のときは幅いっぱい）。 */
  compact?: boolean
  dragging: boolean
  dropTarget: boolean | null
  buttonRef: ((element: HTMLButtonElement | null) => void) | undefined
  onClick: (element: HTMLElement) => void
  onDemote: () => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
  onDragStart?: (event: DragEvent<HTMLElement>) => void
  onDragOver?: (event: DragEvent<HTMLElement>) => void
  onDragLeave?: () => void
  onDrop?: (event: DragEvent<HTMLElement>) => void
  onDragEnd?: () => void
}

function ChipButton({
  chip,
  index,
  compact = false,
  lintLevel,
  dragging,
  dropTarget,
  buttonRef,
  onClick,
  onDemote,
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
  // #164: 警告バーと同じ色でチップを縁取る（error=赤 / warn=黄）。
  const lintClass =
    lintLevel === 'error'
      ? 'border-destructive/60 bg-destructive/10 ring-1 ring-destructive/40'
      : lintLevel === 'warn'
        ? 'border-warning/60 bg-warning/10 ring-1 ring-warning/40'
        : ''

  return (
    <div
      draggable
      data-promptlab-chip={chip.id}
      data-lint-level={lintLevel}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      style={style}
      className={[
        'flex min-w-0 cursor-grab items-start gap-1 rounded-md border border-[var(--line)] border-l-2 bg-[var(--raised)] transition-colors hover:border-[var(--line-strong)]',
        compact ? 'w-auto max-w-[22rem]' : 'w-full',
        lintClass,
        dragging ? 'opacity-40' : '',
        dropClass,
      ].join(' ')}
    >
      <button
        ref={buttonRef}
        type="button"
        data-promptlab-chip={chip.id}
        aria-label={`「${chip.text}」を編集`}
        onClick={(event) => onClick(event.currentTarget)}
        onKeyDown={onKeyDown}
        className="grid min-w-0 flex-1 cursor-grab grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-0.5 p-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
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
      <button
        type="button"
        data-promptlab-chip-demote={index}
        onClick={(event) => {
          event.stopPropagation()
          onDemote()
        }}
        aria-label={`「${chip.text}」を候補へ戻す`}
        title="候補へ戻す"
        className="mt-1 mr-1 grid size-5 flex-none place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
      >
        <Undo2 className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}
