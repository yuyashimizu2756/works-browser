/**
 * #120: チップ編集のデータモデルと下書きの保存。
 *
 * 画面の状態（並び順・weight・採用⇄候補）はクリップ単位で `localStorage` に残す。
 * 実 DB（#118 の `pl_chunks` / `pl_bookmarks`）が入るまでは、プロトタイプと同じく
 * 下書きを localStorage に持つ。ストアを差し替えるときはこのファイルの
 * load / save だけを Tauri コマンドへ置き換える。
 *
 * 並べ替えなどの操作は React に依存しない純関数にしてテストで固定する。
 */
import { clampWeight } from './weight'
import { isPromptRole } from './roles'
import type { PromptRole } from './roles'

export type PromptChip = {
  id: string
  text: string
  role: PromptRole
  weight: number
}

/** 左ペインに並ぶクリップ（#116 の走査結果をこの形で受け取る）。 */
export type PromptClip = {
  id: string
  batch: string
  name: string
  chunks: PromptChip[]
}

export type PromptDraft = {
  adopted: PromptChip[]
  candidates: PromptChip[]
}

export type PromptBookmark = {
  id: string
  name: string
  clipId: string
  clipName: string
  chunks: Array<Pick<PromptChip, 'text' | 'role' | 'weight'>>
  createdAt: number
}

const DRAFT_PREFIX = 'works-browser.promptlab.draft.v1:'
const BOOKMARK_KEY = 'works-browser.promptlab.bookmarks.v1'

let idCounter = 0

/** チップの一意 ID。保存済みの ID があればそれを使う。 */
export function createChipId(): string {
  idCounter += 1
  return `chip-${Date.now().toString(36)}-${idCounter.toString(36)}`
}

export function cloneChips(chips: readonly PromptChip[]): PromptChip[] {
  return chips.map((chip) => ({ ...chip }))
}

/** 同じ内容・同じ並びか（ID は比較しない）。「元に戻す」の有効判定に使う。 */
export function sameChipOrder(
  a: readonly PromptChip[],
  b: readonly PromptChip[],
): boolean {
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

function pristineDraft(clip: PromptClip): PromptDraft {
  return { adopted: cloneChips(clip.chunks), candidates: [] }
}

/** 下書きが元のクリップと同じ状態か。 */
export function isPromptDraftPristine(clip: PromptClip, draft: PromptDraft): boolean {
  return draft.candidates.length === 0 && sameChipOrder(clip.chunks, draft.adopted)
}

/* ------------------------------------------------------------------ reorder */

/**
 * `id` のチップを `index`（移動後の配列での位置）へ移す。
 * 範囲外は末尾 / 先頭に丸める。
 */
export function moveChipToIndex(
  chips: readonly PromptChip[],
  id: string,
  index: number,
): PromptChip[] {
  const from = chips.findIndex((chip) => chip.id === id)
  if (from < 0) return cloneChips(chips)

  const next = cloneChips(chips)
  const [chip] = next.splice(from, 1)
  const to = Math.max(0, Math.min(next.length, Math.trunc(index)))
  next.splice(to, 0, chip)
  return next
}

/** キーボード（Alt+↑↓）用。端では動かさず、同じ配列を返す。 */
export function moveChipBy(
  chips: readonly PromptChip[],
  id: string,
  delta: number,
): PromptChip[] {
  const from = chips.findIndex((chip) => chip.id === id)
  if (from < 0) return chips as PromptChip[]
  const to = Math.max(0, Math.min(chips.length - 1, from + delta))
  if (to === from) return chips as PromptChip[]
  return moveChipToIndex(chips, id, to)
}

/**
 * ドラッグ＆ドロップ用。`targetId` のチップの前（`after === false`）または
 * 後ろ（`after === true`）へ移す。
 */
export function moveChipBeside(
  chips: readonly PromptChip[],
  id: string,
  targetId: string,
  after: boolean,
): PromptChip[] {
  if (id === targetId) return chips as PromptChip[]
  const from = chips.findIndex((chip) => chip.id === id)
  const target = chips.findIndex((chip) => chip.id === targetId)
  if (from < 0 || target < 0) return chips as PromptChip[]

  const next = cloneChips(chips)
  const [chip] = next.splice(from, 1)
  // 取り除いたぶん、後ろにある target の位置が 1 つ手前になる。
  const targetIndex = next.findIndex((candidate) => candidate.id === targetId)
  if (targetIndex < 0) return chips as PromptChip[]
  next.splice(targetIndex + (after ? 1 : 0), 0, chip)
  return next
}

export function removeChip(chips: readonly PromptChip[], id: string): PromptChip[] {
  const next = chips.filter((chip) => chip.id !== id)
  return next.length === chips.length ? (chips as PromptChip[]) : next
}

export function setChipWeight(
  chips: readonly PromptChip[],
  id: string,
  weight: number,
): PromptChip[] {
  const nextWeight = clampWeight(weight)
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

function draftKey(clipId: string): string {
  return `${DRAFT_PREFIX}${clipId}`
}

/** テスト・移行用。クリップ ID から下書きの localStorage キーを返す。 */
export function promptDraftKey(clipId: string): string {
  return draftKey(clipId)
}

function sanitizeChip(value: unknown, seen: Set<string>): PromptChip | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.text !== 'string') return null

  const role = isPromptRole(record.role) ? record.role : 'action'
  const weight =
    typeof record.weight === 'number' && Number.isFinite(record.weight)
      ? clampWeight(record.weight)
      : 1

  let id = typeof record.id === 'string' && record.id.length > 0 ? record.id : ''
  if (!id || seen.has(id)) id = createChipId()
  seen.add(id)

  return { id, text: record.text, role, weight }
}

function sanitizeChipList(value: unknown, seen: Set<string>): PromptChip[] | null {
  if (!Array.isArray(value)) return null
  const chips: PromptChip[] = []
  for (const entry of value) {
    const chip = sanitizeChip(entry, seen)
    // 壊れた要素が混ざっていたら、その下書きは使わない（元のクリップへ戻す）。
    if (!chip) return null
    chips.push(chip)
  }
  return chips
}

/** 保存済みの下書き。無い・壊れている場合は元のクリップを返す。 */
export function loadPromptDraft(clip: PromptClip): PromptDraft {
  const store = storage()
  const raw = store?.getItem(draftKey(clip.id))
  if (!raw) return pristineDraft(clip)

  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return pristineDraft(clip)
    const record = parsed as Record<string, unknown>
    const seen = new Set<string>()
    const adopted = sanitizeChipList(record.adopted, seen)
    if (!adopted) return pristineDraft(clip)
    const candidates = record.candidates === undefined
      ? []
      : sanitizeChipList(record.candidates, seen)
    if (!candidates) return pristineDraft(clip)
    return { adopted, candidates }
  } catch {
    return pristineDraft(clip)
  }
}

/** 下書きを保存する。元と同じなら保存済みの下書きを消す（「元に戻す」の後始末）。 */
export function savePromptDraft(clip: PromptClip, draft: PromptDraft): void {
  const store = storage()
  if (!store) return
  if (isPromptDraftPristine(clip, draft)) {
    store.removeItem(draftKey(clip.id))
    return
  }
  try {
    store.setItem(
      draftKey(clip.id),
      JSON.stringify({
        version: 1,
        adopted: draft.adopted.map(({ id, text, role, weight }) => ({ id, text, role, weight })),
        candidates: draft.candidates.map(({ id, text, role, weight }) => ({ id, text, role, weight })),
        updatedAt: Date.now(),
      }),
    )
  } catch {
    // 容量超過などで保存できなくても編集は続けられる。
  }
}

export function clearPromptDraft(clipId: string): void {
  storage()?.removeItem(draftKey(clipId))
}

/* ---------------------------------------------------------------- bookmarks */

/**
 * 現在の構成をブクマとして残す（#120 のポップオーバー用）。
 *
 * 一覧・復元・改名・削除は #122 の担当なので、ここではスナップショットを
 * 1 件積むだけにする。
 */
export function saveBookmarkSnapshot(input: {
  clipId: string
  clipName: string
  chunks: readonly PromptChip[]
}): PromptBookmark {
  const existing = readPromptBookmarks()
  const bookmark: PromptBookmark = {
    id: createChipId(),
    name: `${input.clipName} #${existing.length + 1}`,
    clipId: input.clipId,
    clipName: input.clipName,
    chunks: input.chunks.map(({ text, role, weight }) => ({ text, role, weight })),
    createdAt: Date.now(),
  }

  const store = storage()
  if (store) {
    try {
      store.setItem(BOOKMARK_KEY, JSON.stringify([bookmark, ...existing]))
    } catch {
      // 保存できなくても UI は止めない。
    }
  }
  return bookmark
}

/** 保存済みブクマ（#122 が一覧を描くときに使う）。壊れた要素は捨てる。 */
export function readPromptBookmarks(): PromptBookmark[] {
  const raw = storage()?.getItem(BOOKMARK_KEY)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is PromptBookmark => {
      if (!entry || typeof entry !== 'object') return false
      const record = entry as Record<string, unknown>
      return (
        typeof record.id === 'string' &&
        typeof record.name === 'string' &&
        typeof record.clipId === 'string' &&
        typeof record.clipName === 'string' &&
        Array.isArray(record.chunks)
      )
    })
  } catch {
    return []
  }
}
