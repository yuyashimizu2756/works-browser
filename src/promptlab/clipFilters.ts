/**
 * #170: 工房のクリップ一覧の絞り込み・並べ替え・検索。
 *
 * ここは表示に依存しない純関数だけを置く（テストしやすさのため）。
 * 条件は localStorage に保存し、再起動後も同じ一覧から始められる。
 *
 * 検索はプロンプト本文の部分一致。`normalizeForSearch`（NFKC + 小文字化）で
 * 全角半角・大文字小文字の違いを吸収する。
 *
 * 長さ・解像度・face_sim は「値が無い」ことがある。条件を付けたときは
 * 値が無いクリップを外す（不明なものを条件に合うと誤って残さない）。
 */
import type { PromptLabClip } from './clipModel'
import { normalizeForSearch } from './candidateModel'
import { normalizePathForCompare } from './outputRoot'

/** 保存キー。既存の `works-browser.promptlab-*` の作法に合わせる。 */
export const CLIP_FILTER_STORAGE_KEY = 'works-browser.promptlab-clip-filters.v1'

export const CLIP_SORT_KEYS = ['newest', 'oldest', 'faceSim', 'name'] as const
export type ClipSortKey = (typeof CLIP_SORT_KEYS)[number]

export const CLIP_SORT_LABELS: Record<ClipSortKey, string> = {
  newest: '新しい順',
  oldest: '古い順',
  faceSim: 'face_sim の高い順',
  name: '名前順',
}

/** 一覧の絞り込み条件。`null` は「指定なし」。 */
export type ClipFilters = {
  /** プロンプト本文の部分一致。 */
  search: string
  /** バッチパス（`null` はすべて）。 */
  batchPath: string | null
  /** 更新日（この日を含む・`YYYY-MM-DD`）。 */
  dateFrom: string | null
  dateTo: string | null
  /** クリップの尺（秒・この値を含む）。 */
  minSeconds: number | null
  maxSeconds: number | null
  /** 解像度の短辺（px・この値を含む）。向きに依らず比べる。 */
  minShortSide: number | null
  maxShortSide: number | null
  /** `index.json` の `face_sim`（0〜1）。 */
  minFaceSim: number | null
  maxFaceSim: number | null
  sort: ClipSortKey
}

export function defaultClipFilters(): ClipFilters {
  return {
    search: '',
    batchPath: null,
    dateFrom: null,
    dateTo: null,
    minSeconds: null,
    maxSeconds: null,
    minShortSide: null,
    maxShortSide: null,
    minFaceSim: null,
    maxFaceSim: null,
    sort: 'newest',
  }
}

export function isClipSortKey(value: unknown): value is ClipSortKey {
  return typeof value === 'string' && (CLIP_SORT_KEYS as readonly string[]).includes(value)
}

/** 有効な条件の数（絞り込みボタンのバッジ用）。並び順は数えない。 */
export function clipFilterCount(filters: ClipFilters): number {
  let count = 0
  if (normalizeForSearch(filters.search)) count += 1
  if (filters.batchPath) count += 1
  if (filters.dateFrom || filters.dateTo) count += 1
  if (filters.minSeconds !== null || filters.maxSeconds !== null) count += 1
  if (filters.minShortSide !== null || filters.maxShortSide !== null) count += 1
  if (filters.minFaceSim !== null || filters.maxFaceSim !== null) count += 1
  return count
}

export function hasActiveClipFilters(filters: ClipFilters): boolean {
  return clipFilterCount(filters) > 0
}

/** クリップの更新時刻（ミリ秒）。無効な値は `null`。 */
export function clipModifiedMs(clip: PromptLabClip): number | null {
  const value = clip.modifiedMs
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** 更新時刻をローカル日付の `YYYY-MM-DD` にする。 */
export function clipDateKey(ms: number): string {
  const date = new Date(ms)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** クリップの更新日（`YYYY-MM-DD`）。分からなければ `null`。 */
export function clipDate(clip: PromptLabClip): string | null {
  const ms = clipModifiedMs(clip)
  return ms === null ? null : clipDateKey(ms)
}

/** クリップの短辺（px）。幅・高さの片方だけでも使う。 */
export function clipShortSide(clip: PromptLabClip): number | null {
  const sides = [clip.width, clip.height].filter(
    (value): value is number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0,
  )
  return sides.length > 0 ? Math.min(...sides) : null
}

/** クリップの尺（秒）。 */
export function clipSeconds(clip: PromptLabClip): number | null {
  const ms = clip.durationMs
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms / 1000 : null
}

/** クリップの `face_sim`。無効な値は `null`。 */
export function clipFaceSim(clip: PromptLabClip): number | null {
  const value = clip.faceSim
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function within(value: number | null, min: number | null, max: number | null): boolean {
  if (min === null && max === null) return true
  if (value === null || !Number.isFinite(value)) return false
  if (min !== null && value < min) return false
  if (max !== null && value > max) return false
  return true
}

/**
 * クリップごとの正規化済みプロンプト。走査結果は差し替わるまで不変なので、
 * 検索のたびに NFKC をかけ直さない（1,000 件でも入力が軽い）。
 */
const normalizedPromptCache = new WeakMap<PromptLabClip, string>()

function normalizedPrompt(clip: PromptLabClip): string {
  const cached = normalizedPromptCache.get(clip)
  if (cached !== undefined) return cached
  const value = normalizeForSearch(clip.prompt ?? '')
  normalizedPromptCache.set(clip, value)
  return value
}

/** 1 件が条件に合うか。 */
export function matchesClipFilters(clip: PromptLabClip, filters: ClipFilters): boolean {
  return matchesClipFiltersWithQuery(clip, filters, normalizeForSearch(filters.search))
}

/**
 * 正規化済みの検索語を使う内部版。`filterAndSortClips` は 1,000 件でも
 * 入力のたびに検索語を正規化し直さないよう、これを直接使う。
 */
function matchesClipFiltersWithQuery(
  clip: PromptLabClip,
  filters: ClipFilters,
  query: string,
): boolean {
  if (query && !normalizedPrompt(clip).includes(query)) {
    return false
  }

  if (filters.batchPath) {
    if (!clip.batchPath) return false
    if (normalizePathForCompare(clip.batchPath) !== normalizePathForCompare(filters.batchPath)) {
      return false
    }
  }

  if (filters.dateFrom || filters.dateTo) {
    const date = clipDate(clip)
    if (date === null) return false
    if (filters.dateFrom && date < filters.dateFrom) return false
    if (filters.dateTo && date > filters.dateTo) return false
  }

  if (!within(clipSeconds(clip), filters.minSeconds, filters.maxSeconds)) {
    return false
  }
  if (!within(clipShortSide(clip), filters.minShortSide, filters.maxShortSide)) {
    return false
  }
  if (!within(clipFaceSim(clip), filters.minFaceSim, filters.maxFaceSim)) {
    return false
  }
  return true
}

function clipName(clip: PromptLabClip): string {
  return clip.title ?? clip.name ?? ''
}

function compareName(left: PromptLabClip, right: PromptLabClip): number {
  return clipName(left).localeCompare(clipName(right), 'ja', {
    numeric: true,
    sensitivity: 'base',
  })
}

/** 数値を大きい順に。`null` は末尾。 */
function compareDesc(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  return right - left
}

/** 数値を小さい順に。`null` は末尾。 */
function compareAsc(left: number | null, right: number | null): number {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  return left - right
}

/** 一覧を並べ替える（元の配列は変えない）。同値は名前順で安定させる。 */
export function sortClips(clips: readonly PromptLabClip[], sort: ClipSortKey): PromptLabClip[] {
  const copy = [...clips]
  switch (sort) {
    case 'newest':
      copy.sort(
        (left, right) =>
          compareDesc(clipModifiedMs(left), clipModifiedMs(right)) || compareName(left, right),
      )
      break
    case 'oldest':
      copy.sort(
        (left, right) =>
          compareAsc(clipModifiedMs(left), clipModifiedMs(right)) || compareName(left, right),
      )
      break
    case 'faceSim':
      copy.sort(
        (left, right) => compareDesc(clipFaceSim(left), clipFaceSim(right)) || compareName(left, right),
      )
      break
    case 'name':
      copy.sort(compareName)
      break
  }
  return copy
}

/** 絞り込んでから並べ替える（メモ化して使う前提の 1 回きりの計算）。 */
export function filterAndSortClips(
  clips: readonly PromptLabClip[],
  filters: ClipFilters,
): PromptLabClip[] {
  const query = normalizeForSearch(filters.search)
  const filtered = clips.filter((clip) => matchesClipFiltersWithQuery(clip, filters, query))
  return sortClips(filtered, filters.sort)
}

/** バッチ選択の候補（全クリップから作る。絞り込みでは変わらない）。 */
export type ClipBatchOption = {
  /** 比較・保存に使う代表パス。 */
  path: string
  label: string
  count: number
}

export function clipBatchOptions(clips: readonly PromptLabClip[]): ClipBatchOption[] {
  const groups = new Map<string, ClipBatchOption>()
  for (const clip of clips) {
    if (!clip.batchPath) continue
    const key = normalizePathForCompare(clip.batchPath)
    const existing = groups.get(key)
    if (existing) {
      existing.count += 1
      continue
    }
    groups.set(key, {
      path: clip.batchPath,
      label: clip.batch || clip.batchPath,
      count: 1,
    })
  }
  return [...groups.values()].sort((left, right) =>
    left.label.localeCompare(right.label, 'ja', { numeric: true, sensitivity: 'base' }),
  )
}

/* ------------------------------------------------------------------ 保存 */

function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return (
    date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
  )
}

function optionalNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < min || value > max) return null
  return value
}

function optionalDate(value: unknown): string | null {
  return isDateKey(value) ? value : null
}

function optionalText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 保存値を読む。壊れた JSON・古い形・範囲外の値は既定値に落とす
 * （1 項目が壊れても他の条件は生かす）。
 */
export function parseClipFilters(raw: string | null | undefined): ClipFilters {
  const fallback = defaultClipFilters()
  if (!raw) return fallback
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return fallback
  }
  if (!parsed || typeof parsed !== 'object') return fallback
  const source = parsed as Record<string, unknown>

  const batchPath =
    typeof source.batchPath === 'string' && source.batchPath.trim()
      ? source.batchPath
      : null

  return {
    search: optionalText(source.search),
    batchPath,
    dateFrom: optionalDate(source.dateFrom),
    dateTo: optionalDate(source.dateTo),
    minSeconds: optionalNumber(source.minSeconds, 0, 24 * 60 * 60),
    maxSeconds: optionalNumber(source.maxSeconds, 0, 24 * 60 * 60),
    minShortSide: optionalNumber(source.minShortSide, 0, 100_000),
    maxShortSide: optionalNumber(source.maxShortSide, 0, 100_000),
    minFaceSim: optionalNumber(source.minFaceSim, 0, 1),
    maxFaceSim: optionalNumber(source.maxFaceSim, 0, 1),
    sort: isClipSortKey(source.sort) ? source.sort : fallback.sort,
  }
}

export function serializeClipFilters(filters: ClipFilters): string {
  return JSON.stringify(filters)
}

/** localStorage から読む（プライベートモードなどで失敗しても既定値）。 */
export function readClipFilters(): ClipFilters {
  if (typeof window === 'undefined') return defaultClipFilters()
  try {
    return parseClipFilters(window.localStorage.getItem(CLIP_FILTER_STORAGE_KEY))
  } catch {
    return defaultClipFilters()
  }
}

/** localStorage へ書く（失敗しても表示は続ける）。 */
export function saveClipFilters(filters: ClipFilters): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CLIP_FILTER_STORAGE_KEY, serializeClipFilters(filters))
  } catch {
    // 保存できなくても絞り込みはその場で効く。
  }
}
