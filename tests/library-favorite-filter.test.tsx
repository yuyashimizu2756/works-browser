/**
 * #51 / #59 / #62: お気に入りの入口。
 *
 * #59 でツールバーの★と `Shift+F` は「ファイルモード＋絞り込み」ではなく管理画面を
 * 開くようになり、#62 でその画面はヘッダーの「ブックマーク」タブへ昇格した。
 * 作品カードには押せない「★ N」バッジだけが出る（#51 のまま）。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig, FilePage, WorkPage } from '../src/api'
import { api } from '../src/api'
import { LibraryView } from '../src/library/LibraryView'
import { resetFavoriteFoldersForTests } from '../src/library/favoriteFolders'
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

function setup() {
  const onViewModeChange = vi.fn()
  const onOpenBookmarks = vi.fn()
  const view = render(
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
      bench={false}
      benchCount={0}
      viewMode="works"
      onViewModeChange={onViewModeChange}
      onOpenBookmarks={onOpenBookmarks}
      onToggleThumbnails={vi.fn()}
      thumbnailsVisible={false}
    />,
  )
  return { view, onViewModeChange, onOpenBookmarks }
}

describe('#59 お気に入りの入口', () => {
  it('ツールバーの★でブックマークタブを開く', async () => {
    const { onOpenBookmarks, onViewModeChange } = setup()
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))

    fireEvent.click(screen.getByRole('button', { name: 'ブックマークタブを開く' }))

    expect(onOpenBookmarks).toHaveBeenCalledTimes(1)
    expect(onViewModeChange).not.toHaveBeenCalled()
  })

  it('Shift+F でも同じタブを開く', async () => {
    const { onOpenBookmarks, onViewModeChange } = setup()
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))

    fireEvent.keyDown(window, { key: 'F', code: 'KeyF', shiftKey: true })

    expect(onOpenBookmarks).toHaveBeenCalledTimes(1)
    expect(onViewModeChange).not.toHaveBeenCalled()
  })

  it('作品カードには押せない「★ N」バッジだけが出る', async () => {
    setup()
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))
    expect(document.querySelector('[data-work-favorite-badge]')).toHaveTextContent('1')
    const card = document.querySelector('[data-work-id]') as HTMLElement
    expect(card.querySelector('[data-work-favorite]')).toBeNull()
    expect(card.querySelector('[data-work-favorite-wrapper]')).toBeNull()
  })
})

describe('#61 ★で一覧を作り直さない', () => {
  beforeEach(() => {
    resetFavoriteFoldersForTests()
    vi.spyOn(api, 'listFavoriteFolders').mockResolvedValue([])
    vi.spyOn(api, 'loadConfig').mockResolvedValue({
      last_favorite_folder: null,
    } as AppConfig)
    vi.spyOn(api, 'setFileFavorite').mockResolvedValue(true)
  })

  it('★を付けてもファイル一覧・作品一覧を再取得せず、作品の「★ N」だけを更新する', async () => {
    const files = [
      makeFile({ id: 1, name: 'a.png', favorite: false, thumb_path: '/demo/a.png' }),
    ]
    let fileCalls = 0
    let workCalls = 0
    const fileSource = async (): Promise<FilePage> => {
      fileCalls += 1
      return { total: files.length, files }
    }
    const workSource = async (): Promise<WorkPage> => {
      workCalls += 1
      return { total: 1, works: [makeWork({ id: 1, favorite_files: 1 })] }
    }

    const element = (mode: 'files' | 'works') => (
      <LibraryView
        roots={[]}
        rootAccents={new Map()}
        onOpenWork={vi.fn()}
        onOpenFile={vi.fn()}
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
        thumbnailsVisible
      />
    )
    const view = render(element('files'))

    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(1))
    const callsAfterFirstPage = fileCalls
    const workCallsAfterFirstPage = workCalls
    const image = document.querySelector<HTMLImageElement>('[data-file-id="1"] img')
    expect(image).not.toBeNull()

    fireEvent.click(document.querySelector<HTMLElement>('[data-file-favorite]')!)

    await waitFor(() => expect(api.setFileFavorite).toHaveBeenCalledWith(1, true))
    // 一覧（ファイル / 作品）は読み直さない
    expect(fileCalls).toBe(callsAfterFirstPage)
    expect(workCalls).toBe(workCallsAfterFirstPage)
    // ページ全体が作り直されないので <img> は同じノードのまま
    expect(document.querySelector('[data-file-id="1"] img')).toBe(image)

    // 作品一覧へ切り替えると、該当作品のバッジだけ 1 → 2 になっている
    view.rerender(element('works'))
    await waitFor(() => expect(document.querySelectorAll('[data-work-id]').length).toBe(1))
    expect(document.querySelector('[data-work-favorite-badge]')).toHaveTextContent('2')
    expect(fileCalls).toBe(callsAfterFirstPage)
    expect(workCalls).toBe(workCallsAfterFirstPage)
  })
})
