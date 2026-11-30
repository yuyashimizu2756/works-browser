/**
 * #86: キー長押しのリピートタイマー。
 *
 * `start(callback)` で「最初 300ms、以降 80ms」のタイマーを張り、`stop()` /
 * ウィンドウの blur / アンマウントで止める。コールバックは毎回 `ref` から
 * 呼ぶので、押しっぱなしで index が変わっても最新の状態で動ける。
 */
import { useCallback, useEffect, useRef } from 'react'
import { HOLD_INITIAL_MS, HOLD_REPEAT_MS, holdDelayMs } from './holdRepeat'

export type HoldRepeat = {
  /** いまのリピートを止め、`callback` で新しく始める。 */
  start: (callback: () => void) => void
  stop: () => void
}

export function useHoldRepeat(options: {
  initialMs?: number
  repeatMs?: number
} = {}): HoldRepeat {
  const { initialMs = HOLD_INITIAL_MS, repeatMs = HOLD_REPEAT_MS } = options
  const timer = useRef<number | null>(null)
  const callback = useRef<(() => void) | null>(null)
  const count = useRef(0)

  const stop = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    callback.current = null
    count.current = 0
  }, [])

  const start = useCallback(
    (next: () => void) => {
      stop()
      callback.current = next
      const tick = () => {
        if (!callback.current) return
        callback.current()
        count.current += 1
        timer.current = window.setTimeout(tick, holdDelayMs(count.current, initialMs, repeatMs))
      }
      timer.current = window.setTimeout(tick, holdDelayMs(0, initialMs, repeatMs))
    },
    [initialMs, repeatMs, stop],
  )

  // アンマウント時にタイマーを残さない。
  useEffect(() => stop, [stop])

  useEffect(() => {
    const onBlur = () => stop()
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [stop])

  return { start, stop }
}
