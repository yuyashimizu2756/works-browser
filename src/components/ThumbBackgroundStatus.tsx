import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { RefreshCw } from 'lucide-react'
import type { ThumbProgress, ThumbStatusInfo } from '../api'
import { api } from '../api'
import {
  thumbActivityActive,
  thumbActivityCounts,
  thumbActivityLabel,
  thumbActivityTooltip,
  thumbPollInterval,
} from '../lib/thumbActivity'

type Props = {
  /**
   * サムネイルが 1 つも表示されていないときだけ true（#53）。
   *
   * 表示 ON のときは既存の `ThumbStatus` が進捗を出すので、こちらは
   * 何も描画しない（二重表示しない）。シールド中 / ベンチ中も false。
   */
  enabled: boolean
}

/**
 * #53: サムネイル非表示のままバックグラウンド生成している間の、小さな進捗表示。
 *
 * - **生成中だけ**ヘッダーに `⟳ サムネ 45 / 361` を出す（文字とアイコンだけ・画像なし）
 * - データは `thumb_status` と `thumbs://progress`。新しいコマンドは使わない
 * - 開始はイベントで拾えない（走査完了後に裏で始まる）ため、5 秒間隔で
 *   `thumb_status` を確認する。ウィンドウが非アクティブの間は 30 秒に延ばす
 * - 生成が終わった / 対象 0 件なら DOM ごと消す（場所を取らない）
 * - クリックでは何もしない（誤操作で生成を止めない）
 */
export function ThumbBackgroundStatus({ enabled }: Props) {
  const [status, setStatus] = useState<ThumbStatusInfo | null>(null)
  const [progress, setProgress] = useState<ThumbProgress | null>(null)
  const [hidden, setHidden] = useState(
    () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  )
  /** 最後に進捗イベントが届いた時刻。読み取り中に始まった生成を消さないため。 */
  const lastProgressAt = useRef(0)

  // ウィンドウの可視状態。非アクティブ中はポーリング間隔を延ばす。
  useEffect(() => {
    const onChange = () => setHidden(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])

  // 進捗イベント。1 件終わるたびに届くので、届いている間は生成中。
  useEffect(() => {
    if (!enabled) {
      setProgress(null)
      setStatus(null)
      return
    }

    let mounted = true
    const unlisten = listen<ThumbProgress>('thumbs://progress', (event) => {
      if (mounted) {
        lastProgressAt.current = Date.now()
        setProgress(event.payload)
      }
    })

    return () => {
      mounted = false
      void unlisten.then((off) => off())
    }
  }, [enabled])

  // 開始・終了の検知。イベントが来ない間も低頻度で状態を読む。
  useEffect(() => {
    if (!enabled) return

    let mounted = true
    let timer: ReturnType<typeof setTimeout> | undefined

    const read = async () => {
      const startedAt = Date.now()
      try {
        const next = await api.thumbStatus()
        if (!mounted) return
        setStatus(next)
        // 生成が終わったら、最後のイベントの進捗は捨てて表示を消す。
        // 読み取り中に新しい進捗が届いた場合は、開始を拾えているので消さない。
        if (!next.generating && lastProgressAt.current <= startedAt) setProgress(null)
      } catch {
        // 読めなくても表示しないだけ（生成そのものには影響しない）。
      }
      if (mounted) {
        timer = setTimeout(read, thumbPollInterval(hidden ? 'hidden' : 'visible'))
      }
    }

    void read()

    return () => {
      mounted = false
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [enabled, hidden])

  if (!enabled || !status) return null
  if (!thumbActivityActive({ generating: status.generating, progress })) return null

  const { done, total } = thumbActivityCounts(status, progress)
  const label = thumbActivityLabel(done, total)
  if (!label) return null

  const inFlight = progress?.in_flight ?? status.in_flight ?? []
  const tooltip = thumbActivityTooltip({
    done,
    total,
    pending: status.queue.pending,
    inFlight: inFlight.length,
    failed: status.failed ?? 0,
    parallelism: status.settings.parallelism,
  })

  return (
    <div
      data-thumb-activity
      role="status"
      aria-live="polite"
      title={tooltip}
      className="flex min-w-0 flex-none items-center gap-1.5 rounded-full border border-border bg-black/25 py-0.5 pr-2 pl-2"
    >
      <RefreshCw
        className="size-3.5 flex-none animate-spin text-muted-foreground motion-reduce:animate-none"
        aria-hidden="true"
      />
      <span
        data-thumb-activity-count
        className="truncate text-xs whitespace-nowrap text-muted-foreground tabular-nums"
      >
        {label}
      </span>
    </div>
  )
}
