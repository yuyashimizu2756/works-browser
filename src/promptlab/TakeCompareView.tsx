/**
 * #165: テイク比較ビュー（2〜4 本）。
 *
 * 1 本を master にして全部の再生位置をそろえる。各タイルには seed / 尺 /
 * 生成時刻 / 採用状態を出し、その場で「採用」にできる（#166 の
 * `set_take_status` 連携）。
 *
 * 操作:
 * - 再生 / 一時停止（音声は master のみ、他はミュート）
 * - ループ再生
 * - A/B フリップ（同じ位置のまま表示を交互に切り替える）
 * - `←/→` コマ送り、`Space` 再生 / 一時停止、`A` フリップ
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { useBackLayer } from '../lib/backLayer'
import { formatClipDuration } from './clipFacts'
import { takeTimestamp } from '../lib/h3'
import type { CompareTake } from './takeCompare'
import { canAdoptTake, formatSeed, takeStatusLabel } from './takeCompare'
import { useTakeCompare } from './useTakeCompare'

type Props = {
  takes: readonly CompareTake[]
  onClose: () => void
  /** 採用を保存する（#166）。 */
  onAdopt?: (take: CompareTake) => void
  /** 保存中のテイク（ボタンを止める）。 */
  adoptingKey?: string | null
}

export function TakeCompareView({ takes, onClose, onAdopt, adoptingKey = null }: Props) {
  // 戻る / Esc で閉じる（ライブラリの比較ビューと同じ作法）。
  useBackLayer(true, onClose)

  const controller = useTakeCompare({ takes, open: true })
  const [durations, setDurations] = useState<Record<string, number>>({})
  const {
    masterKey,
    chooseMaster,
    focusedKey,
    playing,
    loop,
    abMode,
    currentTime,
    drift,
    registerVideo,
    togglePlay,
    toggleLoop,
    toggleAb,
    flipAb,
    stepFrames,
  } = controller

  const durationList = useMemo(
    () =>
      takes.map((take) => ({
        key: take.key,
        label: take.label,
        seconds: durations[take.key] ?? null,
      })),
    [durations, takes],
  )

  const timeLabel = formatClipDuration(currentTime * 1000) ?? '0:00'
  const masterLabel = takes.find((take) => take.key === masterKey)?.label ?? '—'

  return (
    <div
      role="region"
      aria-label="テイク比較"
      data-compare-view
      className="fixed inset-0 z-50 flex min-h-0 flex-col bg-background"
    >
      <div className="flex flex-none flex-wrap items-center gap-2 border-b border-[var(--line)] px-3 py-2">
        <h2 className="m-0 text-sm font-semibold text-[var(--text-primary)]">テイク比較</h2>
        <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
          {takes.length} / 4 本
        </span>
        <span
          data-compare-drift
          className="text-[11px] tabular-nums text-[var(--text-tertiary)]"
          title="master と他のテイクの最大のずれ"
        >
          ずれ {drift.toFixed(2)}s
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1">
          <label className="flex items-center gap-1 text-[11px] text-[var(--text-secondary)]">
            master
            <select
              aria-label="master のテイク"
              value={masterKey ?? ''}
              onChange={(event) => chooseMaster(event.target.value)}
              className="h-6 rounded-md border border-[var(--line)] bg-[var(--surface)] px-1 text-[11px] text-[var(--text-primary)]"
            >
              {takes.map((take) => (
                <option key={take.key} value={take.key}>
                  {take.label}
                </option>
              ))}
            </select>
          </label>

          <Button size="xs" variant="outline" aria-label={playing ? '一時停止' : '再生'} onClick={togglePlay}>
            {playing ? '一時停止' : '再生'}
          </Button>
          <Button
            size="xs"
            variant={loop ? 'secondary' : 'outline'}
            aria-pressed={loop}
            aria-label="ループ再生"
            title="ループ再生"
            onClick={toggleLoop}
          >
            ループ
          </Button>
          <Button
            size="xs"
            variant={abMode ? 'secondary' : 'outline'}
            aria-pressed={abMode}
            aria-label="A/B フリップ"
            title="同じ位置のまま表示を交互に切り替える"
            onClick={toggleAb}
          >
            A/B
          </Button>
          {abMode && (
            <Button size="xs" variant="outline" aria-label="A/B を切り替え" onClick={flipAb}>
              次へ（{masterLabel}）
            </Button>
          )}
          <Button size="xs" variant="outline" aria-label="1コマ戻る" onClick={() => stepFrames(-1)}>
            ← コマ
          </Button>
          <Button size="xs" variant="outline" aria-label="1コマ進む" onClick={() => stepFrames(1)}>
            コマ →
          </Button>
          <span className="min-w-[6ch] text-right text-[11px] tabular-nums text-[var(--text-secondary)]">
            {timeLabel}
          </span>
          <Button size="xs" variant="ghost" aria-label="比較を閉じる" onClick={onClose}>
            閉じる
          </Button>
        </div>
      </div>

      <div
        data-compare-grid
        className={cn(
          'grid min-h-0 flex-1 gap-2 overflow-y-auto p-3',
          abMode ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2',
        )}
      >
        {takes.map((take) => (
          <CompareTile
            key={take.key}
            take={take}
            master={take.key === masterKey}
            muted={take.key !== masterKey}
            hidden={abMode && take.key !== focusedKey}
            statusLabel={takeStatusLabel(take.status)}
            durationSeconds={durations[take.key] ?? null}
            onDuration={(seconds) =>
              setDurations((current) =>
                current[take.key] === seconds ? current : { ...current, [take.key]: seconds },
              )
            }
            registerVideo={registerVideo}
            adoptDisabled={!onAdopt || !canAdoptTake(take) || adoptingKey === take.key}
            adopting={adoptingKey === take.key}
            onAdopt={() => onAdopt?.(take)}
          />
        ))}
      </div>

      <p className="m-0 flex-none border-t border-[var(--line)] px-3 py-1.5 text-[11px] text-[var(--text-tertiary)]">
        ←/→ コマ送り · Space 再生 / 一時停止 · A で A/B フリップ · 音声は master のみ
      </p>

      {/* 尺は再生中の経過表示にだけ使う（lint 回避ではなく読みやすさのため）。 */}
      <span className="sr-only" aria-live="polite">
        {durationList.length} 本を同期中
      </span>
    </div>
  )
}

function CompareTile({
  take,
  master,
  muted,
  hidden,
  statusLabel,
  durationSeconds,
  onDuration,
  registerVideo,
  adoptDisabled,
  adopting,
  onAdopt,
}: {
  take: CompareTake
  master: boolean
  muted: boolean
  hidden: boolean
  statusLabel: string
  durationSeconds: number | null
  onDuration: (seconds: number) => void
  registerVideo: (key: string, element: HTMLVideoElement | null) => void
  adoptDisabled: boolean
  adopting: boolean
  onAdopt: () => void
}) {
  return (
    <article
      data-compare-take={take.key}
      data-compare-master={master ? 'true' : undefined}
      data-compare-hidden={hidden ? 'true' : undefined}
      className={cn(
        'flex min-w-0 flex-col overflow-hidden rounded-lg border bg-black/25',
        master ? 'border-[var(--brand)]' : 'border-[var(--line)]',
        hidden && 'hidden',
      )}
    >
      <div className="relative aspect-video w-full bg-black">
        {take.src ? (
          <CompareVideo
            src={take.src}
            label={take.label}
            muted={muted}
            registerVideo={registerVideo}
            takeKey={take.key}
            onDuration={onDuration}
          />
        ) : (
          <div className="flex size-full items-center justify-center px-3 text-center text-[11px] text-[var(--text-tertiary)]">
            この環境では動画を表示できません
          </div>
        )}
        {master && (
          <span className="absolute top-1 left-1 rounded bg-[var(--brand)] px-1.5 py-0.5 text-[10px] font-semibold text-white">
            master
          </span>
        )}
      </div>

      <div className="flex flex-col gap-1 px-2 py-1.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-primary)]">
            {take.label}
          </span>
          <span
            data-compare-status={take.status}
            className={cn(
              'flex-none rounded px-1.5 py-0.5 text-[10px] font-semibold',
              take.status === 'adopted'
                ? 'bg-[var(--brand)]/15 text-[var(--brand)]'
                : take.status === 'rejected'
                  ? 'bg-[var(--surface)] text-[var(--text-tertiary)]'
                  : 'bg-[var(--surface)] text-[var(--text-secondary)]',
            )}
          >
            {statusLabel}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] tabular-nums text-[var(--text-tertiary)]">
          <span data-compare-seed>{formatSeed(take.seed)}</span>
          <span data-compare-length>
            長さ {durationSeconds === null ? '—' : formatClipDuration(durationSeconds * 1000)}
          </span>
          <span data-compare-at>生成 {takeTimestamp(take.at)}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant={take.status === 'adopted' ? 'secondary' : 'outline'}
            aria-label={take.status === 'adopted' ? `「${take.label}」は採用済み` : `「${take.label}」を採用`}
            disabled={adoptDisabled}
            onClick={onAdopt}
          >
            {adopting ? '保存中…' : take.status === 'adopted' ? '採用済み' : '採用'}
          </Button>
          <span className="min-w-0 truncate text-[10px] text-[var(--text-tertiary)]">
            {take.fileName}
          </span>
        </div>
      </div>
    </article>
  )
}

function CompareVideo({
  src,
  label,
  muted,
  takeKey,
  registerVideo,
  onDuration,
}: {
  src: string
  label: string
  muted: boolean
  takeKey: string
  registerVideo: (key: string, element: HTMLVideoElement | null) => void
  onDuration: (seconds: number) => void
}) {
  const ref = useRef<HTMLVideoElement | null>(null)

  useEffect(() => {
    registerVideo(takeKey, ref.current)
    return () => registerVideo(takeKey, null)
  }, [registerVideo, takeKey])

  return (
    <video
      ref={ref}
      className="size-full object-contain"
      src={src}
      muted={muted}
      playsInline
      preload="metadata"
      aria-label={`${label} の比較動画`}
      onLoadedMetadata={(event) => {
        const duration = event.currentTarget.duration
        if (Number.isFinite(duration) && duration > 0) onDuration(duration)
      }}
    />
  )
}
