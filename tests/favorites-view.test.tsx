/**
 * #59: お気に入り管理画面（フォルダツリー＋一覧）。
 *
 * - ツリー（すべて / 未分類 / フォルダ、件数・階層）
 * - 検索・空状態
 * - 選択して Delete でお気に入りから外す（ファイルは消さない）
 * - 削除と移動（Ctrl+X / Ctrl+V、右クリックメニュー）
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
    makeFile({ id: 1, name: 'a.png', favorite: true }),
    makeFile({ id: 2, name: 'b.png', favorite: true }),
    makeFile({ id: 3, name: 'c.png', favorite: true }),
  ]
}

let files = makeFiles()
/** #88: ファイル id → 所属フォルダ id（未分類は空）。 */
let fileFolders = new Map<number, number[]>()

function makeFileFolders(): Map<number, number[]> {
  return new Map([
    [1, [1]],
    [2, [2]],
    [3, []],
  ])
}

const source: FilePageSource = async (query: FileQuery): Promise<FilePage> => {
  const needle = query.search?.trim().toLowerCase() ?? ''
  let rows = files.filter(
    (file) => file.favorite && (!needle || file.name.toLowerCase().includes(needle)),
  )
  if (query.kind) rows = rows.filter((file) => file.kind === query.kind)
  if (query.favoriteFolderId != null) {
    const folderId = query.favoriteFolderId
    rows = rows.filter((file) => (fileFolders.get(file.id) ?? []).includes(folderId))
  } else if (query.favoriteUncategorized) {
    rows = rows.filter((file) => (fileFolders.get(file.id) ?? []).length === 0)
  }
  return { total: rows.length, files: rows }
}

function renderView(overrides: { counts?: { all: number; uncategorized: number } } = {}) {
  const onOpenFiles = vi.fn()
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
      onOpenRoots={vi.fn()}
      onOpenFiles={onOpenFiles}
    />,
  )
  return { view, onOpenFiles, sourceSpy }
}

beforeEach(() => {
  vi.restoreAllMocks()
  resetFavoriteFoldersForTests()
  files = makeFiles()
  fileFolders = makeFileFolders()
  vi.spyOn(api, 'listFavoriteFolders').mockImplementation(async () => folders)
  vi.spyOn(api, 'loadConfig').mockResolvedValue({ last_favorite_folder: null } as AppConfig)
  vi.spyOn(api, 'favoriteFileCounts').mockImplementation(async () => ({
    all: files.length,
    uncategorized: files.filter((file) => (fileFolders.get(file.id) ?? []).length === 0)
      .length,
  }))
  vi.spyOn(api, 'listMissingFavoritePaths').mockResolvedValue([])
  vi.spyOn(api, 'listFileFolders').mockImplementation(
    async (fileId) => fileFolders.get(fileId) ?? [],
  )
  vi.spyOn(api, 'addFileToFolders').mockImplementation(async (fileId, folderIds) => {
    const next = [...new Set([...(fileFolders.get(fileId) ?? []), ...folderIds])].sort(
      (left, right) => left - right,
    )
    fileFolders.set(fileId, next)
    return next
  })
  vi.spyOn(api, 'removeFileFromFolders').mockImplementation(async (fileId, folderIds) => {
    const next = (fileFolders.get(fileId) ?? []).filter((id) => !folderIds.includes(id))
    fileFolders.set(fileId, next)
    return next
  })
  vi.spyOn(api, 'setFileFolders').mockImplementation(async (fileId, folderIds) => {
    const next = [...folderIds].sort((left, right) => left - right)
    fileFolders.set(fileId, next)
    return next
  })
  vi.spyOn(api, 'setFileFavorite').mockImplementation(async (fileId, favorite) => {
    files = files.map((file) => (file.id === fileId ? { ...file, favorite } : file))
    if (!favorite) fileFolders.set(fileId, [])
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

  it('Ctrl+X → フォルダ選択 → Ctrl+V でファイルを移動できる', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png を選択' }))
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX', ctrlKey: true })

    const cut = document.querySelector('[data-cut-count]')
    expect(cut?.textContent).toContain('1 件を移動待ち')

    fireEvent.click(document.querySelector('[data-favorite-folder-row="3"]') as HTMLElement)
    fireEvent.keyDown(window, { key: 'v', code: 'KeyV', ctrlKey: true })

    // #88: 移動先へ追加する（「すべて」からは移動元が無いので削除しない）
    await waitFor(() => expect(api.addFileToFolders).toHaveBeenCalledWith(1, [3]))
    await waitFor(() => expect(document.querySelector('[data-cut-count]')).toBeNull())
  })

  it('フォルダから未分類へ Ctrl+V すると、そのフォルダからだけ外れる', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    // 参考フォルダ（ファイル 1 が所属）を開いてカット
    fireEvent.click(document.querySelector('[data-favorite-folder-row="1"]') as HTMLElement)
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(1))
    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png を選択' }))
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX', ctrlKey: true })
    fireEvent.click(document.querySelector('[data-favorite-scope="uncategorized"]') as HTMLElement)
    fireEvent.keyDown(window, { key: 'v', code: 'KeyV', ctrlKey: true })

    await waitFor(() => expect(api.removeFileFromFolders).toHaveBeenCalledWith(1, [1]))
    expect(api.addFileToFolders).not.toHaveBeenCalled()
  })

  it('Esc でカットを解除し、入力欄の Ctrl+V は奪わない', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png を選択' }))
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX', ctrlKey: true })
    expect(document.querySelector('[data-cut-count]')).not.toBeNull()

    const input = document.createElement('input')
    document.body.append(input)
    fireEvent.click(document.querySelector('[data-favorite-folder-row="3"]') as HTMLElement)
    fireEvent.keyDown(input, { key: 'v', code: 'KeyV', ctrlKey: true })
    await Promise.resolve()
    expect(api.setFileFavorite).not.toHaveBeenCalled()
    input.remove()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('[data-cut-count]')).toBeNull()
  })

  it('フォルダ行の右クリック「ここへ移動」でカット中のファイルを移動できる', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    fireEvent.click(screen.getByRole('checkbox', { name: 'a.png を選択' }))
    fireEvent.keyDown(window, { key: 'x', code: 'KeyX', ctrlKey: true })

    fireEvent.contextMenu(document.querySelector('[data-favorite-folder-row="3"]') as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitem', { name: /ここへ移動/ }))

    await waitFor(() => expect(api.addFileToFolders).toHaveBeenCalledWith(1, [3]))
  })

  it('ファイルの右クリック「フォルダ…」で複数選択できる', async () => {
    renderView()
    await waitFor(() => expect(document.querySelectorAll('[data-file-id]').length).toBe(3))

    fireEvent.contextMenu(document.querySelector('[data-file-id="1"]') as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'フォルダ…' }))
    await screen.findByRole('dialog', { name: 'フォルダ' })
    await waitFor(() =>
      expect(screen.getByRole('checkbox', { name: '参考' })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    )
    fireEvent.click(screen.getByRole('checkbox', { name: '素材' }))

    // #88: 既存の所属を残したまま、選んだフォルダを追加する
    await waitFor(() => expect(api.setFileFolders).toHaveBeenCalledWith(1, [1, 3]))
  })

  it('フォルダ行の右クリックから上下移動・親変更ができる（自分の子は選べない）', async () => {
    renderView()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-favorite-folder-row]').length).toBe(3),
    )

    // 素材（root の 2 番目）を上へ
    fireEvent.contextMenu(document.querySelector('[data-favorite-folder-row="3"]') as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitem', { name: '上へ移動' }))
    await waitFor(() => expect(api.moveFavoriteFolder).toHaveBeenCalledWith(3, null, 0))

    // 素材の親を参考へ変更
    vi.mocked(api.moveFavoriteFolder).mockClear()
    fireEvent.contextMenu(document.querySelector('[data-favorite-folder-row="3"]') as HTMLElement)
    fireEvent.click(await screen.findByRole('menuitem', { name: '親フォルダを変更…' }))
    const picker = await screen.findByRole('menu', { name: '「素材」の親フォルダ' })
    expect(within(picker).queryByRole('menuitem', { name: '素材' })).toBeNull()
    fireEvent.click(within(picker).getByRole('menuitem', { name: '参考' }))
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
    const { sourceSpy } = renderView()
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
    // ★の操作でファイルが開かない（#64: ライトボックスも出ない）
    expect(document.querySelector('[data-lightbox]')).toBeNull()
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

describe('#67 名前変更・メニューを見つけやすくする', () => {
  async function renderTree(): Promise<void> {
    renderView()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-favorite-folder-row]').length).toBe(3),
    )
  }

  function folderRow(id: number): HTMLElement {
    return document.querySelector(`[data-favorite-folder-row="${id}"]`) as HTMLElement
  }

  it('フォルダ行のダブルクリックで名前変更ダイアログが開き、名前が全選択される', async () => {
    await renderTree()

    fireEvent.doubleClick(folderRow(1))

    const input = (await screen.findByRole('textbox', {
      name: 'フォルダ名',
    })) as HTMLInputElement
    expect(input).toHaveValue('参考')
    expect(input).toHaveFocus()
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe('参考'.length)
  })

  it('フォルダ行を選んで F2 で名前変更ダイアログが開く', async () => {
    await renderTree()

    fireEvent.click(folderRow(1))
    fireEvent.keyDown(folderRow(1), { key: 'F2' })

    expect(await screen.findByRole('textbox', { name: 'フォルダ名' })).toHaveValue('参考')
  })

  it('フォルダにフォーカスがあるだけでも F2 で名前変更できる', async () => {
    await renderTree()

    folderRow(1).focus()
    fireEvent.keyDown(folderRow(1), { key: 'F2' })

    expect(await screen.findByRole('textbox', { name: 'フォルダ名' })).toHaveValue('参考')
  })

  it('フォルダを選んだあと（フォーカスが外れていても）F2 で名前変更できる', async () => {
    await renderTree()

    fireEvent.click(folderRow(1))
    fireEvent.keyDown(window, { key: 'F2' })

    expect(await screen.findByRole('textbox', { name: 'フォルダ名' })).toHaveValue('参考')
  })

  it('⋯ ボタンは行のホバー / フォーカスで出て、右クリックと同じメニューを開く', async () => {
    await renderTree()

    const button = document.querySelector<HTMLElement>(
      '[data-favorite-folder-row="1"] [data-favorite-folder-menu-button="1"]',
    )
    expect(button).not.toBeNull()
    // CSS の hover / focus-within で表示する（常時表示しない）
    expect(button!.className).toContain('opacity-0')
    expect(button!.className).toContain('group-hover:opacity-100')
    expect(button!.className).toContain('group-focus-within:opacity-100')

    fireEvent.click(button!)

    const menu = await screen.findByRole('menu', { name: '「参考」の操作' })
    expect(within(menu).getByRole('menuitem', { name: '名前を変更' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '新しいフォルダ' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: '削除' })).toBeInTheDocument()
  })

  it('⋯ メニューの「名前を変更」からダイアログを開ける', async () => {
    await renderTree()

    fireEvent.click(
      document.querySelector<HTMLElement>(
        '[data-favorite-folder-row="1"] [data-favorite-folder-menu-button="1"]',
      )!,
    )
    fireEvent.click(await screen.findByRole('menuitem', { name: '名前を変更' }))

    expect(await screen.findByRole('textbox', { name: 'フォルダ名' })).toHaveValue('参考')
  })

  it('「すべて」「未分類」も ⋯ / 右クリックでメニューを開くが、名前変更・削除は出さない', async () => {
    await renderTree()

    const all = document.querySelector<HTMLElement>('[data-favorite-scope="all"]')!
    const uncategorized = document.querySelector<HTMLElement>(
      '[data-favorite-scope="uncategorized"]',
    )!
    // 固定項目であることが分かる（ツールチップ）
    expect(all).toHaveAttribute('title', '固定の項目です。名前は変更できません')
    expect(uncategorized).toHaveAttribute('title', '固定の項目です。名前は変更できません')

    const allButton = document.querySelector<HTMLElement>(
      '[data-favorite-fixed-menu-button="all"]',
    )!
    expect(allButton.className).toContain('group-hover/fixed:opacity-100')
    expect(allButton.className).toContain('group-focus-within/fixed:opacity-100')
    fireEvent.click(allButton)

    let menu = await screen.findByRole('menu', { name: '「すべて」の操作' })
    expect(within(menu).getByRole('menuitem', { name: '新しいフォルダ' })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: '名前を変更' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: '削除' })).toBeNull()
    expect(menu).toHaveTextContent('固定の項目です。名前変更・削除はできません。')

    // 右クリックでも同じメニュー（対象だけ「未分類」に変わる）
    fireEvent.contextMenu(uncategorized, { clientX: 10, clientY: 10 })

    menu = await screen.findByRole('menu', { name: '「未分類」の操作' })
    expect(within(menu).getByRole('menuitem', { name: '新しいフォルダ' })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: '名前を変更' })).toBeNull()
    expect(within(menu).queryByRole('menuitem', { name: '削除' })).toBeNull()
  })

  it('固定項目のメニューから新しいフォルダを作れる（最上位）', async () => {
    await renderTree()

    fireEvent.click(
      document.querySelector<HTMLElement>('[data-favorite-fixed-menu-button="uncategorized"]')!,
    )
    fireEvent.click(await screen.findByRole('menuitem', { name: '新しいフォルダ' }))

    const input = await screen.findByRole('textbox', { name: 'フォルダ名' })
    fireEvent.change(input, { target: { value: '固定から作成' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(api.createFavoriteFolder).toHaveBeenCalledWith(null, '固定から作成'),
    )
  })

  it('「すべて」を選んで F2 を押しても名前変更ダイアログは開かない', async () => {
    await renderTree()

    const all = document.querySelector<HTMLElement>('[data-favorite-scope="all"]')!
    fireEvent.click(all)
    fireEvent.keyDown(window, { key: 'F2' })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.renameFavoriteFolder).not.toHaveBeenCalled()

    // 固定行にフォーカスがある場合も同じ（別のフォルダを改名しない）
    all.focus()
    fireEvent.keyDown(all, { key: 'F2' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.renameFavoriteFolder).not.toHaveBeenCalled()
  })

  it('Ctrl+A でお気に入り一覧の全件を選択する（#86）', async () => {
    await renderTree()
    await waitFor(() =>
      expect(document.querySelectorAll('[data-file-id]').length).toBe(files.length),
    )

    fireEvent.keyDown(window, { key: 'a', code: 'KeyA', ctrlKey: true })

    await waitFor(() => expect(screen.getByText(`${files.length} 件選択`)).toBeInTheDocument())

    // ツールバーの「全選択」ボタンも同じ処理を呼ぶ
    fireEvent.click(screen.getByRole('button', { name: '全選択' }))
    await waitFor(() => expect(screen.getByText(`${files.length} 件選択`)).toBeInTheDocument())
  })
})

describe('#149 見つからないお気に入り', () => {
  it('索引から消えたお気に入りを「見つかりません」として表示する', async () => {
    vi.mocked(api.listMissingFavoritePaths).mockResolvedValue([
      { path: 'C:/Synthetic/root/missing.png', folder_id: null, created_at: 1 },
    ])

    renderView()

    await waitFor(() => {
      const banner = document.querySelector('[data-favorite-missing-paths]')
      expect(banner).not.toBeNull()
      expect(banner).toHaveTextContent('見つかりません')
      expect(banner).toHaveTextContent('C:/Synthetic/root/missing.png')
    })
  })
})
