import type { FileSortKey, SortKey } from '../api'

export type SortDir = 'asc' | 'desc'

/** 作品モード（作品一覧）の並び順。 */
export type SortPreference = { sort: SortKey; dir: SortDir }
/** ファイルモード / 作品詳細の並び順。 */
export type FileSortPreference = { sort: FileSortKey; dir: SortDir }

const STORAGE_KEY = 'works-browser.sort'
/** #39: 保存形式のバージョン。v が無いフラットな旧形式は作品モードとして読む。 */
const STORAGE_VERSION = 2
/** #39: 作品ごとの記憶の上限。超えたら最終更新の古いものから捨てる。 */
export const MAX_WORK_PREFS = 200

/** すべての画面の既定は「更新日（新しい順）」（#39）。 */
const DEFAULT_SORT: SortKey = 'mtime'
const DEFAULT_FILE_SORT: FileSortKey = 'mtime'

/** キーごとの既定の向き（更新日=新しい順、名前順=昇順 など）。 */
const DEFAULT_DIR: Record<SortKey, SortDir> = {
  mtime: 'desc',
  created: 'desc',
  title: 'asc',
  size: 'desc',
  files: 'desc',
  last_opened: 'desc',
  open_count: 'desc',
}

export function defaultDirFor(sort: SortKey): SortDir {
  return DEFAULT_DIR[sort] ?? 'desc'
}

/** ファイルモード（#87）のキーごとの既定の向き。 */
const DEFAULT_FILE_DIR: Record<FileSortKey, SortDir> = {
  mtime: 'desc',
  name: 'asc',
  size: 'desc',
  duration: 'desc',
}

export function defaultFileDirFor(sort: FileSortKey): SortDir {
  return DEFAULT_FILE_DIR[sort] ?? 'desc'
}

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === 'string' && value in DEFAULT_DIR
}

export function isFileSortKey(value: unknown): value is FileSortKey {
  return typeof value === 'string' && value in DEFAULT_FILE_DIR
}

export function isSortDir(value: unknown): value is SortDir {
  return value === 'asc' || value === 'desc'
}

/** 既定の並び順（作品モード）。 */
export function defaultSortPreference(): SortPreference {
  return { sort: DEFAULT_SORT, dir: defaultDirFor(DEFAULT_SORT) }
}

/** 既定の並び順（ファイルモード / 作品詳細）。 */
export function defaultFileSortPreference(): FileSortPreference {
  return { sort: DEFAULT_FILE_SORT, dir: defaultFileDirFor(DEFAULT_FILE_SORT) }
}

/**
 * #39: 保存形式 v2。
 *
 * ```json
 * {
 *   "v": 2,
 *   "works":  { "sort": "mtime", "dir": "desc" },
 *   "files":  { "sort": "mtime", "dir": "desc" },
 *   "work":   { "3": { "sort": "name", "dir": "asc", "at": 1700000000000 } }
 * }
 * ```
 *
 * `work` の各項目の `at` は「最後にその作品を開いた（保存した）時刻」です。
 * オブジェクトのキーは数値文字列なので**挿入順が保たれない**ため、
 * 上限で古いものから捨てるための順序は `at` で持ちます。
 */
type StoredWorkPreference = FileSortPreference & { at: number }
type StoredSortPreferences = {
  v: typeof STORAGE_VERSION
  works: SortPreference
  files: FileSortPreference
  work: Record<string, StoredWorkPreference>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeSortPreference(value: unknown): SortPreference {
  // キーが無効なら向きも含めて既定へ（半端に組み合わせない）
  if (!isRecord(value) || !isSortKey(value.sort)) return defaultSortPreference()
  const sort = value.sort
  const dir = isSortDir(value.dir) ? value.dir : defaultDirFor(sort)
  return { sort, dir }
}

function normalizeFileSortPreference(value: unknown): FileSortPreference {
  if (!isRecord(value) || !isFileSortKey(value.sort)) return defaultFileSortPreference()
  const sort = value.sort
  const dir = isSortDir(value.dir) ? value.dir : defaultFileDirFor(sort)
  return { sort, dir }
}

/** 上限を超えた分を、`at` の古い順（同時刻は id の小さい順）で捨てる。 */
function trimWorkPreferences(
  prefs: Record<string, StoredWorkPreference>,
  limit = MAX_WORK_PREFS,
): Record<string, StoredWorkPreference> {
  const keys = Object.keys(prefs)
  if (keys.length <= limit) return prefs
  const keep = new Set(
    [...keys]
      .sort((a, b) => prefs[a].at - prefs[b].at || Number(a) - Number(b))
      .slice(keys.length - limit),
  )
  const next: Record<string, StoredWorkPreference> = {}
  for (const key of keys) {
    if (keep.has(key)) next[key] = prefs[key]
  }
  return next
}

/** `work` の値。数値の作品 id 以外と、形の壊れた項目は捨てる。 */
function normalizeWorkPreferences(value: unknown): Record<string, StoredWorkPreference> {
  if (!isRecord(value)) return {}
  const entries: Record<string, StoredWorkPreference> = {}
  for (const [key, raw] of Object.entries(value)) {
    const workId = Number(key)
    if (!Number.isInteger(workId) || workId <= 0) continue
    // 形が壊れた項目は記憶しない（既定で開く）
    if (!isRecord(raw)) continue
    const { sort, dir } = normalizeFileSortPreference(raw)
    const at = typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0
    entries[key] = { sort, dir, at }
  }
  return trimWorkPreferences(entries)
}

function defaultPreferences(): StoredSortPreferences {
  return {
    v: STORAGE_VERSION,
    works: defaultSortPreference(),
    files: defaultFileSortPreference(),
    work: {},
  }
}

/**
 * #39: 保存値を v2 へ正規化する。壊れた JSON・`null`・配列・未知のキーでも
 * 例外を投げず、足りない部分は既定で埋める。
 *
 * - `v` が 2 → 各セクションを検証して読む
 * - それ以外（`v` が無い / フラットな旧形式）→ `{ sort, dir }` を **作品モード** として読む
 */
function parsePreferences(raw: string | null): StoredSortPreferences {
  if (!raw) return defaultPreferences()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return defaultPreferences()
  }
  if (!isRecord(parsed)) return defaultPreferences()

  if (parsed.v === STORAGE_VERSION) {
    return {
      v: STORAGE_VERSION,
      works: normalizeSortPreference(parsed.works),
      files: normalizeFileSortPreference(parsed.files),
      work: normalizeWorkPreferences(parsed.work),
    }
  }

  // 旧形式（`{sort, dir}`）は作品モードの並び順だった。
  return {
    v: STORAGE_VERSION,
    works: normalizeSortPreference(parsed),
    files: defaultFileSortPreference(),
    work: {},
  }
}

function readPreferences(): StoredSortPreferences {
  try {
    return parsePreferences(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    // localStorage 自体が読めない環境（プライベートモード等）でも既定で動かす。
    return defaultPreferences()
  }
}

function writePreferences(prefs: StoredSortPreferences): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // 保存できない環境ではそのまま動かす
  }
}

/** 作品ごとの記憶のための単調増加のタイムスタンプ。 */
function nextStamp(prefs: StoredSortPreferences): number {
  let max = 0
  for (const pref of Object.values(prefs.work)) {
    if (pref.at > max) max = pref.at
  }
  return Math.max(Date.now(), max + 1)
}

/** 作品モード（作品一覧）の保存値を読む。 */
export function readSortPreference(): SortPreference {
  return readPreferences().works
}

/** 作品モード（作品一覧）の並び順を保存する。ほかの画面の記憶は保つ。 */
export function writeSortPreference(sort: SortKey, dir: SortDir): void {
  const prefs = readPreferences()
  prefs.works = { sort, dir }
  writePreferences(prefs)
}

/** ファイルモード（ファイル一覧）の保存値を読む（#39）。 */
export function readFileSortPreference(): FileSortPreference {
  return readPreferences().files
}

/** ファイルモード（ファイル一覧）の並び順を保存する（#39）。 */
export function writeFileSortPreference(sort: FileSortKey, dir: SortDir): void {
  const prefs = readPreferences()
  prefs.files = { sort, dir }
  writePreferences(prefs)
}

/** 作品詳細の並び順を作品ごとに読む（#39）。未保存なら更新日の新しい順。 */
export function readWorkSortPreference(workId: number): FileSortPreference {
  const pref = readPreferences().work[String(workId)]
  return pref ? { sort: pref.sort, dir: pref.dir } : defaultFileSortPreference()
}

/** 作品詳細の並び順を作品ごとに保存する（#39）。上限を超えたら古いものから捨てる。 */
export function writeWorkSortPreference(
  workId: number,
  sort: FileSortKey,
  dir: SortDir,
): void {
  if (!Number.isFinite(workId)) return
  const prefs = readPreferences()
  const key = String(workId)
  prefs.work[key] = { sort, dir, at: nextStamp(prefs) }
  prefs.work = trimWorkPreferences(prefs.work)
  writePreferences(prefs)
}

export function flipDir(dir: SortDir): SortDir {
  return dir === 'asc' ? 'desc' : 'asc'
}
