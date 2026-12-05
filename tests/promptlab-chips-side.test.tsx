/**
 * #199: プロンプトタブの 2 カラム（左: 採用チップ＋エディタ / 右: 候補）。
 *
 * - 広い幅では左右に並べ、狭い幅（< 1100px）では上下に戻す
 * - 仕切りをドラッグ / キーボードで動かせ、比率は再マウント後も復元される
 * - 候補の「＋」で左の採用チップが増え、チップから候補へも戻せる
 * - `Ctrl+E` でエディタを折りたたんでも候補ペインは残る
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCandidate, type CandidateBoard } from '../src/promptlab/candidateModel'
import type { PromptComposition } from '../src/promptlab/composition'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { PromptLabView } from '../src/promptlab/PromptLabView'
import { PROMPT_SPLIT_STORAGE_KEY } from '../src/promptlab/splitLayout'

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

function fixtureBoard(): CandidateBoard {
  return {
    candidates: [
      createCandidate({ id: 'c1', text: 'cinematic lighting', role: 'light', now: 1 }),
      createCandidate({ id: 'c2', text: 'ネオンに滲む雨の路地', role: 'style', now: 2 }),
    ],
  }
}

/** jsdom の `window.innerWidth` を差し替え、リサイズとして通知する。 */
function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
  fireEvent(window, new Event('resize'))
}

function renderView(board: CandidateBoard = fixtureBoard()) {
  return render(
    <PromptLabView
      clips={[CLIP]}
      initialComposition={COMPOSITION}
      initialCandidates={board}
    />,
  )
}

function splitHandle(): HTMLElement {
  return screen.getByRole('separator', { name: '採用と候補の幅を調整' })
}

beforeAll(() => {
  // jsdom はレイアウトを持たないので、仮想スクロールが測れる最小の矩形を与える。
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return 640
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return 800
    },
  })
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
  setViewportWidth(1024)
})

describe('#199 チップ編集と候補の 2 カラム', () => {
  it('広い幅では採用（左）と候補（右）を左右に並べる', () => {
    setViewportWidth(1400)
    const { container } = renderView()

    const layout = container.querySelector<HTMLElement>('[data-promptlab-chips-layout]')!
    expect(layout).toHaveAttribute('data-layout', 'split')
    expect(layout.className).toContain('flex-row')

    const adopt = container.querySelector<HTMLElement>('[data-promptlab-adopt-zone]')!
    const candidateColumn = container.querySelector<HTMLElement>('[data-promptlab-adopt-list]')!
    expect(adopt.style.flexBasis).toBe('55%')
    expect(adopt.contains(candidateColumn)).toBe(false)
    expect(
      candidateColumn.contains(screen.getByRole('listbox', { name: '候補' })),
    ).toBe(true)

    // 採用チップと候補の両方が同時に見えている。
    expect(screen.getByText('an adult woman with a bob')).toBeInTheDocument()
    expect(screen.getByText('cinematic lighting')).toBeInTheDocument()

    expect(splitHandle()).toHaveAttribute('aria-valuenow', '55')
    expect(splitHandle()).toHaveAttribute('aria-valuetext', '採用 55% / 候補 45%')
  })

  it('幅 1100px 未満では上下に戻し、仕切りを出さない', () => {
    setViewportWidth(1099)
    const { container } = renderView()

    const layout = container.querySelector<HTMLElement>('[data-promptlab-chips-layout]')!
    expect(layout).toHaveAttribute('data-layout', 'stacked')
    expect(layout.className).toContain('flex-col')
    expect(screen.queryByRole('separator', { name: '採用と候補の幅を調整' })).toBeNull()
    expect(screen.getByRole('listbox', { name: '候補' })).toBeInTheDocument()
  })

  it('ウィンドウのリサイズで 2 カラム / 上下を切り替える', () => {
    setViewportWidth(1400)
    const { container } = renderView()
    const layout = container.querySelector<HTMLElement>('[data-promptlab-chips-layout]')!
    expect(layout).toHaveAttribute('data-layout', 'split')

    setViewportWidth(1000)
    expect(layout).toHaveAttribute('data-layout', 'stacked')
    expect(screen.queryByRole('separator', { name: '採用と候補の幅を調整' })).toBeNull()

    setViewportWidth(1200)
    expect(layout).toHaveAttribute('data-layout', 'split')
    expect(splitHandle()).toBeInTheDocument()
  })

  it('仕切りをキーボードで動かし、比率を保存して再マウント後に復元する', () => {
    setViewportWidth(1400)
    const first = renderView()
    const handle = splitHandle()
    handle.focus()

    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(handle).toHaveAttribute('aria-valuenow', '59')
    expect(handle).toHaveAttribute('aria-valuetext', '採用 59% / 候補 41%')
    expect(
      JSON.parse(window.localStorage.getItem(PROMPT_SPLIT_STORAGE_KEY) ?? '{}'),
    ).toEqual({ adopt: 59 })

    first.unmount()
    renderView()
    expect(splitHandle()).toHaveAttribute('aria-valuenow', '59')
  })

  it('仕切りをドラッグして比率を変える', () => {
    setViewportWidth(1400)
    const { container } = renderView()
    const layout = container.querySelector<HTMLElement>('[data-promptlab-chips-layout]')!
    layout.getBoundingClientRect = () =>
      ({ left: 100, top: 0, width: 1000, height: 600, right: 1100, bottom: 600 }) as DOMRect

    const handle = splitHandle()
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 650 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 720 })

    // (720 - 100) / 1000 = 62%
    expect(handle).toHaveAttribute('aria-valuenow', '62')
    fireEvent.pointerUp(window, { pointerId: 1 })

    // 範囲外へ振っても 30〜70 に丸める。
    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 650 })
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 0 })
    expect(handle).toHaveAttribute('aria-valuenow', '30')
    fireEvent.pointerUp(window, { pointerId: 2 })
  })

  it('候補の「＋」で左の採用チップが増え、チップから候補へ戻せる', async () => {
    setViewportWidth(1400)
    const { container } = renderView()
    const adopt = container.querySelector<HTMLElement>('[data-promptlab-adopt-zone]')!

    fireEvent.click(screen.getByRole('button', { name: '「cinematic lighting」を採用' }))

    const chip = await screen.findByRole('button', {
      name: '「cinematic lighting」を候補へ戻す',
    })
    expect(adopt.contains(chip)).toBe(true)
    expect(
      screen.queryByRole('button', { name: '「cinematic lighting」を採用' }),
    ).toBeNull()

    fireEvent.click(chip)
    expect(
      await screen.findByRole('button', { name: '「cinematic lighting」を採用' }),
    ).toBeInTheDocument()
  })

  it('Ctrl+E でエディタを折りたたんでも候補ペインは残る', () => {
    setViewportWidth(1400)
    const { container } = renderView()
    const candidateColumn = container.querySelector<HTMLElement>('[data-promptlab-adopt-list]')!

    expect(candidateColumn.className).toContain('flex-1')
    expect(container.querySelector('[data-promptlab-editor-collapsed]')).toBeNull()

    fireEvent.keyDown(window, { key: 'e', ctrlKey: true })

    expect(container.querySelector('[data-promptlab-editor-collapsed]')).not.toBeNull()
    expect(container.querySelector('[data-promptlab-adopt-list]')).toBe(candidateColumn)
    expect(
      candidateColumn.contains(screen.getByRole('listbox', { name: '候補' })),
    ).toBe(true)

    fireEvent.keyDown(window, { key: 'e', ctrlKey: true })
    expect(container.querySelector('[data-promptlab-editor-collapsed]')).toBeNull()
  })

  it('候補が 0 件でも 2 カラムのレイアウトが崩れない', () => {
    setViewportWidth(1400)
    const { container } = renderView({ candidates: [] })

    expect(container.querySelector('[data-promptlab-chips-layout]')).toHaveAttribute(
      'data-layout',
      'split',
    )
    expect(screen.getByRole('listbox', { name: '候補' })).toBeInTheDocument()
    expect(screen.getByText(/候補がまだありません/)).toBeInTheDocument()
  })
})
