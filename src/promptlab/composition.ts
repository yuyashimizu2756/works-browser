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

/** 画面の「採用 / ネガティブ」2 列ぶんの構成。候補は保存しない。 */
export type PromptComposition = {
  adopted: PromptChip[]
  negative: PromptChip[]
  /**
   * #203: `true` なら生成に `raw` をそのまま使う（チップは下書きとして残す）。
   * 生成する文字列は `effectivePrompt.ts` の `effectivePositivePrompt` だけで決める。
   */
  manual: boolean
  /**
   * #203: 直接編集した本文。改行・空行をそのまま保持する（trim しない）。
   * `manual === false` のときも下書きとして残す（チップへ戻してから再切替で復元）。
   */
  raw: string
}

export const MIN_PROMPT_WEIGHT = 0.5
export const MAX_PROMPT_WEIGHT = 1.5
export const DEFAULT_PROMPT_WEIGHT = 1

export const EMPTY_PROMPT_COMPOSITION: PromptComposition = {
  adopted: [],
  negative: [],
  manual: false,
  raw: '',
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
  const raw = value as Partial<Record<keyof PromptComposition, unknown>>
  return {
    adopted: normalizePromptChipList(raw.adopted),
    negative: normalizePromptChipList(raw.negative),
    // #203: 旧データ（manual / raw 無し）はチップモード。
    manual: raw.manual === true,
    raw: typeof raw.raw === 'string' ? raw.raw : '',
  }
}

/** ブクマの実体と画面の編集中状態が同じオブジェクトを指さないよう、必ず複製する。 */
export function clonePromptComposition(composition: PromptComposition): PromptComposition {
  return {
    adopted: composition.adopted.map((chip) => ({ ...chip })),
    negative: composition.negative.map((chip) => ({ ...chip })),
    manual: composition.manual,
    raw: composition.raw,
  }
}

/** 構成が空か（採用もネガティブも無く、直接編集の本文も無い）。 */
export function isEmptyPromptComposition(composition: PromptComposition): boolean {
  return (
    composition.adopted.length === 0 &&
    composition.negative.length === 0 &&
    composition.raw.trim() === ''
  )
}

/**
 * #155: 生成時のプロンプト（`prompts/<id>.txt`）を画面の構成へ戻す。
 *
 * 行単位で 1 チップにする（改行・空行は畳む）。生成時と同じ本文を
 * そのまま編集・再生成できるようにするのが目的で、ロールは推定しない。
 *
 * #169: 履歴からはネガティブも戻せる。保存時は `, ` で連結しているので、
 * カンマ区切りの 1 行をネガティブのチップにする（本文は変えない）。
 */
export function promptCompositionFromText(
  text: string,
  negative = '',
): PromptComposition {
  const adopted: PromptChip[] = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ text: line, role: 'action', weight: DEFAULT_PROMPT_WEIGHT }))
  const negativeChips: PromptChip[] = negative
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({ text: part, role: 'action', weight: DEFAULT_PROMPT_WEIGHT }))
  return { adopted, negative: negativeChips, manual: false, raw: '' }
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

/**
 * 2 つの構成が同じ内容か。並び順・weight まで含めて比較する
 * （「復元して再生成しても内容が一致する」の判定に使う）。
 */
export function promptCompositionsEqual(
  a: PromptComposition,
  b: PromptComposition,
): boolean {
  return (
    a.manual === b.manual &&
    a.raw === b.raw &&
    chipsEqual(a.adopted, b.adopted) &&
    chipsEqual(a.negative, b.negative)
  )
}

/** 安定した比較用の文字列。テストと「未保存の変更」表示に使う。 */
export function promptCompositionSignature(composition: PromptComposition): string {
  const normalized = normalizePromptComposition(composition)
  return JSON.stringify({
    adopted: normalized.adopted.map(({ text, role, weight }) => [text, role, weight]),
    negative: normalized.negative.map(({ text, role, weight }) => [text, role, weight]),
    manual: normalized.manual,
    raw: normalized.raw,
  })
}

/** 表示用。1.0 は `1`、1.25 は `1.25` にする。 */
export function formatPromptWeight(weight: number): string {
  const value = normalizePromptWeight(weight)
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '')
}
