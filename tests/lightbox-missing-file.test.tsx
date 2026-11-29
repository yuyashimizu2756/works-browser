/**
 * #54: ライトボックスで実体が無いファイルを開いたとき。
 *
 * メディアの error で `drop_missing_file` を呼び、索引から外れたら
 * 「ファイルが見つかりません（索引から外しました）」を出す。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Lightbox } from '../src/library/Lightbox'
import { makeFile } from './fixtures'

vi.mock('../src/api', () => ({
  api: {
    getFilePosition: vi.fn(async () => null),
    saveFilePosition: vi.fn(async () => undefined),
    openFile: vi.fn(async () => ({ opened: false, removed: true })),
    dropMissingFile: vi.fn(async () => true),
    filePath: vi.fn(async () => 'D:\\Works\\root-1\\work-1\\a.png'),
    playbackLog: vi.fn(async () => undefined),
  },
}))

import { api } from '../src/api'

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('#54 実体なしのファイル', () => {
  it('画像が読めず索引から外れたらトーストを出し、確認は 1 回だけ', async () => {
    const file = makeFile({
      id: 91,
      thumb_path: 'data:image/png;base64,AAAA',
    })
    const view = render(
      <Lightbox
        files={[file]}
        index={0}
        hasMore={false}
        loadingMore={false}
        onRequestMore={() => undefined}
        onIndexChange={() => undefined}
        onClose={() => undefined}
        bench={false}
        thumbnailVisible
      />,
    )

    const image = view.container.querySelector('img')
    expect(image).not.toBeNull()
    fireEvent.error(image as HTMLImageElement)
    // フォールバック画像の error でも二重に確認しない
    fireEvent.error(image as HTMLImageElement)

    await waitFor(() =>
      expect(screen.getByText('ファイルが見つかりません（索引から外しました）')).toBeInTheDocument(),
    )
    expect(api.dropMissingFile).toHaveBeenCalledTimes(1)
    expect(api.dropMissingFile).toHaveBeenCalledWith(91)
  })

  it('外部プレイヤーで開けず索引から外れたら同じ文言を出す', async () => {
    // メディア自体は読める想定（ここでは実体あり）で、外部プレイヤーだけ失敗させる
    vi.mocked(api.dropMissingFile).mockResolvedValue(false)
    const file = makeFile({ id: 92, kind: 'video', name: 'a.mp4', duration_ms: 1000 })
    render(
      <Lightbox
        files={[file]}
        index={0}
        hasMore={false}
        loadingMore={false}
        onRequestMore={() => undefined}
        onIndexChange={() => undefined}
        onClose={() => undefined}
        bench={false}
      />,
    )

    const video = document.querySelector('video:not([data-scrub-preview-video])')
    expect(video).not.toBeNull()
    fireEvent.error(video as HTMLVideoElement)

    fireEvent.click(await screen.findByRole('button', { name: '外部プレイヤーで開く' }))
    await waitFor(() =>
      expect(screen.getByText('ファイルが見つかりません（索引から外しました）')).toBeInTheDocument(),
    )
    expect(api.openFile).toHaveBeenCalledWith(92)
  })
})
