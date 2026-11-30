/**
 * #82: ライトボックスの media error でコーデックを調べ、案内と
 * 「H.264 に変換して開く」を出す。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Lightbox } from '../src/library/Lightbox'
import { makeFile } from './fixtures'

const events = vi.hoisted(() => ({
  handler: null as
    | ((event: { payload: { file_id: number; percent: number } }) => void)
    | null,
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(
    async (
      _name: string,
      handler: (event: { payload: { file_id: number; percent: number } }) => void,
    ) => {
      events.handler = handler
      return () => {
        events.handler = null
      }
    },
  ),
}))

const hevcProbe = {
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  video_codec: 'hevc',
  audio_codec: 'aac',
  duration_ms: 88_860,
}

vi.mock('../src/api', () => ({
  api: {
    getFilePosition: vi.fn(async () => null),
    saveFilePosition: vi.fn(async () => undefined),
    openFile: vi.fn(async () => ({ opened: true, removed: false })),
    filePath: vi.fn(async () => 'D:\\Works\\root-1\\work-1\\clip.mp4'),
    playbackLog: vi.fn(async () => undefined),
    dropMissingFile: vi.fn(async () => false),
    probeMedia: vi.fn(async () => hevcProbe),
    convertToH264: vi.fn(async () => ({
      path: 'D:\\Works\\root-1\\work-1\\clip.h264.mp4',
      name: 'clip.h264.mp4',
      bytes: 1024,
      elapsed_ms: 500,
      opened: true,
    })),
  },
}))

import { api } from '../src/api'

function renderVideo(name = 'clip.mp4') {
  const file = makeFile({
    id: 7,
    kind: 'video',
    name,
    duration_ms: 88_860,
  })
  const view = render(
    createElement(Lightbox, {
      files: [file],
      index: 0,
      hasMore: false,
      loadingMore: false,
      onRequestMore: () => undefined,
      onIndexChange: () => undefined,
      onClose: () => undefined,
      bench: false,
    }),
  )
  const video = view.container.querySelector(
    'video:not([data-scrub-preview-video])',
  ) as HTMLVideoElement
  Object.defineProperty(video, 'duration', { configurable: true, value: 88.86 })
  Object.defineProperty(video, 'error', {
    configurable: true,
    value: { code: 4, message: 'MEDIA_ELEMENT_ERROR: Format error' } as MediaError,
  })
  return { ...view, file, video }
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('#82 再生できない理由', () => {
  it('HEVC の動画では、ライトボックス内に残る案内を出す', async () => {
    const { video } = renderVideo()

    fireEvent(video, new Event('error'))

    await waitFor(() =>
      expect(screen.getByText(/HEVC（H\.265）のため再生できません/)).toBeInTheDocument(),
    )
    const reason = document.querySelector('[data-lightbox-media-reason]')
    expect(reason?.textContent).toContain(
      'この動画は HEVC（H.265）のため再生できません。H.264 に変換すると見られます。',
    )
    // 既存のエラー表示も残る
    expect(screen.getByText('この形式は再生できません')).toBeInTheDocument()
    expect(api.probeMedia).toHaveBeenCalledWith(7)
  })

  it('判定できないときは「コーデック: 不明」を出す', async () => {
    vi.mocked(api.probeMedia).mockRejectedValueOnce(new Error('ffmpeg がない'))
    const { video } = renderVideo()

    fireEvent(video, new Event('error'))

    await waitFor(() =>
      expect(
        screen.getByText('この動画を再生できません（コーデック: 不明）。'),
      ).toBeInTheDocument(),
    )
  })

  it('H.264 では HEVC の案内を出さない', async () => {
    vi.mocked(api.probeMedia).mockResolvedValueOnce({
      ...hevcProbe,
      video_codec: 'h264',
    })
    const { video } = renderVideo()

    fireEvent(video, new Event('error'))

    await waitFor(() =>
      expect(
        screen.getByText('この動画を再生できません（コーデック: H.264）。'),
      ).toBeInTheDocument(),
    )
    expect(document.body.textContent).not.toContain('HEVC')
  })
})

describe('#82 H.264 に変換して開く', () => {
  it('変換を実行し、できたファイル名を案内に残す', async () => {
    const { video } = renderVideo()
    fireEvent(video, new Event('error'))

    const button = await screen.findByRole('button', {
      name: 'H.264 に変換して開く',
    })
    fireEvent.click(button)

    await waitFor(() => expect(api.convertToH264).toHaveBeenCalledWith(7))
    await waitFor(() =>
      expect(document.querySelector('[data-lightbox-converted]')?.textContent).toContain(
        'clip.h264.mp4',
      ),
    )
    expect(document.body.textContent).toContain('元のファイルは残っています')
  })

  it('変換中は進捗（%）を出す', async () => {
    let resolve: (value: unknown) => void = () => undefined
    vi.mocked(api.convertToH264).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }) as never,
    )
    const { video } = renderVideo()
    fireEvent(video, new Event('error'))

    fireEvent.click(
      await screen.findByRole('button', { name: 'H.264 に変換して開く' }),
    )
    await waitFor(() => expect(api.convertToH264).toHaveBeenCalled())
    await waitFor(() => expect(events.handler).not.toBeNull())

    act(() => {
      events.handler?.({ payload: { file_id: 7, percent: 42 } })
    })
    expect(screen.getByText('変換中… 42%')).toBeInTheDocument()

    await act(async () => {
      resolve({
        path: 'D:\\Works\\root-1\\work-1\\clip.h264.mp4',
        name: 'clip.h264.mp4',
        bytes: 1024,
        elapsed_ms: 500,
        opened: true,
      })
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(
        screen.queryByText('変換中… 42%'),
      ).not.toBeInTheDocument(),
    )
  })

  it('失敗したら理由をライトボックス内に残す', async () => {
    vi.mocked(api.convertToH264).mockRejectedValueOnce(
      new Error('H.264 に変換できません: libx264 がありません'),
    )
    const { video } = renderVideo()
    fireEvent(video, new Event('error'))

    fireEvent.click(
      await screen.findByRole('button', { name: 'H.264 に変換して開く' }),
    )

    await waitFor(() =>
      expect(document.querySelector('[data-lightbox-convert-error]')?.textContent).toContain(
        'libx264 がありません',
      ),
    )
    // 既存の外部プレイヤーは引き続き使える
    expect(screen.getByRole('button', { name: '外部プレイヤーで開く' })).toBeInTheDocument()
  })
})
