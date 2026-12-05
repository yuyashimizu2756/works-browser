/**
 * #208: プロンプト編集ペイン（1 文 = 1 ブロックの文書）。
 *
 * - 行 = ブロック。役割色ドット＋ラベル、行内編集（自動で高さが伸びる）
 * - ドラッグ / Alt+↑↓ で並べ替え、チェックで無効化、行メニュー
 *   （weight / 下に行を追加 / 複製 / 削除 / 候補に保存）
 * - 一覧の末尾と行メニューから空の行を追加できる（#222）
 * - `Enter` でカーソル位置を分割、空行の `Backspace` で前の行と結合
 * - 候補ペインからのドラッグをその位置へ挿入
 * - 範囲選択 → フローティングツールバー（候補に保存 / weight / 無効化）
 * - lint はブロック単位で行を縁取る（本文のオフセットに依存しない）
 * - 生テキストは読み取り専用プレビュー＋コピー
 * - #206: 「セリフ」欄（音声枠）は本文ブロックとは別。時刻＋本文の一覧で、
 *   候補のドロップ・追加・編集・削除・並べ替えができる。プレビューとコピーには
 *   生成時と同じ `<d>[Japanese] …</d>` の形で合成して出す。
 *
 * 保存先は #122 の `PromptComposition`（`blocks` + `dialogue` + ネガティブ）で、
 * 下書きだけを localStorage に持つ（`blockDraft.ts`）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  BookmarkPlus,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  GripVertical,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import {
  formatPromptWeight,
  MAX_PROMPT_WEIGHT,
  MIN_PROMPT_WEIGHT,
  normalizeDialogueTime,
  type PromptBlock,
  type PromptChip,
  type PromptDialogueLine,
  type PromptRole,
} from './composition'
import {
  blocksEqual,
  blocksSignature,
  duplicateBlock,
  effectivePrompt,
  insertBlockAt,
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
import { loadBlockDocument, saveBlockDocument } from './blockDraft'
import { CANDIDATE_SERIES_DRAG_TYPE, parseCandidateSeries, type CandidateSeries } from './candidateSeries'
import {
  addDialogueLine,
  dialogueLinesEqual,
  dialogueSignature,
  moveDialogueLineBy,
  removeDialogueLine,
  updateDialogueText,
  updateDialogueTime,
} from './dialogue'
import { clearPromptDraft, hasPromptDraft } from './editing'
import type { LintHighlight } from './lint'
import { ROLE_COLORS, roleLabel } from './roleStyle'
import { WEIGHT_STEP } from './weight'

const CANDIDATE_DRAG_TYPE = 'application/x-promptlab-candidate'
const BLOCK_DRAG_TYPE = 'application/x-promptlab-block'

export type PromptEditorProps = {
  /** 現在のブロック（#122 の構成にある文書）。 */
  blocks: readonly PromptBlock[]
  /**
   * #206: セリフ・音声指示。本文ブロックとは別枠で、生成時に末尾へ合成する。
   */
  dialogue?: readonly PromptDialogueLine[]
  /** ネガティブは表示のみ（編集はこのペインの対象外）。 */
  negative?: readonly PromptChip[]
  /** 「元に戻す」の戻り先（クリップの元プロンプト）。 */
  original: readonly PromptBlock[]
  /** #206: セリフの「元に戻す」の戻り先。 */
  originalDialogue?: readonly PromptDialogueLine[]
  /** 下書きの保存キー。未指定は構成全体の 1 本。 */
  draftId?: string
  onBlocksChange: (blocks: PromptBlock[]) => void
  /** #206: セリフの追加・編集・削除・並べ替え。 */
  onDialogueChange?: (dialogue: PromptDialogueLine[]) => void
  /** ブロックを候補へ戻す（#133 の候補ボードが受け取る）。 */
  onDemote: (blockId: string) => void
  /** #206: セリフを候補へ戻す。 */
  onDemoteDialogue?: (dialogueId: string) => void
  /** 現在の構成をブクマへ保存する（#122）。 */
  onSaveBookmark: () => void
  /** 選択範囲 / 行メニューから候補を作る（#208）。 */
  onSaveCandidate?: (text: string, role: PromptRole) => void
  /** 候補ペインからこの位置（挿入後の index）へドロップされた。 */
  onDropCandidate?: (index: number, candidateId: string, series?: CandidateSeries) => void
  /** #206: 候補がセリフ枠へドロップされた（採用先はドラッグ元の系列で決める）。 */
  onDropCandidateAsDialogue?: (candidateId: string, series?: CandidateSeries) => void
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

/** #206: ドラッグ元の系列（見た目 / セリフ）。読めなければ undefined。 */
function candidateSeriesFromDrag(event: DragEvent<HTMLElement>): CandidateSeries | undefined {
  try {
    return parseCandidateSeries(event.dataTransfer?.getData(CANDIDATE_SERIES_DRAG_TYPE)) ?? undefined
  } catch {
    return undefined
  }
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

/**
 * #206: セリフの時刻入力。入力中は自由に書き、決定（Enter / blur）で
 * `MM:SS.s` に正規化する。解釈できない値は元へ戻す。
 */
function DialogueTimeInput({
  at,
  label,
  onCommit,
}: {
  at: string
  label: string
  onCommit: (at: string) => void
}) {
  const [text, setText] = useState(at)
  useEffect(() => setText(at), [at])

  const commit = () => {
    const normalized = normalizeDialogueTime(text)
    if (!normalized) {
      setText(at)
      return
    }
    setText(normalized)
    if (normalized !== at) onCommit(normalized)
  }

  return (
    <input
      type="text"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape') {
          setText(at)
        }
      }}
      aria-label={label}
      spellCheck={false}
      className="w-14 flex-none rounded border border-[var(--line)] bg-[var(--bg)] px-1 py-0.5 text-center font-mono text-[11px] tabular-nums text-[var(--text-secondary)] outline-none focus-visible:border-[var(--brand)]"
    />
  )
}

export function PromptEditor({
  blocks,
  dialogue = [],
  negative = [],
  original,
  originalDialogue = [],
  draftId,
  onBlocksChange,
  onDialogueChange,
  onDemote,
  onDemoteDialogue,
  onSaveBookmark,
  onSaveCandidate,
  onDropCandidate,
  onDropCandidateAsDialogue,
  onStatus,
  lintChips = [],
  onCollapse,
}: PromptEditorProps) {
  const storageKey = draftId ?? 'composition'
  const initialDocument = useRef<{
    blocks: PromptBlock[]
    dialogue: PromptDialogueLine[]
  } | null>(null)
  if (initialDocument.current === null) {
    initialDocument.current = loadBlockDocument(storageKey, blocks, dialogue)
  }

  const [draft, setDraft] = useState<PromptBlock[]>(() => initialDocument.current!.blocks)
  const [dialogueDraft, setDialogueDraft] = useState<PromptDialogueLine[]>(
    () => initialDocument.current!.dialogue,
  )
  const blocksRef = useRef(draft)
  blocksRef.current = draft
  const dialogueRef = useRef(dialogueDraft)
  dialogueRef.current = dialogueDraft
  const [openMenu, setOpenMenu] = useState<OpenMenu | null>(null)
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null)
  const [candidateDropIndex, setCandidateDropIndex] = useState<number | null>(null)
  const [dialogueDropActive, setDialogueDropActive] = useState(false)
  const [dialogueOpen, setDialogueOpen] = useState(true)
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null)
  const textRefs = useRef(new Map<string, HTMLElement>())
  const dialogueInputRefs = useRef(new Map<string, HTMLInputElement>())
  const lastSignature = useRef(blocksSignature(draft))
  const lastDialogueSignature = useRef(dialogueSignature(dialogueDraft))
  const initialPropSignature = useRef<string | null>(blocksSignature(blocks))
  const initialPropDialogueSignature = useRef<string | null>(dialogueSignature(dialogue))
  const hasLocalEdit = useRef(false)
  const onBlocksChangeRef = useRef(onBlocksChange)
  const onDialogueChangeRef = useRef(onDialogueChange)
  const onStatusRef = useRef(onStatus)
  onBlocksChangeRef.current = onBlocksChange
  onDialogueChangeRef.current = onDialogueChange
  onStatusRef.current = onStatus

  const dirty =
    !blocksEqual(original, draft) ||
    !dialogueLinesEqual(originalDialogue, dialogueDraft)
  const preview = effectivePrompt({
    adopted: [],
    negative: [...negative],
    blocks: draft,
    dialogue: dialogueDraft,
  })
  const lintByText = new Map(lintChips.map((entry) => [entry.text.trim(), entry.level]))

  const originalDocument = useCallback(
    (): { blocks: PromptBlock[]; dialogue: PromptDialogueLine[] } => ({
      blocks: cloneBlocks(original),
      dialogue: originalDialogue.map((line) => ({ ...line })),
    }),
    [original, originalDialogue],
  )
  const currentDocument = useCallback(
    (
      nextBlocks: readonly PromptBlock[],
      nextDialogue: readonly PromptDialogueLine[],
    ) => ({
      blocks: cloneBlocks(nextBlocks),
      dialogue: nextDialogue.map((line) => ({ ...line })),
    }),
    [],
  )

  // 保存済みの下書き（前回の並び・weight）があれば、親の構成へ 1 回だけ反映する。
  useEffect(() => {
    if (blocksSignature(draft) !== blocksSignature(blocks)) {
      onBlocksChangeRef.current(cloneBlocks(draft))
    }
    if (dialogueSignature(dialogueDraft) !== dialogueSignature(dialogue)) {
      onDialogueChangeRef.current?.(dialogueDraft.map((line) => ({ ...line })))
    }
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
    if (hasLocalEdit.current) {
      saveBlockDocument(
        storageKey,
        originalDocument(),
        currentDocument(next, dialogueRef.current),
      )
    }
  }, [blocks, currentDocument, originalDocument, storageKey])

  // #206: セリフも同じく、外からの変更（ブクマ復元・履歴）を編集状態へ反映する。
  useEffect(() => {
    const signature = dialogueSignature(dialogue)
    if (initialPropDialogueSignature.current !== null) {
      if (signature === initialPropDialogueSignature.current) return
      initialPropDialogueSignature.current = null
    }
    if (signature === lastDialogueSignature.current) return
    lastDialogueSignature.current = signature
    const next = dialogue.map((line) => ({ ...line }))
    setDialogueDraft(next)
    dialogueRef.current = next
    if (hasLocalEdit.current) {
      saveBlockDocument(
        storageKey,
        originalDocument(),
        currentDocument(blocksRef.current, next),
      )
    }
  }, [dialogue, currentDocument, originalDocument, storageKey])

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
      saveBlockDocument(
        storageKey,
        originalDocument(),
        currentDocument(copy, dialogueRef.current),
      )
      if (nextFocus) setFocusRequest(nextFocus)
    },
    [currentDocument, originalDocument, storageKey],
  )

  /** #206: セリフの変更をまとめて反映する。本文ブロックは触らない。 */
  const commitDialogue = useCallback(
    (next: PromptDialogueLine[], focusId?: string) => {
      const copy = next.map((line) => ({ ...line }))
      setDialogueDraft(copy)
      dialogueRef.current = copy
      hasLocalEdit.current = true
      lastDialogueSignature.current = dialogueSignature(copy)
      onDialogueChangeRef.current?.(copy.map((line) => ({ ...line })))
      saveBlockDocument(
        storageKey,
        originalDocument(),
        currentDocument(blocksRef.current, copy),
      )
      if (focusId) {
        // 追加直後の行へフォーカスする（描画後）。
        window.setTimeout(() => {
          dialogueInputRefs.current.get(focusId)?.focus()
        }, 0)
      }
    },
    [currentDocument, originalDocument, storageKey],
  )

  const closeMenu = useCallback(() => setOpenMenu(null), [])

  const handleReset = useCallback(() => {
    if (!dirty) return
    const next = cloneBlocks(original)
    const nextDialogue = originalDialogue.map((line) => ({ ...line }))
    setDraft(next)
    blocksRef.current = next
    setDialogueDraft(nextDialogue)
    dialogueRef.current = nextDialogue
    lastSignature.current = blocksSignature(next)
    lastDialogueSignature.current = dialogueSignature(nextDialogue)
    hasLocalEdit.current = false
    onBlocksChangeRef.current(cloneBlocks(next))
    onDialogueChangeRef.current?.(nextDialogue.map((line) => ({ ...line })))
    clearPromptDraft(storageKey)
    onStatusRef.current?.('元のプロンプトに戻しました')
    setOpenMenu(null)
    setSelection(null)
  }, [dirty, original, originalDialogue, storageKey])

  const handleBookmark = useCallback(() => {
    setOpenMenu(null)
    onSaveBookmark()
  }, [onSaveBookmark])

  const handleCopy = useCallback(() => {
    const text = effectivePrompt({
      adopted: [],
      negative: [...negative],
      blocks: draft,
      dialogue: dialogueDraft,
    })
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
    if (!clipboard?.writeText) {
      onStatusRef.current?.('この環境ではコピーできません')
      return
    }
    void clipboard
      .writeText(text)
      .then(() => onStatusRef.current?.('生成されるプロンプトをコピーしました'))
      .catch(() => onStatusRef.current?.('コピーできませんでした'))
  }, [dialogueDraft, draft, negative])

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
        const series = candidateSeriesFromDrag(event)
        clearDrag()
        if (id && onDropCandidate) {
          if (series) onDropCandidate(index + (after ? 1 : 0), id, series)
          else onDropCandidate(index + (after ? 1 : 0), id)
        }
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
        const series = candidateSeriesFromDrag(event)
        clearDrag()
        if (id && onDropCandidate) {
          if (series) onDropCandidate(blocksRef.current.length, id, series)
          else onDropCandidate(blocksRef.current.length, id)
        }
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
      if (persistDraft) {
        saveBlockDocument(
          storageKey,
          originalDocument(),
          currentDocument(next, dialogueRef.current),
        )
      }
      onDemote(block.id)
      setOpenMenu(null)
      setSelection(null)
      onStatusRef.current?.('候補へ移動しました')
    },
    [currentDocument, onDemote, originalDocument, storageKey],
  )

  /* #222: 一覧の末尾 / 任意の行の直後へ空の行を足し、その行へカーソルを置く。 */
  const handleAppendBlock = useCallback(() => {
    const result = insertBlockAt(blocksRef.current, blocksRef.current.length)
    commit(result.blocks, { id: result.block.id, offset: 0 })
    onStatusRef.current?.('行を追加しました')
  }, [commit])

  const handleInsertBlockBelow = useCallback(
    (block: PromptBlock) => {
      const index = blocksRef.current.findIndex((entry) => entry.id === block.id)
      if (index < 0) {
        setOpenMenu(null)
        return
      }
      const result = insertBlockAt(blocksRef.current, index + 1)
      commit(result.blocks, { id: result.block.id, offset: 0 })
      setOpenMenu(null)
      onStatusRef.current?.('下に行を追加しました')
    },
    [commit],
  )

  /* #206: セリフの操作。時刻は `MM:SS.s` に正規化して保存する。 */
  const handleAddDialogue = useCallback(() => {
    const result = addDialogueLine(dialogueRef.current)
    commitDialogue(result.lines, result.line.id)
    onStatusRef.current?.(`セリフを追加しました（${result.line.at}）`)
  }, [commitDialogue])

  const handleDialogueText = useCallback(
    (id: string, text: string) => {
      commitDialogue(updateDialogueText(dialogueRef.current, id, text))
    },
    [commitDialogue],
  )

  const handleDialogueTime = useCallback(
    (id: string, at: string) => {
      commitDialogue(updateDialogueTime(dialogueRef.current, id, at))
    },
    [commitDialogue],
  )

  const handleDialogueMove = useCallback(
    (id: string, delta: number) => {
      commitDialogue(moveDialogueLineBy(dialogueRef.current, id, delta), id)
    },
    [commitDialogue],
  )

  const handleDialogueRemove = useCallback(
    (id: string) => {
      commitDialogue(removeDialogueLine(dialogueRef.current, id))
      onStatusRef.current?.('セリフを削除しました')
    },
    [commitDialogue],
  )

  const handleDialogueDemote = useCallback(
    (line: PromptDialogueLine) => {
      commitDialogue(removeDialogueLine(dialogueRef.current, line.id))
      onDemoteDialogue?.(line.id)
      onStatusRef.current?.('セリフを候補へ戻しました')
    },
    [commitDialogue, onDemoteDialogue],
  )

  const handleDialogueDragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!hasDragType(event, CANDIDATE_DRAG_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    setDialogueDropActive(true)
  }, [])

  const handleDialogueDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      if (!hasDragType(event, CANDIDATE_DRAG_TYPE)) return
      event.preventDefault()
      event.stopPropagation()
      setDialogueDropActive(false)
      const id = event.dataTransfer.getData(CANDIDATE_DRAG_TYPE)
      const series = candidateSeriesFromDrag(event)
      if (id && onDropCandidateAsDialogue) {
        if (series) onDropCandidateAsDialogue(id, series)
        else onDropCandidateAsDialogue(id)
      }
    },
    [onDropCandidateAsDialogue],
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
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="@container flex h-9 flex-none flex-nowrap items-center gap-2 overflow-hidden border-b border-[var(--line)] px-3">
        <h2 className="m-0 shrink-0 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)]">
          プロンプト編集
        </h2>
        <span className="shrink-0 text-[11px] whitespace-nowrap tabular-nums text-[var(--text-tertiary)]">
          {draft.length}
          {dialogueDraft.length > 0 ? ` + セリフ ${dialogueDraft.length}` : ''}
        </span>
        <span className="ml-auto hidden text-[11px] whitespace-nowrap text-[var(--text-tertiary)] @[34rem]:inline">
          1 文 = 1 ブロック / Enter で分割
        </span>
        <div className="ml-auto flex flex-none items-center gap-1">
          {onCollapse ? (
            <button
              type="button"
              onClick={onCollapse}
              aria-label="エディタを折りたたむ（Ctrl+E）"
              title="エディタを折りたたむ（Ctrl+E）"
              className="inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-[11px] whitespace-nowrap text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
            >
              <ChevronUp className="size-3 flex-none" aria-hidden="true" />
              <span className="hidden @[26rem]:inline">折りたたむ</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleBookmark}
            aria-label="編集中の構成をブクマに保存"
            title="編集中の構成をブクマに保存"
            className="inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-[11px] whitespace-nowrap text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
          >
            <BookmarkPlus className="size-3 flex-none" aria-hidden="true" />
            <span className="hidden @[26rem]:inline">保存</span>
          </button>
          <button
            type="button"
            onClick={handleReset}
            disabled={!dirty}
            aria-label="元に戻す"
            title="元のプロンプトに戻す"
            className="inline-flex h-6 flex-none items-center gap-1 rounded-md px-1.5 text-[11px] whitespace-nowrap text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
          >
            <RotateCcw className="size-3 flex-none" aria-hidden="true" />
            <span className="hidden @[26rem]:inline">元に戻す</span>
          </button>
        </div>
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
            ブロックがありません。右の候補からドラッグするか、『＋ 行を追加』から書けます。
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

        {/* #222: 末尾の「＋ 行を追加」。0 件のときも空状態の案内の下に出す。 */}
        <button
          type="button"
          onClick={handleAppendBlock}
          aria-label="＋ 行を追加"
          title="末尾に空の行を追加"
          className="mt-1 flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-[var(--line-strong)] px-2 py-1 text-[11px] text-[var(--text-tertiary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
        >
          ＋ 行を追加
        </button>

        {/* #206: セリフ・音声指示は本文ブロックとは別枠。 */}
        <section
          data-promptlab-dialogue-section
          aria-label="セリフ"
          className={[
            'mt-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2',
            dialogueDropActive ? 'ring-1 ring-[var(--brand)]' : '',
          ].join(' ')}
          onDragOver={handleDialogueDragOver}
          onDragLeave={() => setDialogueDropActive(false)}
          onDrop={handleDialogueDrop}
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDialogueOpen((value) => !value)}
              aria-expanded={dialogueOpen}
              aria-label="セリフ欄を折りたたむ"
              title="セリフ欄を折りたたむ"
              className="grid size-6 flex-none place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
            >
              {dialogueOpen ? (
                <ChevronDown className="size-3.5" aria-hidden="true" />
              ) : (
                <ChevronUp className="size-3.5 rotate-180" aria-hidden="true" />
              )}
            </button>
            <h3 className="m-0 text-[11px] font-semibold text-[var(--text-secondary)]">
              セリフ
            </h3>
            <span className="text-[10px] tabular-nums text-[var(--text-tertiary)]">
              {dialogueDraft.length}
            </span>
            <button
              type="button"
              onClick={handleAddDialogue}
              className="ml-auto inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
            >
              <Plus className="size-3" aria-hidden="true" />
              セリフを追加
            </button>
          </div>
          {dialogueOpen ? (
            <>
              <p className="mt-1 mb-1.5 text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                台詞は生成時に <code>&lt;d&gt;</code> タグとして付加されます（再生位置の目安
                5〜9 秒）。本文ブロックには入りません。
              </p>
              {dialogueDraft.length === 0 ? (
                <p className="m-0 rounded-md border border-dashed border-[var(--line-strong)] px-2 py-2 text-center text-[11px] text-[var(--text-tertiary)]">
                  セリフはありません。候補をここへドラッグするか「セリフを追加」から書けます。
                </p>
              ) : (
                <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="セリフ一覧">
                  {dialogueDraft.map((line, index) => (
                    <li
                      key={line.id}
                      data-promptlab-dialogue={line.id}
                      className="flex items-start gap-1 rounded-md border border-[var(--line)] bg-[var(--raised)] px-1 py-1"
                    >
                      <div className="flex flex-none flex-col gap-0.5">
                        <button
                          type="button"
                          disabled={index === 0}
                          onClick={() => handleDialogueMove(line.id, -1)}
                          aria-label={`セリフ ${index + 1} を上へ`}
                          title="上へ"
                          className="grid size-4 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-30"
                        >
                          <ArrowUp className="size-3" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={index === dialogueDraft.length - 1}
                          onClick={() => handleDialogueMove(line.id, 1)}
                          aria-label={`セリフ ${index + 1} を下へ`}
                          title="下へ"
                          className="grid size-4 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-30"
                        >
                          <ArrowDown className="size-3" aria-hidden="true" />
                        </button>
                      </div>
                      <DialogueTimeInput
                        at={line.at}
                        label={`セリフ ${index + 1} の時刻`}
                        onCommit={(at) => handleDialogueTime(line.id, at)}
                      />
                      <input
                        ref={(element) => {
                          if (!element) {
                            dialogueInputRefs.current.delete(line.id)
                            return
                          }
                          dialogueInputRefs.current.set(line.id, element)
                        }}
                        type="text"
                        value={line.text}
                        onChange={(event) => handleDialogueText(line.id, event.target.value)}
                        aria-label={`セリフ ${index + 1} の本文`}
                        placeholder="……ん……"
                        spellCheck={false}
                        className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 text-[12px] leading-relaxed text-[var(--text-primary)] outline-none focus-visible:border-[var(--brand)]"
                      />
                      <button
                        type="button"
                        onClick={() => handleDialogueDemote(line)}
                        aria-label={`「${line.text}」を候補へ戻す`}
                        title="候補へ戻す"
                        className="mt-0.5 grid size-6 flex-none place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                      >
                        <Undo2 className="size-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDialogueRemove(line.id)}
                        aria-label={`「${line.text}」のセリフを削除`}
                        title="削除"
                        className="mt-0.5 grid size-6 flex-none place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </section>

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
          onInsertBelow={() => handleInsertBlockBelow(open)}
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
const MENU_HEIGHT = 300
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
  onInsertBelow,
  onSaveCandidate,
  onDelete,
}: {
  block: PromptBlock
  anchor: DOMRect
  onClose: () => void
  onChangeWeight: (weight: number) => void
  onDuplicate: () => void
  onInsertBelow: () => void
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
          onClick={onInsertBelow}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--line-strong)] px-2 text-xs text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          下に行を追加
        </button>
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
