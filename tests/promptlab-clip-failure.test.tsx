/**
 * #178: クリップの再生に失敗したときの理由表示。
 *
 * - `<video>` のエラーコードを出す
 * - `plclip` の HTTP ステータスと理由（ルート外・未設定など）を出す
 * - パスを出す（黒いままにしない）
 * - 自動再生がブロックされたら「再生」ボタンを出す
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClipPreview, METADATA_TIMEOUT_MS } from '../src/promptlab/ClipPreview'
import type { PromptLabClip } from '../src/promptlab/clipModel'

const mocks = vi.hoisted(() => ({
  convertFileSrc: vi.fn((path: string, scheme: string) => `${scheme}://${path}`),
  clipMediaStatus: vi.fn(),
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
      clipMediaStatus: mocks.clipMediaStatus,
    },
  }
})

function clip(overrides: Partial<PromptLabClip> = {}): PromptLabClip {
  return {
    id: 'X:/prompts/batch-01/clips/a.mp4',
    name: 'batch-01 / a',
    thumbSrc: null,
    detail: 'an adult woman',
    path: 'X:/prompts/batch-01/clips/a.mp4',
    clipPath: 'X:/prompts/batch-01/clips/a.mp4',
    ...overrides,
  }
}

/** jsdom の `<video>` に `error.code` を載せる。 */
function failVideo(video: HTMLVideoElement, code: number) {
  Object.defineProperty(video, 'error', {
    configurable: true,
    value: { code, message: `media error ${code}` },
  })
  fireEvent.error(video)
}

let playSpy: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true })
  mocks.clipMediaStatus.mockResolvedValue(null)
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
  vi.useRealTimers()
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  delete (window.HTMLMediaElement.prototype as unknown as { play?: unknown }).play
  delete (window.HTMLMediaElement.prototype as unknown as { pause?: unknown }).pause
})

describe('#178 再生できない理由を出す', () => {
  it('動画エラーコード・HTTP ステータス・パスを出す', async () => {
    mocks.clipMediaStatus.mockResolvedValue({
      status: 200,
      message: '再生できます',
      bytes: 1024,
      mime: 'video/mp4',
      playable: true,
    })
    const { container } = render(<ClipPreview clip={clip()} previewVisible />)
    const video = container.querySelector('video') as HTMLVideoElement

    failVideo(video, 4)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('このクリップを再生できません')
    expect(alert).toHaveTextContent('SRC_NOT_SUPPORTED')
    expect(alert).toHaveTextContent('動画エラーコード')
    expect(alert).toHaveTextContent('4（')
    expect(alert).toHaveTextContent('HTTP ステータス')
    await waitFor(() => expect(alert).toHaveTextContent('200'))
    expect(alert).toHaveTextContent('X:/prompts/batch-01/clips/a.mp4')
    expect(mocks.clipMediaStatus).toHaveBeenCalledWith('X:/prompts/batch-01/clips/a.mp4')
  })

  it('プロンプトルート外はサーバの理由をそのまま出す', async () => {
    mocks.clipMediaStatus.mockResolvedValue({
      status: 403,
      message: 'プロンプトのフォルダの外は配信できません',
      bytes: 0,
      mime: 'application/octet-stream',
      playable: false,
    })
    const { container } = render(<ClipPreview clip={clip()} previewVisible />)
    failVideo(container.querySelector('video') as HTMLVideoElement, 4)

    const alert = await screen.findByRole('alert')
    await waitFor(() =>
      expect(alert).toHaveTextContent('プロンプトのフォルダの外は配信できません'),
    )
    expect(alert).toHaveTextContent('403')
  })

  it('再読み込みで <video> を作り直す', async () => {
    mocks.clipMediaStatus.mockResolvedValue({
      status: 404,
      message: 'クリップが見つかりません',
      bytes: 0,
      mime: 'application/octet-stream',
      playable: false,
    })
    const { container } = render(<ClipPreview clip={clip()} previewVisible />)
    const before = container.querySelector('video')
    failVideo(before as HTMLVideoElement, 4)
    await screen.findByRole('alert')

    fireEvent.click(screen.getByRole('button', { name: '再読み込み' }))

    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('自動再生がブロックされたら「再生」ボタンを出す', async () => {
    playSpy.mockRejectedValueOnce(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }))
    const { container } = render(<ClipPreview clip={clip()} previewVisible />)

    const notice = await waitFor(() => {
      const element = container.querySelector('[data-autoplay-blocked]')
      expect(element).not.toBeNull()
      return element as HTMLElement
    })
    expect(notice).toHaveTextContent('自動再生はブラウザにブロックされました')

    fireEvent.click(screen.getByRole('button', { name: '再生' }))
    expect(playSpy).toHaveBeenCalledTimes(2)
  })

  it('メタデータが来ないまま時間が経ったら理由・HTTP ステータス・パスを出す', async () => {
    vi.useFakeTimers()
    mocks.clipMediaStatus.mockResolvedValue({
      status: 200,
      message: '再生できます',
      bytes: 1024,
      mime: 'video/mp4',
      playable: true,
    })
    const { container } = render(<ClipPreview clip={clip()} previewVisible />)

    await act(async () => {
      vi.advanceTimersByTime(METADATA_TIMEOUT_MS + 100)
      await Promise.resolve()
      await Promise.resolve()
    })

    const notice = container.querySelector<HTMLElement>('[data-clip-timeout]')
    expect(notice).not.toBeNull()
    expect(notice).toHaveTextContent('動画の読み込みが完了しません')
    expect(notice).toHaveTextContent('X:/prompts/batch-01/clips/a.mp4')
    expect(mocks.clipMediaStatus).toHaveBeenCalledWith('X:/prompts/batch-01/clips/a.mp4')
  })
})
