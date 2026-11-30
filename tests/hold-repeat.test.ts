/**
 * #86: 矢印の長押し間隔（最初 300ms・以降 80ms）と、グリッドの 2D フォーカス移動。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOLD_INITIAL_MS, HOLD_REPEAT_MS, holdDelayMs } from '../src/lib/holdRepeat'
import { focusGridItem } from '../src/library/listFocus'

function rect(left: number, top: number, width = 100, height = 100): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function grid(count: number, columns = 3, cell = 120): HTMLElement {
  const region = document.createElement('div')
  region.setAttribute('data-shortcut-region', '')
  for (let index = 0; index < count; index += 1) {
    const item = document.createElement('button')
    item.setAttribute('data-work-id', String(index + 1))
    item.getBoundingClientRect = () =>
      rect((index % columns) * cell, Math.floor(index / columns) * cell)
    region.append(item)
  }
  document.body.append(region)
  return region
}

describe('#86 長押しの間隔', () => {
  it('最初は 300ms、以降は 80ms', () => {
    expect(HOLD_INITIAL_MS).toBe(300)
    expect(HOLD_REPEAT_MS).toBe(80)
    expect(holdDelayMs(0)).toBe(300)
    expect(holdDelayMs(1)).toBe(80)
    expect(holdDelayMs(5)).toBe(80)
    // 負値・非数は最初の待ち時間に丸める
    expect(holdDelayMs(-1)).toBe(300)
    expect(holdDelayMs(Number.NaN)).toBe(300)
  })
})

describe('#86 グリッドの矢印フォーカス', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('左右は同じ行の隣、上下は隣の行の近い列へ移る', () => {
    grid(9, 3)
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-work-id]'))
    items[4].focus()

    expect(focusGridItem({ selector: '[data-work-id]', direction: 'right' })).toBe(true)
    expect(document.activeElement).toBe(items[5])

    expect(focusGridItem({ selector: '[data-work-id]', direction: 'left' })).toBe(true)
    expect(document.activeElement).toBe(items[4])

    expect(focusGridItem({ selector: '[data-work-id]', direction: 'down' })).toBe(true)
    expect(document.activeElement).toBe(items[7])

    expect(focusGridItem({ selector: '[data-work-id]', direction: 'up' })).toBe(true)
    expect(document.activeElement).toBe(items[4])
  })

  it('端では動かさず、選択（クリック）もしない', () => {
    grid(3, 3)
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-work-id]'))
    const onClick = vi.fn()
    items.forEach((item) => item.addEventListener('click', onClick))
    items[2].focus()

    expect(focusGridItem({ selector: '[data-work-id]', direction: 'right' })).toBe(false)
    expect(document.activeElement).toBe(items[2])

    expect(focusGridItem({ selector: '[data-work-id]', direction: 'down' })).toBe(false)
    expect(document.activeElement).toBe(items[2])
    expect(onClick).not.toHaveBeenCalled()
  })

  it('フォーカスが無いときは先頭へ移る', () => {
    grid(3, 3)
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-work-id]'))
    ;(document.activeElement as HTMLElement | null)?.blur()

    expect(focusGridItem({ selector: '[data-work-id]', direction: 'left' })).toBe(true)
    expect(document.activeElement).toBe(items[0])
  })
})
