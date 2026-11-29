/**
 * #59: お気に入り管理画面（フォルダツリー＋一覧）。
 *
 * - ツリー（すべて / 未分類 / フォルダ、件数・階層）
 * - 検索・空状態
 * - 選択して Delete でお気に入りから外す（ファイルは消さない）
 * - ファイル / フォルダのドラッグ&ドロップ
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig, FavoriteFolder, FilePage, FileQuery, FileSummary } from '../src/api'
import { api } from '../src/api'
import { FavoritesView } from '../src/library/FavoritesView'
import { resetFavoriteFoldersForTests } from '../src/library/favoriteFolders'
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

const folders: FavoriteFolder[] = [
  { id: 1, parent_id: null, name: '参考', sort_order: 0, created_at: 0, count: 1 },
  { id: 2, parent_id: 1, name: '人物', sort_order: 0, created_at: 0, count: 1 },
  { id: 3, parent_id: null, name: '素材', sort_order: 1, created_at: 0, count: 0 },
]

function makeFiles(): FileSummary[] {
  return [
    makeFile({ id: 1, name: 'a.png', favorite: true, favorite_folder_id: 1 }),
    makeFile({ id: 2, name: 'b.png', favorite: true, favorite_folder_id: 2 }),
    makeFile({ id: 3, name: 'c.png', favorite: true, favorite_folder_id: null }),
  ]
}

let files = makeFiles()

const source: FilePageSource = async (query: FileQuery): Promise<FilePage> => {
  const needle = query.search?.trim().toLowerCase() ?? ''
  let rows = files.filter(
    (file) => file.favorite && (!needle || file.name.toLowerCase().includes(needle)),
  )
  if (query.kind) rows = rows.filter((file) => file.kind === query.kind)
  if (query.favoriteFolderId != null) {
    rows = rows.filter((file) => file.favorite_folder_id === query.favoriteFolderId)
  } else if (query.favoriteUncategorized) {
    rows = rows.filter((file) => file.favorite_folder_id === null)
  }
  return { total: rows.length, files: rows }
}

function renderView(overrides: { counts?: { all: number; uncategorized: number } } = {}) {
  const onOpenFiles = vi.fn()
  const onOpenFile = vi.fn()
  const sourceSpy = vi.fn(source)
  const view = render(
    <FavoritesView
      roots={[]}
      rootAccents={new Map()}
      source={sourceSpy}
      refreshToken={0}
      thumbnailsVisible={false}
      onToggleThumbnails={vi.fn()}
      bench={false}
      benchCount={0}
      searchRef={{ current: null }}
      onOpenFile={onOpenFile}
      onOpenRoots={vi.fn()}
      onOpenFiles={onOpenFiles}
    />,
  )
  return { view, onOpenFiles, onOpenFile, sourceSpy }
}

function dataTransfer() {
  const store = new Map<string, string>()
  const types: string[] = []
  return {
    effectAllowed: 'none',
    dropEffect: 'none',
    types,
    setData(type: string, value: string) {
      store.set(type, value)
      if (!types.includes(type)) types.push(type)
    },
    getData(type: string) {
      return store.get(type) ?? ''
    },
    setDragImage() {},
    clearData() {
      store.clear()
    },
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  resetFavoriteFoldersForTests()
  files = makeFiles()
  vi.spyOn(api, 'listFavoriteFolders').mockImplementation(async () => folders)
  vi.spyOn(api, 'loadConfig').mockResolvedValue({ last_favorite_folder: null } as AppConfig)
  vi.spyOn(api, 'favoriteFileCounts').mockImplementation(async () => ({
    all: files.length,
    uncategorized: files.filter((file) => file.favorite_folder_id === null).length,
  }))
  vi.spyOn(api, 'setFileFavorite').mockImplementation(async (fileId, favorite) => {
    files = files.map((file) =>
      file.id === fileId
        ? {
            ...file,
            favorite,
            favorite_folder_id: favorite ? file.favorite_folder_id : null,
          }
        : file,
    )
    return favorite
  })
  vi.spyOn(api, 'moveFavoriteFolder').mockResolvedValue(folders[0])
  vi.spyOn(api, 'createFavoriteFolder').mockResolvedValue({
    id: 9,
    parent_id: null,
    name: '新しいフォルダ',
    sort_order: 2,
    created_at: 0,
    count: 0,
  })
  vi.spyOn(api, 'renameFavoriteFolder').mockResolvedValue({
    ...folders[0],
    name: '改名',
  })
  vi.spyOn(api, 'deleteFavoriteFolder').mockResolvedValue()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})

describe('#59 ツリーと一覧', () => {
  it('「すべて」「未分類」とフォルダを件数つき・階層つきで表示する', async () => {
    renderView()

    await waitFor(() =>
      expect(document.querySelectorAll('[data-favorite-folder-row]').length).toBe(3),
    )
    const all = document.querySelector('[data-favorite-scope="all"]')
    expect(all).toHaveTextContent('すべて')
    expect(all).toHaveTextContent('3')
    const uncategorized = document.querySelector('[data-favorite-scope="uncategorized"]')
    expect(uncategorized).toHaveTextContent('未分類')
    expect(uncategorized).toHaveTextContent('1')

    const parent = document.querySelector('[data-favorite-folder-row="1"]')
    expect(parent).toHaveTextContent('参考')
    expect(parent).toHaveTextContent('1')
    const child = document.querySelector('[data-favorite-folder-row="2"]')
    expect(child).toHaveTextContent('人物')
    // 階層はインデントで表現する（子は親より深い）
    const parentPad = (parent as HTMLElement).style.paddingLeft
    const childPad = (child as HTMLElement).style.paddingLeft
    expect(Number.parseInt(childPad, 10)).toBeGreaterThan(Number.parseInt(parentPad, 10))
  })

  it('ツリーのフォルダを選ぶと、そのフォルダのファイルだけになる', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    fireEvent.click(document.querySelector('[data-favorite-folder-row="1"]') as HTMLElement)
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(1))
    expect(document.querySelector('[data-file-id="1"]')).not.toBeNull()
  })

  it('検索語でお気に入りを絞り込める', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    fireEvent.change(screen.getByRole('searchbox', { name: 'お気に入りを検索' }), {
      target: { value: 'b.png' },
    })

    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(1))
    expect(document.querySelector('[data-file-id="2"]')).not.toBeNull()
  })

  it('お気に入りが 0 件なら空状態の案内を出す', async () => {
    files = []
    vi.mocked(api.favoriteFileCounts).mockResolvedValue({ all: 0, uncategorized: 0 })
    const { onOpenFiles } = renderView()

    expect(await screen.findByText('お気に入りはまだありません')).toBeInTheDocument()
    expect(screen.getByText(/★を押すと/)).toBeInTheDocument()

    // #62: 案内のボタンはライブラリのファイル一覧（タブを跨ぐ）へ
    fireEvent.click(screen.getByRole('button', { name: 'ファイル一覧を見る' }))
    expect(onOpenFiles).toHaveBeenCalledTimes(1)
  })
})

describe('#59 削除と移動', () => {
  it('選択して Delete でお気に入りから外す（ファイルは消さない）', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png を選択' }))
    fireEvent.keyDown(window, { key: 'Delete' })

    await waitFor(() => expect(api.setFileFavorite).toHaveBeenCalledWith(1, false))
    expect(window.confirm).toHaveBeenCalled()
    // 実ファイルの削除 API は呼ばない
    expect(api.deleteFavoriteFolder).not.toHaveBeenCalled()
  })

  it('ファイルをフォルダへドラッグすると所属が変わる', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    const data = dataTransfer()
    const tile = document.querySelector('[data-file-id="1"]') as HTMLElement
    fireEvent.dragStart(tile, { dataTransfer: data })
    fireEvent.drop(document.querySelector('[data-favorite-folder-row="3"]') as HTMLElement, {
      dataTransfer: data,
    })

    await waitFor(() => expect(api.setFileFavorite).toHaveBeenCalledWith(1, true, 3))
  })

  it('フォルダを別フォルダへドラッグすると親が変わる', async () => {
    renderView()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-favorite-folder-row]').length).toBe(3),
    )

    const data = dataTransfer()
    fireEvent.dragStart(document.querySelector('[data-favorite-folder-row="3"]') as HTMLElement, {
      dataTransfer: data,
    })
    fireEvent.drop(document.querySelector('[data-favorite-folder-row="1"]') as HTMLElement, {
      dataTransfer: data,
    })

    await waitFor(() => expect(api.moveFavoriteFolder).toHaveBeenCalledWith(3, 1, 1))
  })

  it('フォルダ削除の確認には未分類へ移る件数を出す', async () => {
    renderView()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-favorite-folder-row]').length).toBe(3),
    )

    fireEvent.contextMenu(document.querySelector('[data-favorite-folder-row="1"]') as HTMLElement, {
      clientX: 20,
      clientY: 20,
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: '削除' }))

    await waitFor(() => expect(api.deleteFavoriteFolder).toHaveBeenCalledWith(1))
    expect(vi.mocked(window.confirm).mock.calls.at(-1)?.[0]).toContain(
      '中の 2 件は未分類に移動します',
    )
  })
})

describe('#61 ★で一覧を作り直さない', () => {
  it('★を外してもページを再取得せず、その 1 件だけをローカルで除く', async () => {
    const { onOpenFile, sourceSpy } = renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))
    const callsAfterFirstPage = sourceSpy.mock.calls.length

    const star = document.querySelector<HTMLElement>('[data-file-id="1"] [data-file-favorite]')!
    fireEvent.click(star)

    await waitFor(() => expect(api.setFileFavorite).toHaveBeenCalledWith(1, false))
    // 一覧（source）は読み直さない
    expect(sourceSpy.mock.calls.length).toBe(callsAfterFirstPage)
    // お気に入りから外れた 1 件だけが消える
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(2))
    expect(document.querySelector('[data-file-id="1"]')).toBeNull()
    // ★の操作でファイルが開かない
    expect(onOpenFile).not.toHaveBeenCalled()
  })
})

describe('#61 フォルダの新規作成・名前変更ダイアログ', () => {
  async function openCreateDialog(): Promise<HTMLElement> {
    renderView()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-favorite-folder-row]').length).toBe(3),
    )
    fireEvent.click(screen.getByRole('button', { name: '新しいフォルダ' }))
    return screen.findByRole('textbox', { name: 'フォルダ名' })
  }

  it('名前を入力して Enter で新規作成する', async () => {
    const input = await openCreateDialog()

    fireEvent.change(input, { target: { value: '新規フォルダ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(api.createFavoriteFolder).toHaveBeenCalledWith(null, '新規フォルダ'),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('空名はエラーになり、作られない', async () => {
    await openCreateDialog()

    fireEvent.click(screen.getByRole('button', { name: '作成' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('フォルダ名を入力してください')
    expect(api.createFavoriteFolder).not.toHaveBeenCalled()
  })

  it('同じ階層の同名はエラーになり、作られない', async () => {
    const input = await openCreateDialog()

    fireEvent.change(input, { target: { value: '素材' } })
    fireEvent.click(screen.getByRole('button', { name: '作成' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '「素材」は同じ階層に既にあります',
    )
    expect(api.createFavoriteFolder).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('Esc でキャンセルすると作られない', async () => {
    const input = await openCreateDialog()

    fireEvent.change(input, { target: { value: '作らない' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.createFavoriteFolder).not.toHaveBeenCalled()
  })

  it('右クリックメニューから名前を変更し、Enter で保存する', async () => {
    renderView()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-favorite-folder-row]').length).toBe(3),
    )

    fireEvent.contextMenu(document.querySelector('[data-favorite-folder-row="1"]') as HTMLElement, {
      clientX: 20,
      clientY: 20,
    })
    fireEvent.click(await screen.findByRole('menuitem', { name: '名前を変更' }))

    const input = await screen.findByRole('textbox', { name: 'フォルダ名' })
    expect(input).toHaveValue('参考')
    fireEvent.change(input, { target: { value: '改名' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(api.renameFavoriteFolder).toHaveBeenCalledWith(1, '改名'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
