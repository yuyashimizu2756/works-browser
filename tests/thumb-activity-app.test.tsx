/**
 * #53: App への配線。
 *
 * - サムネ非表示（既定）でも、生成中はヘッダーに小さな進捗が出る
 * - 表示 ON にしたら消え、既存の `ThumbStatus` だけになる（二重表示しない）
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThumbProgress, ThumbStatusInfo } from '../src/api'
import App from '../src/App'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        start: index * 300,
      })),
    getTotalSize: () => options.count * 300,
    measure: () => {},
  }),
}))

const harness = vi.hoisted(() => {
  type Handler = (event: { payload: unknown }) => void
  return {
    status: vi.fn(),
    listeners: new Map<string, Handler[]>(),
  }
})

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    const list = harness.listeners.get(name) ?? []
    list.push(handler)
    harness.listeners.set(name, list)
    return () => {
      harness.listeners.set(
        name,
        (harness.listeners.get(name) ?? []).filter((item) => item !== handler),
      )
    }
  }),
}))

vi.mock('../src/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api')>()
  return {
    ...actual,
    api: { ...actual.api, thumbStatus: harness.status },
  }
})

function status(overrides: Partial<ThumbStatusInfo> = {}): ThumbStatusInfo {
  return {
    queue: { pending: 361, ready: 957, total: 1318 },
    settings: {
      max_edge: 512,
      quality: 75,
      parallelism: 8,
      cache_dir: 'C:\\thumbs',
      ffmpeg: null,
      ffmpeg_source: 'none',
    },
    generating: true,
    in_flight: [],
    failed: 3,
    ...overrides,
  }
}

function emit(name: string, payload: ThumbProgress) {
  for (const handler of harness.listeners.get(name) ?? []) handler({ payload })
}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return 1040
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
  harness.status.mockReset()
  harness.listeners.clear()
  window.localStorage.clear()
})

describe('#53 サムネ非表示中の進捗', () => {
  it('非表示のまま生成中なら出て、表示 ON では二重表示しない', async () => {
    harness.status.mockResolvedValue(status())
    window.history.replaceState({}, '', '/?thumbs=hidden')
    const view = render(<App />)

    await waitFor(
      () => expect(document.querySelector('[data-thumb-toggle="labeled"]')).not.toBeNull(),
      { timeout: 5000 },
    )

    await act(async () => {
      emit('thumbs://progress', { done: 45, total: 361, in_flight: [11, 12] })
    })

    const label = await screen.findByText('サムネ 45 / 361')
    expect(label.closest('[data-thumb-activity]')).not.toBeNull()
    // 既存 ThumbStatus は非表示中は描画されない
    expect(document.querySelectorAll('[data-thumb-breakdown]')).toHaveLength(0)

    const toggle = document.querySelector<HTMLElement>('[data-thumb-toggle="labeled"]')!
    fireEvent.click(toggle)

    // 表示 ON になったら #53 のインジケータは消える
    await waitFor(() => expect(document.querySelector('[data-thumb-activity]')).toBeNull())
    // 既存の ThumbStatus だけが残る（二重表示しない）
    await waitFor(() =>
      expect(document.querySelectorAll('[data-thumb-breakdown]')).toHaveLength(1),
    )

    view.unmount()
  })
})
