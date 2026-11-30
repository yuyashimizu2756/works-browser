/**
 * 一覧・詳細のキーボード操作（#71）を window に登録する。
 *
 * 判定は `src/lib/shortcuts.ts` の純粋関数に任せ、ここではハンドラの呼び分けだけを行う。
 * ダイアログ（`role="dialog"`）が開いている間は何もしない。
 * `onClose` を渡さない画面（ライブラリ）では Esc を消費せず、既存の
 * 「選択解除」にそのまま流す。
 */
import { useEffect, useRef } from 'react'
import { resolveListShortcut } from '../lib/shortcuts'
import type { GridDirection } from '../lib/shortcuts'
import { useHoldRepeat } from '../lib/useHoldRepeat'

export type ListShortcutHandlers = {
  onFocusMove?: (delta: 1 | -1) => void
  /** #86: 矢印キーによるグリッドのフォーカス移動。 */
  onFocusGrid?: (direction: GridDirection) => void
  onRate?: (rating: number | null) => void
  onFavorite?: () => void
  onTogglePlay?: () => void
  onOpen?: () => void
  onClose?: () => void
}

type Options = ListShortcutHandlers & {
  enabled?: boolean
}

export function useListShortcuts({ enabled = true, ...handlers }: Options) {
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers
  const { start: startHold, stop: stopHold } = useHoldRepeat()

  useEffect(() => {
    if (!enabled) {
      // ライトボックス / ダイアログが開いたら押しっぱなしの移動も止める
      stopHold()
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      // 行・ツリーなど先に処理したハンドラのキーは奪わない
      if (event.defaultPrevented) return
      // 比較ビュー・ライトボックス・設定などのダイアログ表示中は下の画面を動かさない
      if (document.querySelector('[role="dialog"]')) return

      const action = resolveListShortcut(event, event.target)
      if (!action) return

      const current = handlersRef.current
      let handled = false

      switch (action.kind) {
        case 'focus':
          if (current.onFocusMove) {
            current.onFocusMove(action.delta)
            handled = true
          }
          break
        case 'focus-grid':
          if (current.onFocusGrid) {
            // #86: 初回はすぐ動かし、押しっぱなしの自動リピートは自前のタイマーに任せる
            //（OS のキーリピートと二重に動かさない）。
            if (!event.repeat) {
              current.onFocusGrid(action.direction)
              startHold(() => handlersRef.current.onFocusGrid?.(action.direction))
            }
            handled = true
          }
          break
        case 'rate':
          if (current.onRate) {
            current.onRate(action.rating)
            handled = true
          }
          break
        case 'favorite':
          if (current.onFavorite) {
            current.onFavorite()
            handled = true
          }
          break
        case 'toggle-play':
          if (current.onTogglePlay) {
            current.onTogglePlay()
            handled = true
          }
          break
        case 'open':
          if (current.onOpen) {
            current.onOpen()
            handled = true
          }
          break
        case 'close':
          // 渡されていなければ Esc は既存の画面（選択解除など）に任せる
          if (current.onClose) {
            current.onClose()
            handled = true
          }
          break
      }

      if (handled) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    // 矢印を離したらリピートを止める（押しっぱなしの連続移動）
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key.startsWith('Arrow')) stopHold()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      stopHold()
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [enabled, startHold, stopHold])
}
