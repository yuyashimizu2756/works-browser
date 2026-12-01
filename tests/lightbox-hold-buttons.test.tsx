/**
 * #90: ライトボックスの前後ボタンを押しっぱなしにしたときの連続移動。
 *
 * ボタンは pointerdown で 1 回動いてから #86 と同じタイマー（最初 300ms・
 * 以降 80ms）でリピートし、離す / 外れる / キーボードでは 1 回だけ動く。
 * index は App と同じように親で持ち、`onIndexChange` で更新する。
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileSummary, Tag, WorkMark } from '../src/api'
import { Lightbox } from '../src/library/Lightbox'
import { emptyMark, setTagData } from '../src/library/tagData'
import type { TagData } from '../src/library/tagData'
import { makeFile } from './fixtures'

const PREV_LABEL = '前のファイル（← / Shift+←）'
const NEXT_LABEL = '次のファイル（→ / Shift+→）'
const POINTER_ID = 1

function createFakeTagData() {
  const marks = new Map<number, WorkMark>()
  const tags: Tag[] = []
  const data: TagData = {
    listTags: async () => tags,
    createTag: async (name, color) => {
      const tag: Tag = { id: tags.length + 1, name, color, created_at: 0, works: 0 }
      tags.push(tag)
      return tag
    },
    deleteTag: async () => {},
    getWorkTags: async () => [],
    setWorkTags: async () => [],
    tagSuggestions: async () => [],
    getWorkMark: async (workId) => marks.get(workId) ?? emptyMark(workId),
    setWorkMark: async (workId, mark) => {
      const next: WorkMark = { ...emptyMark(workId), ...mark }
      marks.set(workId, next)
      return next
    },
    recordOpen: async (workId) => marks.get(workId) ?? emptyMark(workId),
    setFileFavorite: async (_fileId, favorite) => favorite,
  }
  return data
}

function files(...ids: number[]): FileSummary[] {
  return ids.map((id) => makeFile({ id }))
}

/** App と同じく index を親で持つ（リピート中の再描画を再現する）。 */
function Harness({
  items,
  initialIndex = 0,
  hasMore = false,
  onIndexChange,
  onRequestMore,
}: {
  items: FileSummary[]
  initialIndex?: number
  hasMore?: boolean
  onIndexChange: (index: number) => void
  onRequestMore: () => void
}) {
  const [index, setIndex] = useState(initialIndex)
  return (
    <Lightbox
      files={items}
      index={index}
      hasMore={hasMore}
      loadingMore={false}
      onRequestMore={onRequestMore}
      onIndexChange={(next) => {
        onIndexChange(next)
        setIndex(next)
      }}
      onClose={vi.fn()}
      bench={false}
    />
  )
}

function renderHarness(options: {
  items: FileSummary[]
  initialIndex?: number
  hasMore?: boolean
}) {
  const onIndexChange = vi.fn()
  const onRequestMore = vi.fn()
  const view = render(
    <Harness
      items={options.items}
      initialIndex={options.initialIndex}
      hasMore={options.hasMore}
      onIndexChange={onIndexChange}
      onRequestMore={onRequestMore}
    />,
  )
  return { ...view, onIndexChange, onRequestMore }
}

beforeEach(() => {
  setTagData(createFakeTagData())
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
  vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})

afterEach(() => {
  setTagData(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('#90 前後ボタンの押しっぱなし', () => {
  it('pointerdown で 1 回進み、300ms → 80ms ごとにリピートして pointerup で止まる', () => {
    vi.useFakeTimers()
    const { onIndexChange } = renderHarness({ items: files(1, 2, 3, 4, 5) })
    const next = screen.getByLabelText(NEXT_LABEL)

    fireEvent.pointerDown(next, { button: 0, pointerId: POINTER_ID })
    expect(onIndexChange).toHaveBeenCalledTimes(1)
    expect(onIndexChange).toHaveBeenLastCalledWith(1)

    act(() => vi.advanceTimersByTime(299))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(1))
    expect(onIndexChange).toHaveBeenCalledTimes(2)
    expect(onIndexChange).toHaveBeenLastCalledWith(2)

    act(() => vi.advanceTimersByTime(79))
    expect(onIndexChange).toHaveBeenCalledTimes(2)
    act(() => vi.advanceTimersByTime(1))
    expect(onIndexChange).toHaveBeenCalledTimes(3)
    expect(onIndexChange).toHaveBeenLastCalledWith(3)

    fireEvent.pointerUp(next, { button: 0, pointerId: POINTER_ID })
    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(3)
  })

  it('押してすぐ離すと 1 回だけ動き、直後の click で二重に進まない', () => {
    vi.useFakeTimers()
    const { onIndexChange } = renderHarness({ items: files(1, 2, 3) })
    const next = screen.getByLabelText(NEXT_LABEL)

    fireEvent.pointerDown(next, { button: 0, pointerId: POINTER_ID })
    fireEvent.pointerUp(next, { button: 0, pointerId: POINTER_ID })
    // 実ブラウザは pointerup の後に click（detail > 0）を 1 回出す
    fireEvent.click(next, { detail: 1 })

    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
    expect(onIndexChange).toHaveBeenLastCalledWith(1)
  })

  it('左ボタン以外の pointerdown では動かない', () => {
    vi.useFakeTimers()
    const { onIndexChange } = renderHarness({ items: files(1, 2, 3) })
    const next = screen.getByLabelText(NEXT_LABEL)

    fireEvent.pointerDown(next, { button: 2, pointerId: POINTER_ID })
    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).not.toHaveBeenCalled()
  })

  it('pointerleave でリピートが止まる', () => {
    vi.useFakeTimers()
    const { onIndexChange } = renderHarness({ items: files(1, 2, 3) })
    const next = screen.getByLabelText(NEXT_LABEL)

    fireEvent.pointerDown(next, { button: 0, pointerId: POINTER_ID })
    fireEvent.pointerLeave(next, { pointerId: POINTER_ID })
    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
  })

  it('ウィンドウの blur でリピートが止まる', () => {
    vi.useFakeTimers()
    const { onIndexChange } = renderHarness({ items: files(1, 2, 3) })
    const next = screen.getByLabelText(NEXT_LABEL)

    fireEvent.pointerDown(next, { button: 0, pointerId: POINTER_ID })
    fireEvent.blur(window)
    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
  })

  it('先頭では「前へ」が無く、index 0 で長押ししても戻らない（クランプ）', () => {
    vi.useFakeTimers()
    const first = renderHarness({ items: files(1, 2, 3), initialIndex: 0 })
    expect(screen.queryByLabelText(PREV_LABEL)).toBeNull()
    first.unmount()

    const { onIndexChange } = renderHarness({ items: files(1, 2, 3), initialIndex: 1 })
    const prev = screen.getByLabelText(PREV_LABEL)
    fireEvent.pointerDown(prev, { button: 0, pointerId: POINTER_ID })
    expect(onIndexChange).toHaveBeenCalledTimes(1)
    expect(onIndexChange).toHaveBeenLastCalledWith(0)

    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
  })

  it('末尾で hasMore が無ければ「次へ」ボタン自体が出ない（クランプ）', () => {
    vi.useFakeTimers()
    const { onIndexChange, onRequestMore } = renderHarness({
      items: files(1, 2, 3),
      initialIndex: 2,
    })

    expect(screen.queryByLabelText(NEXT_LABEL)).toBeNull()
    expect(onIndexChange).not.toHaveBeenCalled()
    expect(onRequestMore).not.toHaveBeenCalled()
  })

  it('末尾で hasMore があれば追加読み込みし、読み込み後も続けて進める', () => {
    vi.useFakeTimers()
    const onIndexChange = vi.fn()
    const onRequestMore = vi.fn()
    const view = render(
      <Harness
        items={files(1, 2)}
        initialIndex={1}
        hasMore
        onIndexChange={onIndexChange}
        onRequestMore={onRequestMore}
      />,
    )

    const next = screen.getByLabelText(NEXT_LABEL)
    // 末尾に近づくと既存の先読みが走るので、ボタン押下ぶんの増加だけを見る。
    const before = onRequestMore.mock.calls.length
    fireEvent.pointerDown(next, { button: 0, pointerId: POINTER_ID })
    expect(onIndexChange).not.toHaveBeenCalled()
    expect(onRequestMore).toHaveBeenCalledTimes(before + 1)

    // 読み込み完了で親がファイルを増やす
    view.rerender(
      <Harness
        items={files(1, 2, 3, 4)}
        initialIndex={1}
        hasMore={false}
        onIndexChange={onIndexChange}
        onRequestMore={onRequestMore}
      />,
    )

    act(() => vi.advanceTimersByTime(300))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
    expect(onIndexChange).toHaveBeenLastCalledWith(2)
    act(() => vi.advanceTimersByTime(80))
    expect(onIndexChange).toHaveBeenCalledTimes(2)
    expect(onIndexChange).toHaveBeenLastCalledWith(3)
  })

  it('Enter / Space ではリピートせず 1 回だけ動く', () => {
    vi.useFakeTimers()
    const { onIndexChange } = renderHarness({ items: files(1, 2, 3) })
    const next = screen.getByLabelText(NEXT_LABEL)

    fireEvent.keyDown(next, { key: 'Enter' })
    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
    expect(onIndexChange).toHaveBeenLastCalledWith(1)

    fireEvent.keyDown(next, { key: ' ' })
    fireEvent.keyDown(next, { key: ' ', repeat: true })
    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(2)
    expect(onIndexChange).toHaveBeenLastCalledWith(2)
  })

  it('アンマウントでリピートが止まる', () => {
    vi.useFakeTimers()
    const { onIndexChange, unmount } = renderHarness({ items: files(1, 2, 3) })
    const next = screen.getByLabelText(NEXT_LABEL)

    fireEvent.pointerDown(next, { button: 0, pointerId: POINTER_ID })
    unmount()
    act(() => vi.advanceTimersByTime(1000))
    expect(onIndexChange).toHaveBeenCalledTimes(1)
  })
})
