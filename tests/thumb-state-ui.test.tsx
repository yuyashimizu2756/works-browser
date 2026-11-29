/**
 * #42: サムネイルの「未生成 / 生成中 / 失敗」の表示。
 *
 * - 純粋関数（ラベル・内訳・ツールチップ）はここで固定する
 * - タイル / カードは文字ラベルを出し、サムネ非表示中は何も出さない
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FileGrid } from '../src/library/FileGrid'
import { WorkCard } from '../src/library/WorkCard'
import {
  thumbStateLabel,
  thumbStateTooltip,
  thumbStatusBreakdown,
  workThumbBadge,
  workThumbTooltip,
} from '../src/lib/thumbState'
import { makeFile, makeWork } from './fixtures'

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

function renderGrid(thumbnailVisible: boolean) {
  const files = [
    makeFile({ id: 1, name: 'ready.png' }),
    makeFile({ id: 2, name: 'pending.png', thumb_state: 'pending' }),
    makeFile({
      id: 3,
      name: 'failed.png',
      thumb_state: 'failed',
      thumb_error: 'decode: broken',
    }),
  ]
  render(
    <FileGrid
      files={files}
      total={files.length}
      hasMore={false}
      loading={false}
      firstPageMs={null}
      onLoadMore={() => undefined}
      onOpen={() => undefined}
      onToggle={() => undefined}
      selectedIds={new Set()}
      rootLabels={new Map()}
      rootAccents={new Map()}
      thumbnailVisible={thumbnailVisible}
      resetKey="test"
      bench={false}
      empty={null}
    />,
  )
  return files
}

describe('thumbState（#42）', () => {
  it('状態のラベルは文字で区別する', () => {
    expect(thumbStateLabel('ready')).toBe('生成済み')
    expect(thumbStateLabel('pending')).toBe('未生成')
    expect(thumbStateLabel('failed')).toBe('失敗')
  })

  it('失敗のツールチップには理由を含める', () => {
    expect(thumbStateTooltip('failed', 'ffmpeg: exit 1')).toBe(
      'サムネイル生成に失敗しました: ffmpeg: exit 1',
    )
    expect(thumbStateTooltip('failed', null)).toBe('サムネイル生成に失敗しました')
    expect(thumbStateTooltip('pending')).toBe('サムネイルはまだ生成されていません')
  })

  it('作品カードのバッジは未生成 / 失敗件数を出し、0 件なら出さない', () => {
    expect(
      workThumbBadge({ coverState: 'pending', coverGenerating: false, pending: 12, failed: 2 }),
    ).toBe('未生成 12 / 失敗 2')
    expect(
      workThumbBadge({ coverState: 'ready', coverGenerating: true, pending: 3, failed: 0 }),
    ).toBe('カバー生成中 / 未生成 3')
    expect(
      workThumbBadge({ coverState: 'ready', coverGenerating: false, pending: 0, failed: 0 }),
    ).toBeNull()
    expect(
      workThumbTooltip({ coverState: 'pending', coverGenerating: false, pending: 12, failed: 2 }),
    ).toContain('カバーはまだ生成されていません')
  })

  it('ツールバーの内訳は生成済み / 未生成 / 生成中 / 失敗の 4 つ', () => {
    expect(thumbStatusBreakdown({ ready: 957, pending: 361, inFlight: 2, failed: 3 })).toBe(
      '生成済み 957 / 未生成 361 / 生成中 2 / 失敗 3',
    )
  })
})

describe('FileGrid のサムネイル状態（#42）', () => {
  it('未生成・失敗は文字ラベル付きで、失敗は理由と再試行を出す', () => {
    renderGrid(true)

    const pending = document.querySelector<HTMLElement>('[data-file-id="2"]')!
    expect(pending.querySelector('[data-thumb-status-badge]')?.textContent).toContain('未生成')

    const failed = document.querySelector<HTMLElement>('[data-file-id="3"]')!
    const badge = failed.querySelector<HTMLElement>('[data-thumb-status-badge]')!
    expect(badge.dataset.thumbState).toBe('failed')
    expect(badge.textContent).toContain('失敗')
    expect(badge.title).toContain('decode: broken')
    expect(failed.querySelector('[data-thumb-retry]')?.textContent).toContain('再試行')

    // 生成済みのタイルにはバッジを出さない
    const ready = document.querySelector<HTMLElement>('[data-file-id="1"]')!
    expect(ready.querySelector('[data-thumb-status-badge]')).toBeNull()
  })

  it('サムネ非表示中は状態バッジも出さない', () => {
    renderGrid(false)
    expect(document.querySelector('[data-thumb-status-badge]')).toBeNull()
    // 非表示中は画像 URL（convertFileSrc）も作らない
    expect(document.querySelector('[data-file-id] img')).toBeNull()
  })
})

describe('WorkCard のサムネイル状態（#42）', () => {
  it('カバーの状態と作品内の件数を小さく出す', () => {
    render(
      <WorkCard
        work={makeWork({
          id: 9,
          title: '静かな海',
          cover_thumb_state: 'pending',
          thumb_pending: 12,
          thumb_failed: 2,
        })}
        rootLabel="ルート A"
        accent="#7c6cff"
        selected={false}
        thumbnailVisible
        bench={false}
        onToggle={() => undefined}
        onOpen={() => undefined}
      />,
    )

    const cover = document.querySelector<HTMLElement>('[data-work-cover]')!
    expect(cover.dataset.coverThumbState).toBe('pending')
    const badge = screen.getByText('未生成 12 / 失敗 2')
    expect(badge.closest('[data-work-thumb-badge]')).not.toBeNull()
  })

  it('サムネ非表示中は作品カードにもバッジを出さない', () => {
    render(
      <WorkCard
        work={makeWork({ id: 10, thumb_pending: 3, thumb_failed: 1 })}
        rootLabel="ルート A"
        accent="#7c6cff"
        selected={false}
        thumbnailVisible={false}
        bench={false}
        onToggle={() => undefined}
        onOpen={() => undefined}
      />,
    )
    expect(document.querySelector('[data-work-thumb-badge]')).toBeNull()
  })
})
