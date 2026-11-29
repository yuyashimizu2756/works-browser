/**
 * #57: ★の保存操作とフォルダ選択ポップオーバー。
 *
 * - 未登録 → 1 クリックで最後に使ったフォルダ（無ければ未分類）
 * - 登録済み → 1 クリックで解除
 * - 右クリック → フォルダ一覧 / 未分類 / 新しいフォルダ…
 * - 同名フォルダの作成失敗では保存しない（ロールバック）
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig, FavoriteFolder } from '../src/api'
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
  // jsdom にはレイアウトが無いため、グリッドの幅・高さを固定する。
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

const folders: FavoriteFolder[] = [  { id: 10, parent_id: null, name: '参考', sort_order: 0, created_at: 0, count: 1 },
  { id: 11, parent_id: null, name: '素材', sort_order: 1, created_at: 0, count: 0 },
]

function configWith(last: number | null): AppConfig {
  return { last_favorite_folder: last } as AppConfig
}

function renderGrid(options: {
  favorite?: boolean
  folderId?: number | null
  onToggleFavorite?: ReturnType<typeof vi.fn>
} = {}) {
  const file = makeFile({
    id: 1,
    name: 'a.png',
    favorite: options.favorite ?? false,
    favorite_folder_id: options.folderId ?? null,
  })
  const onToggleFavorite = options.onToggleFavorite ?? vi.fn(async () => {})
  render(
    <FileGrid
      files={[file]}
      total={1}
      hasMore={false}
      loading={false}
      firstPageMs={null}
      onLoadMore={() => {}}
      onOpen={() => {}}
      onToggle={() => {}}
      onToggleFavorite={onToggleFavorite}
      selectedIds={new Set()}
      rootLabels={new Map()}
      rootAccents={new Map()}
      thumbnailVisible={false}
      resetKey=""
      bench={false}
      empty={null}
    />,
  )
  return { file, onToggleFavorite }
}

async function star(): Promise<HTMLElement> {
  const button = document.querySelector<HTMLElement>('[data-file-favorite]')
  expect(button).not.toBeNull()
  return button!
}

beforeEach(() => {
  vi.clearAllMocks()
  resetFavoriteFoldersForTests()
  vi.spyOn(api, 'listFavoriteFolders').mockResolvedValue(folders)
  vi.spyOn(api, 'loadConfig').mockResolvedValue(configWith(10))
  vi.spyOn(api, 'setFileFavorite').mockResolvedValue(true)
  vi.spyOn(api, 'createFavoriteFolder').mockResolvedValue({
    id: 12,
    parent_id: null,
    name: '新規',
    sort_order: 2,
    created_at: 0,
    count: 0,
  })
})

describe('#57 ★の保存操作', () => {
  it('未登録の 1 クリックは最後に使ったフォルダへ保存する', async () => {
    const { file, onToggleFavorite } = renderGrid()
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.click(await star())

    await waitFor(() => expect(onToggleFavorite).toHaveBeenCalledWith(file, true, 10))
    expect(await star()).toHaveAttribute('aria-pressed', 'true')
    expect(await star()).toHaveAttribute('data-file-favorite-folder', '10')
  })

  it('最後のフォルダが無ければ未分類へ保存する', async () => {
    vi.mocked(api.loadConfig).mockResolvedValue(configWith(null))
    const { file, onToggleFavorite } = renderGrid()
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.click(await star())

    await waitFor(() => expect(onToggleFavorite).toHaveBeenCalledWith(file, true, null))
  })

  it('登録済みの 1 クリックは解除する', async () => {
    const { file, onToggleFavorite } = renderGrid({ favorite: true, folderId: 10 })
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.click(await star())

    await waitFor(() => expect(onToggleFavorite).toHaveBeenCalledWith(file, false, null))
  })

  it('保存に失敗したら★を元へ戻す', async () => {
    const onToggleFavorite = vi.fn(async () => {
      throw new Error('failed')
    })
    renderGrid({ onToggleFavorite })
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.click(await star())

    const button = await star()
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'))
    expect(button).toHaveAttribute('data-file-favorite-folder', '')
  })
})

describe('#57 フォルダ選択ポップオーバー', () => {
  it('右クリックでフォルダ一覧を開き、選んだフォルダへ保存する', async () => {
    const { file, onToggleFavorite } = renderGrid({ favorite: true })
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.contextMenu(await star(), { clientX: 40, clientY: 40 })

    const dialog = await screen.findByRole('dialog', { name: 'お気に入りの保存先' })
    expect(dialog).toHaveAttribute('data-favorite-folder-panel')
    expect(screen.getByRole('option', { name: '未分類' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('option', { name: /素材/ }))

    await waitFor(() => expect(onToggleFavorite).toHaveBeenCalledWith(file, true, 11))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'お気に入りの保存先' })).toBeNull(),
    )
  })

  it('未分類を選ぶと null で保存する', async () => {
    const { file, onToggleFavorite } = renderGrid({ favorite: true, folderId: 10 })
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.contextMenu(await star(), { clientX: 40, clientY: 40 })
    fireEvent.click(await screen.findByRole('option', { name: '未分類' }))

    await waitFor(() => expect(onToggleFavorite).toHaveBeenCalledWith(file, true, null))
  })

  it('新しいフォルダを作ってそのまま保存先にできる', async () => {
    const { file, onToggleFavorite } = renderGrid()
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.contextMenu(await star(), { clientX: 40, clientY: 40 })
    fireEvent.click(await screen.findByRole('button', { name: '新しいフォルダ…' }))

    fireEvent.change(screen.getByRole('textbox', { name: '新しいフォルダ名' }), {
      target: { value: '新規' },
    })
    fireEvent.click(screen.getByRole('button', { name: '作成' }))

    await waitFor(() => expect(api.createFavoriteFolder).toHaveBeenCalledWith(null, '新規'))
    await waitFor(() => expect(onToggleFavorite).toHaveBeenCalledWith(file, true, 12))
  })

  it('同名フォルダの失敗では保存せず、開いたままにする', async () => {
    vi.mocked(api.createFavoriteFolder).mockRejectedValue(
      new Error('「新規」は同じ階層に既にあります'),
    )
    const { onToggleFavorite } = renderGrid()
    await waitFor(() => expect(api.listFavoriteFolders).toHaveBeenCalled())

    fireEvent.contextMenu(await star(), { clientX: 40, clientY: 40 })
    fireEvent.click(await screen.findByRole('button', { name: '新しいフォルダ…' }))
    fireEvent.change(screen.getByRole('textbox', { name: '新しいフォルダ名' }), {
      target: { value: '新規' },
    })
    fireEvent.click(screen.getByRole('button', { name: '作成' }))

    await waitFor(() => expect(api.createFavoriteFolder).toHaveBeenCalled())
    expect(onToggleFavorite).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'お気に入りの保存先' })).toBeInTheDocument()
  })
})
