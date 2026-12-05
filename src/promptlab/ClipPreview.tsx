/**
 * #154: 選んだクリップの再生プレビュー。
 *
 * 「行を選ぶ＝すぐ再生」。サムネイル（画像）の表示 ON/OFF とは別扱いで、
 * ユーザーが明示的に選んだクリップだけを再生する。
 *
 * - `<video controls>` でシーク・音声あり
 * - `Space` 再生 / 停止、`←` / `→` 5 秒シーク、`J` / `K` 前後のクリップ
 * - 入力欄・ダイアログ表示中はショートカットを奪わない
 */
import { useEffect, useRef } from 'react'
import { PlaySquare } from 'lucide-react'
import { isEditableTarget } from '../lib/shortcuts'
import { clipSrc, isVideoPath } from './clipMedia'
import type { PromptLabClip } from './clipModel'

/** `←` / `→` のシーク幅（秒）。 */
const SEEK_SECONDS = 5

export type ClipPreviewProps = {
  clip: PromptLabClip | null
  /** `J` / `K`。+1 で次、-1 で前。 */
  onStep?: (delta: number) => void
}

export function ClipPreview({ clip, onStep }: ClipPreviewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const path = clip?.clipPath ?? clip?.path ?? null
  const src = clipSrc(path)
  const playable = isVideoPath(path) && src !== null

  // 選んだらその場で再生する（ブラウザが拒否したら controls から再生できる）。
  useEffect(() => {
    if (!playable) return
    const result = videoRef.current?.play() as Promise<void> | undefined
    result?.catch?.(() => undefined)
  }, [playable, src])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (isEditableTarget(event.target)) return
      if (document.querySelector('[role="dialog"]')) return
      const video = videoRef.current
      const key = event.key.toLowerCase()

      if (event.key === ' ') {
        event.preventDefault()
        if (!video) return
        if (video.paused) {
          const result = video.play() as Promise<void> | undefined
          result?.catch?.(() => undefined)
        } else {
          video.pause()
        }
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        if (!video) return
        const delta = event.key === 'ArrowRight' ? SEEK_SECONDS : -SEEK_SECONDS
        const duration = Number.isFinite(video.duration) ? video.duration : null
        const next = video.currentTime + delta
        video.currentTime =
          duration === null ? Math.max(0, next) : Math.min(Math.max(0, next), duration)
        return
      }
      if (key === 'j' || key === 'k') {
        if (!onStep) return
        event.preventDefault()
        onStep(key === 'j' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onStep])

  if (!clip) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <PlaySquare className="size-6 text-[var(--text-tertiary)]" aria-hidden="true" />
        <p className="m-0 text-xs font-medium text-[var(--text-secondary)]">
          クリップを選ぶとここで再生できます
        </p>
        <p className="m-0 max-w-[30ch] text-pretty text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          左の一覧をクリックすると、プロンプトの読み込みと再生をまとめて行います。
        </p>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2" data-clip-preview>
      <div className="flex flex-col gap-0.5">
        <p className="m-0 truncate text-xs font-semibold text-[var(--text-primary)]">
          {clip.name}
        </p>
        {clip.detail && (
          <p className="m-0 text-[11px] text-[var(--text-tertiary)]">{clip.detail}</p>
        )}
      </div>

      {playable ? (
        <video
          ref={videoRef}
          key={src}
          src={src ?? undefined}
          controls
          playsInline
          preload="auto"
          className="w-full rounded-md border border-[var(--line)] bg-black"
          aria-label={`「${clip.name}」のプレビュー`}
        />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center rounded-md border border-[var(--line)] bg-[var(--surface)]">
          <span className="px-3 text-center text-[11px] text-[var(--text-tertiary)]">
            このクリップは再生できません（動画ファイルが見つかりません）
          </span>
        </div>
      )}

      <p className="m-0 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
        Space 再生 / 停止 · ← / → 5 秒 · J / K 前後のクリップ
      </p>
    </div>
  )
}
