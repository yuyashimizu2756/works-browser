/**
 * #223: 左右サイドバーの折りたたみと狭幅対応。
 *
 * - `SplitPane` の `collapsedPrimary` / `collapsedSecondary` は DOM を残す
 * - 工房は `[` / `]` で左右を開閉し、localStorage へ保存する
 * - 狭いペインでは container query 用のクラス（`hidden @[26rem]:inline` など）が付く
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SplitPane } from '../src/lib/SplitPane'
import {
  DEFAULT_PROMPT_LAB_SIDEBARS,
  NARROW_LEFT_PANE_RATIO,
  NARROW_RIGHT_PANE_RATIO,
  RESPONSIVE_PANE_BREAKPOINT,
  SIDEBARS_STORAGE_KEY,
  WIDE_LEFT_PANE_RATIO,
  WIDE_RIGHT_PANE_RATIO,
  defaultLabPaneRatios,
  parsePromptLabSidebars,
  readPromptLabSidebars,
  savePromptLabSidebars,
  serializePromptLabSidebars,
} from '../src/promptlab/sidebarLayout'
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

function localSidebars(): unknown {
  return JSON.parse(window.localStorage.getItem(SIDEBARS_STORAGE_KEY) ?? 'null')
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#223 サイドバー状態の保存', () => {
  it('既定は両方開で、左右別のブール値を読む', () => {
    expect(DEFAULT_PROMPT_LAB_SIDEBARS).toEqual({ left: false, right: false })
    expect(parsePromptLabSidebars(null)).toEqual({ left: false, right: false })
    expect(parsePromptLabSidebars('not json')).toEqual({ left: false, right: false })
    expect(parsePromptLabSidebars('{}')).toEqual({ left: false, right: false })
    expect(parsePromptLabSidebars('{"left":true}')).toEqual({ left: true, right: false })
    expect(parsePromptLabSidebars('{"left":true,"right":true}')).toEqual({
      left: true,
      right: true,
    })
    expect(parsePromptLabSidebars('{"left":"yes","right":1}')).toEqual({
      left: false,
      right: false,
    })
  })

  it('保存した状態を読み直せる', () => {
    savePromptLabSidebars({ left: true, right: false })
    expect(localSidebars()).toEqual({ left: true, right: false })
    expect(readPromptLabSidebars()).toEqual({ left: true, right: false })
    expect(serializePromptLabSidebars({ left: false, right: true })).toBe(
      '{"left":false,"right":true}',
    )
  })

  it('保存値が無いときの初期比率はウィンドウ幅で決まる', () => {
    expect(defaultLabPaneRatios(RESPONSIVE_PANE_BREAKPOINT - 1)).toEqual({
      left: NARROW_LEFT_PANE_RATIO,
      right: NARROW_RIGHT_PANE_RATIO,
    })
    expect(defaultLabPaneRatios(RESPONSIVE_PANE_BREAKPOINT)).toEqual({
      left: WIDE_LEFT_PANE_RATIO,
      right: WIDE_RIGHT_PANE_RATIO,
    })
    // 狭いときは右ペインを 26% に詰める（右の開始位置は 74%）。
    expect(NARROW_RIGHT_PANE_RATIO).toBe(74)
    expect(NARROW_LEFT_PANE_RATIO).toBe(16)
    expect(defaultLabPaneRatios(900)).toEqual({ left: 16, right: 74 })
  })
})

describe('#223 SplitPane の折りたたみ', () => {
  function Host({
    collapsedPrimary,
    collapsedSecondary,
  }: {
    collapsedPrimary?: boolean
    collapsedSecondary?: boolean
  }) {
    const [ratio, setRatio] = useState(50)
    return (
      <SplitPane
        orientation="vertical"
        ratio={ratio}
        onRatioChange={setRatio}
        label="テストの境界"
        collapsedPrimary={collapsedPrimary}
        collapsedSecondary={collapsedSecondary}
      >
        <div>左ペイン</div>
        <div>右ペイン</div>
      </SplitPane>
    )
  }

  it('先側を隠すとハンドルが消え、中身は hidden で DOM に残る', () => {
    const view = render(<Host collapsedPrimary />)
    expect(screen.queryByRole('separator', { name: 'テストの境界' })).toBeNull()

    const left = screen.getByText('左ペイン').parentElement as HTMLElement
    expect(left).toHaveClass('hidden')
    expect(left).toHaveAttribute('data-collapsed', 'true')
    expect(screen.getByText('左ペイン')).toBeInTheDocument()
    expect(screen.getByText('右ペイン')).toBeInTheDocument()

    view.rerender(<Host collapsedPrimary={false} />)
    expect(screen.getByRole('separator', { name: 'テストの境界' })).toBeInTheDocument()
    expect(left).not.toHaveClass('hidden')
  })

  it('後側を隠してもハンドルを出さず、中身は残す', () => {
    render(<Host collapsedSecondary />)
    expect(screen.queryByRole('separator', { name: 'テストの境界' })).toBeNull()
    const right = screen.getByText('右ペイン').parentElement as HTMLElement
    expect(right).toHaveClass('hidden')
    expect(screen.getByText('右ペイン')).toBeInTheDocument()
    // 残った先側は比率ではなく残り全部へ広がる。
    const left = screen.getByText('左ペイン').parentElement as HTMLElement
    expect(left.style.flexGrow).toBe('1')
  })
})

describe('#223 工房の折りたたみ', () => {
  it('[ / ] で左右が切り替わり、localStorage へ保存される', () => {
    renderView()
    const leftHandle = () =>
      screen.queryByRole('separator', { name: 'クリップと中央・右ペインの幅を調整' })
    const rightHandle = () =>
      screen.queryByRole('separator', { name: '中央と右ペインの幅を調整' })
    expect(leftHandle()).toBeInTheDocument()
    expect(rightHandle()).toBeInTheDocument()

    fireEvent.keyDown(window, { key: '[' })
    expect(leftHandle()).toBeNull()
    expect(screen.getByRole('button', { name: 'クリップペインを開く（[）' })).toBeInTheDocument()
    expect(localSidebars()).toEqual({ left: true, right: false })

    fireEvent.keyDown(window, { key: ']' })
    expect(rightHandle()).toBeNull()
    expect(screen.getByRole('button', { name: '右ペインを開く（]）' })).toBeInTheDocument()
    expect(localSidebars()).toEqual({ left: true, right: true })

    // 細いバーをクリックすると開き直せる。
    fireEvent.click(screen.getByRole('button', { name: 'クリップペインを開く（[）' }))
    expect(leftHandle()).toBeInTheDocument()
    expect(localSidebars()).toEqual({ left: false, right: true })
  })

  it('入力欄にフォーカスがあるときは [ / ] を奪わない', () => {
    renderView()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    fireEvent.keyDown(input, { key: '[' })
    expect(
      screen.getByRole('separator', { name: 'クリップと中央・右ペインの幅を調整' }),
    ).toBeInTheDocument()
    input.remove()
  })

  it('ヘッダーのトグルでも開閉でき、比率の保存は変わらない', () => {
    renderView()
    const left = screen.getByRole('separator', {
      name: 'クリップと中央・右ペインの幅を調整',
    })
    fireEvent.keyDown(left, { key: 'ArrowRight' })
    const saved = JSON.parse(window.localStorage.getItem('works-browser.split.lab-left.v1') ?? '{}')
    expect(saved).toEqual({ ratio: 18 })

    fireEvent.click(screen.getByRole('button', { name: 'クリップペインを折りたたむ（[）' }))
    expect(
      screen.queryByRole('separator', { name: 'クリップと中央・右ペインの幅を調整' }),
    ).toBeNull()
    expect(
      JSON.parse(window.localStorage.getItem('works-browser.split.lab-left.v1') ?? '{}'),
    ).toEqual({ ratio: 18 })
    // 折りたたみ中も中身（エディタ等）は DOM に残る。
    expect(document.querySelector('[data-promptlab-pane-split="left"] > .hidden')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'クリップペインを開く（[）' }))
    expect(
      screen.getByRole('separator', { name: 'クリップと中央・右ペインの幅を調整' }),
    ).toHaveAttribute('aria-valuenow', '18')
  })

  it('狭い幅でも崩れないよう container query のクラスが付く', async () => {
    renderView()

    // 左ペインの見出しは狭いと畳まれ、開閉ボタンは残る。
    const clipPane = screen.getByRole('region', { name: 'クリップ' })
    const clipHeading = clipPane.querySelector('h2') as HTMLElement
    expect(clipHeading).toHaveClass('hidden')
    expect(clipHeading.className).toContain('@[12rem]:inline')
    const clipCount = clipHeading.nextElementSibling as HTMLElement
    expect(clipCount.className).toContain('@[13rem]:inline')

    // 右ペインのタブはアイコン + 幅に応じたラベル。
    const tab = screen.getByRole('tab', { name: '同時表示' })
    expect(tab.className).toContain('@[26rem]:px-2')
    expect(tab.className).not.toContain('@[22rem]')
    expect(tab).toHaveAttribute('aria-label', '同時表示')
    expect(tab).toHaveAttribute('title', '同時表示')
    const tabLabel = tab.querySelector('span.hidden') as HTMLElement
    expect(tabLabel.className).toContain('@[26rem]:inline')
    // 390px ではラベル自体を出さない。出る幅では長い「同時表示」を「同時」に縮める。
    expect(tabLabel).toHaveTextContent('同時')

    // タブのスクロールは内側だけ。右端の目はスクロール領域の外に残す。
    const rightTabs = screen.getByRole('tablist', { name: '右ペイン' })
    expect(rightTabs.className).not.toContain('overflow-x-auto')
    const scroller = rightTabs.querySelector('[data-promptlab-tab-scroll]') as HTMLElement
    expect(scroller.className).toContain('overflow-x-auto')
    expect(scroller.className).toContain('[scrollbar-width:none]')
    expect(scroller.className).toContain('[&::-webkit-scrollbar]:hidden')
    const previewToggle = screen.getByRole('button', {
      name: /プレビューを(非表示|表示)/,
    })
    expect(scroller.contains(previewToggle)).toBe(false)
    expect(rightTabs.contains(previewToggle)).toBe(true)

    // クリップ行は狭いとサムネを縮める。
    const thumb = document.querySelector(
      '[data-prompt-media="clip"] [data-prompt-thumb]',
    ) as HTMLElement
    expect(thumb.className).toContain('size-8')
    expect(thumb.className).toContain('@[14rem]:size-12')

    // 候補のカテゴリチップは折り返さず・潰さず横スクロールする（バーは出さない）。
    const chips = document.querySelector('[aria-label="候補の絞り込み"]') as HTMLElement
    expect(chips.className).toContain('flex-nowrap')
    expect(chips.className).toContain('overflow-x-auto')
    expect(chips.className).toContain('[scrollbar-width:none]')
    expect(chips.className).toContain('[&::-webkit-scrollbar]:hidden')
    const chip = chips.querySelector('button') as HTMLElement
    expect(chip.className).toContain('shrink-0')
    expect(chip.className).toContain('whitespace-nowrap')
    const chipTools = chips.lastElementChild as HTMLElement
    expect(chipTools.className).toContain('flex-none')

    // 生成バーはコンテナ幅でラベルをアイコンだけにする。
    const bar = (await screen.findByRole('button', { name: '生成' })).closest(
      '[data-h3-actions]',
    ) as HTMLElement
    expect(bar.className).toContain('@container')
    expect(
      screen.getByRole('button', { name: '生成' }).querySelector('span.hidden'),
    ).not.toBeNull()

    // 上部の見出しも狭いと畳む。
    const title = screen.getByRole('heading', { level: 1 })
    expect(title).toHaveClass('hidden')
    expect(title.className).toContain('@[24rem]:inline')
  })
})
