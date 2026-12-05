/**
 * #208: プロンプト編集ペイン（1 文 = 1 ブロックの文書）。
 *
 * - 行 = ブロック。役割色ドット＋ラベル、行内編集（自動で高さが伸びる）
 * - ドラッグ / Alt+↑↓ で並べ替え、チェックで無効化、行メニュー
 *   （weight / 複製 / 削除 / 候補に保存）
 * - `Enter` でカーソル位置を分割、空行の `Backspace` で前の行と結合
 * - 候補ペインからのドラッグをその位置へ挿入
 * - 範囲選択 → フローティングツールバー（候補に保存 / weight / 無効化）
 * - lint はブロック単位で行を縁取る（本文のオフセットに依存しない）
 * - 生テキストは読み取り専用プレビュー＋コピー
 *
 * 保存先は #122 の `PromptComposition`（`blocks` + ネガティブ）で、
 * 下書きだけを localStorage に持つ（`blockDraft.ts`）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  BookmarkPlus,
  ChevronUp,
  Copy,
  GripVertical,
  MoreHorizontal,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import {
  formatPromptWeight,
  MAX_PROMPT_WEIGHT,
  MIN_PROMPT_WEIGHT,
  type PromptBlock,
  type PromptChip,
  type PromptRole,
} from './composition'
import {
  blocksEqual,
  blocksSignature,
  duplicateBlock,
  effectivePrompt,
  mergeBlockIntoPrevious,
  moveBlockBeside,
  moveBlockBy,
  moveBlockToIndex,
  removeBlock,
  setBlockEnabled,
  setBlockWeight,
  splitBlock,
  updateBlockText,
} from './blocks'
import { loadBlockDraft, saveBlockDraft } from './blockDraft'
import { clearPromptDraft, hasPromptDraft } from './editing'
import type { LintHighlight } from './lint'
import { ROLE_COLORS, roleLabel } from './roleStyle'
import { WEIGHT_STEP } from './weight'

const CANDIDATE_DRAG_TYPE = 'application/x-promptlab-candidate'
const BLOCK_DRAG_TYPE = 'application/x-promptlab-block'

export type PromptEditorProps = {
  /** 現在のブロック（#122 の構成にある文書）。 */
  blocks: readonly PromptBlock[]
  /** ネガティブは表示のみ（編集はこのペインの対象外）。 */
  negative?: readonly PromptChip[]
  /** 「元に戻す」の戻り先（クリップの元プロンプト）。 */
  original: readonly PromptBlock[]
  /** 下書きの保存キー。未指定は構成全体の 1 本。 */
  draftId?: string
  onBlocksChange: (blocks: PromptBlock[]) => void
  /** ブロックを候補へ戻す（#133 の候補ボードが受け取る）。 */
  onDemote: (blockId: string) => void
  /** 現在の構成をブクマへ保存する（#122）。 */
  onSaveBookmark: () => void
  /** 選択範囲 / 行メニューから候補を作る（#208）。 */
  onSaveCandidate?: (text: string, role: PromptRole) => void
  /** 候補ペインからこの位置（挿入後の index）へドロップされた。 */
  onDropCandidate?: (index: number, candidateId: string) => void
  /** 画面ヘッダーの status 表示に出す短い通知。 */
  onStatus?: (message: string) => void
  /** #164: lint の指摘があるブロック（本文とレベル）。 */
  lintChips?: readonly LintHighlight[]
  /** #189: `Ctrl+E` の折りたたみ。指定するとヘッダーに折りたたむボタンを出す。 */
  onCollapse?: () => void
}

type OpenMenu = {
  id: string
  anchor: DOMRect
}

type SelectionState = {
  blockId: string
  text: string
  left: number
  top: number
}

type FocusRequest = {
  id: string
  offset: number
}

function hasDragType(event: DragEvent<HTMLElement>, type: string): boolean {
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).includes(type)
}

/** contenteditable 内のキャレット位置（先頭からの文字数）。 */
function caretOffset(element: HTMLElement): number {
  if (typeof window === 'undefined') return 0
  const selection = element.ownerDocument.getSelection?.() ?? window.getSelection()
  if (!selection || selection.rangeCount === 0) return 0
  const range = selection.getRangeAt(0)
  if (!element.contains(range.startContainer)) return 0
  const before = range.cloneRange()
  before.selectNodeContents(element)
  before.setEnd(range.startContainer, range.startOffset)
  return before.toString().length
}

/** キャレットを `offset` へ置く。 */
function setCaret(element: HTMLElement, offset: number) {
  const doc = element.ownerDocument
  const selection = doc.getSelection?.() ?? window.getSelection()
  if (!selection) return
  const range = doc.createRange()
  const node = element.firstChild
  if (!node) {
    range.selectNodeContents(element)
    range.collapse(true)
  } else {
    const length = node.textContent?.length ?? 0
    range.setStart(node, Math.max(0, Math.min(length, offset)))
    range.collapse(true)
  }
  selection.removeAllRanges()
  selection.addRange(range)
}

function cloneBlocks(blocks: readonly PromptBlock[]): PromptBlock[] {
  return blocks.map((block) => ({ ...block }))
}

export function PromptEditor({
  blocks,
  negative = [],
  original,
  draftId,
  onBlocksChange,
  onDemote,
  onSaveBookmark,
  onSaveCandidate,
  onDropCandidate,
  onStatus,
  lintChips = [],
  onCollapse,
}: PromptEditorProps) {
  const storageKey = draftId ?? 'composition'
  const initialDraft = useRef<PromptBlock[] | null>(null)
  if (initialDraft.current === null) {
    initialDraft.current = loadBlockDraft(storageKey, blocks)
  }

  const [draft, setDraft] = useState<PromptBlock[]>(() => initialDraft.current!)
  const blocksRef = useRef(draft)
  blocksRef.current = draft
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null)
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null)
  const [candidateDropIndex, setCandidateDropIndex] = useState<number | null>(null)
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null)
  const textRefs = useRef(new Map<string, HTMLElement>())
  const lastSignature = useRef(blocksSignature(draft))
  const initialPropSignature = useRef<string | null>(blocksSignature(blocks))
  const hasLocalEdit = useRef(false)
  const onBlocksChangeRef = useRef(onBlocksChange)
  const onStatusRef = useRef(onStatus)
  onBlocksChangeRef.current = onBlocksChange
  onStatusRef.current = onStatus

  const dirty = !blocksEqual(original, draft)
  const preview = effectivePrompt({ adopted: [], negative: [...negative], blocks: draft })
  const lintByText = new Map(lintChips.map((entry) => [entry.text.trim(), entry.level]))

  // 保存済みの下書き（前回の並び・weight）があれば、親の構成へ 1 回だけ反映する。
  useEffect(() => {
    if (blocksSignature(draft) === blocksSignature(blocks)) return
    onBlocksChangeRef.current(cloneBlocks(draft))
    // マウント時だけ。以後は prop の変化を下の effect で拾う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ブクマ復元など、外から構成が変わったら編集状態も差し替える。
  // マウント時の prop は下書き復元前の値なので、最初の 1 回だけ無視する。
  useEffect(() => {
    const signature = blocksSignature(blocks)
    if (initialPropSignature.current !== null) {
      if (signature === initialPropSignature.current) return
      initialPropSignature.current = null
    }
    if (signature === lastSignature.current) return
    lastSignature.current = signature
    const next = cloneBlocks(blocks)
    setDraft(next)
    blocksRef.current = next
    if (hasLocalEdit.current) saveBlockDraft(storageKey, original, next)
  }, [blocks, original, storageKey])

  // 外から本文が変わったとき、フォーカスしていない行の表示だけ同期する。
  useEffect(() => {
    for (const block of draft) {
      const element = textRefs.current.get(block.id)
      if (!element) continue
      if (element.ownerDocument.activeElement === element) continue
      if (element.textContent !== block.text) element.textContent = block.text
    }
  }, [draft])

  // 分割・結合・複製のあと、対象の行へキャレットを移す。
  useEffect(() => {
    if (!focusRequest) return
    const element = textRefs.current.get(focusRequest.id)
    if (element) {
      const block = blocksRef.current.find((entry) => entry.id === focusRequest.id)
      if (block && element.textContent !== block.text) element.textContent = block.text
      element.focus({ preventScroll: true })
      setCaret(element, focusRequest.offset)
    }
    setFocusRequest(null)
  }, [focusRequest, draft])

  const commit = useCallback(
    (next: PromptBlock[], nextFocus: FocusRequest | null = null) => {
      const copy = cloneBlocks(next)
      setDraft(copy)
      blocksRef.current = copy
      hasLocalEdit.current = true
      lastSignature.current = blocksSignature(copy)
      onBlocksChangeRef.current(cloneBlocks(copy))
      saveBlockDraft(storageKey, original, copy)
      if (nextFocus) setFocusRequest(nextFocus)
    },
    [original, storageKey],
  )

  const closeMenu = useCallback(() => setOpenMenu(null), [])

  const handleReset = useCallback(() => {
    if (!dirty) return
    const next = cloneBlocks(original)
    setDraft(next)
    blocksRef.current = next
    lastSignature.current = blocksSignature(next)
    hasLocalEdit.current = false
    onBlocksChangeRef.current(cloneBlocks(next))
    clearPromptDraft(storageKey)
    onStatusRef.current?.('元のプロンプトに戻しました')
    setOpenMenu(null)
    setSelection(null)
  }, [dirty, original, storageKey])

  const handleBookmark = useCallback(() => {
    setOpenMenu(null)
    onSaveBookmark()
  }, [onSaveBookmark])

  const handleCopy = useCallback(() => {
    const text = effectivePrompt({ adopted: [], negative: [...negative], blocks: draft })
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (!clipboard?.writeText) {
      onStatusRef.current?.('この環境ではコピーできません')
      return
    }
    void clipboard
      .writeText(text)
      .then(() => onStatusRef.current?.('生成されるプロンプトをコピーしました'))
      .catch(() => onStatusRef.current?.('コピーできませんでした'))
  }, [draft, negative])

  /** 範囲選択からフローティングツールバーを出す（同じ行の中だけ）。 */
  const updateSelection = useCallback((block: PromptBlock, element: HTMLElement) => {
    if (typeof window === 'undefined') return
    const current = element.ownerDocument.getSelection?.() ?? window.getSelection()
    if (!current || current.isCollapsed || current.rangeCount === 0) {
      setSelection(null)
      return
    }
    const range = current.getRangeAt(0)
    if (!element.contains(range.commonAncestorContainer)) {
      setSelection(null)
      return
    }
    const text = current.toString().trim()
    if (!text) {
      setSelection(null)
      return
    }
    let rect: DOMRect | null = null
    try {
      rect = range.getBoundingClientRect()
    } catch {
      rect = null
    }
    setSelection({
      blockId: block.id,
      text,
      left: rect?.left || 0,
      top: rect?.top || 0,
    })
  }, [])

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>, block: PromptBlock, index: number) => {
      const element = event.currentTarget
      if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault()
        commit(moveBlockBy(blocksRef.current, block.id, event.key === 'ArrowUp' ? -1 : 1), {
          id: block.id,
          offset: caretOffset(element),
        })
        return
      }
      if (event.key === 'Enter' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        const text = element.textContent ?? ''
        const current = updateBlockText(blocksRef.current, block.id, text)
        const result = splitBlock(current, block.id, caretOffset(element))
        if (result) commit(result.blocks, result.focus)
        return
      }
      if (event.key === 'Backspace' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        if (caretOffset(element) !== 0) return
        const text = element.textContent ?? ''
        if (text.length > 0) return
        const current = updateBlockText(blocksRef.current, block.id, text)
        const result = mergeBlockIntoPrevious(current, block.id)
        if (result) {
          event.preventDefault()
          commit(result.blocks, result.focus)
        }
        return
      }
      if (event.key === 'Escape') {
        setSelection(null)
        setOpenMenu(null)
        return
      }
      // 行番号はドラッグの index と揃えておく（未使用でも参照を残さない）。
      void index
    },
    [commit],
  )

  const handleDragStart = useCallback(
    (event: DragEvent<HTMLElement>, block: PromptBlock, index: number) => {
      setDraggingId(block.id)
      setOpenMenu(null)
      setSelection(null)
      event.dataTransfer.effectAllowed = 'move'
      try {
        event.dataTransfer.setData('text/plain', block.text)
        event.dataTransfer.setData(BLOCK_DRAG_TYPE, block.id)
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
    setCandidateDropIndex(null)
  }, [])

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLElement>, block: PromptBlock, index: number) => {
      if (hasDragType(event, CANDIDATE_DRAG_TYPE)) {
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'copy'
        const rect = event.currentTarget.getBoundingClientRect()
        const after = event.clientY > rect.top + rect.height / 2
        setCandidateDropIndex(index + (after ? 1 : 0))
        return
      }
      if (!draggingId || draggingId === block.id) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      const after = event.clientY > rect.top + rect.height / 2
      setDropTarget((current) =>
        current?.id === block.id && current.after === after ? current : { id: block.id, after },
      )
    },
    [draggingId],
  )

  const handleDrop = useCallback(
    (event: DragEvent<HTMLElement>, block: PromptBlock, index: number) => {
      if (hasDragType(event, CANDIDATE_DRAG_TYPE)) {
        event.preventDefault()
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        const after = event.clientY > rect.top + rect.height / 2
        const id = event.dataTransfer.getData(CANDIDATE_DRAG_TYPE)
        clearDrag()
        if (id && onDropCandidate) onDropCandidate(index + (after ? 1 : 0), id)
        return
      }
      if (!draggingId || draggingId === block.id) return
      event.preventDefault()
      event.stopPropagation()
      const rect = event.currentTarget.getBoundingClientRect()
      commit(
        moveBlockBeside(
          blocksRef.current,
          draggingId,
          block.id,
          event.clientY > rect.top + rect.height / 2,
        ),
      )
      clearDrag()
    },
    [clearDrag, commit, draggingId, onDropCandidate],
  )

  const handleDropAtEnd = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (hasDragType(event, CANDIDATE_DRAG_TYPE)) {
        event.preventDefault()
        const id = event.dataTransfer.getData(CANDIDATE_DRAG_TYPE)
        clearDrag()
        if (id && onDropCandidate) onDropCandidate(blocksRef.current.length, id)
        return
      }
      if (!draggingId) return
      if ((event.target as HTMLElement).closest('[data-promptlab-block]')) return
      event.preventDefault()
      commit(moveBlockToIndex(blocksRef.current, draggingId, blocksRef.current.length))
      clearDrag()
    },
    [clearDrag, commit, draggingId, onDropCandidate],
  )

  const handleDemote = useCallback(
    (block: PromptBlock) => {
      const persistDraft = hasLocalEdit.current || hasPromptDraft(storageKey)
      const next = removeBlock(blocksRef.current, block.id)
      setDraft(next)
      blocksRef.current = next
      hasLocalEdit.current = true
      lastSignature.current = blocksSignature(next)
      if (persistDraft) saveBlockDraft(storageKey, original, next)
      onDemote(block.id)
      setOpenMenu(null)
      setSelection(null)
      onStatusRef.current?.('候補へ移動しました')
    },
    [onDemote, original, storageKey],
  )

  const handleSaveCandidate = useCallback(
    (text: string, role: PromptRole) => {
      const value = text.trim()
      if (!value) return
      onSaveCandidate?.(value, role)
      setOpenMenu(null)
      setSelection(null)
      onStatusRef.current?.('候補に保存しました')
    },
    [onSaveCandidate],
  )

  const open = openMenu ? (draft.find((block) => block.id === openMenu.id) ?? null) : null
  const selectedBlock = selection
    ? (draft.find((block) => block.id === selection.blockId) ?? null)
    : null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 flex-none items-center gap-2 border-b border-[var(--line)] px-3">
        <h2 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">
          プロンプト編集
        </h2>
        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {draft.length}
        </span>
        <span className="ml-auto hidden text-[11px] text-[var(--text-tertiary)] sm:inline">
          1 文 = 1 ブロック / Enter で分割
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
          onClick={handleBookmark}
          aria-label="編集中の構成をブクマに保存"
          title="編集中の構成をブクマに保存"
          className="ml-2 inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
        >
          <BookmarkPlus className="size-3" aria-hidden="true" />
          保存
        </button>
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
          if (hasDragType(event, CANDIDATE_DRAG_TYPE)) event.preventDefault()
          else if (draggingId) event.preventDefault()
        }}
        onDrop={handleDropAtEnd}
      >
        {draft.length === 0 ? (
          <p className="m-0 rounded-lg border border-dashed border-[var(--line-strong)] px-3 py-6 text-center text-xs text-[var(--text-tertiary)]">
            ブロックがありません。右の候補からドラッグするか、下の入力から書き始めてください。
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="プロンプトブロック">
            {draft.map((block, index) => {
              const lintLevel = lintByText.get(block.text.trim())
              const lintClass =
                lintLevel === 'error'
                  ? 'border-destructive/60 bg-destructive/10 ring-1 ring-destructive/40'
                  : lintLevel === 'warn'
                    ? 'border-warning/60 bg-warning/10 ring-1 ring-warning/40'
                    : ''
              const dropClass =
                dropTarget?.id === block.id
                  ? dropTarget.after
                    ? 'shadow-[inset_0_-2px_0_var(--brand)]'
                    : 'shadow-[inset_0_2px_0_var(--brand)]'
                  : ''
              const candidateClass =
                candidateDropIndex === index
                  ? 'shadow-[inset_0_2px_0_var(--brand)]'
                  : candidateDropIndex === index + 1
                    ? 'shadow-[inset_0_-2px_0_var(--brand)]'
                    : ''
              const style = {
                '--chip-color': ROLE_COLORS[block.role],
                borderLeftColor: ROLE_COLORS[block.role],
              } as CSSProperties
              return (
                <li
                  key={block.id}
                  data-promptlab-chip={block.id}
                  data-promptlab-block={block.id}
                  data-lint-level={lintLevel}
                  data-enabled={block.enabled ? 'true' : 'false'}
                  style={style}
                  className={[
                    'flex min-w-0 items-start gap-1.5 rounded-md border border-[var(--line)] border-l-2 bg-[var(--raised)] px-1.5 py-1 transition-colors',
                    block.enabled ? '' : 'opacity-60',
                    lintClass,
                    dropClass,
                    candidateClass,
                    draggingId === block.id ? 'opacity-40' : '',
                  ].join(' ')}
                  onDragOver={(event) => handleDragOver(event, block, index)}
                  onDragLeave={() =>
                    setDropTarget((current) => (current?.id === block.id ? null : current))
                  }
                  onDrop={(event) => handleDrop(event, block, index)}
                >
                  <button
                    type="button"
                    draggable
                    data-promptlab-block-handle={block.id}
                    aria-label={`「${block.text}」をドラッグして並べ替え`}
                    title="ドラッグで並べ替え"
                    onDragStart={(event) => handleDragStart(event, block, index)}
                    onDragEnd={clearDrag}
                    className="mt-0.5 grid size-6 flex-none cursor-grab place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                  >
                    <GripVertical className="size-3.5" aria-hidden="true" />
                  </button>
                  <span
                    className="mt-1.5 size-2 flex-none rounded-full"
                    style={{ background: ROLE_COLORS[block.role] }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-1.5">
                      <span
                        className="text-[9px] font-bold tracking-[0.06em] uppercase"
                        style={{ color: ROLE_COLORS[block.role] }}
                      >
                        {roleLabel(block.role)}
                      </span>
                      {Math.abs(block.weight - 1) > 0.001 ? (
                        <span className="font-mono text-[10px] font-bold tabular-nums text-[var(--brand)]">
                          {formatPromptWeight(block.weight)}
                        </span>
                      ) : null}
                      {block.enabled ? null : (
                        <span className="text-[9px] text-[var(--text-tertiary)]">無効</span>
                      )}
                    </div>
                    <div className="relative">
                      <div
                        ref={(element) => {
                          if (!element) {
                            textRefs.current.delete(block.id)
                            return
                          }
                          textRefs.current.set(block.id, element)
                          if (
                            element.ownerDocument.activeElement !== element &&
                            element.textContent !== block.text
                          ) {
                            element.textContent = block.text
                          }
                        }}
                        data-promptlab-block-text={block.id}
                        role="textbox"
                        aria-multiline="true"
                        aria-label={`「${block.text}」の本文`}
                        contentEditable
                        suppressContentEditableWarning
                        spellCheck={false}
                        onInput={(event) => {
                          const text = event.currentTarget.textContent ?? ''
                          if (text === block.text) return
                          commit(updateBlockText(blocksRef.current, block.id, text))
                        }}
                        onKeyDown={(event) => handleKeyDown(event, block, index)}
                        onMouseUp={(event) => updateSelection(block, event.currentTarget)}
                        onKeyUp={(event) => updateSelection(block, event.currentTarget)}
                        className="min-h-[1.5rem] w-full cursor-text text-[12px] leading-relaxed break-words whitespace-pre-wrap text-[var(--text-primary)] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]"
                      />
                      {block.text ? null : (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 top-0 text-[12px] leading-relaxed text-[var(--text-tertiary)]"
                        >
                          文を書く…
                        </span>
                      )}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    className="mt-1 size-3.5 flex-none accent-[var(--accent)]"
                    aria-label={`「${block.text}」を有効にする`}
                    checked={block.enabled}
                    onChange={(event) =>
                      commit(setBlockEnabled(blocksRef.current, block.id, event.target.checked))
                    }
                  />
                  <button
                    type="button"
                    aria-label={`「${block.text}」のメニュー`}
                    title="行メニュー（weight / 複製 / 削除 / 候補に保存）"
                    aria-haspopup="dialog"
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect()
                      setSelection(null)
                      setOpenMenu((current) =>
                        current?.id === block.id ? null : { id: block.id, anchor: rect },
                      )
                    }}
                    className="mt-0.5 grid size-6 flex-none place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                  >
                    <MoreHorizontal className="size-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    draggable
                    data-promptlab-chip-demote={index}
                    aria-label={`「${block.text}」を候補へ戻す`}
                    title="候補へ戻す"
                    onDragStart={(event) => handleDragStart(event, block, index)}
                    onDragEnd={clearDrag}
                    onClick={() => handleDemote(block)}
                    className="mt-0.5 grid size-6 flex-none place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                  >
                    <Undo2 className="size-3.5" aria-hidden="true" />
                  </button>
                </li>
              )
            })}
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
            生成されるプロンプト（読み取り専用）
          </span>
          <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
            {preview.length.toLocaleString()} 文字
          </span>
          <button
            type="button"
            onClick={handleCopy}
            aria-label="生成されるプロンプトをコピー"
            title="生成されるプロンプトをコピー"
            className="inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
          >
            <Copy className="size-3" aria-hidden="true" />
            コピー
          </button>
        </div>
        <div
          data-testid="positive-preview"
          className="mt-1.5 block max-h-24 overflow-auto rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--text-secondary)] select-text"
        >
          {preview || '（有効なブロックがありません）'}
        </div>
      </div>

      {open && openMenu ? (
        <BlockMenu
          block={open}
          anchor={openMenu.anchor}
          onClose={closeMenu}
          onChangeWeight={(weight) => commit(setBlockWeight(blocksRef.current, open.id, weight))}
          onDuplicate={() => {
            const result = duplicateBlock(blocksRef.current, open.id)
            commit(result.blocks, result.block ? { id: result.block.id, offset: 0 } : null)
            setOpenMenu(null)
          }}
          onSaveCandidate={() => handleSaveCandidate(open.text, open.role)}
          onDelete={() => {
            commit(removeBlock(blocksRef.current, open.id))
            setOpenMenu(null)
            onStatusRef.current?.('ブロックを削除しました')
          }}
        />
      ) : null}

      {selection && selectedBlock ? (
        <SelectionToolbar
          text={selection.text}
          left={selection.left}
          top={selection.top}
          weight={selectedBlock.weight}
          onChangeWeight={(weight) =>
            commit(setBlockWeight(blocksRef.current, selectedBlock.id, weight))
          }
          onSaveCandidate={() => handleSaveCandidate(selection.text, selectedBlock.role)}
          onDisable={() => {
            commit(setBlockEnabled(blocksRef.current, selectedBlock.id, false))
            setSelection(null)
          }}
          onClose={() => setSelection(null)}
        />
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ 行メニュー */

const MENU_WIDTH = 272
const MENU_HEIGHT = 250
const MENU_MARGIN = 12

function panelPosition(anchor: DOMRect): { left: number; top: number } {
  if (typeof window === 'undefined') return { left: MENU_MARGIN, top: MENU_MARGIN }
  const width = window.innerWidth
  const height = window.innerHeight
  const below = anchor.bottom + 6
  const top =
    below + MENU_HEIGHT > height - MENU_MARGIN
      ? Math.max(MENU_MARGIN, anchor.top - MENU_HEIGHT - 6)
      : below
  return {
    left: Math.max(MENU_MARGIN, Math.min(anchor.left, width - MENU_WIDTH - MENU_MARGIN)),
    top,
  }
}

function BlockMenu({
  block,
  anchor,
  onClose,
  onChangeWeight,
  onDuplicate,
  onSaveCandidate,
  onDelete,
}: {
  block: PromptBlock
  anchor: DOMRect
  onClose: () => void
  onChangeWeight: (weight: number) => void
  onDuplicate: () => void
  onSaveCandidate: () => void
  onDelete: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const style = panelPosition(anchor)

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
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
      aria-label="ブロックのメニュー"
      tabIndex={-1}
      style={{ left: style.left, top: style.top, width: MENU_WIDTH }}
      className="fixed z-[130] rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-3 text-[13px] text-[var(--text-primary)] shadow-[var(--shadow-panel)] outline-none"
    >
      <div className="flex items-start justify-between gap-2">
        <p
          className="m-0 text-[11px] font-semibold tracking-[0.06em] uppercase"
          style={{ color: ROLE_COLORS[block.role] }}
        >
          {roleLabel(block.role)}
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
      <p className="mt-1 mb-2 max-h-24 overflow-auto text-pretty text-xs leading-relaxed break-words text-[var(--text-secondary)] select-text">
        {block.text || '（空のブロック）'}
      </p>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={`block-weight-${block.id}`} className="text-xs text-[var(--text-secondary)]">
          強弱 (weight)
        </label>
        <b className="font-mono text-xs tabular-nums">{block.weight.toFixed(2)}</b>
      </div>
      <input
        id={`block-weight-${block.id}`}
        type="range"
        min={MIN_PROMPT_WEIGHT}
        max={MAX_PROMPT_WEIGHT}
        step={WEIGHT_STEP}
        value={block.weight}
        onChange={(event) => onChangeWeight(Number(event.target.value))}
        className="mt-1.5 w-full accent-[var(--brand)]"
      />
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onDuplicate}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--line-strong)] px-2 text-xs text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
        >
          <Copy className="size-3.5" aria-hidden="true" />
          複製
        </button>
        <button
          type="button"
          onClick={onSaveCandidate}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--line-strong)] px-2 text-xs text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
        >
          <BookmarkPlus className="size-3.5" aria-hidden="true" />
          候補に保存
        </button>
        <button
          type="button"
          onClick={onDelete}
          aria-label="このブロックを削除"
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

/* -------------------------------------------------------------- 選択ツールバー */

const TOOLBAR_WIDTH = 320

function SelectionToolbar({
  text,
  left,
  top,
  weight,
  onChangeWeight,
  onSaveCandidate,
  onDisable,
  onClose,
}: {
  text: string
  left: number
  top: number
  weight: number
  onChangeWeight: (weight: number) => void
  onSaveCandidate: () => void
  onDisable: () => void
  onClose: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [onClose])

  const width = typeof window === 'undefined' ? TOOLBAR_WIDTH : window.innerWidth
  const positionLeft = Math.max(
    MENU_MARGIN,
    Math.min(left, Math.max(MENU_MARGIN, width - TOOLBAR_WIDTH - MENU_MARGIN)),
  )
  const positionTop = Math.max(MENU_MARGIN, top - 48)

  return createPortal(
    <div
      ref={rootRef}
      role="toolbar"
      aria-label="選択範囲の操作"
      data-promptlab-selection-toolbar
      style={{ left: positionLeft, top: positionTop, width: TOOLBAR_WIDTH }}
      className="fixed z-[140] flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--raised)] px-2 py-1.5 shadow-[var(--shadow-panel)]"
    >
      <span
        className="min-w-0 max-w-[10ch] flex-1 truncate text-[10px] text-[var(--text-tertiary)]"
        title={text}
      >
        「{text}」
      </span>
      <button
        type="button"
        onClick={onSaveCandidate}
        className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--line-strong)] px-1.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
      >
        <BookmarkPlus className="size-3" aria-hidden="true" />
        候補に保存
      </button>
      <label className="flex items-center gap-1 text-[10px] text-[var(--text-tertiary)]">
        weight
        <input
          type="range"
          aria-label="強弱 (weight)"
          min={MIN_PROMPT_WEIGHT}
          max={MAX_PROMPT_WEIGHT}
          step={WEIGHT_STEP}
          value={weight}
          onChange={(event) => onChangeWeight(Number(event.target.value))}
          className="w-16 accent-[var(--brand)]"
        />
      </label>
      <button
        type="button"
        onClick={onDisable}
        className="inline-flex h-6 items-center rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
      >
        無効化
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label="選択ツールバーを閉じる"
        className="grid size-6 place-items-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </div>,
    document.body,
  )
}
