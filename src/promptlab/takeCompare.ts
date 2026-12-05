/**
 * #165: テイク比較（2〜4 本の同期再生）。
 *
 * 比較ビューは「工房の生成結果」から開く。同期の判断はすべてこの純粋関数群に
 * 置き、`useTakeCompare` は DOM の `<video>` を触るだけにする。
 *
 * - master は 1 本だけ。master の `timeupdate` / `seeking` で他を合わせる。
 * - ずれが [`SYNC_DRIFT_SECONDS`] を超えたときだけシークする（毎フレーム触らない）。
 * - 比較は 2〜[`MAX_COMPARE_TAKES`] 本。音声は master だけ（他はミュート）。
 */
import type { H3Result, TakeStatus } from '../api'
import { takeSrc } from '../lib/h3'
import type { PromptLabClip } from './clipModel'
import { clipSrc } from './clipMedia'
import type { PromptMediaItem } from './PromptMediaRow'

/** 同時に並べられる本数。 */
export const MAX_COMPARE_TAKES = 4
/** 比較ビューを開ける最小の本数。 */
export const MIN_COMPARE_TAKES = 2
/** これより大きいずれだけ補正する（秒）。 */
export const SYNC_DRIFT_SECONDS = 0.15
/** コマ送りの 1 コマ（秒）。H3 の既定は 24fps 相当で扱う。 */
export const FRAME_STEP_SECONDS = 1 / 24

/** 比較ビュー 1 タイル分。 */
export type CompareTake = {
  /** 一覧側の選択キー（`result:` / `take:` の接頭辞で衝突を避ける）。 */
  key: string
  label: string
  fileName: string
  src: string | null
  seed: number | null
  /** 生成時刻（ミリ秒）。分からなければ 0。 */
  at: number
  status: TakeStatus
  /** 再生できる絶対パス。 */
  path: string | null
  /** 採用状態を保存するバッチの絶対パス。 */
  batchPath: string | null
  /** バッチ内の id（`index.json` の `id`）。 */
  takeId: string | null
}

/** `index.json` の status を持たない結果は neutral として扱う。 */
function statusOf(clip: PromptLabClip | null | undefined): TakeStatus {
  return clip?.status ?? 'neutral'
}

/**
 * `…/prompts/<id>.txt` からバッチパスと id を読む。
 *
 * Windows（`\`）と POSIX（`/`）のどちらでも動く。`prompts` の直前までを
 * バッチの絶対パスとして返す（表示・保存用の文字列はそのまま）。
 */
export function parsePromptPath(
  path: string | null | undefined,
): { batchPath: string; takeId: string } | null {
  if (!path) return null
  const match = path.match(/^(.*)[\\/]prompts[\\/]([^\\/]+)\.txt$/i)
  if (!match) return null
  const batchPath = match[1]
  const takeId = match[2].trim()
  if (!batchPath || !takeId) return null
  return { batchPath, takeId }
}

export function takeIdFromPromptPath(path: string | null | undefined): string | null {
  return parsePromptPath(path)?.takeId ?? null
}

export function batchPathFromPromptPath(path: string | null | undefined): string | null {
  return parsePromptPath(path)?.batchPath ?? null
}

/**
 * 比較の選択を切り替える。4 本を超える追加は `blocked: true` で何もしない
 * （すでに選ばれているものを外すのは常にできる）。
 */
export function toggleCompareId(
  ids: readonly string[],
  id: string,
): { ids: string[]; blocked: boolean } {
  const index = ids.indexOf(id)
  if (index >= 0) {
    return { ids: ids.filter((current) => current !== id), blocked: false }
  }
  if (ids.length >= MAX_COMPARE_TAKES) {
    return { ids: [...ids], blocked: true }
  }
  return { ids: [...ids, id], blocked: false }
}

/** master と slave のずれ（秒）。読めない値は `Infinity`。 */
export function driftSeconds(master: number, slave: number): number {
  if (!Number.isFinite(master) || !Number.isFinite(slave)) return Number.POSITIVE_INFINITY
  return Math.abs(master - slave)
}

/** 補正が必要か（0.15 秒を超えたら）。 */
export function needsSync(
  master: number,
  slave: number,
  threshold = SYNC_DRIFT_SECONDS,
): boolean {
  return driftSeconds(master, slave) > threshold
}

/** 補正する位置（不要なら `null`）。 */
export function syncTarget(
  master: number,
  slave: number,
  threshold = SYNC_DRIFT_SECONDS,
): number | null {
  return needsSync(master, slave, threshold) ? master : null
}

/** コマ送り後の位置（0 と尺の範囲に丸める）。 */
export function stepTime(
  current: number,
  direction: number,
  duration: number,
  step = FRAME_STEP_SECONDS,
): number {
  const base = Number.isFinite(current) ? current : 0
  const next = base + (direction < 0 ? -step : step)
  if (next <= 0) return 0
  if (Number.isFinite(duration) && duration > 0) return Math.min(next, duration)
  return next
}

/** A/B フリップで次に見せるテイク。端は先頭へ戻る。 */
export function nextAbKey(
  keys: readonly string[],
  current: string | null | undefined,
): string | null {
  if (keys.length === 0) return null
  const index = current ? keys.indexOf(current) : -1
  return keys[(index + 1) % keys.length] ?? null
}

/** `seed 12345`（分からなければ `seed —`）。 */
export function formatSeed(seed: number | null | undefined): string {
  return typeof seed === 'number' && Number.isFinite(seed) && seed > 0
    ? `seed ${seed}`
    : 'seed —'
}

/** 採用 / 却下の短いラベル。 */
export function takeStatusLabel(status: TakeStatus): string {
  if (status === 'adopted') return '採用'
  if (status === 'rejected') return '却下'
  return '未分類'
}

/** 比較タイルの採用ボタンを出せるか（バッチ情報があるか）。 */
export function canAdoptTake(take: CompareTake): boolean {
  return Boolean(take.batchPath && take.takeId) && take.status !== 'adopted'
}

/** 生成結果（`H3Result`）から比較タイルを作る。 */
export function compareTakeFromResult(
  result: H3Result,
  clip?: PromptLabClip | null,
): CompareTake {
  const parsed = parsePromptPath(result.prompt_path)
  return {
    key: `result:${result.id}`,
    label: result.label || result.file_name,
    fileName: result.file_name,
    src: takeSrc(result.rel_path),
    seed: result.seed ?? clip?.seed ?? null,
    at: result.at || clip?.createdAt || 0,
    status: statusOf(clip),
    path: result.path,
    batchPath: clip?.batchPath ?? parsed?.batchPath ?? null,
    takeId: clip?.takeId ?? parsed?.takeId ?? null,
  }
}

/** 工房の一覧 1 行（`PromptMediaItem`）から比較タイルを作る。 */
export function compareTakeFromMedia(
  item: PromptMediaItem,
  clip?: PromptLabClip | null,
): CompareTake {
  const path = clip?.clipPath ?? item.path ?? null
  return {
    key: `take:${item.id}`,
    label: item.name,
    fileName: path?.split(/[\\/]/).pop() ?? item.name,
    src: clipSrc(path),
    seed: clip?.seed ?? null,
    at: clip?.createdAt ?? 0,
    status: statusOf(clip),
    path,
    batchPath: clip?.batchPath ?? null,
    takeId: clip?.takeId ?? null,
  }
}

/** 生成結果と一覧のクリップを同じキーで選ぶためのキー。 */
export function compareKeyForResult(result: H3Result): string {
  return `result:${result.id}`
}

export function compareKeyForMedia(item: PromptMediaItem): string {
  return `take:${item.id}`
}
