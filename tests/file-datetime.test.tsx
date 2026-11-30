/**
 * #80: ファイル一覧の日時を時刻まで表示する。
 *
 * - ファイル行（CompactFilesList）は `11/29 14:30`（今年）の形式
 * - 作品行（CompactWorksList）は従来どおり日付だけ
 * - ファイル一覧の列見出しは「更新日時」、作品一覧は「更新日」のまま
 */
import { render } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { CompactFilesList, CompactWorksList } from '../src/library/CompactList'
import { formatFileDate, formatShortDate } from '../src/lib/format'
import { makeFile, makeWork } from './fixtures'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        start: index * 44,
      })),
    getTotalSize: () => options.count * 44,
    measure: () => {},
  }),
}))

const now = new Date()
/** 今年の 11/29 14:30（ローカル時刻）。 */
const mtime = new Date(now.getFullYear(), 10, 29, 14, 30).getTime()

beforeAll(() => {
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

const shared = {
  total: 1,
  hasMore: false,
  loading: false,
  onLoadMore: vi.fn(),
  onOpen: vi.fn(),
  onToggle: vi.fn(),
  selectedIds: new Set<number>(),
  rootLabels: new Map<number, string>(),
  rootAccents: new Map<number, string>(),
  resetKey: '',
  bench: false,
  empty: null,
}

describe('#80 ファイル一覧の日時表示', () => {
  it('ファイル行は時刻まで、作品行は日付だけ', () => {
    render(
      <CompactFilesList
        {...shared}
        files={[makeFile({ id: 1, name: 'a.png', mtime })]}
        firstPageMs={null}
      />,
    )
    const fileRow = document.querySelector('[data-file-id="1"]') as HTMLElement
    expect(fileRow.textContent).toContain(formatFileDate(mtime))
    expect(fileRow.textContent).toContain('11/29 14:30')
    expect(document.body.textContent).toContain('更新日時')
    // 作品一覧用の見出しはファイル一覧には出さない
    expect(document.querySelector('[aria-label="作品一覧（サムネ非表示）"]')).toBeNull()
  })

  it('作品行は従来どおり日付だけ（年/月/日）', () => {
    render(
      <CompactWorksList
        {...shared}
        works={[makeWork({ id: 2, title: '作品 2', mtime })]}
      />,
    )
    const workRow = document.querySelector('[data-work-id="2"]') as HTMLElement
    expect(workRow.textContent).toContain(formatShortDate(mtime))
    expect(workRow.textContent).not.toContain(formatFileDate(mtime))
    expect(document.body.textContent).toContain('更新日')
    expect(document.body.textContent).not.toContain('更新日時')
  })

  it('去年のファイルは年が付く', () => {
    const lastYear = new Date(now.getFullYear() - 1, 10, 29, 14, 30).getTime()
    render(
      <CompactFilesList
        {...shared}
        files={[makeFile({ id: 3, name: 'old.png', mtime: lastYear })]}
        firstPageMs={null}
      />,
    )
    const fileRow = document.querySelector('[data-file-id="3"]') as HTMLElement
    expect(fileRow.textContent).toContain(`${now.getFullYear() - 1}/11/29 14:30`)
  })
})
