/**
 * #100: キーボードだけで「一覧 → 詳細 → 戻る」を完結できることの回帰テスト。
 *
 * - 一覧: カードにフォーカスして Enter で開く（WorkCard）
 * - 詳細: Esc で閉じる（useListShortcuts の close。WorkDetail は onClose=onBack）
 * - 共通: Alt+← で戻る（useMouseNavButtons）
 */
import { fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkCard } from '../src/library/WorkCard'
import { useListShortcuts } from '../src/library/useListShortcuts'
import { useMouseNavButtons } from '../src/lib/useMouseNavButtons'
import { makeWork } from './fixtures'

function dispatchKey(init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  window.dispatchEvent(event)
  return event
}

afterEach(() => {
  vi.useRealTimers()
})

describe('#100 キーボード操作', () => {
  it('一覧: カードの Enter で詳細を開く', () => {
    const onOpen = vi.fn()
    render(
      <WorkCard
        work={makeWork({ id: 1, title: '開く作品' })}
        rootLabel="ルート A"
        accent="#7c6cff"
        selected={false}
        thumbnailVisible={false}
        bench={false}
        onToggle={() => undefined}
        onOpen={onOpen}
      />,
    )

    const card = screen.getByRole('option')
    card.focus()
    expect(card).toHaveFocus()
    fireEvent.keyDown(card, { key: 'Enter' })
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('詳細: Esc で戻る（WorkDetail は onClose に onBack を渡す）', () => {
    const onBack = vi.fn()
    renderHook(() => useListShortcuts({ onClose: onBack }))

    const event = dispatchKey({ key: 'Escape' })
    expect(onBack).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('共通: Alt+← で戻る（Alt+→ で進む）', () => {
    const onBack = vi.fn()
    const onForward = vi.fn()
    renderHook(() => useMouseNavButtons({ onBack, onForward }))

    dispatchKey({ key: 'ArrowLeft', altKey: true })
    expect(onBack).toHaveBeenCalledTimes(1)

    dispatchKey({ key: 'ArrowRight', altKey: true })
    expect(onForward).toHaveBeenCalledTimes(1)
  })

  it('入力欄では Esc / Alt+← を奪わない', () => {
    const onBack = vi.fn()
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    renderHook(() => useListShortcuts({ onClose: onBack }))

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onBack).not.toHaveBeenCalled()
    input.remove()
  })

  it('矢印はグリッドのフォーカス移動になり、押しっぱなしで 300ms → 80ms 間隔に動く', () => {
    vi.useFakeTimers()
    const onFocusGrid = vi.fn()
    renderHook(() => useListShortcuts({ onFocusGrid }))

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(onFocusGrid).toHaveBeenCalledTimes(1)
    expect(onFocusGrid).toHaveBeenLastCalledWith('right')

    // 最初の自動移動は 300ms 後
    vi.advanceTimersByTime(299)
    expect(onFocusGrid).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(onFocusGrid).toHaveBeenCalledTimes(2)

    // 以降は 80ms 間隔
    vi.advanceTimersByTime(79)
    expect(onFocusGrid).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(onFocusGrid).toHaveBeenCalledTimes(3)

    // 離すと止まる
    fireEvent.keyUp(window, { key: 'ArrowRight' })
    vi.advanceTimersByTime(500)
    expect(onFocusGrid).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })

  it('長押し（event.repeat）では OS リピートを二重に実行しない', () => {
    const onFocusGrid = vi.fn()
    renderHook(() => useListShortcuts({ onFocusGrid }))

    fireEvent.keyDown(window, { key: 'ArrowDown' })
    fireEvent.keyDown(window, { key: 'ArrowDown', repeat: true })
    fireEvent.keyDown(window, { key: 'ArrowDown', repeat: true })

    expect(onFocusGrid).toHaveBeenCalledTimes(1)
    fireEvent.keyUp(window, { key: 'ArrowDown' })
  })
})
