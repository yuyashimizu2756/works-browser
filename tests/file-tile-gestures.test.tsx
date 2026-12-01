/**
 * #61: ファイルタイルのクリック判定。
 *
 * - 単クリックは開く（従来どおり）。4px 以上動いたら開かない
 * - ★の押し損ない・右クリックでは開かない
 * - 保存先ポップオーバーの背景クリックを背面のタイルへ通さない
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig } from '../src/api'
import { api } from '../src/api'
import { FileGrid } from '../src/library/FileGrid'
import { resetFavoriteFoldersForTests } from '../src/library/favoriteFolders'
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

function renderGrid() {
  const onOpen = vi.fn()
  const onFileContextMenu = vi.fn()
  render(
    <FileGrid
      files={[makeFile({ id: 1, name: 'a.png' }), makeFile({ id: 2, name: 'b.png' })]}
      total={2}
      hasMore={false}
      loading={false}
      firstPageMs={null}
      onLoadMore={() => {}}
      onOpen={onOpen}
      onToggle={() => {}}
      onToggleFavorite={vi.fn(async () => {})}
      onSetFavoriteFolders={vi.fn(async () => {})}
      selectedIds={new Set()}
      rootLabels={new Map()}
      rootAccents={new Map()}
      thumbnailVisible={false}
      resetKey=""
      bench={false}
      empty={null}
      onFileContextMenu={onFileContextMenu}
    />,
  )
  const tile = document.querySelector<HTMLElement>('[data-file-id="1"]')!
  const star = document.querySelector<HTMLElement>('[data-file-favorite]')!
  return { onOpen, onFileContextMenu, tile, star }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetFavoriteFoldersForTests()
  vi.spyOn(api, 'listFavoriteFolders').mockResolvedValue([])
  vi.spyOn(api, 'loadConfig').mockResolvedValue({ last_favorite_folder: null } as AppConfig)
})

describe('#61 タイルのクリック判定', () => {
  it('動かさずに単クリックしたら開く（従来の挙動を維持）', () => {
    const { onOpen, tile } = renderGrid()

    fireEvent.pointerDown(tile, { clientX: 40, clientY: 40, button: 0, pointerId: 1 })
    fireEvent.pointerUp(tile, { clientX: 40, clientY: 40, button: 0, pointerId: 1 })
    fireEvent.click(tile, { clientX: 40, clientY: 40, detail: 1 })

    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('4px 以上動いたらクリック扱いにしない', () => {
    const { onOpen, tile } = renderGrid()

    fireEvent.pointerDown(tile, { clientX: 40, clientY: 40, button: 0, pointerId: 1 })
    fireEvent.pointerMove(tile, { clientX: 45, clientY: 40, button: 0, pointerId: 1 })
    fireEvent.pointerUp(tile, { clientX: 45, clientY: 40, button: 0, pointerId: 1 })
    fireEvent.click(tile, { clientX: 45, clientY: 40, detail: 1 })

    expect(onOpen).not.toHaveBeenCalled()
  })

  it('★を押してもファイルは開かない', () => {
    const { onOpen, star } = renderGrid()

    fireEvent.pointerDown(star, { clientX: 80, clientY: 20, button: 0, pointerId: 1 })
    fireEvent.pointerUp(star, { clientX: 80, clientY: 20, button: 0, pointerId: 1 })
    fireEvent.click(star, { clientX: 80, clientY: 20, detail: 1 })

    expect(onOpen).not.toHaveBeenCalled()
  })

  it('★の上で押して数 px ずれてタイルの click になっても開かない', () => {
    const { onOpen, tile, star } = renderGrid()

    fireEvent.pointerDown(star, { clientX: 80, clientY: 20, button: 0, pointerId: 1 })
    fireEvent.pointerMove(tile, { clientX: 82, clientY: 21, button: 0, pointerId: 1 })
    fireEvent.click(tile, { clientX: 82, clientY: 21, detail: 1 })

    expect(onOpen).not.toHaveBeenCalled()
  })

  it('右クリックでは開かず、メニュー用のコールバックを呼ぶ', () => {
    const { onOpen, onFileContextMenu, tile } = renderGrid()

    const allowed = fireEvent.contextMenu(tile, { clientX: 40, clientY: 40 })

    expect(allowed).toBe(false)
    expect(onOpen).not.toHaveBeenCalled()
    expect(onFileContextMenu).toHaveBeenCalledTimes(1)
    expect(onFileContextMenu.mock.calls[0][0].id).toBe(1)
  })

  it('#86: タイルは HTML5 draggable ではない（掴んでも禁止カーソルを出さない）', () => {
    const { tile } = renderGrid()
    expect(tile.draggable).toBe(false)
    expect(tile.hasAttribute('draggable')).toBe(false)
  })

  it('ダブルクリックでは開く', () => {
    const { onOpen, tile } = renderGrid()

    fireEvent.doubleClick(tile, { clientX: 40, clientY: 40, detail: 2 })

    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})

describe('#61 保存先ポップオーバーの背景', () => {
  it('背景をクリックすると閉じるが、背面のタイルは開かない', async () => {
    const { onOpen, star } = renderGrid()

    fireEvent.contextMenu(star, { clientX: 40, clientY: 40 })
    await screen.findByRole('dialog', { name: 'お気に入りの保存先' })

    const backdrop = document.querySelector<HTMLElement>('[data-favorite-folder-backdrop]')
    expect(backdrop).not.toBeNull()
    fireEvent.click(backdrop!)

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'お気に入りの保存先' })).toBeNull(),
    )
    expect(onOpen).not.toHaveBeenCalled()
  })
})
