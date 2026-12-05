/**
 * #154: クリップのサムネイルを、表示 ON になった行だけ遅延で取る。
 *
 * - 同じパスの結果はモジュール内でキャッシュする（再表示・スクロールで作り直さない）
 * - 非表示（`enabled = false`）の間は `api.thumbForPath` を**呼ばない**
 *   ＝ 画像リクエストもサムネイル生成も走らない（#122 の既定を守る）
 * - 失敗は `null`。呼び出し側はプレースホルダのままにする
 */
import { useEffect, useState } from 'react'
import { api } from '../api'

/** パス → サムネイルのキャッシュパス（`null` は「作れなかった」）。 */
const cache = new Map<string, string | null>()
const inFlight = new Map<string, Promise<string | null>>()

/** 同時に走らせる生成の数（ffmpeg を一度に大量に起動しない）。 */
const MAX_CONCURRENT = 2
const queue: Array<{ path: string; resolve: (path: string | null) => void }> = []
let running = 0

function normalize(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function pump() {
  while (running < MAX_CONCURRENT && queue.length > 0) {
    const job = queue.shift()
    if (!job) return
    running += 1
    Promise.resolve()
      .then(() => api.thumbForPath(job.path))
      .then(normalize)
      .catch(() => null)
      .then((result) => {
        cache.set(job.path, result)
        inFlight.delete(job.path)
        running -= 1
        job.resolve(result)
        pump()
      })
  }
}

/** 要求済みならキャッシュを返す（同期的に次の描画へ使える）。 */
export function cachedClipThumb(path: string | null | undefined): string | null {
  if (!path) return null
  return cache.get(path) ?? null
}

/** サムネイルを要求する（同じパスの同時要求は 1 回にまとめる）。 */
export function requestClipThumb(path: string): Promise<string | null> {
  const cached = cache.get(path)
  if (cached !== undefined) return Promise.resolve(cached)
  const existing = inFlight.get(path)
  if (existing) return existing

  const promise = new Promise<string | null>((resolve) => {
    queue.push({ path, resolve })
    pump()
  })
  inFlight.set(path, promise)
  return promise
}

/**
 * 行が使うサムネイルのキャッシュパス。
 *
 * `enabled` が false のときは要求も返却もしない（`convertFileSrc` も呼ばれない）。
 */
export function useClipThumb(
  path: string | null | undefined,
  enabled: boolean,
): string | null {
  const [value, setValue] = useState<string | null>(() => cachedClipThumb(path))

  useEffect(() => {
    if (!path || !enabled) return
    const cached = cache.get(path)
    if (cached !== undefined) {
      setValue(cached)
      return
    }
    let cancelled = false
    setValue(null)
    void requestClipThumb(path).then((result) => {
      if (!cancelled) setValue(result)
    })
    return () => {
      cancelled = true
    }
  }, [path, enabled])

  return enabled ? value : null
}

/** テスト用: キャッシュと進行中の要求を捨てる。 */
export function resetClipThumbsForTests(): void {
  cache.clear()
  inFlight.clear()
  queue.length = 0
  running = 0
}
