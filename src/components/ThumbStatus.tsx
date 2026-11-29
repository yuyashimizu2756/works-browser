import { useCallback, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { AlertTriangle, ImageIcon, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import type { ThumbProgress, ThumbStatusInfo, ThumbSummary } from '../api'
import { api } from '../api'
import { describeError } from '../lib/format'
import { thumbStatusBreakdown } from '../lib/thumbState'

type Props = {
  /** `useThumbnailVisible` の値。false の間は購読も生成も行わない。 */
  visible: boolean
  /** 生成が終わったらライブラリを読み直す（`cover_thumb` が増えるため）。 */
  onGenerated: () => void
}

const FFMPEG_SOURCE_LABEL: Record<string, string> = {
  setting: '設定値',
  sidecar: '同梱 sidecar',
  path: 'PATH',
  fallback: '既定の場所',
  none: '見つかりません',
}

/**
 * サムネイル生成の状態表示（#3 / #19 の UI 配線）。
 *
 * - 表示中に未生成があれば `generate_thumbs` を **1 回だけ**キックする
 * - 進捗は `thumbs://progress`、結果は `thumb_status` から読む
 * - 非表示中（#21 のサムネ非表示）は購読を張らず、生成もしない
 */
export function ThumbStatus({ visible, onGenerated }: Props) {
  const [status, setStatus] = useState<ThumbStatusInfo | null>(null)
  const [progress, setProgress] = useState<ThumbProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [last, setLast] = useState<ThumbSummary | null>(null)
  const mounted = useRef(true)
  const kicked = useRef(false)

  const refresh = useCallback(async () => {
    try {
      const next = await api.thumbStatus()
      if (mounted.current) setStatus(next)
    } catch (cause) {
      if (mounted.current) setError(describeError(cause))
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    if (!visible) {
      kicked.current = false
      setProgress(null)
      return
    }

    void refresh()
    const unlisten = listen<ThumbProgress>('thumbs://progress', (event) => {
      if (mounted.current) setProgress(event.payload)
    })

    return () => {
      mounted.current = false
      void unlisten.then((off) => off())
    }
  }, [visible, refresh])

  const generate = useCallback(
    async (force = false) => {
      setBusy(true)
      setError(null)
      try {
        const summary = await api.generateThumbs(500, force)
        if (mounted.current) {
          setLast(summary)
          setProgress(null)
        }
        onGenerated()
      } catch (cause) {
        // StrictMode の二重マウントなどで「既に実行中」は失敗として見せない
        const message = describeError(cause)
        if (mounted.current && !message.includes('既に実行中')) setError(message)
      } finally {
        await refresh()
        if (mounted.current) setBusy(false)
      }
    },
    [onGenerated, refresh],
  )

  // 未生成があれば 1 回だけキックする。表示を戻したら再評価する。
  useEffect(() => {
    if (!visible || !status || status.generating || kicked.current) return
    if (status.queue.pending === 0) return
    kicked.current = true
    void generate()
  }, [visible, status, generate])

  const cancel = useCallback(async () => {
    try {
      await api.cancelThumbs()
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [])

  if (!visible || !status) return null

  const generating = busy || status.generating
  const total = progress?.total ?? status.queue.total
  const done = progress?.done ?? status.queue.ready
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  const pending = status.queue.pending
  // #42: 処理中の数件だけを「生成中」に数える（未生成 361 件を生成中にしない）。
  const inFlight = progress?.in_flight ?? status.in_flight ?? []
  const breakdown = thumbStatusBreakdown({
    ready: status.queue.ready,
    pending,
    inFlight: inFlight.length,
    failed: status.failed ?? 0,
  })

  return (
    <div className="flex min-w-0 items-center gap-1.5" role="status" aria-live="polite">
      <div
        className="flex min-w-0 items-center gap-1.5 rounded-full border border-border bg-black/25 py-0.5 pr-1 pl-2"
        title={
          `サムネイル ${breakdown}\n` +
          `長辺 ${status.settings.max_edge}px / WebP ${status.settings.quality} / 並列 ${status.settings.parallelism}\n` +
          `ffmpeg: ${status.settings.ffmpeg ?? 'なし'}（${
            FFMPEG_SOURCE_LABEL[status.settings.ffmpeg_source] ?? status.settings.ffmpeg_source
          }）` +
          (last
            ? `\n前回: ${last.generated} 枚生成${last.failed > 0 ? ` / ${last.failed} 枚失敗` : ''}${
                last.cancelled ? '（中断）' : ''
              } / ${(last.elapsed_ms / 1000).toFixed(1)} s`
            : '')
        }
      >
        {status.failed > 0 ? (
          <AlertTriangle
            className="size-3.5 flex-none text-[var(--warning)]"
            aria-hidden="true"
          />
        ) : (
          <ImageIcon className="size-3.5 flex-none text-muted-foreground" aria-hidden="true" />
        )}
        <span
          data-thumb-breakdown
          aria-label={breakdown}
          className="truncate text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >
          {breakdown}
        </span>
        {generating ? (
          <Progress value={percent} aria-label="サムネイル生成の進捗" className="h-1 w-16 flex-none" />
        ) : null}
        {generating ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="サムネイル生成をキャンセル"
            onClick={() => void cancel()}
          >
            <X />
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="サムネイルを生成"
            title="未生成のサムネイルを生成"
            disabled={pending === 0}
            onClick={() => void generate()}
          >
            <RefreshCw />
          </Button>
        )}
      </div>
      {error && (
        <span
          className="max-w-36 truncate text-xs text-destructive"
          title={error}
          role="alert"
        >
          サムネ: {error}
        </span>
      )}
    </div>
  )
}
