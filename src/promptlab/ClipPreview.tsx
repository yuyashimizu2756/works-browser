/**
 * #154: 選んだクリップの再生プレビュー。
 *
 * 「行を選ぶ＝すぐ再生」。サムネイル（画像）の表示 ON/OFF とは別扱いで、
 * ユーザーが明示的に選んだクリップだけを再生する。
 *
 * - `<video controls>` でシーク・音声あり
 * - `Space` 再生 / 停止、`←` / `→` 5 秒シーク、`J` / `K` 前後のクリップ
 * - 入力欄・ダイアログ表示中はショートカットを奪わない
 *
 * #178: 再生に失敗したら黒いままにせず、**動画エラーコード・HTTP ステータス・
 * パス**と理由を出す。自動再生がブロックされた環境では「再生」ボタンを出す。
 */
import { useEffect, useRef, useState } from 'react'
import { PlaySquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { api } from '../api'
import type { ClipMediaStatus } from '../api'
import { isEditableTarget } from '../lib/shortcuts'
import { clipSrc, isVideoPath } from './clipMedia'
import {
  clipFailureFromMedia,
  clipFailureWithStatus,
  isAutoplayBlocked,
  mediaErrorLabel,
  type ClipFailure,
} from './clipFailure'
import type { PromptLabClip } from './clipModel'

/** `←` / `→` のシーク幅（秒）。 */
const SEEK_SECONDS = 5

/**
 * メタデータが取れないまま黒い画面が続く時間（ミリ秒）。
 *
 * CSP や配信の失敗は `error` を出さずに止まる場合があるため、一定時間で
 * 「読み込みが完了しない」と理由（HTTP ステータス・パス）を出す。
 */
export const METADATA_TIMEOUT_MS = 12_000

export type ClipPreviewProps = {
  clip: PromptLabClip | null
  /** `J` / `K`。+1 で次、-1 で前。 */
  onStep?: (delta: number) => void
}

export function ClipPreview({ clip, onStep }: ClipPreviewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  /** `onError` から見た「いま表示している URL」。古い応答を捨てるために使う。 */
  const activeSrcRef = useRef<string | null>(null)
  const path = clip?.clipPath ?? clip?.path ?? null
  const src = clipSrc(path)
  const playable = isVideoPath(path) && src !== null

  const [failure, setFailure] = useState<ClipFailure | null>(null)
  const [autoplayBlocked, setAutoplayBlocked] = useState(false)
  /** メタデータが取れないまま一定時間たった（`error` を出さない停止）。 */
  const [timedOut, setTimedOut] = useState(false)
  /** タイムアウト時に調べた配信可否（HTTP ステータス・理由）。 */
  const [timeoutStatus, setTimeoutStatus] = useState<ClipMediaStatus | null>(null)
  /** 「再読み込み」で `<video>` を作り直すためのカウンタ。 */
  const [attempt, setAttempt] = useState(0)

  // 別のクリップへ移ったら、前の失敗表示を引き継がない。
  useEffect(() => {
    activeSrcRef.current = src
    setFailure(null)
    setAutoplayBlocked(false)
    setTimedOut(false)
    setTimeoutStatus(null)
  }, [src, attempt])

  // 選んだらその場で再生する（ブラウザが拒否したら「再生」ボタンを出す）。
  useEffect(() => {
    if (!playable) return
    const result = videoRef.current?.play() as Promise<void> | undefined
    result?.catch?.((error: unknown) => {
      if (isAutoplayBlocked(error)) setAutoplayBlocked(true)
    })
  }, [playable, src, attempt])

  // `error` も出ずに読み込みが止まる場合の見張り（黒いままにしない）。
  useEffect(() => {
    if (!playable || failure) return
    const timer = window.setTimeout(() => setTimedOut(true), METADATA_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [playable, src, attempt, failure])

  // タイムアウトしたら、配信側の判定（HTTP ステータス・理由）を足す。
  useEffect(() => {
    if (!timedOut || !path) return
    let cancelled = false
    void api
      .clipMediaStatus(path)
      .then((status) => {
        if (!cancelled) setTimeoutStatus(status)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [timedOut, path])

  /** `<video>` の読み込み失敗。サーバ側（plclip）の判定を足して理由を出す。 */
  const handleError = () => {
    const code = videoRef.current?.error?.code ?? null
    setTimedOut(false)
    setFailure(clipFailureFromMedia(code))
    const expected = src
    if (!path || !expected) return
    void api
      .clipMediaStatus(path)
      .then((status) => {
        // 別のクリップへ移った後に古い結果が届いたら捨てる
        if (activeSrcRef.current !== expected) return
        setFailure((current) => (current ? clipFailureWithStatus(current, status) : current))
      })
      .catch(() => undefined)
  }

  const playNow = () => {
    const result = videoRef.current?.play() as Promise<void> | undefined
    result?.catch?.(() => undefined)
  }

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
        failure ? (
          <div
            role="alert"
            data-clip-failure
            className="flex flex-col gap-1.5 rounded-md border border-[var(--line)] bg-[var(--surface)] p-3"
          >
            <p className="m-0 text-xs font-semibold text-[var(--text-primary)]">
              このクリップを再生できません
            </p>
            <p className="m-0 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {failure.reason}
            </p>
            {failure.hint && (
              <p className="m-0 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
                {failure.hint}
              </p>
            )}
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[10px] text-[var(--text-tertiary)]">
              <dt className="m-0">動画エラーコード</dt>
              <dd className="m-0 break-words">
                {failure.mediaCode === null
                  ? '不明'
                  : `${failure.mediaCode}（${mediaErrorLabel(failure.mediaCode)}）`}
              </dd>
              <dt className="m-0">HTTP ステータス</dt>
              <dd className="m-0">{failure.status === null ? '不明' : failure.status}</dd>
              <dt className="m-0">パス</dt>
              <dd className="m-0 break-all" data-clip-failure-path>
                {path}
              </dd>
            </dl>
            <div>
              <Button
                size="xs"
                variant="outline"
                onClick={() => setAttempt((value) => value + 1)}
              >
                再読み込み
              </Button>
            </div>
          </div>
        ) : (
          <video
            ref={videoRef}
            key={`${src}:${attempt}`}
            src={src ?? undefined}
            controls
            playsInline
            preload="auto"
            className="w-full rounded-md border border-[var(--line)] bg-black"
            aria-label={`「${clip.name}」のプレビュー`}
            onError={handleError}
            onLoadedMetadata={() => {
              setFailure(null)
              setTimedOut(false)
            }}
            onPlay={() => setAutoplayBlocked(false)}
          />
        )
      ) : (
        <div className="flex aspect-video w-full items-center justify-center rounded-md border border-[var(--line)] bg-[var(--surface)]">
          <span className="px-3 text-center text-[11px] text-[var(--text-tertiary)]">
            このクリップは再生できません（動画ファイルが見つかりません）
          </span>
        </div>
      )}

      {timedOut && !failure && (
        <div
          role="alert"
          data-clip-timeout
          className="flex flex-col gap-1.5 rounded-md border border-[var(--line)] bg-[var(--surface)] p-2"
        >
          <p className="m-0 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            動画の読み込みが完了しません（{Math.round(METADATA_TIMEOUT_MS / 1000)} 秒経過）。
            配信（HTTP ステータス）とパスを確認してください。
          </p>
          <p className="m-0 text-[10px] text-[var(--text-tertiary)]">
            HTTP ステータス:{' '}
            {timeoutStatus
              ? `${timeoutStatus.status}${timeoutStatus.playable ? '' : `（${timeoutStatus.message}）`}`
              : '確認中…'}
          </p>
          <p className="m-0 break-all text-[10px] text-[var(--text-tertiary)]" data-clip-timeout-path>
            {path}
          </p>
          <div>
            <Button size="xs" variant="outline" onClick={() => setAttempt((value) => value + 1)}>
              再読み込み
            </Button>
          </div>
        </div>
      )}

      {autoplayBlocked && !failure && (
        <div
          data-autoplay-blocked
          className="flex flex-col gap-1.5 rounded-md border border-[var(--line)] bg-[var(--surface)] p-2"
        >
          <p className="m-0 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            自動再生はブラウザにブロックされました。再生ボタンを押してください。
          </p>
          <div>
            <Button size="xs" variant="outline" onClick={playNow}>
              再生
            </Button>
          </div>
        </div>
      )}

      <p className="m-0 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
        Space 再生 / 停止 · ← / → 5 秒 · J / K 前後のクリップ
      </p>
    </div>
  )
}
