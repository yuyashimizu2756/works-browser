/**
 * #208: ブロック文書の下書き（localStorage）。
 *
 * チップ編集の下書き（`editing.ts`）と同じキーを使う。旧形式の
 * `{ adopted: [...] }` は 1 チップ = 1 ブロックとして読み込み、
 * 保存し直すときは `{ version: 2, blocks: [...] }` にする。
 *
 * 空の本文も編集状態として保存する（空行の Backspace で結合できる）。
 */
import {
  createBlockId,
  isPromptRole,
  normalizePromptWeight,
  type PromptBlock,
  type PromptChip,
} from './composition'
import { blocksEqual } from './blocks'
import { promptDraftKey } from './editing'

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

function fallbackBlocks(fallback: readonly PromptBlock[]): PromptBlock[] {
  return fallback.map((block) => ({ ...block }))
}

/** 保存済みの下書き。無い・壊れている場合は `fallback` を複製して返す。 */
export function loadBlockDraft(
  draftId: string,
  fallback: readonly PromptBlock[],
): PromptBlock[] {
  const raw = storage()?.getItem(promptDraftKey(draftId))
  if (!raw) return fallbackBlocks(fallback)

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return fallbackBlocks(fallback)
    const record = parsed as { blocks?: unknown; adopted?: unknown }
    const blocks = Array.isArray(record.blocks)
      ? sanitizeBlockList(record.blocks)
      : blocksFromLegacyChips(record.adopted)
    return blocks ?? fallbackBlocks(fallback)
  } catch {
    return fallbackBlocks(fallback)
  }
}

/** 下書きを保存する。元と同じなら保存キーを消す（「元に戻す」の後始末）。 */
export function saveBlockDraft(
  draftId: string,
  original: readonly PromptBlock[],
  blocks: readonly PromptBlock[],
): void {
  const store = storage()
  if (!store) return
  if (blocksEqual(original, blocks)) {
    store.removeItem(promptDraftKey(draftId))
    return
  }
  try {
    store.setItem(
      promptDraftKey(draftId),
      JSON.stringify({
        version: 2,
        blocks: blocks.map(({ id, text, role, enabled, weight }) => ({
          id,
          text,
          role,
          enabled,
          weight,
        })),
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

/** 型の再エクスポート（呼び出し側の import を短くする）。 */
export type { PromptBlock, PromptChip }
