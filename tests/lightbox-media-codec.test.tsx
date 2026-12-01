/**
 * #82: ライトボックスの media error でコーデックを調べ、案内と
 * 「H.264 に変換して開く」を出す。
 * #84: 判定キャッシュ（行き来しても維持）・probe 失敗からの再試行・
 * 変換中のファイル切替。
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Lightbox } from '../src/library/Lightbox'
import type { FileSummary } from '../src/api'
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

const vp9Probe = {
  container: 'matroska,webm',
  video_codec: 'vp9',
  audio_codec: 'opus',
  duration_ms: 12_000,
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

function videoFiles(): FileSummary[] {
  return [
    makeFile({ id: 7, kind: 'video', name: 'clip.mp4', duration_ms: 88_860 }),
    makeFile({ id: 8, kind: 'video', name: 'clip2.mp4', duration_ms: 12_000 }),
  ]
}

function renderLightbox(files: FileSummary[], index = 0) {
  return render(
    createElement(Lightbox, {
      files,
      index,
      hasMore: false,
      loadingMore: false,
      onRequestMore: () => undefined,
      onIndexChange: () => undefined,
      onClose: () => undefined,
      bench: false,
    }),
  )
}

function getVideo(container: HTMLElement): HTMLVideoElement {
  return container.querySelector(
    'video:not([data-scrub-preview-video])',
  ) as HTMLVideoElement
}

function failVideo(video: HTMLVideoElement, duration = 88.86) {
  Object.defineProperty(video, 'duration', { configurable: true, value: duration })
  Object.defineProperty(video, 'error', {
    configurable: true,
    value: { code: 4, message: 'MEDIA_ELEMENT_ERROR: Format error' } as MediaError,
  })
  fireEvent(video, new Event('error'))
}

function renderVideo(name = 'clip.mp4') {
  const file = makeFile({
    id: 7,
    kind: 'video',
    name,
    duration_ms: 88_860,
  })
  const view = renderLightbox([file])
  const video = getVideo(view.container)
  failVideo(video)
  return { ...view, file, video }
}

const convertResult = {
  path: 'D:\\Works\\root-1\\work-1\\clip.h264.mp4',
  name: 'clip.h264.mp4',
  bytes: 1024,
  elapsed_ms: 500,
  opened: true,
}

/**
 * #98: API モックを既定値へ戻す。
 *
 * `mockRejectedValueOnce` / `mockImplementationOnce` は「次の 1 回」にしか効かない。
 * 前のテストが残した呼び出しや実装を次へ持ち越さないよう、毎回まっさらに戻して
 * から既定値を入れ直し、テスト本文で必要な分だけ上書きする。
 */
function resetApiMocks() {
  vi.mocked(api.getFilePosition).mockReset().mockResolvedValue(null)
  vi.mocked(api.saveFilePosition).mockReset().mockResolvedValue(undefined)
  vi.mocked(api.openFile).mockReset().mockResolvedValue({ opened: true, removed: false })
  vi.mocked(api.filePath)
    .mockReset()
    .mockResolvedValue('D:\\Works\\root-1\\work-1\\clip.mp4')
  vi.mocked(api.playbackLog).mockReset().mockResolvedValue(undefined)
  vi.mocked(api.dropMissingFile).mockReset().mockResolvedValue(false)
  vi.mocked(api.probeMedia).mockReset().mockResolvedValue(hevcProbe)
  vi.mocked(api.convertToH264).mockReset().mockResolvedValue(convertResult)
}

/**
 * #98: 「H.264 に変換して開く」を、押せる状態になってから押す。
 *
 * このボタンは再生エラーが出た瞬間に描画されるが、コーデック判定（probe）が
 * 終わるまでは `disabled`。要素が出た直後に押すとクリックが捨てられ、変換が
 * 始まらないまま待ち続けてしまう（高負荷時にだけ起きる flaky の正体）。
 * 押下後は API が実際に呼ばれたことまで待ち、クリックが届いたことを確かめる。
 */
async function clickConvertToH264() {
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'H.264 に変換して開く' })).toBeEnabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'H.264 に変換して開く' }))
  await waitFor(() => expect(api.convertToH264).toHaveBeenCalledTimes(1))
}

beforeEach(() => {
  events.handler = null
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  resetApiMocks()
})

afterEach(async () => {
  // #98: 前のテストが残した非同期の状態更新を、次のテストへ持ち越さない
  await act(async () => {})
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
      'この動画は HEVC（H.265）のため再生できません。H.264 に変換すると見られる場合があります。',
    )
    // 既存のエラー表示も残る
    expect(screen.getByText('この形式は再生できません')).toBeInTheDocument()
    expect(api.probeMedia).toHaveBeenCalledWith(7)
  })

  it('probe に失敗したら理由を出し、再試行できる', async () => {
    vi.mocked(api.probeMedia).mockRejectedValueOnce(new Error('ffmpeg がない'))
    const { video } = renderVideo()

    fireEvent(video, new Event('error'))

    await waitFor(() =>
      expect(document.querySelector('[data-lightbox-media-reason]')?.textContent).toContain(
        'ffmpeg がない',
      ),
    )
    // 「不明」に潰さず、失敗した事実と理由を出す（#84 P5）
    expect(document.querySelector('[data-lightbox-media-reason]')?.textContent).not.toContain(
      'コーデック: 不明',
    )

    fireEvent.click(screen.getByRole('button', { name: 'コーデックを再判定' }))

    await waitFor(() =>
      expect(screen.getByText(/HEVC（H\.265）のため再生できません/)).toBeInTheDocument(),
    )
    expect(api.probeMedia).toHaveBeenCalledTimes(2)
  })

  it('probe 中は変換ボタンを無効にする', async () => {
    let resolve: (value: typeof hevcProbe) => void = () => undefined
    vi.mocked(api.probeMedia).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    const { video } = renderVideo()

    fireEvent(video, new Event('error'))

    const button = await screen.findByRole('button', {
      name: 'H.264 に変換して開く',
    })
    expect(button).toBeDisabled()
    expect(screen.getByText('コーデックを調べています…')).toBeInTheDocument()

    await act(async () => {
      resolve(hevcProbe)
      await Promise.resolve()
    })
    await waitFor(() => expect(button).not.toBeDisabled())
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

  it('#86: H.264 でもコンテナ起因なら変換ボタンを出す', async () => {
    vi.mocked(api.probeMedia).mockResolvedValueOnce({
      ...hevcProbe,
      video_codec: 'h264',
    })
    const { video } = renderVideo('clip.mkv')

    fireEvent(video, new Event('error'))

    expect(
      await screen.findByRole('button', { name: 'H.264 に変換して開く' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/H\.264 に変換すると見られる場合があります/)).toBeInTheDocument()
  })
})

describe('#84 コーデック判定のキャッシュ', () => {
  it('HEVC → 別ファイル → 戻る で案内を維持する', async () => {
    vi.mocked(api.probeMedia).mockImplementation(async (id) =>
      id === 7 ? hevcProbe : vp9Probe,
    )
    const files = videoFiles()
    const view = renderLightbox(files, 0)

    failVideo(getVideo(view.container))

    await waitFor(() =>
      expect(screen.getByText(/HEVC（H\.265）のため再生できません/)).toBeInTheDocument(),
    )
    expect(api.probeMedia).toHaveBeenCalledTimes(1)

    // 別のファイルへ（自動再生/判定でエラーになる）
    view.rerender(
      createElement(Lightbox, {
        files,
        index: 1,
        hasMore: false,
        loadingMore: false,
        onRequestMore: () => undefined,
        onIndexChange: () => undefined,
        onClose: () => undefined,
        bench: false,
      }),
    )
    failVideo(getVideo(view.container), 12)
    await waitFor(() =>
      expect(
        screen.getByText('この動画を再生できません（コーデック: VP9）。'),
      ).toBeInTheDocument(),
    )
    expect(api.probeMedia).toHaveBeenCalledTimes(2)

    // 元の HEVC ファイルへ戻る → キャッシュから復元（再判定しない）
    view.rerender(
      createElement(Lightbox, {
        files,
        index: 0,
        hasMore: false,
        loadingMore: false,
        onRequestMore: () => undefined,
        onIndexChange: () => undefined,
        onClose: () => undefined,
        bench: false,
      }),
    )
    failVideo(getVideo(view.container))
    await waitFor(() =>
      expect(screen.getByText(/HEVC（H\.265）のため再生できません/)).toBeInTheDocument(),
    )
    expect(api.probeMedia).toHaveBeenCalledTimes(2)
  })
})

describe('#82 H.264 に変換して開く', () => {
  it('変換を実行し、できたファイル名を案内に残す', async () => {
    const { video } = renderVideo()
    fireEvent(video, new Event('error'))

    await clickConvertToH264()

    expect(api.convertToH264).toHaveBeenCalledWith(7)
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

    await clickConvertToH264()
    await waitFor(() => expect(events.handler).not.toBeNull())

    act(() => {
      events.handler?.({ payload: { file_id: 7, percent: 42 } })
    })
    expect(screen.getByText('変換中… 42%')).toBeInTheDocument()

    await act(async () => {
      resolve(convertResult)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(
        screen.queryByText('変換中… 42%'),
      ).not.toBeInTheDocument(),
    )
  })

  it('変換中に別のファイルへ切り替えても、前のファイルの完了通知は出さない', async () => {
    vi.mocked(api.probeMedia).mockImplementation(async (id) =>
      id === 7 ? hevcProbe : vp9Probe,
    )
    let resolve: (value: unknown) => void = () => undefined
    vi.mocked(api.convertToH264).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }) as never,
    )
    const files = videoFiles()
    const view = renderLightbox(files, 0)
    failVideo(getVideo(view.container))

    await clickConvertToH264()
    expect(api.convertToH264).toHaveBeenCalledWith(7)

    // 変換はバックグラウンドで続く。表示だけ次のファイルに移る
    view.rerender(
      createElement(Lightbox, {
        files,
        index: 1,
        hasMore: false,
        loadingMore: false,
        onRequestMore: () => undefined,
        onIndexChange: () => undefined,
        onClose: () => undefined,
        bench: false,
      }),
    )
    failVideo(getVideo(view.container), 12)
    await waitFor(() =>
      expect(
        screen.getByText('この動画を再生できません（コーデック: VP9）。'),
      ).toBeInTheDocument(),
    )

    await act(async () => {
      resolve(convertResult)
      await Promise.resolve()
    })

    // 旧ファイルの結果は新しいファイルの案内に混ざらない
    expect(document.querySelector('[data-lightbox-converted]')).toBeNull()
    expect(document.body.textContent).not.toContain('clip.h264.mp4')
    expect(api.convertToH264).toHaveBeenCalledTimes(1)
  })

  it('失敗したら理由をライトボックス内に残す', async () => {
    vi.mocked(api.convertToH264).mockRejectedValueOnce(
      new Error('H.264 に変換できません: libx264 がありません'),
    )
    const { video } = renderVideo()
    fireEvent(video, new Event('error'))

    // #98: probe が終わってボタンが押せるようになってから押す（押下は API 呼び出しまで確認）
    await clickConvertToH264()

    await waitFor(() =>
      expect(document.querySelector('[data-lightbox-convert-error]')?.textContent).toContain(
        'libx264 がありません',
      ),
    )
    // 既存の外部プレイヤーは引き続き使える（同じ案内の中に並ぶ）
    expect(screen.getByRole('button', { name: '外部プレイヤーで開く' })).toBeInTheDocument()
  })
})
