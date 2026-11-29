/**
 * #51: ファイル一覧の「お気に入り」フィルタ。
 *
 * `LibraryView` をファイルモードで描画し、合成のファイルソースを渡して
 * - ツールバーのトグル / `Shift+F` でファイルのお気に入りだけに絞れる
 * - 絞り込み中に★を外すとタイルが消え、件数も 0 になる
 * - 作品一覧には「★お気に入り」トグルが無い
 * を確認する。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FilePage, FileQuery, FileSummary } from '../src/api'
import { api } from '../src/api'
import { LibraryView } from '../src/library/LibraryView'
import type { FilePageSource } from '../src/library/useFileFeed'
import type { LibraryViewMode } from '../src/lib/viewMode'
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
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

function setupFiles() {
  const favorites = new Set([1])
  const files: FileSummary[] = [
    makeFile({ id: 1, name: 'favorite.png', favorite: true }),
    makeFile({ id: 2, name: 'normal.png', favorite: false }),
  ]
  const source: FilePageSource = async (query: FileQuery): Promise<FilePage> => {
    const rows = query.favorite ? files.filter((file) => favorites.has(file.id)) : files
    return {
      total: rows.length,
      files: rows.map((file) => ({ ...file, favorite: favorites.has(file.id) })),
    }
  }
  vi.spyOn(api, 'setFileFavorite').mockImplementation(async (fileId, favorite) => {
    if (favorite) favorites.add(fileId)
    else favorites.delete(fileId)
    return favorite
  })

  const view = render(
    <LibraryView
      roots={[]}
      rootAccents={new Map()}
      onOpenWork={vi.fn()}
      onOpenFile={vi.fn()}
      onOpenRoots={vi.fn()}
      refreshToken={0}
      source={async () => ({ total: 0, works: [] })}
      fileSource={source}
      bench={false}
      benchCount={0}
      viewMode="files"
      onViewModeChange={vi.fn()}
      onToggleThumbnails={vi.fn()}
      thumbnailsVisible={false}
    />,
  )
  return { view, favorites }
}

function tileCount() {
  return document.querySelectorAll('[data-file-id]').length
}

describe('#51 ファイルのお気に入りフィルタ', () => {
  it('トグルと Shift+F で切り替わり、絞り込み中に★を外すとタイルが消える', async () => {
    setupFiles()

    await waitFor(() => expect(tileCount()).toBe(2), { timeout: 5000 })

    fireEvent.click(screen.getByRole('button', { name: 'お気に入りファイルの一覧を表示' }))
    await waitFor(() => expect(tileCount()).toBe(1), { timeout: 5000 })
    const onButton = screen.getByRole('button', { name: 'お気に入りファイルの一覧を解除' })
    expect(onButton).toHaveAttribute('aria-pressed', 'true')
    expect(onButton).toHaveTextContent('1')

    // 絞り込み中に★を外すと、そのタイルが一覧から消える
    const tile = document.querySelector<HTMLElement>('[data-file-id="1"]')
    expect(tile).not.toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: 'favorite.png をお気に入りから外す' }),
    )

    await waitFor(() => expect(tileCount()).toBe(0), { timeout: 5000 })
    expect(
      screen.getByRole('button', { name: 'お気に入りファイルの一覧を解除' }),
    ).toHaveTextContent('0')

    // Shift+F でフィルタを解除すると、外したファイルも含めて戻る
    fireEvent.keyDown(window, { key: 'F', code: 'KeyF', shiftKey: true })
    await waitFor(() => expect(tileCount()).toBe(2), { timeout: 5000 })
    expect(
      screen.getByRole('button', { name: 'お気に入りファイルの一覧を表示' }),
    ).toHaveAttribute('aria-pressed', 'false')

    // #51: F はフォーカス中のファイルの★切替（Shift+F とは別）
    const second = document.querySelector<HTMLElement>('[data-file-id="2"]')
    expect(second).not.toBeNull()
    second!.focus()
    fireEvent.keyDown(window, { key: 'f', code: 'KeyF' })
    await waitFor(() => expect(api.setFileFavorite).toHaveBeenCalledWith(2, true))
  })
})

describe('#51 お気に入りファイルの一覧（作品一覧から）', () => {
  function Harness() {
    const [mode, setMode] = useState<LibraryViewMode>('works')
    const [request, setRequest] = useState<{
      nonce: number
      search: string
      rootId: number | null
    } | null>(null)
    const seq = useRef(0)
    const favorites = new Set([1])
    const files = [
      makeFile({ id: 1, name: 'favorite.png', favorite: true }),
      makeFile({ id: 2, name: 'normal.png', favorite: false }),
    ]
    vi.spyOn(api, 'setFileFavorite').mockImplementation(async (fileId, favorite) => {
      if (favorite) favorites.add(fileId)
      else favorites.delete(fileId)
      return favorite
    })
    const fileSource: FilePageSource = async (query: FileQuery) => {
      const rows = query.favorite ? files.filter((file) => favorites.has(file.id)) : files
      return {
        total: rows.length,
        files: rows.map((file) => ({ ...file, favorite: favorites.has(file.id) })),
      }
    }
    return (
      <LibraryView
        roots={[]}
        rootAccents={new Map()}
        onOpenWork={vi.fn()}
        onOpenFile={vi.fn()}
        onOpenRoots={vi.fn()}
        refreshToken={0}
        source={async () => ({
          total: 1,
          works: [makeWork({ id: 1, title: '作品', favorite_files: 1 })],
        })}
        fileSource={fileSource}
        bench={false}
        benchCount={0}
        viewMode={mode}
        onViewModeChange={setMode}
        onToggleThumbnails={vi.fn()}
        thumbnailsVisible={false}
        onShowFavoriteFiles={(options) => {
          seq.current += 1
          setRequest({
            nonce: seq.current,
            search: options?.search ?? '',
            rootId: options?.rootId ?? null,
          })
          setMode('files')
        }}
        favoriteFilesRequest={request}
      />
    )
  }

  it('★ボタンでファイルモードへ切り替わり、お気に入りだけが並ぶ（もう一度で解除）', async () => {
    render(<Harness />)
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))
    // 作品を絞り込むのではなく、ファイル一覧へ切り替える
    expect(document.querySelector('[data-file-id]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'お気に入りファイルの一覧を表示' }))
    await waitFor(() => expect(tileCount()).toBe(1), { timeout: 5000 })
    expect(
      screen.getByRole('button', { name: 'お気に入りファイルの一覧を解除' }),
    ).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'お気に入りファイルの一覧を解除' }))
    await waitFor(() => expect(tileCount()).toBe(2), { timeout: 5000 })
  })

  it('Shift+F も同じ動作（作品一覧からファイルモード + お気に入り）', async () => {
    render(<Harness />)
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))

    fireEvent.keyDown(window, { key: 'F', code: 'KeyF', shiftKey: true })
    await waitFor(() => expect(tileCount()).toBe(1), { timeout: 5000 })
    expect(
      screen.getByRole('button', { name: 'お気に入りファイルの一覧を解除' }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('作品カードには押せない「★ N」バッジだけが出る', async () => {
    render(<Harness />)
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))
    expect(document.querySelector('[data-work-favorite-badge]')).toHaveTextContent('1')
    const card = document.querySelector('[data-work-id]') as HTMLElement
    expect(card.querySelector('[data-work-favorite]')).toBeNull()
    expect(card.querySelector('[data-work-favorite-wrapper]')).toBeNull()
  })
})
