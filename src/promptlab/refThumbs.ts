/**
 * #168: 参照画像のサムネイルを、表示 ON のときだけ遅延で取る。
 *
 * - 同じ名前の結果はモジュール内でキャッシュする（再表示・ダイアログの開閉で作り直さない）
 * - 非表示（`enabled = false`）の間は `api.comfyRefThumb` を**呼ばない**
 *   ＝ 画像リクエストも発生しない（#122 の既定を守る）
 * - 失敗は `null`。呼び出し側はプレースホルダのままにする
 */
import { useEffect, useState } from 'react'
import { api } from '../api'

const cache = new Map<string, string | null>()
const inFlight = new Map<string, Promise<string | null>>()

function normalize(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** 要求済みならキャッシュを返す。 */
export function cachedRefThumb(name: string | null | undefined): string | null {
  if (!name) return null
  return cache.get(name) ?? null
}

/** サムネイルを要求する（同じ名前の同時要求は 1 回にまとめる）。 */
export function requestRefThumb(name: string): Promise<string | null> {
  const cached = cache.get(name)
  if (cached !== undefined) return Promise.resolve(cached)
  const existing = inFlight.get(name)
  if (existing) return existing

  const promise = api
    .comfyRefThumb(name)
    .then((data) => normalize(data?.data_url))
    .catch(() => null)
    .then((result) => {
      cache.set(name, result)
      inFlight.delete(name)
      return result
    })
  inFlight.set(name, promise)
  return promise
}

/**
 * 参照画像 1 枚の data URL。
 *
 * `enabled` が false のときは要求も返却もしない（画像リクエストを出さない）。
 */
export function useRefThumb(
  name: string | null | undefined,
  enabled: boolean,
): string | null {
  const [value, setValue] = useState<string | null>(() => cachedRefThumb(name))

  useEffect(() => {
    if (!name || !enabled) return
    const cached = cache.get(name)
    if (cached !== undefined) {
      setValue(cached)
      return
    }
    let cancelled = false
    setValue(null)
    void requestRefThumb(name).then((result) => {
      if (!cancelled) setValue(result)
    })
    return () => {
      cancelled = true
    }
  }, [name, enabled])

  return enabled ? value : null
}

/** テスト用: キャッシュと進行中の要求を捨てる。 */
export function resetRefThumbsForTests(): void {
  cache.clear()
  inFlight.clear()
}
