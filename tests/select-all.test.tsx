/**
 * #86: 作品一覧・ファイル一覧の Ctrl+A が、読み込み済みだけでなく
 * 絞り込み結果の全件を選択し、件数と合計サイズを出す。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { FilePage, FileQuery, WorkPage, WorkQuery } from '../src/api'
import { LibraryView } from '../src/library/LibraryView'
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
      observe() {}
      disconnect() {}
    },
  )
})

const files = [
  makeFile({ id: 1, name: 'a.png', bytes: 1_000 }),
  makeFile({ id: 2, name: 'b.png', bytes: 2_000 }),
]
const works = [
  makeWork({ id: 1, title: '作品 1', total_bytes: 1_000 }),
  makeWork({ id: 2, title: '作品 2', total_bytes: 2_000 }),
]

const fileSource = async (query: FileQuery): Promise<FilePage> => ({
  files: files.slice(query.offset, query.offset + query.limit),
  total: files.length,
})
const workSource = async (query: WorkQuery): Promise<WorkPage> => ({
  works: works.slice(query.offset, query.offset + query.limit),
  total: works.length,
})

function renderLibrary(mode: 'works' | 'files' | 'timeline') {
  return render(
    <LibraryView
      roots={[]}
      rootAccents={new Map()}
      onOpenWork={vi.fn()}
      onOpenRoots={vi.fn()}
      refreshToken={0}
      source={workSource}
      fileSource={fileSource}
      bench={false}
      benchCount={0}
      viewMode={mode}
      onViewModeChange={vi.fn()}
      onOpenBookmarks={vi.fn()}
      onToggleThumbnails={vi.fn()}
      thumbnailsVisible={false}
    />,
  )
}

describe('#86 Ctrl+A（作品一覧・ファイル一覧）', () => {
  it('作品一覧: Ctrl+A で全件選択し、件数と合計サイズを出す', async () => {
    renderLibrary('works')
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(2))

    fireEvent.keyDown(window, { key: 'a', code: 'KeyA', ctrlKey: true })

    await waitFor(() => expect(screen.getByText('2 件選択')).toBeInTheDocument())
    expect(screen.getByText('2.9 KB')).toBeInTheDocument()
  })

  it('ファイル一覧: Ctrl+A で全件選択し、件数と合計サイズを出す', async () => {
    renderLibrary('files')
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(2))

    fireEvent.keyDown(window, { key: 'a', code: 'KeyA', ctrlKey: true })

    await waitFor(() => expect(screen.getByText('2 件選択')).toBeInTheDocument())
    expect(screen.getByText('2.9 KB')).toBeInTheDocument()
  })

  it('検索入力中は Ctrl+A を奪わない', async () => {
    renderLibrary('files')
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(2))

    const input = document.createElement('input')
    document.body.append(input)
    fireEvent.keyDown(input, { key: 'a', code: 'KeyA', ctrlKey: true })
    await Promise.resolve()
    expect(screen.queryByText('2 件選択')).toBeNull()
    input.remove()
  })

  it('タイムライン: Ctrl+A で全件選択し、件数と合計サイズを出す', async () => {
    renderLibrary('timeline')
    await waitFor(() =>
      expect(document.querySelectorAll('[data-work-id]').length).toBe(2),
    )

    fireEvent.keyDown(window, { key: 'a', code: 'KeyA', ctrlKey: true })

    await waitFor(() => expect(screen.getByText('2 件選択')).toBeInTheDocument())
    expect(screen.getByText('2.9 KB')).toBeInTheDocument()
  })

  it.each([
    ['works', '[data-work-id]'],
    ['files', '[data-file-id]'],
    ['timeline', '[data-work-id]'],
  ] as const)('ツールバーの「全選択」ボタンでも全件選択する（%s）', async (mode, selector) => {
    renderLibrary(mode)
    await waitFor(() => expect(document.querySelectorAll(selector).length).toBe(2))

    fireEvent.click(screen.getByRole('button', { name: '全選択' }))

    await waitFor(() => expect(screen.getByText('2 件選択')).toBeInTheDocument())
    expect(screen.getByText('2.9 KB')).toBeInTheDocument()
  })
})
