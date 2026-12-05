/**
 * #154 / #187: クリップを選ぶ＝プロンプトを読み込む。動画は既定で非表示。
 *
 * - 行クリック 1 回で (a) プロンプトが採用チップに入り、(b) 右ペインが
 *   「プレビュー」タブへ切り替わる
 * - 既定は非表示なので `<video>` は無く、プレースホルダだけ
 * - `Ctrl+Shift+H`（または目）で表示すると `<video controls>` で再生
 * - Space / ← / → / J / K は表示中に効く
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

const SECOND = clip({
  id: 'X:/prompts/batch-01/clips/b.mp4',
  name: 'batch-01 / b',
  path: 'X:/prompts/batch-01/clips/b.mp4',
  clipPath: 'X:/prompts/batch-01/clips/b.mp4',
  prompt: 'a quiet workshop at night\nneon light spills across the bench',
})

function row(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-prompt-media-id="${id}"]`)
}

function pressPreviewShortcut() {
  fireEvent.keyDown(window, { key: 'h', ctrlKey: true, shiftKey: true, code: 'KeyH' })
}

let playSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  resetClipThumbsForTests()
  resetClipFactsForTests()
  mocks.thumb.mockResolvedValue(null)
  mocks.probe.mockResolvedValue(null)
  mocks.convertFileSrc.mockImplementation((path: string, scheme: string) => `${scheme}://${path}`)
  // `clipSrc` は Tauri の中だけで URL を作る（テストでは在ることにして convertFileSrc をモック）
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
  playSpy = vi.fn(() => Promise.resolve())
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: playSpy,
  })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: vi.fn(),
  })
})

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  delete (window.HTMLMediaElement.prototype as unknown as { play?: unknown }).play
  delete (window.HTMLMediaElement.prototype as unknown as { pause?: unknown }).pause
})

describe('#154 / #187 クリップを選ぶ＝プロンプトを読み込み、表示中だけ再生', () => {
  it('1 回のクリックでプロンプトが読み込まれ、既定では <video> を作らない', async () => {
    const { container } = render(<Harness clips={[clip(), SECOND]} />)

    fireEvent.click(row('X:/prompts/batch-01/clips/a.mp4')!.querySelector('button')!)

    // (a) プロンプトが採用チップへ読み込まれる
    expect(await screen.findByText('an adult woman with a bob and pale skin')).toBeInTheDocument()
    expect(screen.getByText('camera slowly pans left')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('「batch-01 / a」のプロンプトを読み込みました')

    // (b) 右ペインはプレビューへ切り替わるが、既定は非表示で <video> も再生もない
    expect(screen.getByRole('tab', { name: /プレビュー/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('source')).toBeNull()
    expect(screen.getByText('プレビューは非表示です')).toBeInTheDocument()
    expect(playSpy).not.toHaveBeenCalled()

    // 画像の非表示（既定）も維持される: <img> は作らない
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(mocks.thumb).not.toHaveBeenCalled()

    // 表示に切り替えると <video controls> が出て再生が始まる
    pressPreviewShortcut()
    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    expect(video).toHaveAttribute('controls')
    expect(video).toHaveAttribute('src', 'plclip://X:/prompts/batch-01/clips/a.mp4')
    await waitFor(() => expect(playSpy).toHaveBeenCalled())
  })

  it('Space で再生 / 停止、← / → で 5 秒シークする', async () => {
    const { container } = render(<Harness clips={[clip()]} />)
    fireEvent.click(row('X:/prompts/batch-01/clips/a.mp4')!.querySelector('button')!)
    pressPreviewShortcut()

    const video = container.querySelector('video') as HTMLVideoElement
    await waitFor(() => expect(playSpy).toHaveBeenCalledTimes(1))

    fireEvent.keyDown(window, { key: ' ' })
    expect(playSpy).toHaveBeenCalledTimes(2)
    // `paused` は jsdom では true のままなので、pause 側は pause の呼び出しだけ確認する
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(video.currentTime).toBe(5)
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(video.currentTime).toBe(10)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(video.currentTime).toBe(5)
  })

  it('J / K で次の / 前のクリップへ移る', async () => {
    const { container } = render(<Harness clips={[clip(), SECOND]} />)
    fireEvent.click(row('X:/prompts/batch-01/clips/a.mp4')!.querySelector('button')!)
    pressPreviewShortcut()

    expect(row('X:/prompts/batch-01/clips/a.mp4')).toHaveAttribute('data-selected', 'true')

    fireEvent.keyDown(window, { key: 'j' })
    expect(row('X:/prompts/batch-01/clips/b.mp4')).toHaveAttribute('data-selected', 'true')
    expect(container.querySelector('video')).toHaveAttribute(
      'src',
      'plclip://X:/prompts/batch-01/clips/b.mp4',
    )
    expect(screen.getAllByText(/a quiet workshop at night/).length).toBeGreaterThan(0)

    fireEvent.keyDown(window, { key: 'k' })
    expect(row('X:/prompts/batch-01/clips/a.mp4')).toHaveAttribute('data-selected', 'true')
  })

  it('入力欄にフォーカスがあるときはショートカットを奪わない', async () => {
    render(<Harness clips={[clip(), SECOND]} />)
    fireEvent.click(row('X:/prompts/batch-01/clips/a.mp4')!.querySelector('button')!)

    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'j' })
    document.body.removeChild(input)

    // 入力中の `j` ではクリップが動かない
    expect(row('X:/prompts/batch-01/clips/a.mp4')).toHaveAttribute('data-selected', 'true')
  })
})
