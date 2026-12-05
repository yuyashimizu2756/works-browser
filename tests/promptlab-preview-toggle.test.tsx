/**
 * #187: 工房のプレビューも既定で非表示。
 *
 * - 起動直後は `<video>` を作らず、メディアの URL も要求しない
 * - 非表示中にクリップを選んでもプロンプトだけ読み、再生しない
 * - `Ctrl+Shift+H`・ペインの目・プレースホルダの「表示」で再生できる
 * - もう一度切り替えると `<video>` を外す
 * - 生成結果（テイク）の再生も同じ扱い
 * - 再マウント（起動し直し）で既定の非表示に戻る
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Result } from '../src/api'
import { ThumbnailVisibilityContext } from '../src/library/thumbnailVisibility'
import type { ThumbnailVisibilityValue } from '../src/library/thumbnailVisibility'
import { useThumbnailVisible } from '../src/library/useThumbnailVisible'
import { ClipPreview } from '../src/promptlab/ClipPreview'
import { TakeList } from '../src/promptlab/TakeList'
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

const TAKE: H3Result = {
  id: 'a_woman_walks',
  job_id: 'job_1',
  file_name: 'a_woman_walks_00001_.mp4',
  rel_path: '20261205_a/clips/a_woman_walks_00001_.mp4',
  path: 'X:/out/lab/20261205_a/clips/a_woman_walks_00001_.mp4',
  bytes: 1024,
  label: 'take 1',
  at: 0,
  batch: '20261205_a',
  prompt_path: null,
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

describe('#187 工房のプレビューは既定で非表示', () => {
  it('起動直後の ClipPreview は <video> も URL も作らない', () => {
    const { container } = render(<ClipPreview clip={clip()} />)

    expect(container.querySelector('video')).toBeNull()
    expect(container.querySelector('source')).toBeNull()
    expect(mocks.convertFileSrc).not.toHaveBeenCalled()
    expect(screen.getByText('プレビューは非表示です')).toBeInTheDocument()
    expect(container.querySelector('[data-clip-preview-hidden]')).not.toBeNull()
    expect(playSpy).not.toHaveBeenCalled()
  })

  it('非表示中にクリップを選んでもプロンプトだけ読み、再生しない', async () => {
    const { container } = render(<Harness clips={[clip()]} />)

    fireEvent.click(
      document
        .querySelector<HTMLElement>('[data-prompt-media-id="X:/prompts/batch-01/clips/a.mp4"]')!
        .querySelector('button')!,
    )

    expect(await screen.findByText('an adult woman with a bob and pale skin')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      '「batch-01 / a」のプロンプトを読み込みました',
    )
    expect(container.querySelector('video')).toBeNull()
    expect(mocks.convertFileSrc).not.toHaveBeenCalled()
    expect(playSpy).not.toHaveBeenCalled()
    expect(screen.getByText('プレビューは非表示です')).toBeInTheDocument()
  })

  it('Ctrl+Shift+H で表示すると再生し、もう一度で隠す', async () => {
    const { container } = render(<Harness clips={[clip()]} />)
    fireEvent.click(
      document
        .querySelector<HTMLElement>('[data-prompt-media-id="X:/prompts/batch-01/clips/a.mp4"]')!
        .querySelector('button')!,
    )

    pressPreviewShortcut()

    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    expect(video).toHaveAttribute('src', 'plclip://X:/prompts/batch-01/clips/a.mp4')
    await waitFor(() => expect(playSpy).toHaveBeenCalled())

    pressPreviewShortcut()
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByText('プレビューは非表示です')).toBeInTheDocument()
  })

  it('ペイン上部の目でも表示 / 非表示を切り替えられる', async () => {
    const { container } = render(<Harness clips={[clip()]} />)
    fireEvent.click(
      document
        .querySelector<HTMLElement>('[data-prompt-media-id="X:/prompts/batch-01/clips/a.mp4"]')!
        .querySelector('button')!,
    )

    fireEvent.click(screen.getByRole('button', { name: 'プレビューを表示する' }))
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    await waitFor(() => expect(playSpy).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'プレビューを非表示にする' }))
    expect(container.querySelector('video')).toBeNull()
  })

  it('生成結果（テイク）の再生も既定で非表示', async () => {
    function TakesHarness(): ReactNode {
      const [visible, setVisible] = useState(false)
      return (
        <TakeList
          results={[TAKE]}
          previewVisible={visible}
          onTogglePreview={() => setVisible((current) => !current)}
        />
      )
    }

    const { container } = render(<TakesHarness />)

    expect(container.querySelector('video')).toBeNull()
    expect(mocks.convertFileSrc).not.toHaveBeenCalled()
    expect(screen.getByText('プレビューは非表示です')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'プレビューを表示' }))

    const video = container.querySelector('video')
    expect(video).not.toBeNull()
    expect(video).toHaveAttribute(
      'src',
      'plmedia://20261205_a/clips/a_woman_walks_00001_.mp4',
    )
  })

  it('起動し直すと既定の非表示に戻る（保存しない）', () => {
    const first = render(<Harness clips={[clip()]} />)
    pressPreviewShortcut()
    expect(first.container.querySelector('[data-clip-preview-hidden]')).toBeNull()
    first.unmount()

    const second = render(<Harness clips={[clip()]} />)
    playSpy.mockClear()
    fireEvent.click(
      second.container
        .querySelector<HTMLElement>('[data-prompt-media-id="X:/prompts/batch-01/clips/a.mp4"]')!
        .querySelector('button')!,
    )
    expect(second.container.querySelector('video')).toBeNull()
    expect(second.container.querySelector('[data-clip-preview-hidden]')).not.toBeNull()
    expect(playSpy).not.toHaveBeenCalled()
  })

  it('表示に切り替えるまで #178 のエラー表示は出さない', () => {
    const { container, rerender } = render(<ClipPreview clip={clip()} />)

    expect(container.querySelector('[data-clip-failure]')).toBeNull()
    expect(container.querySelector('[data-clip-timeout]')).toBeNull()

    rerender(<ClipPreview clip={clip()} previewVisible />)
    expect(container.querySelector('video')).not.toBeNull()
  })
})
