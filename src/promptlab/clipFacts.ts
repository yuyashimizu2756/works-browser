/**
 * #154: クリップの尺・解像度を、可視行だけ遅延で取る。
 *
 * ffmpeg の `-i` は 1 件あたり数十〜数百 ms かかるため、
 *
 * - 行が画面に入ったときだけ要求する（`useClipFact`）
 * - 同時実行は 2 件までに絞る（一覧のスクロールを止めない）
 * - 結果はパスごとにキャッシュする（再スクロールで走らせない）
 *
 * 取れなくても一覧はそのまま出す（情報なし）。画像の非表示とは無関係。
 */
import { useEffect, useState } from 'react'
import { api } from '../api'

export type ClipFact = {
  durationMs: number | null
  width: number | null
  height: number | null
}

const MAX_CONCURRENT = 2
const cache = new Map<string, ClipFact | null>()
const queue: Array<{ path: string; resolve: (fact: ClipFact | null) => void }> = []
let running = 0

function normalize(value: unknown): ClipFact | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as { duration_ms?: unknown; width?: unknown; height?: unknown }
  const number = (input: unknown) =>
    typeof input === 'number' && Number.isFinite(input) && input > 0 ? input : null
  const fact: ClipFact = {
    durationMs: number(raw.duration_ms),
    width: number(raw.width),
    height: number(raw.height),
  }
  return fact.durationMs === null && fact.width === null && fact.height === null ? null : fact
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length > 0) {
    const job = queue.shift()
    if (!job) return
    running += 1
    Promise.resolve()
      .then(() => api.probeClip(job.path))
      .then(normalize)
      .catch(() => null)
      .then((fact) => {
        cache.set(job.path, fact)
        running -= 1
        job.resolve(fact)
        pump()
      })
  }
}

/** 尺・解像度を要求する（キャッシュがあれば即返す）。 */
export function requestClipFact(path: string): Promise<ClipFact | null> {
  const cached = cache.get(path)
  if (cached !== undefined) return Promise.resolve(cached)
  return new Promise<ClipFact | null>((resolve) => {
    queue.push({ path, resolve })
    pump()
  })
}

/** 行が使う尺・解像度。`enabled` が false の間は要求しない。 */
export function useClipFact(
  path: string | null | undefined,
  enabled: boolean,
): ClipFact | null {
  const [value, setValue] = useState<ClipFact | null>(() =>
    path ? (cache.get(path) ?? null) : null,
  )

  useEffect(() => {
    if (!path || !enabled) return
    const cached = cache.get(path)
    if (cached !== undefined) {
      setValue(cached)
      return
    }
    let cancelled = false
    void requestClipFact(path).then((fact) => {
      if (!cancelled) setValue(fact)
    })
    return () => {
      cancelled = true
    }
  }, [path, enabled])

  return enabled ? value : null
}

/** `83_450` → `1:23`。取れない値は `null`。 */
export function formatClipDuration(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null
  const total = Math.round(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`
}

/** `1080, 1920` → `1080×1920`。片方だけなら `?`。 */
export function formatClipResolution(
  width: number | null | undefined,
  height: number | null | undefined,
): string | null {
  const has = (value: number | null | undefined): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0
  if (has(width) && has(height)) return `${Math.round(width)}×${Math.round(height)}`
  if (has(width)) return `${Math.round(width)}×?`
  if (has(height)) return `?×${Math.round(height)}`
  return null
}

/** 行末に出す短いラベル（`0:05 · 1080×1920`）。 */
export function clipFactLabel(fact: ClipFact | null | undefined): string | null {
  if (!fact) return null
  const parts = [
    formatClipDuration(fact.durationMs),
    formatClipResolution(fact.width, fact.height),
  ].filter((part): part is string => !!part)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** テスト用: キャッシュと待ち行列を捨てる。 */
export function resetClipFactsForTests(): void {
  cache.clear()
  queue.length = 0
  running = 0
}
