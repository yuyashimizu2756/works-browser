import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { listen } from '@tauri-apps/api/event'
import type { ThumbProgress } from '../api'
import { api } from '../api'

/**
 * #42: 生成中の `file_id` をタイル / カードへ配るコンテキスト。
 *
 * 値の出どころは `thumbs://progress`（1 件終わるたび）と `thumb_status`
 * （起動時・生成開始前）。**処理中の数件だけ**が入る。
 *
 * `enabled` が false（サムネ非表示 / シールド中 / ベンチ）の間は
 * 購読も `thumb_status` の呼び出しもしない（#21 / #22 の約束を維持）。
 */
type ThumbProgressValue = {
  inFlight: ReadonlySet<number>
}

const ThumbProgressContext = createContext<ThumbProgressValue | null>(null)

export function ThumbProgressProvider({
  enabled,
  children,
}: {
  enabled: boolean
  children: ReactNode
}) {
  const [inFlight, setInFlight] = useState<ReadonlySet<number>>(() => new Set())

  useEffect(() => {
    if (!enabled) {
      setInFlight(new Set())
      return
    }
    let mounted = true

    // 別の画面から生成が始まっている場合に備えて、現在値を 1 回読む。
    void api
      .thumbStatus()
      .then((status) => {
        if (mounted) setInFlight(new Set(status.in_flight ?? []))
      })
      .catch(() => {
        // 取得できなくても表示は続ける（バッジが出ないだけ）
      })

    const unlisten = listen<ThumbProgress>('thumbs://progress', (event) => {
      if (mounted) setInFlight(new Set(event.payload.in_flight ?? []))
    })

    return () => {
      mounted = false
      void unlisten.then((off) => off())
    }
  }, [enabled])

  const value = useMemo(() => ({ inFlight }), [inFlight])
  return <ThumbProgressContext.Provider value={value}>{children}</ThumbProgressContext.Provider>
}

/** プロバイダが無い（単体テストなど）ときは `null`。 */
export function useThumbInFlight(): ReadonlySet<number> | null {
  return useContext(ThumbProgressContext)?.inFlight ?? null
}
