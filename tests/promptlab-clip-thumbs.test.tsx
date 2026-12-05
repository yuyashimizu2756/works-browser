/**
 * #154: 工房クリップのサムネイル（可視行だけ遅延）と一覧の見た目。
 *
 * 回帰: 以前は `thumbSrc: null` のままだったため、表示 ON にしても
 * サムネイルが出なかった。ここでは
 *
 * - 非表示中は `thumb_for_path` も `convertFileSrc` も呼ばない
 * - 表示 ON にした行だけ取得し、`<img>` が出る
 * - 生成に失敗しても一覧は壊れない（プレースホルダ）
 * - リスト / グリッドを切り替えられる
 * - 尺・解像度を可視行だけ遅延で出せる
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ThumbnailVisibilityContext } from '../src/library/thumbnailVisibility'
import type { ThumbnailVisibilityValue } from '../src/library/thumbnailVisibility'
import { useThumbnailVisible } from '../src/library/useThumbnailVisible'
import { PromptLabView, type PromptLabViewProps } from '../src/promptlab/PromptLabView'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { resetClipThumbsForTests } from '../src/promptlab/clipThumbs'
import { resetClipFactsForTests } from '../src/promptlab/clipFacts'

const mocks = vi.hoisted(() => ({
  thumb: vi.fn(),
  probe: vi.fn(),
  convertFileSrc: vi.fn((path: string, scheme: string) => `${scheme}://${path}`),
}))

vi.mock('@tauri-apps/api/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tauri-apps/api/core')>()
  return { ...actual, convertFileSrc: mocks.convertFileSrc }
})

vi.mock('../src/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      thumbForPath: mocks.thumb,
      probeClip: mocks.probe,
      loadConfig: vi.fn().mockResolvedValue({ comfy_template_path: '' }),
      h3Status: vi.fn().mockResolvedValue(null),
      h3Results: vi.fn().mockResolvedValue([]),
      comfyTemplateList: vi.fn().mockResolvedValue({ templates: [] }),
    },
  }
})

function Harness(props: PromptLabViewProps): ReactNode {
  const thumbnails = useThumbnailVisible(false)
  const value: ThumbnailVisibilityValue = {
    state: thumbnails.state,
    resolve: thumbnails.resolve,
    resolveRoot: thumbnails.resolveRoot,
    inheritedFrom: thumbnails.inheritedFrom,
    toggle: thumbnails.toggle,
  }
  return (
    <ThumbnailVisibilityContext.Provider value={value}>
      <PromptLabView {...props} />
    </ThumbnailVisibilityContext.Provider>
  )
}

function clip(overrides: Partial<PromptLabClip> = {}): PromptLabClip {
  return {
    id: 'X:/prompts/batch-01/clips/a.mp4',
    name: 'batch-01 / a',
    thumbSrc: null,
    detail: 'an adult woman',
    path: 'X:/prompts/batch-01/clips/a.mp4',
    clipPath: 'X:/prompts/batch-01/clips/a.mp4',
    prompt: 'an adult woman with a bob and pale skin\ncamera slowly pans left',
    ...overrides,
  }
}

function pressThumbnailShortcut() {
  fireEvent.keyDown(window, { key: 'h', ctrlKey: true, shiftKey: true, code: 'KeyH' })
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  resetClipThumbsForTests()
  resetClipFactsForTests()
  mocks.thumb.mockResolvedValue(null)
  mocks.probe.mockResolvedValue(null)
  mocks.convertFileSrc.mockImplementation((path: string, scheme: string) => `${scheme}://${path}`)
})

describe('#154 工房クリップのサムネイル', () => {
  it('非表示中は要求せず、表示 ON にした行だけ取得して <img> を出す', async () => {
    mocks.thumb.mockResolvedValue('C:/thumbs/cached-a.webp')
    const { container } = render(
      <Harness
        clips={[
          clip(),
          clip({
            id: 'X:/prompts/batch-01/clips/b.mp4',
            name: 'batch-01 / b',
            path: 'X:/prompts/batch-01/clips/b.mp4',
            clipPath: 'X:/prompts/batch-01/clips/b.mp4',
          }),
        ]}
      />,
    )

    // 既定は非表示: 画像リクエストも変換も出さない
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(mocks.thumb).not.toHaveBeenCalled()
    expect(mocks.convertFileSrc).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '「batch-01 / a」のサムネイルを表示' }))

    await waitFor(() => expect(mocks.thumb).toHaveBeenCalledTimes(1))
    expect(mocks.thumb).toHaveBeenCalledWith('X:/prompts/batch-01/clips/a.mp4')

    await waitFor(() => {
      const image = container.querySelector('[data-prompt-media-id="X:/prompts/batch-01/clips/a.mp4"] img')
      expect(image).not.toBeNull()
      expect(image).toHaveAttribute('src', 'thumb://cached-a.webp')
    })
    expect(
      container.querySelector('[data-prompt-media-id="X:/prompts/batch-01/clips/b.mp4"] img'),
    ).toBeNull()
    // 表示した 1 件だけ変換する
    expect(mocks.convertFileSrc).toHaveBeenCalledTimes(1)
  })

  it('全体表示にすると可視行ぶんだけ要求する', async () => {
    mocks.thumb.mockResolvedValue('C:/thumbs/cached.webp')
    const { container } = render(
      <Harness
        clips={[
          clip(),
          clip({
            id: 'X:/prompts/batch-01/clips/b.mp4',
            name: 'batch-01 / b',
            path: 'X:/prompts/batch-01/clips/b.mp4',
            clipPath: 'X:/prompts/batch-01/clips/b.mp4',
          }),
        ]}
      />,
    )

    pressThumbnailShortcut()

    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(2))
    expect(mocks.thumb).toHaveBeenCalledTimes(2)
  })

  it('生成に失敗しても一覧は壊れず、プレースホルダのまま', async () => {
    mocks.thumb.mockResolvedValue(null)
    const { container } = render(<Harness clips={[clip()]} />)

    fireEvent.click(screen.getByRole('button', { name: '「batch-01 / a」のサムネイルを表示' }))

    await waitFor(() => expect(mocks.thumb).toHaveBeenCalledTimes(1))
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(within(clipPane()).getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByText('batch-01 / a')).toBeInTheDocument()

    // 閉じて開き直しても、失敗結果をキャッシュして再要求しない
    fireEvent.click(screen.getByRole('button', { name: '「batch-01 / a」のサムネイルを隠す' }))
    fireEvent.click(screen.getByRole('button', { name: '「batch-01 / a」のサムネイルを表示' }))
    await waitFor(() => expect(mocks.thumb).toHaveBeenCalledTimes(1))
  })

  it('リスト / グリッドを切り替えても非表示の作法は変わらない', () => {
    const { container } = render(<Harness clips={[clip()]} />)

    expect(container.querySelector('[data-prompt-media-variant]')).toHaveAttribute(
      'data-prompt-media-variant',
      'list',
    )

    fireEvent.click(screen.getByRole('button', { name: 'グリッド表示' }))
    expect(container.querySelector('[data-prompt-media-variant]')).toHaveAttribute(
      'data-prompt-media-variant',
      'grid',
    )
    expect(window.localStorage.getItem('works-browser.promptlab-list-view')).toBe('grid')
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(mocks.thumb).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'リスト表示' }))
    expect(container.querySelector('[data-prompt-media-variant]')).toHaveAttribute(
      'data-prompt-media-variant',
      'list',
    )
  })

  it('可視行の尺と解像度を出す（取れなければ出さない）', async () => {
    mocks.probe.mockResolvedValue({ duration_ms: 5_000, width: 1080, height: 1920 })
    render(<Harness clips={[clip()]} />)

    expect(await screen.findByText('0:05 · 1080×1920')).toBeInTheDocument()
    expect(mocks.probe).toHaveBeenCalledWith('X:/prompts/batch-01/clips/a.mp4')
  })

  it('尺が取れない行は情報なしで一覧を出す', async () => {
    mocks.probe.mockResolvedValue(null)
    render(<Harness clips={[clip()]} />)

    await waitFor(() => expect(mocks.probe).toHaveBeenCalled())
    expect(document.querySelector('[data-clip-fact]')).toBeNull()
    expect(screen.getByText('batch-01 / a')).toBeInTheDocument()
  })
})

function clipPane(): HTMLElement {
  return screen.getByRole('region', { name: 'クリップ' })
}
