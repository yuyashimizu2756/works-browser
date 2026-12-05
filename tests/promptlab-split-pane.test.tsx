/**
 * #204: 共通スプリッター（`SplitPane`）と、工房の 3 境界。
 *
 * - 比率は 10〜80% に丸め、キー別に localStorage へ保存する
 * - ドラッグ / キーボード / ダブルクリックで動く
 * - 狭い幅では最小サイズ（px）を優先し、ペインが潰れない
 * - 左 / 中 / 右の 2 境界と、右ペインの「同時表示」タブの上下境界に適用
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  SplitPane,
  clampSplitRatio,
  parseSplitRatio,
  readSplitRatio,
  saveSplitRatio,
  serializeSplitRatio,
  splitStorageKey,
} from '../src/lib/SplitPane'
import type { PromptComposition } from '../src/promptlab/composition'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { PromptLabView, type PromptLabTake } from '../src/promptlab/PromptLabView'

vi.mock('../src/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      loadConfig: vi.fn().mockResolvedValue({ comfy_template_path: '' }),
      comfyTemplateList: vi.fn().mockResolvedValue({ templates: [] }),
      h3Status: vi.fn().mockResolvedValue(null),
      h3Results: vi.fn().mockResolvedValue([]),
    },
  }
})

const CLIP: PromptLabClip = {
  id: 'X:/prompts/batch-01/clips/a.mp4',
  name: 'batch-01 / a',
  title: 'batch-01 / a',
  thumbSrc: null,
  path: 'X:/prompts/batch-01/clips/a.mp4',
  clipPath: 'X:/prompts/batch-01/clips/a.mp4',
  prompt: 'an adult woman with a bob\ncamera slowly pans left',
}

const COMPOSITION: PromptComposition = {
  adopted: [
    { text: 'an adult woman with a bob', role: 'identity', weight: 1.25 },
    { text: 'camera slowly pans left', role: 'camera', weight: 1 },
  ],
  negative: [],
}

const TAKE: PromptLabTake = {
  id: 'take-1',
  name: 'take 1',
  thumbSrc: null,
  path: 'X:/out/batch/clips/take-1.mp4',
}

function renderView() {
  return render(
    <PromptLabView clips={[CLIP]} takes={[TAKE]} initialComposition={COMPOSITION} />,
  )
}

/** 幅 / 高さを持つ矩形を返す（jsdom はレイアウトを持たない）。 */
function rect(width: number, height: number): DOMRect {
  return {
    left: 0,
    top: 0,
    width,
    height,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect
}

function ControlledSplit({
  width,
  minPrimaryPx,
  minSecondaryPx,
  defaultRatio = 50,
}: {
  width: number
  minPrimaryPx?: number
  minSecondaryPx?: number
  defaultRatio?: number
}) {
  const [ratio, setRatio] = useState(defaultRatio)
  return (
    <SplitPane
      orientation="vertical"
      ratio={ratio}
      onRatioChange={setRatio}
      defaultRatio={defaultRatio}
      minPrimaryPx={minPrimaryPx}
      minSecondaryPx={minSecondaryPx}
      label="テストの境界"
      valueText={(value) => `左 ${value}% / 右 ${100 - value}%`}
    >
      <div>左ペイン</div>
      <div>右ペイン</div>
    </SplitPane>
  )
}

function renderSplit(options: {
  width: number
  minPrimaryPx?: number
  minSecondaryPx?: number
  defaultRatio?: number
}) {
  const view = render(<ControlledSplit {...options} />)
  const handle = screen.getByRole('separator', { name: 'テストの境界' })
  const root = handle.parentElement as HTMLElement
  root.getBoundingClientRect = () => rect(options.width, 600)
  fireEvent(window, new Event('resize'))
  return { ...view, handle, root }
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    },
  )
})

beforeEach(() => {
  window.localStorage.clear()
})

describe('#204 比率の丸めと保存', () => {
  it('10〜80% に丸め、壊れた値は既定へ戻す', () => {
    expect(MIN_SPLIT_RATIO).toBe(10)
    expect(clampSplitRatio(5)).toBe(MIN_SPLIT_RATIO)
    expect(clampSplitRatio(10)).toBe(10)
    expect(clampSplitRatio(95)).toBe(MAX_SPLIT_RATIO)
    expect(clampSplitRatio(55.6)).toBe(56)
    expect(clampSplitRatio(Number.NaN)).toBe(50)
    expect(parseSplitRatio('{"ratio":63}')).toBe(63)
    expect(parseSplitRatio('63')).toBe(63)
    expect(parseSplitRatio('not json')).toBe(50)
    expect(parseSplitRatio(JSON.stringify({ ratio: 999 }))).toBe(MAX_SPLIT_RATIO)
  })

  it('キー別に保存して読み直せる', () => {
    const key = splitStorageKey('unit-test')
    saveSplitRatio(key, 64)
    expect(JSON.parse(window.localStorage.getItem(key) ?? '{}')).toEqual({ ratio: 64 })
    expect(readSplitRatio(key)).toBe(64)
    expect(serializeSplitRatio(64)).toBe('{"ratio":64}')
  })
})

describe('#204 共通スプリッターの操作', () => {
  it('ドラッグで比率が変わり、範囲外は 10〜80% に丸める', () => {
    const { handle } = renderSplit({ width: 1000 })

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 650 })
    expect(handle).toHaveAttribute('aria-valuenow', '65')
    fireEvent.pointerUp(window, { pointerId: 1 })

    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 500 })
    fireEvent.pointerMove(window, { pointerId: 2, clientX: -20 })
    expect(handle).toHaveAttribute('aria-valuenow', String(MIN_SPLIT_RATIO))
    fireEvent.pointerUp(window, { pointerId: 2 })

    fireEvent.pointerDown(handle, { button: 0, pointerId: 3, clientX: 500 })
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 1200 })
    expect(handle).toHaveAttribute('aria-valuenow', String(MAX_SPLIT_RATIO))
    fireEvent.pointerUp(window, { pointerId: 3 })
  })

  it('最小サイズ（px）を割らないようにクランプする', () => {
    const { handle } = renderSplit({
      width: 300,
      minPrimaryPx: 120,
      minSecondaryPx: 120,
    })

    // 左 120px / 300px = 40%、右は 100 - (120 + 6) / 300 = 58%。
    expect(handle).toHaveAttribute('aria-valuemin', '40')
    expect(handle).toHaveAttribute('aria-valuemax', '58')

    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 150 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 0 })
    expect(handle).toHaveAttribute('aria-valuenow', '40')
    fireEvent.pointerUp(window, { pointerId: 1 })

    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 150 })
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 300 })
    expect(handle).toHaveAttribute('aria-valuenow', '58')
    fireEvent.pointerUp(window, { pointerId: 2 })
  })

  it('狭すぎるときは最小サイズを優先して潰さない', () => {
    const { handle } = renderSplit({
      width: 200,
      minPrimaryPx: 120,
      minSecondaryPx: 120,
    })

    // 120px ずつ取ると 200px に収まらない。左の最小（60%）を優先する。
    expect(handle).toHaveAttribute('aria-valuemin', '60')
    expect(handle).toHaveAttribute('aria-valuemax', '60')
    expect(handle).toHaveAttribute('aria-valuenow', '60')
    expect(handle).toHaveAttribute('aria-valuetext', '左 60% / 右 40%')
  })

  it('キーボードで動かし、ダブルクリックで既定へ戻す', () => {
    const { handle } = renderSplit({ width: 1000, defaultRatio: 50 })

    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(handle).toHaveAttribute('aria-valuenow', '52')
    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true })
    expect(handle).toHaveAttribute('aria-valuenow', '62')

    fireEvent.doubleClick(handle)
    expect(handle).toHaveAttribute('aria-valuenow', '50')

    fireEvent.keyDown(handle, { key: 'Home' })
    expect(handle).toHaveAttribute('aria-valuenow', '50')
  })

  it('上下の境界は ↑ / ↓（Alt+← / →）でも動く', () => {
    function Host() {
      const [ratio, setRatio] = useState(40)
      return (
        <SplitPane
          orientation="horizontal"
          ratio={ratio}
          onRatioChange={setRatio}
          defaultRatio={40}
          label="上下の境界"
        >
          <div>上</div>
          <div>下</div>
        </SplitPane>
      )
    }
    render(<Host />)
    const handle = screen.getByRole('separator', { name: '上下の境界' })

    expect(handle).toHaveAttribute('aria-orientation', 'horizontal')
    fireEvent.keyDown(handle, { key: 'ArrowDown' })
    expect(handle).toHaveAttribute('aria-valuenow', '42')
    fireEvent.keyDown(handle, { key: 'ArrowLeft', altKey: true })
    expect(handle).toHaveAttribute('aria-valuenow', '40')
  })
})

describe('#204 工房の 3 境界', () => {
  it('左 / 中央 / 右の 2 境界をキーボードで動かし、再マウント後も保つ', () => {
    const first = renderView()
    const left = screen.getByRole('separator', {
      name: 'クリップと中央・右ペインの幅を調整',
    })
    const right = screen.getByRole('separator', {
      name: '中央と右ペインの幅を調整',
    })

    // #223: 保存値が無いときはウィンドウ幅で初期比率を決める（jsdom は 1024px）。
    expect(left).toHaveAttribute('aria-valuenow', '16')
    expect(right).toHaveAttribute('aria-valuenow', '74')

    fireEvent.keyDown(left, { key: 'ArrowRight' })
    fireEvent.keyDown(left, { key: 'ArrowRight' })
    fireEvent.keyDown(right, { key: 'ArrowLeft' })

    expect(left).toHaveAttribute('aria-valuenow', '20')
    expect(right).toHaveAttribute('aria-valuenow', '72')
    expect(
      JSON.parse(window.localStorage.getItem(splitStorageKey('lab-left')) ?? '{}'),
    ).toEqual({ ratio: 20 })
    expect(
      JSON.parse(window.localStorage.getItem(splitStorageKey('lab-right')) ?? '{}'),
    ).toEqual({ ratio: 72 })

    first.unmount()
    renderView()
    expect(
      screen.getByRole('separator', { name: 'クリップと中央・右ペインの幅を調整' }),
    ).toHaveAttribute('aria-valuenow', '20')
    expect(
      screen.getByRole('separator', { name: '中央と右ペインの幅を調整' }),
    ).toHaveAttribute('aria-valuenow', '72')
  })

  it('「同時表示」タブでプレビューと結果を上下に並べ、比率を保存する', () => {
    renderView()
    // クリップを選ぶとプレビュー対象ができる（既定は非表示のまま）。
    fireEvent.click(
      document
        .querySelector<HTMLElement>(
          '[data-prompt-media-id="X:/prompts/batch-01/clips/a.mp4"]',
        )!
        .querySelector('button')!,
    )
    fireEvent.click(screen.getByRole('tab', { name: '同時表示' }))

    expect(screen.getByRole('tab', { name: '同時表示' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const handle = screen.getByRole('separator', {
      name: 'プレビューと結果の高さを調整',
    })
    expect(handle).toHaveAttribute('aria-orientation', 'horizontal')
    expect(handle).toHaveAttribute('aria-valuenow', '40')

    // 既定はプレビュー非表示（#187）だが、結果一覧は同時に見える。
    expect(screen.getByText('プレビューは非表示です')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: '「take 1」を比較に追加' }),
    ).toBeInTheDocument()

    fireEvent.keyDown(handle, { key: 'ArrowDown' })
    expect(handle).toHaveAttribute('aria-valuenow', '42')
    expect(
      JSON.parse(
        window.localStorage.getItem(splitStorageKey('preview-results')) ?? '{}',
      ),
    ).toEqual({ ratio: 42 })

    fireEvent.doubleClick(handle)
    expect(handle).toHaveAttribute('aria-valuenow', '40')
  })
})
