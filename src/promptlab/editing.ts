/**
 * #120: チップ編集のデータモデルと下書きの保存。
 *
 * 型・weight の正規化・ロールの語彙・採用⇄候補の移動は #117 / #122 / #133 を正とし、
 * ここでは編集に必要な ID・並べ替え・下書き（localStorage）だけを扱う。
 * 候補ペインのデータは #133 の `useCandidateBoard` が持つ（ここには持たない）。
 */
import {
  normalizePromptChip,
  normalizePromptWeight,
  type PromptChip,
} from './composition'

/** 画面で並べ替えるための、チップ + 安定したキー。保存時は ID を落とす。 */
export type EditableChip = PromptChip & { id: string }

export type EditableDraft = {
  adopted: EditableChip[]
  /** #203: 直接編集モードの下書き（未指定はチップモード）。 */
  manual?: boolean
  /** #203: 直接編集した本文。改行・空行をそのまま保持する。 */
  raw?: string
}

const DRAFT_PREFIX = 'works-browser.promptlab-draft:'

let idCounter = 0

export function createChipId(): string {
  idCounter += 1
  return `chip-${Date.now().toString(36)}-${idCounter.toString(36)}`
}

export function toEditableChips(chips: readonly PromptChip[]): EditableChip[] {
  return chips.map((chip) => ({ ...chip, id: createChipId() }))
}

export function toPromptChips(chips: readonly EditableChip[]): PromptChip[] {
  return chips.map(({ text, role, weight }) => ({ text, role, weight }))
}

/** 並び順・weight まで含めた比較用の文字列。 */
export function chipSignature(chips: readonly PromptChip[]): string {
  return JSON.stringify(chips.map(({ text, role, weight }) => [text, role, weight]))
}

export function sameChips(a: readonly PromptChip[], b: readonly PromptChip[]): boolean {
  if (a.length !== b.length) return false
  return a.every((chip, index) => {
    const other = b[index]
    return (
      chip.text === other.text &&
      chip.role === other.role &&
      Math.abs(chip.weight - other.weight) < 0.001
    )
  })
}

/** 下書きが元のプロンプトと同じ状態か（「元に戻す」の有効判定に使う）。 */
export function isPromptDraftPristine(
  original: readonly PromptChip[],
  draft: EditableDraft,
): boolean {
  // #203: 直接編集モードなら、チップが同じでも下書き（本文）は未保存の変更。
  if (draft.manual === true) return false
  // チップへ戻した後も、直接編集した本文は下書きとして残す（再切替で復元）。
  if (typeof draft.raw === 'string' && draft.raw !== '') return false
  return sameChips(original, draft.adopted)
}

function pristineDraft(
  fallback: readonly PromptChip[],
  options: Pick<EditableDraft, 'manual' | 'raw'> = {},
): EditableDraft {
  return {
    adopted: toEditableChips(fallback),
    manual: options.manual === true,
    raw: typeof options.raw === 'string' ? options.raw : '',
  }
}

/* ------------------------------------------------------------------ reorder */

/**
 * `id` のチップを `index`（移動後の配列での位置）へ移す。
 * 範囲外は末尾 / 先頭に丸める。
 */
export function moveChipToIndex(
  chips: readonly EditableChip[],
  id: string,
  index: number,
): EditableChip[] {
  const from = chips.findIndex((chip) => chip.id === id)
  if (from < 0) return chips.slice()

  const next = chips.map((chip) => ({ ...chip }))
  const [chip] = next.splice(from, 1)
  const to = Math.max(0, Math.min(next.length, Math.trunc(index)))
  next.splice(to, 0, chip)
  return next
}

/** キーボード（Alt+↑↓）用。端では動かさず、同じ内容の配列を返す。 */
export function moveChipBy(
  chips: readonly EditableChip[],
  id: string,
  delta: number,
): EditableChip[] {
  const from = chips.findIndex((chip) => chip.id === id)
  if (from < 0) return chips.slice()
  const to = Math.max(0, Math.min(chips.length - 1, from + delta))
  if (to === from) return chips.slice()
  return moveChipToIndex(chips, id, to)
}

/**
 * ドラッグ＆ドロップ用。`targetId` のチップの前（`after === false`）または
 * 後ろ（`after === true`）へ移す。
 */
export function moveChipBeside(
  chips: readonly EditableChip[],
  id: string,
  targetId: string,
  after: boolean,
): EditableChip[] {
  if (id === targetId) return chips.slice()
  const from = chips.findIndex((chip) => chip.id === id)
  if (from < 0 || !chips.some((chip) => chip.id === targetId)) return chips.slice()

  const next = chips.map((chip) => ({ ...chip }))
  const [chip] = next.splice(from, 1)
  const targetIndex = next.findIndex((candidate) => candidate.id === targetId)
  if (targetIndex < 0) return chips.slice()
  next.splice(targetIndex + (after ? 1 : 0), 0, chip)
  return next
}

export function removeChip(chips: readonly EditableChip[], id: string): EditableChip[] {
  return chips.filter((chip) => chip.id !== id)
}

export function setChipWeight(
  chips: readonly EditableChip[],
  id: string,
  weight: number,
): EditableChip[] {
  const nextWeight = normalizePromptWeight(weight)
  return chips.map((chip) => (chip.id === id ? { ...chip, weight: nextWeight } : chip))
}

/* ------------------------------------------------------------------ storage */

function storage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    // プライベートモードなどで localStorage 自体が読めない環境でも動かす。
    return null
  }
}

export function promptDraftKey(draftId: string): string {
  return `${DRAFT_PREFIX}${draftId}`
}

/** そのキーの下書きが保存されているか（空の構成でも復元画面を出す判定に使う）。 */
export function hasPromptDraft(draftId: string): boolean {
  return storage()?.getItem(promptDraftKey(draftId)) !== null
}

function sanitizeChip(value: unknown, seen: Set<string>): EditableChip | null {
  const normalized = normalizePromptChip(value)
  if (!normalized) return null

  const record = value as { id?: unknown }
  let id = typeof record.id === 'string' && record.id.length > 0 ? record.id : ''
  if (!id || seen.has(id)) id = createChipId()
  seen.add(id)
  return { ...normalized, id }
}

function sanitizeChipList(value: unknown, seen: Set<string>): EditableChip[] | null {
  if (!Array.isArray(value)) return null
  const chips: EditableChip[] = []
  for (const entry of value) {
    const chip = sanitizeChip(entry, seen)
    // 壊れた要素が混ざっていたら、その下書きは使わない（元のプロンプトへ戻す）。
    if (!chip) return null
    chips.push(chip)
  }
  return chips
}

/** 保存済みの下書き。無い・壊れている場合は `fallback` を編集可能な形にして返す。 */
export function loadPromptDraft(
  draftId: string,
  fallback: readonly PromptChip[],
  options: Pick<EditableDraft, 'manual' | 'raw'> = {},
): EditableDraft {
  const fresh = () => pristineDraft(fallback, options)
  const raw = storage()?.getItem(promptDraftKey(draftId))
  if (!raw) return fresh()

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return fresh()
    const record = parsed as Record<string, unknown>
    const adopted = sanitizeChipList(record.adopted, new Set<string>())
    if (!adopted) return fresh()
    return {
      adopted,
      manual: record.manual === true,
      // #203: 改行・空行をそのまま復元する。
      raw: typeof record.raw === 'string' ? record.raw : '',
    }
  } catch {
    return fresh()
  }
}

/** 下書きを保存する。元と同じなら保存済みの下書きを消す（「元に戻す」の後始末）。 */
export function savePromptDraft(
  draftId: string,
  original: readonly PromptChip[],
  draft: EditableDraft,
): void {
  const store = storage()
  if (!store) return
  if (isPromptDraftPristine(original, draft)) {
    store.removeItem(promptDraftKey(draftId))
    return
  }
  try {
    store.setItem(
      promptDraftKey(draftId),
      JSON.stringify({
        version: 2,
        adopted: draft.adopted.map(({ id, text, role, weight }) => ({ id, text, role, weight })),
        manual: draft.manual === true,
        raw: typeof draft.raw === 'string' ? draft.raw : '',
        updatedAt: Date.now(),
      }),
    )
  } catch {
    // 容量超過などで保存できなくても編集は続けられる。
  }
}

export function clearPromptDraft(draftId: string): void {
  storage()?.removeItem(promptDraftKey(draftId))
}
