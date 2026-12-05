/**
 * #208 / #206: ブロック文書の下書き（localStorage）。
 *
 * チップ編集の下書き（`editing.ts`）と同じキーを使う。旧形式の
 * `{ adopted: [...] }` は 1 チップ = 1 ブロックとして読み込み、
 * 保存し直すときは `{ version: 3, blocks: [...], dialogue: [...] }` にする。
 *
 * #206: 台詞だけのブロックはセリフ枠（`dialogue`）へ振り分ける。
 * 空の本文も編集状態として保存する（空行の Backspace・追加直後のセリフ）。
 */
import {
  createBlockId,
  createDialogueId,
  isPromptRole,
  normalizeDialogueTime,
  normalizePromptWeight,
  splitDialogueFromBlocks,
  type PromptBlock,
  type PromptChip,
  type PromptDialogueLine,
} from './composition'
import { blocksEqual } from './blocks'
import { dialogueLinesEqual } from './dialogue'
import { promptDraftKey } from './editing'

export type PromptBlockDocument = {
  blocks: PromptBlock[]
  dialogue: PromptDialogueLine[]
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function sanitizeBlock(value: unknown, seen: Set<string>): PromptBlock | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as {
    id?: unknown
    text?: unknown
    role?: unknown
    enabled?: unknown
    weight?: unknown
  }
  if (typeof raw.text !== 'string') return null

  let id =
    typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : ''
  if (!id || seen.has(id)) id = createBlockId()
  seen.add(id)

  return {
    id,
    text: raw.text,
    role: isPromptRole(raw.role) ? raw.role : 'action',
    enabled: raw.enabled !== false,
    weight: normalizePromptWeight(raw.weight),
  }
}

function sanitizeBlockList(value: unknown): PromptBlock[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const blocks: PromptBlock[] = []
  for (const entry of value) {
    const block = sanitizeBlock(entry, seen)
    // 壊れた要素が混ざっていたら、その下書きは使わない（元へ戻す）。
    if (!block) return null
    blocks.push(block)
  }
  return blocks
}

/** 下書きでは本文が空のセリフ行も残す（追加直後の編集中の行）。 */
function sanitizeDialogueLine(
  value: unknown,
  seen: Set<string>,
): PromptDialogueLine | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as { id?: unknown; at?: unknown; text?: unknown }
  if (typeof raw.text !== 'string') return null
  let id =
    typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : ''
  if (!id || seen.has(id)) id = createDialogueId()
  seen.add(id)
  return {
    id,
    at: normalizeDialogueTime(raw.at) ?? '00:03.0',
    text: raw.text,
  }
}

function sanitizeDialogueList(value: unknown): PromptDialogueLine[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const lines: PromptDialogueLine[] = []
  for (const entry of value) {
    const line = sanitizeDialogueLine(entry, seen)
    if (line) lines.push(line)
  }
  return lines
}

/** 旧チップ形式の下書きを、1 チップ = 1 ブロックへ移行する。 */
function blocksFromLegacyChips(value: unknown): PromptBlock[] | null {
  if (!Array.isArray(value)) return null
  const seen = new Set<string>()
  const blocks: PromptBlock[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null
    const raw = entry as {
      id?: unknown
      text?: unknown
      role?: unknown
      weight?: unknown
    }
    if (typeof raw.text !== 'string') return null
    const text = raw.text.trim()
    if (!text) continue
    let id =
      typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : ''
    if (!id || seen.has(id)) id = createBlockId()
    seen.add(id)
    blocks.push({
      id,
      text,
      role: isPromptRole(raw.role) ? raw.role : 'action',
      enabled: true,
      weight: normalizePromptWeight(raw.weight),
    })
  }
  return blocks
}

function fallbackDocument(
  fallbackBlocks: readonly PromptBlock[],
  fallbackDialogue: readonly PromptDialogueLine[],
): PromptBlockDocument {
  return {
    blocks: fallbackBlocks.map((block) => ({ ...block })),
    dialogue: fallbackDialogue.map((line) => ({ ...line })),
  }
}

/** 保存済みの下書き（本文 + セリフ）。無い・壊れている場合は `fallback`。 */
export function loadBlockDocument(
  draftId: string,
  fallbackBlocks: readonly PromptBlock[],
  fallbackDialogue: readonly PromptDialogueLine[] = [],
): PromptBlockDocument {
  const fallback = fallbackDocument(fallbackBlocks, fallbackDialogue)
  const raw = storage()?.getItem(promptDraftKey(draftId))
  if (!raw) return fallback

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return fallback
    const record = parsed as {
      blocks?: unknown
      adopted?: unknown
      dialogue?: unknown
    }
    const blocks = Array.isArray(record.blocks)
      ? sanitizeBlockList(record.blocks)
      : blocksFromLegacyChips(record.adopted)
    if (!blocks) return fallback
    // #206: `dialogue` を持たない旧下書きは、台詞だけのブロックを移行する。
    if (Array.isArray(record.dialogue)) {
      return { blocks, dialogue: sanitizeDialogueList(record.dialogue) }
    }
    const migrated = splitDialogueFromBlocks(blocks)
    return { blocks: migrated.blocks, dialogue: migrated.dialogue }
  } catch {
    return fallback
  }
}

/** 下書き（本文 + セリフ）を保存する。元と同じならキーを消す。 */
export function saveBlockDocument(
  draftId: string,
  original: PromptBlockDocument,
  document: PromptBlockDocument,
): void {
  const store = storage()
  if (!store) return
  if (
    blocksEqual(original.blocks, document.blocks) &&
    dialogueLinesEqual(original.dialogue, document.dialogue)
  ) {
    store.removeItem(promptDraftKey(draftId))
    return
  }
  try {
    store.setItem(
      promptDraftKey(draftId),
      JSON.stringify({
        version: 3,
        blocks: document.blocks.map(({ id, text, role, enabled, weight }) => ({
          id,
          text,
          role,
          enabled,
          weight,
        })),
        dialogue: document.dialogue.map(({ id, at, text }) => ({ id, at, text })),
        updatedAt: Date.now(),
      }),
    )
  } catch {
    // 容量超過などで保存できなくても編集は続けられる。
  }
}

/** 旧チップ形式の下書きがあるか（移行の確認に使う）。 */
export function isLegacyChipDraft(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const record = value as { blocks?: unknown; adopted?: unknown }
  return !Array.isArray(record.blocks) && Array.isArray(record.adopted)
}

/** 本文だけを読む旧 API（#208 のテスト・呼び出し互換）。 */
export function loadBlockDraft(
  draftId: string,
  fallback: readonly PromptBlock[],
): PromptBlock[] {
  return loadBlockDocument(draftId, fallback).blocks
}

/** 本文だけを保存する旧 API（セリフは空として扱う）。 */
export function saveBlockDraft(
  draftId: string,
  original: readonly PromptBlock[],
  blocks: readonly PromptBlock[],
): void {
  saveBlockDocument(
    draftId,
    { blocks: [...original], dialogue: [] },
    { blocks: [...blocks], dialogue: [] },
  )
}

/** 型の再エクスポート（呼び出し側の import を短くする）。 */
export type { PromptBlock, PromptChip, PromptDialogueLine }
