/**
 * #64: 一覧（ブックマーク / ファイル一覧）から開くライトボックス。
 *
 * - 一覧の項目は作品詳細を挟まず、その一覧のフィード（お気に入り / 絞り込み結果）で開く
 * - 次 / 前はその一覧の中だけを回り、お気に入り以外・絞り込み外へは出ない
 * - `Esc` で元の一覧（検索語などの絞り込み・スクロール位置）へ戻る
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileKindFilter, FilePage, FileQuery, FileSortKey, FileSummary } from '../src/api'
import { FavoritesView } from '../src/library/FavoritesView'
import { FilesView } from '../src/library/FilesView'
import type { FilePageSource } from '../src/library/useFileFeed'
import { makeFile } from './fixtures'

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

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState({}, '', '/?thumbs=hidden')
})

/** ライトボックス内の表示中ファイル名（上部バー）を返す。 */
function lightboxFileName(): string | null {
  const box = document.querySelector<HTMLElement>('[data-lightbox]')
  if (!box) return null
  const topbar = box.querySelector<HTMLElement>('[data-lightbox-topbar]')
  const name = topbar?.querySelector<HTMLElement>('span.truncate')
  return name?.textContent?.trim() ?? null
}

/** 「N / 全体」の位置表示（サイズ・日付の兄弟要素は含めない）。 */
function lightboxPosition(): string | null {
  const position = document.querySelector<HTMLElement>('[data-lightbox-position]')
  return position?.querySelector<HTMLElement>('span')?.textContent?.trim() ?? null
}

async function waitForTiles(count: number) {
  await waitFor(
    () =>
      expect(document.querySelectorAll('[role="listitem"][data-file-id]').length).toBe(count),
    { timeout: 5000 },
  )
}

async function waitForLightbox() {
  await waitFor(() => expect(document.querySelector('[data-lightbox]')).not.toBeNull(), {
    timeout: 5000,
  })
}

async function pressEscape() {
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(document.querySelector('[data-lightbox]')).toBeNull(), {
    timeout: 5000,
  })
}

// ---------------------------------------------------------------------------
// ブックマーク（お気に入り）一覧
// ---------------------------------------------------------------------------

const favoriteFiles: FileSummary[] = [
  makeFile({ id: 1, name: 'a.png', favorite: true, favorite_folder_id: 1 }),
  makeFile({ id: 2, name: 'b.png', favorite: true, favorite_folder_id: 2 }),
  makeFile({ id: 3, name: 'not-favorite.png', favorite: false }),
]

const favoriteSource: FilePageSource = async (query: FileQuery): Promise<FilePage> => {
  const needle = query.search?.trim().toLowerCase() ?? ''
  const rows = favoriteFiles.filter(
    (file) =>
      file.favorite &&
      (!needle || file.name.toLowerCase().includes(needle) || file.rel_path.includes(needle)),
  )
  return { total: rows.length, files: rows }
}

function renderFavorites(source: FilePageSource = favoriteSource) {
  return render(
    <FavoritesView
      roots={[]}
      rootAccents={new Map()}
      source={source}
      refreshToken={0}
      thumbnailsVisible={false}
      onToggleThumbnails={vi.fn()}
      bench
      benchCount={0}
      searchRef={{ current: null }}
      onOpenRoots={vi.fn()}
      onOpenFiles={vi.fn()}
    />,
  )
}

describe('#64 ブックマーク一覧のライトボックス', () => {
  it('項目をクリックすると作品詳細を挟まず、その一覧の並びで開く', async () => {
    renderFavorites()
    await waitForTiles(2)

    fireEvent.click(document.querySelector<HTMLElement>('[data-file-id="1"]')!)
    await waitForLightbox()

    expect(document.querySelector('[data-work-detail]')).toBeNull()
    expect(lightboxFileName()).toBe('a.png')
    expect(lightboxPosition()).toBe('1 / 2')
  })

  it('次 / 前はお気に入りの中だけを回る（お気に入り以外は出ない）', async () => {
    renderFavorites()
    await waitForTiles(2)

    fireEvent.click(document.querySelector<HTMLElement>('[data-file-id="1"]')!)
    await waitForLightbox()

    fireEvent.keyDown(document, { key: 'ArrowRight' })
    await waitFor(() => expect(lightboxFileName()).toBe('b.png'))
    expect(lightboxPosition()).toBe('2 / 2')

    // 末尾: お気に入り以外（not-favorite.png）へは進まない
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    await waitFor(() => expect(lightboxPosition()).toBe('2 / 2'))
    expect(lightboxFileName()).toBe('b.png')

    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    await waitFor(() => expect(lightboxFileName()).toBe('a.png'))
  })

  it('絞り込み中は絞り込み結果の中だけを回り、Esc で絞り込みごと戻る', async () => {
    renderFavorites()
    await waitForTiles(2)

    fireEvent.change(screen.getByRole('searchbox', { name: 'お気に入りを検索' }), {
      target: { value: 'b.png' },
    })
    await waitForTiles(1)

    fireEvent.click(document.querySelector<HTMLElement>('[data-file-id="2"]')!)
    await waitForLightbox()
    expect(lightboxFileName()).toBe('b.png')
    expect(lightboxPosition()).toBe('1 / 1')

    // 絞り込み結果は 1 件だけなので、次へは進まない
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    await waitFor(() => expect(lightboxPosition()).toBe('1 / 1'))

    await pressEscape()
    // 元の一覧（ブックマーク・検索語）へ戻る
    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()
    expect(screen.getByRole('searchbox', { name: 'お気に入りを検索' })).toHaveValue('b.png')
    await waitForTiles(1)
  })

  it('端まで来たら、同じ一覧の続きを追加読み込みして進む', async () => {
    const pagedFiles: FileSummary[] = [
      makeFile({ id: 21, name: 'p1.png', favorite: true }),
      makeFile({ id: 22, name: 'p2.png', favorite: true }),
      makeFile({ id: 23, name: 'p3.png', favorite: true }),
    ]
    // 1 ページ 2 件。3 件目は同じフィードの 2 ページ目（offset 2）から読む。
    const offsets: number[] = []
    const pagedSource: FilePageSource = async (query: FileQuery): Promise<FilePage> => {
      offsets.push(query.offset ?? 0)
      const rows = pagedFiles.filter((file) => file.favorite)
      const offset = query.offset ?? 0
      return { total: rows.length, files: rows.slice(offset, offset + 2) }
    }

    renderFavorites(pagedSource)
    await waitForTiles(2)

    fireEvent.click(document.querySelector<HTMLElement>('[data-file-id="21"]')!)
    await waitForLightbox()

    // 一覧の端まで来ると、同じフィードの続きが読み込まれる。
    await waitForTiles(3)
    expect(offsets).toContain(2)

    fireEvent.keyDown(document, { key: 'ArrowRight' })
    await waitFor(() => expect(lightboxFileName()).toBe('p2.png'))
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    await waitFor(() => expect(lightboxFileName()).toBe('p3.png'))
    expect(lightboxPosition()).toBe('3 / 3')

    // 最後の 1 件より先へは進まない
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    await waitFor(() => expect(lightboxPosition()).toBe('3 / 3'))
  })
})

// ---------------------------------------------------------------------------
// ファイル一覧（絞り込み中）
// ---------------------------------------------------------------------------

const listFiles: FileSummary[] = [
  makeFile({ id: 10, name: 'v1.mp4', kind: 'video' }),
  makeFile({ id: 11, name: 'v2.mp4', kind: 'video' }),
  makeFile({ id: 12, name: 'i1.png', kind: 'image' }),
]

const listSource: FilePageSource = async (query: FileQuery): Promise<FilePage> => {
  const needle = query.search?.trim().toLowerCase() ?? ''
  const rows = listFiles.filter(
    (file) =>
      (!query.kind || file.kind === query.kind) &&
      (!needle || file.name.toLowerCase().includes(needle)),
  )
  return { total: rows.length, files: rows }
}

function renderFiles({
  kind = 'all',
  onLightboxOpenChange,
}: {
  kind?: FileKindFilter
  onLightboxOpenChange?: (open: boolean) => void
} = {}) {
  return render(
    <FilesView
      roots={[]}
      rootAccents={new Map()}
      source={listSource}
      refreshToken={0}
      thumbnailsVisible={false}
      onToggleThumbnails={vi.fn()}
      bench
      searchRef={{ current: null }}
      search=""
      onSearchChange={vi.fn()}
      kind={kind}
      onKindChange={vi.fn()}
      rootId={null}
      onRootIdChange={vi.fn()}
      sort={'mtime' as FileSortKey}
      onSortChange={vi.fn()}
      dir="desc"
      onToggleDir={vi.fn()}
      metaSearch={false}
      onMetaSearchChange={vi.fn()}
      viewMode="files"
      onViewModeChange={vi.fn()}
      onOpenRoots={vi.fn()}
      onLightboxOpenChange={onLightboxOpenChange}
    />,
  )
}

describe('#64 ファイル一覧のライトボックス', () => {
  it('絞り込み中の一覧はその結果の中だけを回り、Esc で一覧へ戻る', async () => {
    renderFiles({ kind: 'video' })
    await waitForTiles(2)

    fireEvent.click(document.querySelector<HTMLElement>('[data-file-id="10"]')!)
    await waitForLightbox()
    expect(lightboxFileName()).toBe('v1.mp4')
    expect(lightboxPosition()).toBe('1 / 2')

    fireEvent.keyDown(document, { key: 'ArrowRight', shiftKey: true })
    await waitFor(() => expect(lightboxFileName()).toBe('v2.mp4'))

    // 絞り込み外（i1.png）へは進まない
    fireEvent.keyDown(document, { key: 'ArrowRight', shiftKey: true })
    await waitFor(() => expect(lightboxPosition()).toBe('2 / 2'))
    expect(lightboxFileName()).toBe('v2.mp4')

    await pressEscape()
    await waitForTiles(2)
    expect(document.querySelector('[data-work-detail]')).toBeNull()
  })

  it('開閉を App へ知らせる（確認ダイアログを前面に出すため）', async () => {
    const onLightboxOpenChange = vi.fn()
    renderFiles({ kind: 'all', onLightboxOpenChange })
    await waitForTiles(3)

    fireEvent.click(document.querySelector<HTMLElement>('[data-file-id="10"]')!)
    await waitForLightbox()
    expect(onLightboxOpenChange).toHaveBeenLastCalledWith(true)

    await pressEscape()
    expect(onLightboxOpenChange).toHaveBeenLastCalledWith(false)
  })
})
