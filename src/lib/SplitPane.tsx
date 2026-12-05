/**
 * #204: 共通スプリッター。
 *
 * 2 つのペインの境界をドラッグ / キーボードで動かす。比率は 0.2〜0.8 の範囲に
 * 丸め、localStorage へキー別に保存する（`useSplitRatio`）。狭い幅では比率より
 * 最小サイズ（px）を優先し、ペインが潰れないように表示側でクランプする。
 *
 * - `orientation="vertical"`: 左右に並べる（仕切りは縦）
 * - `orientation="horizontal"`: 上下に積む（仕切りは横）
 * - `collapsedPrimary` / `collapsedSecondary`: 片側を `display:none` で隠す
 *   （DOM は残すので、エディタの未保存状態は消えない。仕切りも出さない）
 * - ダブルクリックで既定比率へ戻す
 * - `←` / `→`（上下なら `↑` / `↓`）で 2%、Shift で 10% 動かす
 * - 連続リサイズ中は requestAnimationFrame で再描画を間引く
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CSSProperties,
  HTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react'
import { cn } from 'cn'

export type SplitOrientation = 'vertical' | 'horizontal'

/** 既定のスプリット比率（%）。 */
export const DEFAULT_SPLIT_RATIO = 50
/** ドラッグで動かせる下限（%）。#223 で 20 → 10 に広げた。 */
export const MIN_SPLIT_RATIO = 10
/** ドラッグで動かせる上限（%）。 */
export const MAX_SPLIT_RATIO = 80
/** 仕切りの太さ（px）。 */
export const SPLIT_HANDLE_SIZE = 6

/** 1 フレームとみなす時間（ミリ秒）。これ以内の連続移動は rAF でまとめる。 */
const FRAME_MS = 16

/** 比率を保存できる範囲へ丸める。壊れた値は既定へ戻す。 */
export function clampSplitRatio(
  value: number,
  min: number = MIN_SPLIT_RATIO,
  max: number = MAX_SPLIT_RATIO,
  fallback: number = DEFAULT_SPLIT_RATIO,
): number {
  const low = Math.min(min, max)
  const high = Math.max(min, max)
  const safeFallback = Number.isFinite(fallback)
    ? Math.min(high, Math.max(low, fallback))
    : low
  if (!Number.isFinite(value)) return Math.round(safeFallback)
  return Math.round(Math.min(high, Math.max(low, value)))
}

/** 境界ごとの localStorage キー（例: `split:lab-left`）。 */
export function splitStorageKey(name: string): string {
  return `works-browser.split.${name}.v1`
}

/** 保存値を読む。数値と `{ ratio }` の両方を受け付け、壊れた値は既定へ戻す。 */
export function parseSplitRatio(
  raw: string | null | undefined,
  fallback: number = DEFAULT_SPLIT_RATIO,
  min: number = MIN_SPLIT_RATIO,
  max: number = MAX_SPLIT_RATIO,
): number {
  if (!raw) return clampSplitRatio(fallback, min, max, fallback)
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'number') return clampSplitRatio(parsed, min, max, fallback)
    if (parsed && typeof parsed === 'object') {
      const ratio = (parsed as Record<string, unknown>).ratio
      if (typeof ratio === 'number') return clampSplitRatio(ratio, min, max, fallback)
    }
    return clampSplitRatio(fallback, min, max, fallback)
  } catch {
    return clampSplitRatio(fallback, min, max, fallback)
  }
}

export function serializeSplitRatio(ratio: number): string {
  return JSON.stringify({ ratio: clampSplitRatio(ratio) })
}

/** localStorage から読む（読めなければ既定）。 */
export function readSplitRatio(
  key: string,
  fallback: number = DEFAULT_SPLIT_RATIO,
  min: number = MIN_SPLIT_RATIO,
  max: number = MAX_SPLIT_RATIO,
): number {
  if (typeof window === 'undefined') return clampSplitRatio(fallback, min, max, fallback)
  try {
    return parseSplitRatio(window.localStorage.getItem(key), fallback, min, max)
  } catch {
    return clampSplitRatio(fallback, min, max, fallback)
  }
}

/** localStorage へ書く（失敗してもその場の比率は効く）。 */
export function saveSplitRatio(key: string, ratio: number): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, serializeSplitRatio(ratio))
  } catch {
    // 保存できなくても表示は続ける。
  }
}

export type SplitRatioOptions = {
  /** 保存先の localStorage キー。省略すると保存しない。 */
  storageKey?: string
  defaultRatio?: number
  minRatio?: number
  maxRatio?: number
  /** 旧形式の保存値を読む（#199 の `{ adopt }` など）。 */
  parse?: (raw: string | null | undefined) => number
  /** 旧形式で保存する。 */
  serialize?: (ratio: number) => string
}

/**
 * 比率の state と localStorage 保存をまとめたフック。
 *
 * `SplitPane` と組み合わせて使う。読み込みは初回だけ、保存は比率が変わるたび。
 */
export function useSplitRatio(options: SplitRatioOptions = {}) {
  const {
    storageKey,
    defaultRatio = DEFAULT_SPLIT_RATIO,
    minRatio = MIN_SPLIT_RATIO,
    maxRatio = MAX_SPLIT_RATIO,
    parse,
    serialize,
  } = options

  const [ratio, setRatioState] = useState(() => {
    let value = defaultRatio
    if (storageKey && typeof window !== 'undefined') {
      try {
        const raw = window.localStorage.getItem(storageKey)
        value = parse ? parse(raw) : parseSplitRatio(raw, defaultRatio, minRatio, maxRatio)
      } catch {
        value = defaultRatio
      }
    }
    return clampSplitRatio(value, minRatio, maxRatio, defaultRatio)
  })

  const setRatio = useCallback(
    (next: number) => {
      setRatioState((current) => {
        const clamped = clampSplitRatio(next, minRatio, maxRatio, defaultRatio)
        return clamped === current ? current : clamped
      })
    },
    [defaultRatio, maxRatio, minRatio],
  )

  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return
    try {
      window.localStorage.setItem(
        storageKey,
        serialize ? serialize(ratio) : serializeSplitRatio(ratio),
      )
    } catch {
      // 保存できなくても表示は続ける。
    }
  }, [ratio, serialize, storageKey])

  return [ratio, setRatio] as const
}

/** `data-*` 属性をオブジェクトリテラルで渡せるようにする。 */
type DataAttributes = { [key: `data-${string}`]: string | undefined }

export type SplitPaneProps = {
  orientation?: SplitOrientation
  /**
   * 狭い幅などで 2 ペインを積む（仕切りを出さない）。root 要素は同じまま
   * `flex-col` へ切り替えるので、レイアウトの再マウントは起きない。
   */
  disabled?: boolean
  /**
   * #223: 先側 / 後側を隠す。`display:none`（`hidden`）で DOM は残すので、
   * 中身の未保存状態は失われない。隠している間は仕切りも描画しない。
   */
  collapsedPrimary?: boolean
  collapsedSecondary?: boolean
  /** 表示する比率（%、先側の割合）。 */
  ratio: number
  onRatioChange: (next: number) => void
  defaultRatio?: number
  minRatio?: number
  maxRatio?: number
  /** 先側の最小サイズ（px）。 */
  minPrimaryPx?: number
  /** 後側の最小サイズ（px）。 */
  minSecondaryPx?: number
  /** `role="separator"` の名前。 */
  label: string
  /** `aria-valuetext` を作る。省略すると `55%` のような表示。 */
  valueText?: (ratio: number) => string
  primaryClassName?: string
  secondaryClassName?: string
  handleClassName?: string
  /** 先側 / 後側のラッパーへ追加する属性（`data-*`・ドラッグ処理など）。 */
  primaryProps?: HTMLAttributes<HTMLDivElement> & DataAttributes
  secondaryProps?: HTMLAttributes<HTMLDivElement> & DataAttributes
  /** 仕切りへ追加する属性（旧 `data-*` の互換用）。 */
  handleProps?: HTMLAttributes<HTMLDivElement> & DataAttributes
  children: [ReactNode, ReactNode]
} & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onChange'>

/** 2 ペインの境界。子は `[先側, 後側]` の順で渡す。 */
export function SplitPane({
  orientation = 'vertical',
  disabled = false,
  collapsedPrimary = false,
  collapsedSecondary = false,
  ratio,
  onRatioChange,
  defaultRatio = DEFAULT_SPLIT_RATIO,
  minRatio = MIN_SPLIT_RATIO,
  maxRatio = MAX_SPLIT_RATIO,
  minPrimaryPx,
  minSecondaryPx,
  label,
  valueText,
  primaryClassName,
  secondaryClassName,
  handleClassName,
  primaryProps,
  secondaryProps,
  handleProps,
  className,
  children,
  ...rest
}: SplitPaneProps) {
  const vertical = orientation === 'vertical'
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [containerSize, setContainerSize] = useState(0)

  const measure = useCallback(() => {
    const node = containerRef.current
    if (!node) return
    const rect = node.getBoundingClientRect()
    const measured = vertical ? rect.width : rect.height
    const fallback = vertical ? node.clientWidth : node.clientHeight
    const next = measured > 0 ? measured : fallback
    setContainerSize((current) => (next === current ? current : next))
  }, [vertical])

  useEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      observer = new ResizeObserver(() => measure())
      observer.observe(containerRef.current)
    }
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [measure])

  // 最小サイズ（px）を比率の下限 / 上限へ換算する。狭い幅では比率より
  // 最小サイズを優先し、表示側だけをクランプする（保存値は保つ）。
  const minByPx =
    containerSize > 0 && minPrimaryPx !== undefined
      ? (minPrimaryPx / containerSize) * 100
      : minRatio
  const maxByPx =
    containerSize > 0 && minSecondaryPx !== undefined
      ? 100 - ((minSecondaryPx + SPLIT_HANDLE_SIZE) / containerSize) * 100
      : maxRatio
  const effectiveMin = Math.min(100, Math.max(minRatio, minByPx))
  const effectiveMax = Math.max(effectiveMin, Math.min(maxRatio, maxByPx))
  const clampedInput = clampSplitRatio(ratio, minRatio, maxRatio, defaultRatio)
  const displayRatio = Math.min(effectiveMax, Math.max(effectiveMin, clampedInput))

  const emit = useCallback(
    (next: number) => {
      const clamped = Math.min(
        effectiveMax,
        Math.max(effectiveMin, clampSplitRatio(next, minRatio, maxRatio, defaultRatio)),
      )
      onRatioChange(clamped)
    },
    [defaultRatio, effectiveMax, effectiveMin, maxRatio, minRatio, onRatioChange],
  )

  // 連続リサイズ中の再描画を間引く（#204）。最初の移動は即時、同じフレーム内の
  // 続きは rAF で 1 回にまとめる。
  const frameRef = useRef<number | null>(null)
  const pendingRef = useRef<number | null>(null)
  const lastEmitRef = useRef(Number.NEGATIVE_INFINITY)
  const detachRef = useRef<(() => void) | null>(null)

  const flushPending = useCallback(() => {
    if (pendingRef.current === null) return
    const value = pendingRef.current
    pendingRef.current = null
    lastEmitRef.current = typeof performance === 'undefined' ? Date.now() : performance.now()
    emit(value)
  }, [emit])

  const cancelScheduled = useCallback(() => {
    if (frameRef.current === null) return
    if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(frameRef.current)
    } else if (typeof window !== 'undefined') {
      window.clearTimeout(frameRef.current)
    }
    frameRef.current = null
  }, [])

  const schedule = useCallback(
    (next: number) => {
      const now = typeof performance === 'undefined' ? Date.now() : performance.now()
      if (now - lastEmitRef.current >= FRAME_MS) {
        cancelScheduled()
        pendingRef.current = null
        lastEmitRef.current = now
        emit(next)
        return
      }
      pendingRef.current = next
      if (frameRef.current !== null) return
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        frameRef.current = window.requestAnimationFrame(() => {
          frameRef.current = null
          flushPending()
        })
      } else if (typeof window !== 'undefined') {
        frameRef.current = window.setTimeout(() => {
          frameRef.current = null
          flushPending()
        }, FRAME_MS)
      }
    },
    [cancelScheduled, emit, flushPending],
  )

  const flush = useCallback(() => {
    cancelScheduled()
    flushPending()
  }, [cancelScheduled, flushPending])

  useEffect(
    () => () => {
      detachRef.current?.()
      cancelScheduled()
    },
    [cancelScheduled],
  )

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const target = event.currentTarget
    target.focus()
    const pointerId = event.pointerId
    try {
      target.setPointerCapture(pointerId)
    } catch {
      // jsdom などキャプチャ非対応の環境でも window リスナーで動かす。
    }
    lastEmitRef.current = Number.NEGATIVE_INFINITY

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect) return
      const size = vertical ? rect.width : rect.height
      if (size <= 0) return
      const position = vertical ? moveEvent.clientX - rect.left : moveEvent.clientY - rect.top
      schedule((position / size) * 100)
    }
    const stop = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return
      flush()
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      detachRef.current = null
      try {
        target.releasePointerCapture(pointerId)
      } catch {
        // キャプチャしていない環境では何もしなくてよい。
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    detachRef.current = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home') {
      event.preventDefault()
      emit(defaultRatio)
      return
    }
    const step = event.shiftKey ? 10 : 2
    let delta = 0
    if (vertical) {
      if (event.key === 'ArrowLeft') delta = -step
      else if (event.key === 'ArrowRight') delta = step
    } else if (event.key === 'ArrowUp' || (event.altKey && event.key === 'ArrowLeft')) {
      delta = -step
    } else if (event.key === 'ArrowDown' || (event.altKey && event.key === 'ArrowRight')) {
      delta = step
    }
    if (delta === 0) return
    event.preventDefault()
    emit(displayRatio + delta)
  }

  const rounded = Math.round(displayRatio)
  const roundedMin = Math.round(effectiveMin)
  const roundedMax = Math.round(effectiveMax)
  const primaryStyle: CSSProperties | undefined =
    disabled || collapsedPrimary
      ? undefined
      : collapsedSecondary
        ? {
            // #223: 後側を隠したときは先側を残り全部へ広げる。
            flexBasis: 0,
            flexGrow: 1,
            flexShrink: 1,
            ...(minPrimaryPx !== undefined
              ? vertical
                ? { minWidth: `${minPrimaryPx}px` }
                : { minHeight: `${minPrimaryPx}px` }
              : {}),
          }
        : {
            flexBasis: `${displayRatio}%`,
            flexGrow: 0,
            flexShrink: 0,
            ...(minPrimaryPx !== undefined
              ? vertical
                ? { minWidth: `${minPrimaryPx}px` }
                : { minHeight: `${minPrimaryPx}px` }
              : {}),
          }
  const secondaryStyle: CSSProperties | undefined =
    disabled || collapsedSecondary
      ? undefined
      : minSecondaryPx !== undefined
        ? vertical
          ? { minWidth: `${minSecondaryPx}px` }
          : { minHeight: `${minSecondaryPx}px` }
        : undefined

  return (
    <div
      {...rest}
      ref={containerRef}
      className={cn(
        'flex min-h-0 min-w-0',
        disabled ? 'flex-col' : vertical ? 'flex-row' : 'flex-col',
        className,
      )}
    >
      <div
        {...primaryProps}
        data-collapsed={collapsedPrimary ? 'true' : undefined}
        className={cn(
          'flex min-h-0 min-w-0 flex-col',
          disabled && 'flex-none',
          collapsedSecondary && 'flex-1',
          collapsedPrimary && 'hidden',
          primaryClassName,
          primaryProps?.className,
        )}
        style={{ ...primaryStyle, ...primaryProps?.style }}
      >
        {children[0]}
      </div>
      {!disabled && !collapsedPrimary && !collapsedSecondary && (
      <div
        {...handleProps}
        role="separator"
        aria-label={label}
        aria-orientation={vertical ? 'vertical' : 'horizontal'}
        aria-valuemin={roundedMin}
        aria-valuemax={roundedMax}
        aria-valuenow={rounded}
        aria-valuetext={valueText ? valueText(rounded) : `${rounded}%`}
        tabIndex={0}
        data-split-handle
        data-split-orientation={orientation}
        data-split-ratio={rounded}
        title={
          rest.title ??
          `ドラッグでサイズを調整（ダブルクリックで ${Math.round(defaultRatio)}% に戻す）`
        }
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        onDoubleClick={(event) => {
          event.preventDefault()
          emit(defaultRatio)
        }}
        className={cn(
          'group relative flex flex-none touch-none select-none items-stretch justify-center outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] focus-visible:ring-inset',
          vertical ? 'w-1.5 cursor-col-resize' : 'h-1.5 cursor-row-resize',
          handleClassName,
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'rounded-full bg-[var(--line-strong)] transition-colors group-hover:bg-[var(--brand)] group-focus-visible:bg-[var(--brand)]',
            vertical ? 'my-2 w-px' : 'mx-2 h-px',
          )}
        />
      </div>
      )}
      <div
        {...secondaryProps}
        data-collapsed={collapsedSecondary ? 'true' : undefined}
        className={cn(
          'flex min-h-0 min-w-0 flex-1 flex-col',
          collapsedSecondary && 'hidden',
          secondaryClassName,
          secondaryProps?.className,
        )}
        style={{ ...secondaryStyle, ...secondaryProps?.style }}
      >
        {children[1]}
      </div>
    </div>
  )
}
