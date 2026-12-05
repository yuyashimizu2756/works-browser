import { useEffect, useState } from 'react'

import type { H3Job } from '../api'
import { deriveGenStatus, type GenStatus } from './genStatus'

/**
 * #179: 生成の常設ステータス行。
 *
 * 実行中だけ 1 秒ごとに現在時刻を進め、経過時間をなめらかにする
 * （ジョブそのものは Rust の `h3://progress` が 1 秒ごとに更新する）。
 * 通信もタイマーもこのフックの中だけなので、パネルの再描画を止めない。
 */
export function useGenStatus(
  job: H3Job | null,
  starting: boolean,
  error: string | null = null,
): GenStatus {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const active = starting || job?.state === 'queued' || job?.state === 'running'

  useEffect(() => {
    if (!active) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [active])

  return deriveGenStatus(job, { starting, nowMs, error })
}
