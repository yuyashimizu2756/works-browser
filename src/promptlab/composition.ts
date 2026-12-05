/**
 * プロンプト工房の「現在の構成」（#122）。
 *
 * 採用チップとネガティブチップを、表示に必要な最小限の形で持つ。
 * 並び順がプロンプトの意味を持つため、配列の順序をそのまま保存・復元する。
 *
 * ここは **保存・復元の形だけ** を定義する。チップの並べ替えや weight の
 * 編集 UI は #120 の担当で、この型へ読み書きする形に揃えてもらう。
 */

/** `src-tauri/src/promptlab/chunk.rs` の `Role` と同じ語彙。 */
export const PROMPT_ROLES = [
  'identity',
  'camera',
  'style',
  'light',
  'dialogue',
  'audio',
  'action',
] as const

export type PromptRole = (typeof PROMPT_ROLES)[number]

/** チップ 1 枚。`text` は前後の空白を落とした本文、`weight` は 0.5–1.5。 */
export type PromptChip = {
  text: string
  role: PromptRole
  weight: number
}

/**
 * #208: 本文の 1 文ぶんのブロック。
 *
 * 保存する構成はこちらが正で、`adopted` は「有効なブロックをチップにした
 * もの」を後方互換のために持つ（lint / ブクマ / 生成はそのまま使える）。
 * `id` は画面の並べ替え・分割・結合のキーで、保存時の比較には使わない。
 */
export type PromptBlock = {
  id: string
  text: string
  role: PromptRole
  enabled: boolean
  weight: number
}

/** 画面の「採用 / ネガティブ」2 列ぶんの構成。候補は保存しない。 */
export type PromptComposition = {
  adopted: PromptChip[]
  negative: PromptChip[]
  /**
   * #208: 本文のブロック。未指定の旧データは `adopted` から
   * `blocksFromChips` で 1 チップ = 1 ブロックに移行する。
   */
  blocks?: PromptBlock[]
}

export const MIN_PROMPT_WEIGHT = 0.5
export const MAX_PROMPT_WEIGHT = 1.5
export const DEFAULT_PROMPT_WEIGHT = 1

export const EMPTY_PROMPT_COMPOSITION: PromptComposition = {
  adopted: [],
  negative: [],
}

/** 入力値をロールとして扱えるか。未知の値は `action` に丸める。 */
export function isPromptRole(value: unknown): value is PromptRole {
  return typeof value === 'string' && (PROMPT_ROLES as readonly string[]).includes(value)
}

/**
 * weight を 0.5–1.5 に丸める。数値でない / 有限でない値は 1.0。
 * 表示と再生成で同じ値になるよう、小数第 2 位までに揃える。
 */
export function normalizePromptWeight(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_PROMPT_WEIGHT
  const clamped = Math.min(MAX_PROMPT_WEIGHT, Math.max(MIN_PROMPT_WEIGHT, value))
  return Math.round(clamped * 100) / 100
}

/** チップ 1 枚を検証して複製する。本文が空なら `null`（保存しない）。 */
export function normalizePromptChip(value: unknown): PromptChip | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Record<keyof PromptChip, unknown>>
  if (typeof raw.text !== 'string') return null
  const text = raw.text.trim()
  if (!text) return null
  return {
    text,
    role: isPromptRole(raw.role) ? raw.role : 'action',
    weight: normalizePromptWeight(raw.weight),
  }
}

/* ------------------------------------------------------------------ blocks */

let blockIdCounter = 0

/** ブロックの安定キー。保存はしない（読み込み時に振り直してよい）。 */
export function createBlockId(): string {
  blockIdCounter += 1
  return `blk-${Date.now().toString(36)}-${blockIdCounter.toString(36)}`
}

/**
 * 保存値・IPC 応答の 1 ブロックを検証する。本文が空なら `null`。
 * 前後の空白は落とす（本文の途中の改行・空白はそのまま残す）。
 */
export function normalizePromptBlock(value: unknown): PromptBlock | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Record<keyof PromptBlock, unknown>>
  if (typeof raw.text !== 'string') return null
  const text = raw.text.trim()
  if (!text) return null
  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : createBlockId()
  return {
    id,
    text,
    role: isPromptRole(raw.role) ? raw.role : 'action',
    enabled: raw.enabled !== false,
    weight: normalizePromptWeight(raw.weight),
  }
}

/** 旧データのチップを、1 チップ = 1 ブロックとして本文の文書へ移行する（#208）。 */
export function blocksFromChips(chips: readonly PromptChip[]): PromptBlock[] {
  return chips
    .filter((chip) => chip.text.trim().length > 0)
    .map((chip) => ({
      id: createBlockId(),
      text: chip.text.trim(),
      role: chip.role,
      enabled: true,
      weight: normalizePromptWeight(chip.weight),
    }))
}

/** 有効なブロックだけをチップにする（lint / 生成 / 旧 UI との橋渡し）。 */
export function chipsFromBlocks(blocks: readonly PromptBlock[]): PromptChip[] {
  return blocks
    .filter((block) => block.enabled && block.text.trim().length > 0)
    .map((block) => ({
      text: block.text.trim(),
      role: block.role,
      weight: normalizePromptWeight(block.weight),
    }))
}

/**
 * 構成のブロックを返す。`blocks` が無い旧構成はチップから移行する。
 * 呼ぶたびに ID が変わるため、画面状態では `materializePromptComposition` を使う。
 */
export function promptBlocks(composition: PromptComposition): PromptBlock[] {
  return composition.blocks ?? blocksFromChips(composition.adopted)
}

/** ブロックを正にして `adopted`（有効分のチップ）を揃えた構成を返す。 */
export function withPromptBlocks(
  composition: PromptComposition,
  blocks: readonly PromptBlock[],
): PromptComposition {
  const nextBlocks = blocks.map((block) => ({ ...block }))
  return {
    adopted: chipsFromBlocks(nextBlocks),
    negative: composition.negative.map((chip) => ({ ...chip })),
    blocks: nextBlocks,
  }
}

/** 旧構成にも必ず `blocks` を持たせる（画面の初期状態・復元用）。 */
export function materializePromptComposition(value: unknown): PromptComposition {
  const normalized = normalizePromptComposition(value)
  if (normalized.blocks) return normalized
  return withPromptBlocks(normalized, blocksFromChips(normalized.adopted))
}

/**
 * 読み込んだクリップ・履歴の本文を文単位に分ける（#208）。
 *
 * - 改行は文の区切り
 * - 英文明の `.` `!` `?` は後ろに空白があるときだけ区切る（`1.25` を割らない）
 * - 日本語の `。` `！` `？` は空白が無くても区切る
 *
 * 返すのは前後の空白を落とした、空でない文だけ。
 */
export function splitPromptSentences(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const english = trimmed.split(/(?<=[.!?])\s+/)
    for (const part of english) {
      const japanese = part.split(/(?<=[。！？])/)
      for (const sentence of japanese) {
        const value = sentence.trim()
        if (value) out.push(value)
      }
    }
  }
  return out
}

function normalizePromptChipList(value: unknown): PromptChip[] {
  if (!Array.isArray(value)) return []
  const out: PromptChip[] = []
  for (const item of value) {
    const chip = normalizePromptChip(item)
    if (chip) out.push(chip)
  }
  return out
}

/** 保存値・IPC 応答を、現在の構成の形へ丸める。 */
export function normalizePromptComposition(value: unknown): PromptComposition {
  if (!value || typeof value !== 'object') return clonePromptComposition(EMPTY_PROMPT_COMPOSITION)
  const raw = value as { adopted?: unknown; negative?: unknown; blocks?: unknown }
  const negative = normalizePromptChipList(raw.negative)
  // #208: `blocks` があるときは、有効なブロックを正として `adopted` を揃える。
  if (Array.isArray(raw.blocks)) {
    const blocks = normalizePromptBlockList(raw.blocks)
    if (blocks) {
      return { adopted: chipsFromBlocks(blocks), negative, blocks }
    }
  }
  return {
    adopted: normalizePromptChipList(raw.adopted),
    negative,
  }
}

function normalizePromptBlockList(value: readonly unknown[]): PromptBlock[] | null {
  const blocks: PromptBlock[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const block = normalizePromptBlock(item)
    if (!block) continue
    if (seen.has(block.id)) block.id = createBlockId()
    seen.add(block.id)
    blocks.push(block)
  }
  return blocks
}

/** ブクマの実体と画面の編集中状態が同じオブジェクトを指さないよう、必ず複製する。 */
export function clonePromptComposition(composition: PromptComposition): PromptComposition {
  return {
    adopted: composition.adopted.map((chip) => ({ ...chip })),
    negative: composition.negative.map((chip) => ({ ...chip })),
    ...(composition.blocks
      ? { blocks: composition.blocks.map((block) => ({ ...block })) }
      : {}),
  }
}

/** 構成が空か（有効なブロックもネガティブも無い）。 */
export function isEmptyPromptComposition(composition: PromptComposition): boolean {
  return promptBlocks(composition).length === 0 && composition.negative.length === 0
}

/**
 * #155: 生成時のプロンプト（`prompts/<id>.txt`）を画面の構成へ戻す。
 *
 * #208: 行ではなく**文単位**でブロックにする（改行・空行は畳む）。
 * 生成時と同じ本文をそのまま編集・再生成できるようにするのが目的で、
 * ロールは推定しない。
 *
 * #169: 履歴からはネガティブも戻せる。保存時は `, ` で連結しているので、
 * カンマ区切りの 1 行をネガティブのチップにする（本文は変えない）。
 */
export function promptCompositionFromText(
  text: string,
  negative = '',
): PromptComposition {
  const blocks: PromptBlock[] = splitPromptSentences(text).map((sentence) => ({
    id: createBlockId(),
    text: sentence,
    role: 'action',
    enabled: true,
    weight: DEFAULT_PROMPT_WEIGHT,
  }))
  const negativeChips: PromptChip[] = negative
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({ text: part, role: 'action', weight: DEFAULT_PROMPT_WEIGHT }))
  return {
    adopted: chipsFromBlocks(blocks),
    negative: negativeChips,
    blocks,
  }
}

function chipsEqual(a: readonly PromptChip[], b: readonly PromptChip[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (chip, index) =>
      chip.text === b[index].text &&
      chip.role === b[index].role &&
      chip.weight === b[index].weight,
  )
}

function blocksEqualForCompare(a: readonly PromptBlock[], b: readonly PromptBlock[]): boolean {
  if (a.length !== b.length) return false
  return a.every((block, index) => {
    const other = b[index]
    return (
      block.text.trim() === other.text.trim() &&
      block.role === other.role &&
      block.weight === other.weight &&
      block.enabled === other.enabled
    )
  })
}

/**
 * 2 つの構成が同じ内容か。並び順・weight・有効 / 無効まで含めて比較する
 * （「復元して再生成しても内容が一致する」の判定に使う）。
 */
export function promptCompositionsEqual(
  a: PromptComposition,
  b: PromptComposition,
): boolean {
  return (
    blocksEqualForCompare(promptBlocks(a), promptBlocks(b)) &&
    chipsEqual(a.negative, b.negative)
  )
}

/** 安定した比較用の文字列。テストと「未保存の変更」表示に使う。 */
export function promptCompositionSignature(composition: PromptComposition): string {
  const normalized = normalizePromptComposition(composition)
  return JSON.stringify({
    blocks: promptBlocks(normalized).map(({ text, role, weight, enabled }) => [
      text,
      role,
      weight,
      enabled,
    ]),
    negative: normalized.negative.map(({ text, role, weight }) => [text, role, weight]),
  })
}

/** 表示用。1.0 は `1`、1.25 は `1.25` にする。 */
export function formatPromptWeight(weight: number): string {
  const value = normalizePromptWeight(weight)
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '')
}
