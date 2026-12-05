/**
 * #208: プロンプトの「ブロック文書」を操作する純関数。
 *
 * 構成（`PromptComposition.blocks`）は 1 文 = 1 ブロックで、本文の順序が
 * そのまま生成プロンプトの順序になる。ここでは分割・結合・並べ替えと、
 * ブロックから生成用テキストを作る処理だけを扱う（React には依存しない）。
 *
 * データ型・正規化は `composition.ts` を正とする。
 */
import {
  createBlockId,
  normalizePromptWeight,
  splitPromptSentences,
  type PromptBlock,
  type PromptComposition,
  type PromptRole,
} from './composition'
import { dialoguePromptText } from './dialogue'
import { buildPositivePrompt, wrapWeight } from './weight'

export type BlockFocus = {
  id: string
  /** フォーカス後に置くキャレット位置（先頭からの文字数）。 */
  offset: number
}

export type BlockEditResult = {
  blocks: PromptBlock[]
  focus: BlockFocus
}

let localIdCounter = 0

/** 新規ブロックの ID。保存はしないので、衝突しなければよい。 */
export function createEditableBlockId(): string {
  localIdCounter += 1
  return `b-${Date.now().toString(36)}-${localIdCounter.toString(36)}`
}

export type NewBlockInput = {
  text?: string
  role?: PromptRole
  enabled?: boolean
  weight?: number
  id?: string
}

/** 1 ブロックを作る（本文が空でもよい＝編集中の空行）。 */
export function createBlock(input: NewBlockInput = {}): PromptBlock {
  return {
    id: input.id ?? createEditableBlockId(),
    text: input.text ?? '',
    role: input.role ?? 'action',
    enabled: input.enabled ?? true,
    weight: normalizePromptWeight(input.weight),
  }
}

/** 本文の文書をブロック列にする（読み込んだクリップ・貼り付け用）。 */
export function blocksFromText(text: string, role: PromptRole = 'action'): PromptBlock[] {
  return splitPromptSentences(text).map((sentence) => createBlock({ text: sentence, role }))
}

function indexOfId(blocks: readonly PromptBlock[], id: string): number {
  return blocks.findIndex((block) => block.id === id)
}

function cloneBlocks(blocks: readonly PromptBlock[]): PromptBlock[] {
  return blocks.map((block) => ({ ...block }))
}

/* -------------------------------------------------------------------- 編集 */

export function updateBlockText(
  blocks: readonly PromptBlock[],
  id: string,
  text: string,
): PromptBlock[] {
  return blocks.map((block) => (block.id === id ? { ...block, text } : block))
}

export function setBlockEnabled(
  blocks: readonly PromptBlock[],
  id: string,
  enabled: boolean,
): PromptBlock[] {
  return blocks.map((block) => (block.id === id ? { ...block, enabled } : block))
}

export function toggleBlockEnabled(
  blocks: readonly PromptBlock[],
  id: string,
): PromptBlock[] {
  return blocks.map((block) =>
    block.id === id ? { ...block, enabled: !block.enabled } : block,
  )
}

export function setBlockWeight(
  blocks: readonly PromptBlock[],
  id: string,
  weight: number,
): PromptBlock[] {
  return blocks.map((block) =>
    block.id === id ? { ...block, weight: normalizePromptWeight(weight) } : block,
  )
}

/** ブロックを削除する。空配列になってもよい。 */
export function removeBlock(blocks: readonly PromptBlock[], id: string): PromptBlock[] {
  return blocks.filter((block) => block.id !== id)
}

/** 複製して元のすぐ後ろへ置く。同じ本文・ロール・weight・有効状態を引き継ぐ。 */
export function duplicateBlock(
  blocks: readonly PromptBlock[],
  id: string,
): { blocks: PromptBlock[]; block: PromptBlock | null } {
  const index = indexOfId(blocks, id)
  if (index < 0) return { blocks: cloneBlocks(blocks), block: null }
  const source = blocks[index]
  const copy: PromptBlock = { ...source, id: createEditableBlockId() }
  const next = cloneBlocks(blocks)
  next.splice(index + 1, 0, copy)
  return { blocks: next, block: copy }
}

/**
 * `index`（挿入後の位置）へ 1 ブロックを差し込む。
 * 範囲外は先頭 / 末尾に丸める。
 */
export function insertBlockAt(
  blocks: readonly PromptBlock[],
  index: number,
  input: NewBlockInput = {},
): { blocks: PromptBlock[]; block: PromptBlock } {
  const block = createBlock(input)
  const next = cloneBlocks(blocks)
  const to = Math.max(0, Math.min(next.length, Math.trunc(index)))
  next.splice(to, 0, block)
  return { blocks: next, block }
}

/** カーソル位置で 1 ブロックを 2 つに割る。後半へフォーカスを移す。 */
export function splitBlock(
  blocks: readonly PromptBlock[],
  id: string,
  offset: number,
): BlockEditResult | null {
  const index = indexOfId(blocks, id)
  if (index < 0) return null
  const block = blocks[index]
  const at = Math.max(0, Math.min(block.text.length, Math.trunc(offset)))
  const left = block.text.slice(0, at).trimEnd()
  const right = block.text.slice(at).trimStart()
  const next = cloneBlocks(blocks)
  next[index] = { ...block, text: left }
  const created: PromptBlock = {
    ...block,
    id: createEditableBlockId(),
    text: right,
  }
  next.splice(index + 1, 0, created)
  return { blocks: next, focus: { id: created.id, offset: 0 } }
}

/**
 * 空行の Backspace で前の行と結合する。前が無ければ何もしない（`null`）。
 * 現在のブロックに本文があれば、そのまま連結する。
 */
export function mergeBlockIntoPrevious(
  blocks: readonly PromptBlock[],
  id: string,
): BlockEditResult | null {
  const index = indexOfId(blocks, id)
  if (index <= 0) return null
  const previous = blocks[index - 1]
  const current = blocks[index]
  const mergedText =
    current.text.trim().length === 0 ? previous.text : previous.text + current.text
  const next = cloneBlocks(blocks)
  next[index - 1] = { ...previous, text: mergedText }
  next.splice(index, 1)
  return {
    blocks: next,
    focus: { id: previous.id, offset: mergedText.length },
  }
}

/* ------------------------------------------------------------------ 並べ替え */

/** `id` のブロックを `index`（移動後の配列での位置）へ移す。 */
export function moveBlockToIndex(
  blocks: readonly PromptBlock[],
  id: string,
  index: number,
): PromptBlock[] {
  const from = indexOfId(blocks, id)
  if (from < 0) return cloneBlocks(blocks)
  const next = cloneBlocks(blocks)
  const [block] = next.splice(from, 1)
  const to = Math.max(0, Math.min(next.length, Math.trunc(index)))
  next.splice(to, 0, block)
  return next
}

/** キーボード（Alt+↑↓）用。端では動かさない。 */
export function moveBlockBy(
  blocks: readonly PromptBlock[],
  id: string,
  delta: number,
): PromptBlock[] {
  const from = indexOfId(blocks, id)
  if (from < 0) return cloneBlocks(blocks)
  const to = Math.max(0, Math.min(blocks.length - 1, from + delta))
  if (to === from) return cloneBlocks(blocks)
  return moveBlockToIndex(blocks, id, to)
}

/** ドラッグ用。`targetId` の前（`after === false`）または後ろへ移す。 */
export function moveBlockBeside(
  blocks: readonly PromptBlock[],
  id: string,
  targetId: string,
  after: boolean,
): PromptBlock[] {
  if (id === targetId) return cloneBlocks(blocks)
  const from = indexOfId(blocks, id)
  if (from < 0 || !blocks.some((block) => block.id === targetId)) {
    return cloneBlocks(blocks)
  }
  const next = cloneBlocks(blocks)
  const [block] = next.splice(from, 1)
  const targetIndex = next.findIndex((candidate) => candidate.id === targetId)
  if (targetIndex < 0) return cloneBlocks(blocks)
  next.splice(targetIndex + (after ? 1 : 0), 0, block)
  return next
}

/* ---------------------------------------------------------------- 生成本文 */

/**
 * 有効なブロックを本文順に 1 スペースでつなぐ（#208 の `effectivePrompt`）。
 * 無効なブロック・空ブロックは含めない。weight は既存の括弧記法に従う。
 */
export function effectivePromptText(blocks: readonly PromptBlock[]): string {
  return blocks
    .filter((block) => block.enabled && block.text.trim().length > 0)
    .map((block) => wrapWeight({ text: block.text.trim(), weight: block.weight }))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** ネガティブを `Avoid:` 行にした、コピー・確認用の全文。 */
export function effectivePrompt(composition: PromptComposition): string {
  const positive = effectivePositivePrompt(composition)
  const negative = composition.negative
    .map((chip) => chip.text.trim())
    .filter(Boolean)
    .join(', ')
  return negative ? `${positive}\nAvoid: ${negative}`.trim() : positive
}

/**
 * 生成 API に渡すポジティブ本文（`Avoid:` は含めない）。
 * #206: セリフは本文の末尾へ時刻順に付加する（視覚ブロックには混ぜない）。
 */
export function effectivePositivePrompt(composition: PromptComposition): string {
  const body = composition.blocks
    ? effectivePromptText(composition.blocks)
    : buildPositivePrompt(composition.adopted)
  const dialogue = dialoguePromptText(composition.dialogue ?? [])
  return [body, dialogue].filter((part) => part.trim().length > 0).join('\n')
}

/* ---------------------------------------------------------------- 比較 */

/** 並び・本文・ロール・weight・有効状態の比較（ID は無視）。 */
export function blocksEqual(
  a: readonly PromptBlock[],
  b: readonly PromptBlock[],
): boolean {
  if (a.length !== b.length) return false
  return a.every((block, index) => {
    const other = b[index]
    return (
      block.text === other.text &&
      block.role === other.role &&
      block.weight === other.weight &&
      block.enabled === other.enabled
    )
  })
}

/** 下書き保存用の比較文字列。 */
export function blocksSignature(blocks: readonly PromptBlock[]): string {
  return JSON.stringify(
    blocks.map(({ text, role, weight, enabled }) => [text, role, weight, enabled]),
  )
}

export { createBlockId }
