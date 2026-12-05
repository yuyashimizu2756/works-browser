/**
 * #195: localStorage 時代の候補を DB へ 1 回だけ移す。
 *
 * #133 のモックは `CandidateBoard` を localStorage に丸ごと持っていた。
 * 初回起動時にだけ DB へ写し、以後は DB を正とする。元の localStorage は
 * 消さない（移行に失敗してもデータが残る）。
 *
 * サンプル（`seed-*` / `perf-*`）は画面の見本で、ユーザーのデータではない。
 * そのまま入れると「取り込んだ 391 件」に紛れるため移行しない。
 */
import {
  cleanCandidateText,
  normalizeForSearch,
  type CandidateBoard,
  type CandidateKind,
  type CandidateLanguage,
  type CandidateRole,
  type PromptCandidate,
} from './candidateModel'
import type { CandidateStore } from './candidateStore'

/** localStorage の保存キー（#133 から不変）。 */
export const CANDIDATE_STORAGE_KEY = 'works-browser.promptlab.candidates.v1'

/** 移行済みの印。値は移行した時刻（デバッグ用）。 */
export function candidateMigrationKey(storageKey = CANDIDATE_STORAGE_KEY): string {
  return `${storageKey}.migrated`
}

export type LegacyCandidateRow = {
  text: string
  role: CandidateRole
  kind: CandidateKind
  language: CandidateLanguage
  favorite: boolean
  usage: number
  deleted: boolean
}

function isBoard(value: unknown): value is CandidateBoard {
  if (!value || typeof value !== 'object') return false
  const board = value as Partial<CandidateBoard>
  if (!Array.isArray(board.candidates)) return false
  return board.candidates.every((candidate) => {
    if (!candidate || typeof candidate !== 'object') return false
    const row = candidate as Record<string, unknown>
    return (
      typeof row.id === 'string' &&
      typeof row.text === 'string' &&
      typeof row.role === 'string' &&
      typeof row.kind === 'string' &&
      typeof row.language === 'string' &&
      typeof row.favorite === 'boolean' &&
      typeof row.usage === 'number'
    )
  })
}

/** localStorage から旧ボードを読む。無い / 壊れていれば `null`。 */
export function readLegacyBoard(storageKey = CANDIDATE_STORAGE_KEY): CandidateBoard | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isBoard(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 見本データか（`seed-1` / `perf-1` など）。 */
export function isSampleCandidate(candidate: Pick<PromptCandidate, 'id'>): boolean {
  return candidate.id.startsWith('seed-') || candidate.id.startsWith('perf-')
}

/**
 * 旧ボードのうち、まだ DB に無い本文だけを移行対象にする。
 *
 * 同じ本文（全角半角・大小文字を正規化）が既にあれば増やさない。
 * 並びは古い順（旧ボードは新しい順なので反転）で、作成順を保つ。
 */
export function planLegacyMigration(
  board: CandidateBoard,
  existingTexts: ReadonlySet<string> = new Set(),
): LegacyCandidateRow[] {
  const seen = new Set(existingTexts)
  const rows: LegacyCandidateRow[] = []

  for (const candidate of [...board.candidates].reverse()) {
    if (isSampleCandidate(candidate)) continue
    const text = cleanCandidateText(candidate.text)
    const key = normalizeForSearch(text)
    if (!key || seen.has(key)) continue
    seen.add(key)
    rows.push({
      text,
      role: candidate.role,
      kind: candidate.kind,
      language: candidate.language,
      favorite: candidate.favorite,
      usage: Math.max(0, Math.trunc(candidate.usage)),
      deleted: candidate.deletedAt !== null,
    })
  }

  return rows
}

/** 同じ画面で二重に走らないよう、移行中の Promise を共有する。 */
const runningMigrations = new Map<string, Promise<number>>()

async function runMigration(
  store: CandidateStore,
  storageKey: string,
): Promise<number> {
  if (typeof window === 'undefined') return 0
  const marker = candidateMigrationKey(storageKey)
  try {
    if (window.localStorage.getItem(marker)) return 0
  } catch {
    return 0
  }

  const legacy = readLegacyBoard(storageKey)
  if (!legacy) {
    // 旧データが無ければ移行するものは無い。以後の確認を省く。
    try {
      window.localStorage.setItem(marker, '1')
    } catch {
      // 書けなくても一覧の読み込みは続ける。
    }
    return 0
  }

  const existing = await store.list({ includeDeleted: true, limit: 1000 })
  const texts = new Set(existing.candidates.map((candidate) => normalizeForSearch(candidate.text)))
  const rows = planLegacyMigration(legacy, texts)

  for (const row of rows) {
    const saved = await store.create({
      kind: row.kind,
      text: row.text,
      language: row.language,
      role: row.role,
      favorite: row.favorite,
    })
    for (let count = 0; count < row.usage; count += 1) {
      await store.recordUse(Number(saved.id))
    }
    if (row.deleted) await store.softDelete(Number(saved.id))
  }

  try {
    window.localStorage.setItem(marker, String(Date.now()))
  } catch {
    // 印を書けなくても次回は本文の重複判定で増えない。
  }
  return rows.length
}

/**
 * 初回だけ旧 localStorage を DB へ写す。移行済みなら何もしない。
 * 失敗したら印を付けないので、次回起動で足りない行だけ再試行される。
 */
export function migrateLegacyCandidates(
  store: CandidateStore,
  storageKey = CANDIDATE_STORAGE_KEY,
): Promise<number> {
  const running = runningMigrations.get(storageKey)
  if (running) return running
  const promise = runMigration(store, storageKey).finally(() => {
    runningMigrations.delete(storageKey)
  })
  runningMigrations.set(storageKey, promise)
  return promise
}
