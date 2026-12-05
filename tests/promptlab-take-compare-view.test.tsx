/**
 * #165: 比較ビューの同期再生（jsdom の `<video>` はモック）。
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TakeCompareView } from '../src/promptlab/TakeCompareView'
import type { CompareTake } from '../src/promptlab/takeCompare'

function take(key: string, label: string, overrides: Partial<CompareTake> = {}): CompareTake {
  return {
    key,
    label,
    fileName: `${key}.mp4`,
    src: `http://media.test/${key}.mp4`,
    seed: 12345,
    at: new Date(2026, 11, 4, 14, 5).getTime(),
    status: 'neutral',
    path: `X:/out/batch-01/clips/${key}.mp4`,
    batchPath: 'X:/out/batch-01',
    takeId: key,
    ...overrides,
  }
}

type MockVideo = HTMLVideoElement & {
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
}

/**
 * jsdom は `<video>` の再生を実装していない。currentTime / paused / duration を
 * 自前の値にし、play / pause でイベントを出す（フックはイベントで追従する）。
 */
function mockVideo(video: HTMLVideoElement): MockVideo {
  let time = 0
  let paused = true
  Object.defineProperty(video, 'duration', { configurable: true, value: 5 })
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => time,
    set: (value: number) => {
      time = value
    },
  })
  Object.defineProperty(video, 'paused', {
    configurable: true,
    get: () => paused,
  })
  const play = vi.fn(() => {
    paused = false
    video.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  const pause = vi.fn(() => {
    paused = true
    video.dispatchEvent(new Event('pause'))
  })
  Object.defineProperty(video, 'play', { configurable: true, value: play })
  Object.defineProperty(video, 'pause', { configurable: true, value: pause })
  return video as MockVideo
}

function setTime(video: HTMLVideoElement, seconds: number) {
  video.currentTime = seconds
}

function videos(): MockVideo[] {
  return [...document.querySelectorAll('video')] as MockVideo[]
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('#165 テイク比較ビュー', () => {
  it('3 本を master に追従させ、0.15 秒を超えたずれだけ補正する', () => {
    render(<TakeCompareView takes={[take('a', 'take a'), take('b', 'take b'), take('c', 'take c')]} onClose={() => undefined} />)

    const [master, second, third] = videos().map(mockVideo)
    expect(master).toBeDefined()
    expect(second.muted).toBe(true)
    expect(third.muted).toBe(true)

    // master の timeupdate で他を同じ位置へ。
    setTime(master, 2)
    fireEvent.timeUpdate(master)
    expect(second.currentTime).toBeCloseTo(2)
    expect(third.currentTime).toBeCloseTo(2)

    // 0.15 秒以内は触らない。
    setTime(second, 2.1)
    fireEvent.timeUpdate(master)
    expect(second.currentTime).toBeCloseTo(2.1)

    // 0.15 秒を超えたら補正する。
    setTime(third, 2.3)
    fireEvent.timeUpdate(master)
    expect(third.currentTime).toBeCloseTo(2)

    // シーク（seeking / seeked）でも合わせる。
    setTime(master, 3.5)
    fireEvent.seeking(master)
    expect(second.currentTime).toBeCloseTo(3.5)
    expect(third.currentTime).toBeCloseTo(3.5)
  })

  it('再生は master だけ音声を出し、他はミュートで一緒に再生する', () => {
    render(<TakeCompareView takes={[take('a', 'take a'), take('b', 'take b')]} onClose={() => undefined} />)
    const [master, second] = videos().map(mockVideo)

    fireEvent.click(screen.getByRole('button', { name: '再生' }))

    expect(master.play).toHaveBeenCalled()
    expect(second.play).toHaveBeenCalled()
    expect(master.muted).toBe(false)
    expect(second.muted).toBe(true)
    expect(screen.getByRole('button', { name: '一時停止' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '一時停止' }))
    expect(master.pause).toHaveBeenCalled()
    expect(second.pause).toHaveBeenCalled()
  })

  it('←/→ でコマ送りし、ループで先頭へ戻る', () => {
    render(<TakeCompareView takes={[take('a', 'take a'), take('b', 'take b')]} onClose={() => undefined} />)
    const [master, second] = videos().map(mockVideo)
    setTime(master, 2)
    fireEvent.timeUpdate(master)

    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(master.paused).toBe(true)
    expect(master.currentTime).toBeCloseTo(2 + 1 / 24)
    expect(second.currentTime).toBeCloseTo(2 + 1 / 24)

    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(master.currentTime).toBeCloseTo(2)

    const loop = screen.getByRole('button', { name: 'ループ再生' })
    fireEvent.click(loop)
    expect(loop).toHaveAttribute('aria-pressed', 'true')

    setTime(master, 5)
    fireEvent.ended(master)
    expect(master.currentTime).toBe(0)
    expect(second.currentTime).toBe(0)
    expect(master.play).toHaveBeenCalled()
  })

  it('各タイルに seed / 長さ / 生成時刻 / 採用状態を出し、採用を押せる', () => {
    const onAdopt = vi.fn()
    render(
      <TakeCompareView
        takes={[
          take('a', 'take a', { status: 'adopted', seed: 111 }),
          take('b', 'take b', { status: 'rejected', seed: 222 }),
        ]}
        onClose={() => undefined}
        onAdopt={onAdopt}
      />,
    )
    videos().forEach(mockVideo)
    videos().forEach((video) => fireEvent.loadedMetadata(video))

    expect(screen.getByText('seed 111')).toBeInTheDocument()
    expect(screen.getByText('seed 222')).toBeInTheDocument()
    expect(screen.getAllByText('長さ 0:05')).toHaveLength(2)
    expect(screen.getAllByText('生成 12/4 14:05')).toHaveLength(2)
    expect(document.querySelector('[data-compare-status="adopted"]')).toHaveTextContent('採用')
    expect(document.querySelector('[data-compare-status="rejected"]')).toHaveTextContent('却下')

    fireEvent.click(screen.getByRole('button', { name: '「take b」を採用' }))
    expect(onAdopt).toHaveBeenCalledWith(expect.objectContaining({ key: 'b', takeId: 'b' }))
  })

  it('A/B フリップは表示だけを切り替え、master を移動する', () => {
    render(<TakeCompareView takes={[take('a', 'take a'), take('b', 'take b')]} onClose={() => undefined} />)
    videos().forEach(mockVideo)

    fireEvent.click(screen.getByRole('button', { name: 'A/B フリップ' }))
    const firstTile = document.querySelector('[data-compare-take="a"]')
    const secondTile = document.querySelector('[data-compare-take="b"]')
    expect(firstTile).not.toHaveAttribute('data-compare-hidden')
    expect(secondTile).toHaveAttribute('data-compare-hidden', 'true')

    fireEvent.click(screen.getByRole('button', { name: /A\/B を切り替え/ }))
    expect(document.querySelector('[data-compare-take="a"]')).toHaveAttribute(
      'data-compare-hidden',
      'true',
    )
    expect(document.querySelector('[data-compare-take="b"]')).toHaveAttribute(
      'data-compare-master',
      'true',
    )
  })
})
