/**
 * #53: サムネ非表示中の小さな進捗表示（`ThumbBackgroundStatus`）。
 *
 * - `thumbs://progress` で数値が更新される
 * - `thumb_status` が `generating: false` になったら DOM から消える
 * - ポーリングは 5 秒。非アクティブ時は 30 秒。無効時は 1 回も呼ばない
 * - 画像は出さない。対象 0 件なら何も出さない
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ThumbProgress, ThumbStatusInfo } from '../src/api'
import { ThumbBackgroundStatus } from '../src/components/ThumbBackgroundStatus'
import {
  THUMB_POLL_HIDDEN_INTERVAL_MS,
  THUMB_POLL_INTERVAL_MS,
} from '../src/lib/thumbActivity'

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

vi.mock('../src/api', () => ({
  api: { thumbStatus: harness.status },
}))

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

beforeEach(() => {
  harness.status.mockReset()
  harness.listeners.clear()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => 'visible',
  })
})

describe('ThumbBackgroundStatus（#53）', () => {
  it('イベントで進捗が出て、ツールチップに内訳が入る', async () => {
    harness.status.mockResolvedValue(status())
    render(<ThumbBackgroundStatus enabled />)

    // 開始直後は thumb_status の未生成件数から 0 で出す
    expect(await screen.findByText('サムネ 0 / 361')).toBeInTheDocument()

    await act(async () => {
      emit('thumbs://progress', { done: 45, total: 361, in_flight: [11, 12] })
    })

    const label = screen.getByText('サムネ 45 / 361')
    const indicator = label.closest<HTMLElement>('[data-thumb-activity]')!
    expect(indicator).not.toBeNull()
    expect(indicator.title).toContain('未生成 361')
    expect(indicator.title).toContain('生成中 2')
    expect(indicator.title).toContain('失敗 3')
    expect(indicator.title).toContain('並列 8')
    // #22: 画像は一切出さない
    expect(indicator.querySelector('img')).toBeNull()
  })

  it('完了（generating: false）で自動的に消える', async () => {
    vi.useFakeTimers()
    try {
      harness.status.mockResolvedValue(status())
      render(<ThumbBackgroundStatus enabled />)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(document.querySelector('[data-thumb-activity]')).not.toBeNull()

      harness.status.mockResolvedValue(status({ generating: false }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(THUMB_POLL_INTERVAL_MS)
      })

      expect(document.querySelector('[data-thumb-activity]')).toBeNull()
      expect(screen.queryByText(/サムネ \d/)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('対象 0 件なら DOM に出さない（レイアウトを動かさない）', async () => {
    harness.status.mockResolvedValue(status({ queue: { pending: 0, ready: 10, total: 10 } }))
    render(<ThumbBackgroundStatus enabled />)

    await waitFor(() => expect(harness.status).toHaveBeenCalled())
    expect(document.querySelector('[data-thumb-activity]')).toBeNull()
  })

  it('無効時は購読もポーリングもしない', async () => {
    vi.useFakeTimers()
    try {
      harness.status.mockResolvedValue(status())
      render(<ThumbBackgroundStatus enabled={false} />)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(THUMB_POLL_INTERVAL_MS * 4)
      })

      expect(harness.status).not.toHaveBeenCalled()
      expect(harness.listeners.size).toBe(0)
      expect(document.querySelector('[data-thumb-activity]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ポーリングは 5 秒に 1 回で、非アクティブ中は 30 秒まで延びる', async () => {
    vi.useFakeTimers()
    try {
      harness.status.mockResolvedValue(status({ generating: false }))
      render(<ThumbBackgroundStatus enabled />)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(harness.status).toHaveBeenCalledTimes(1)

      // 4.9 秒ではまだ読まない
      await act(async () => {
        await vi.advanceTimersByTimeAsync(THUMB_POLL_INTERVAL_MS - 100)
      })
      expect(harness.status).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(harness.status).toHaveBeenCalledTimes(2)

      // 非アクティブになったら 5 秒では読まない（30 秒に延ばす）
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(0)
      })
      const afterHidden = harness.status.mock.calls.length
      await act(async () => {
        await vi.advanceTimersByTimeAsync(THUMB_POLL_INTERVAL_MS)
      })
      expect(harness.status).toHaveBeenCalledTimes(afterHidden)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(THUMB_POLL_HIDDEN_INTERVAL_MS - THUMB_POLL_INTERVAL_MS)
      })
      expect(harness.status).toHaveBeenCalledTimes(afterHidden + 1)
    } finally {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      vi.useRealTimers()
    }
  })
})
