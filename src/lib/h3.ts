import { convertFileSrc } from '@tauri-apps/api/core'
import type { H3Job } from '../api'

/**
 * #123: H3 の生成フォームと結果ペインの小さな純粋関数。
 *
 * 進捗の段階そのものは Rust が決める（DEMO / REAL で共通）。ここは表示の都合だけ。
 */

export const H3_DEFAULT_WIDTH = 576
export const H3_DEFAULT_HEIGHT = 864
export const H3_DEFAULT_FRAMES = 124
export const H3_DEFAULT_STEPS = 4

/** 実行中か（ボタンの活性・中止の表示に使う）。 */
export function isH3Busy(job: H3Job | null | undefined): boolean {
  return job?.state === 'queued' || job?.state === 'running'
}

/** 0–100 に丸めた進捗。 */
export function h3Percent(job: H3Job | null | undefined): number {
  const value = Math.round(job?.progress ?? 0)
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

/** `83` → `1:23`。`null` は `—`。 */
export function formatElapsed(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '—'
  }
  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

/** #169: 履歴の所要時間（ミリ秒）を `m:ss` にする。 */
export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—'
  return formatElapsed(Math.round(ms / 1000))
}

/** 入力欄の数値を範囲に丸める。空・NaN は既定値。 */
export function clampInt(value: string | number, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value, 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

/** 1–2^31-1 のランダム seed。 */
export function randomSeed(): number {
  return Math.floor(Math.random() * 2_147_483_646) + 1
}

/**
 * 結果動画の URL。Tauri の外（テスト / headless）では `null`。
 *
 * `plmedia://` は設定の出力フォルダ内だけを Range 配信する。
 */
export function takeSrc(relPath: string | null | undefined): string | null {
  if (!relPath) return null
  const internals = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  if (!internals) return null
  try {
    return convertFileSrc(relPath, 'plmedia')
  } catch {
    return null
  }
}

/** 結果の作成日時（`take 2 · 12/04 14:05` のようなラベル用）。 */
export function takeTimestamp(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return '—'
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
