import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { TemplateEntry, TemplateList } from '../src/api'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  sample: vi.fn(),
  updateSettings: vi.fn(),
  loadConfig: vi.fn(),
}))

vi.mock('../src/api', () => ({
  api: {
    comfyTemplateList: mocks.list,
    comfyTemplateSample: mocks.sample,
    updateSettings: mocks.updateSettings,
    loadConfig: mocks.loadConfig,
  },
}))

import { PromptLabView } from '../src/promptlab/PromptLabView'
import { TemplatePickerDialog } from '../src/promptlab/TemplatePickerDialog'

/** 1x1 PNG のダミー（リポジトリには実画像を置かない）。 */
const ONE_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const ENTRIES: TemplateEntry[] = [
  {
    name: '01_standard',
    label: '標準',
    tags: ['素肌'],
    note: '基本のテンプレート',
    samples: [],
    path: 'X:/templates/01_standard.json',
    group: 'root',
    meta_found: false,
    warning: null,
  },
  {
    name: '03_10eros_full',
    label: '標準・艶あり',
    tags: ['ツヤ肌', '768x1024'],
    note: '肌がテカり胸が強調される',
    samples: [{ file: 'samples/03/s1.jpg', clip: 'clip.mp4' }],
    path: 'X:/templates/03_10eros_full.json',
    group: 'root',
    meta_found: true,
    warning: null,
  },
  {
    name: '06_refvideo',
    label: '参照動画',
    tags: ['動画'],
    note: '',
    samples: [{ file: 'samples/06/s1.jpg', clip: null }],
    path: 'X:/templates/advanced/06_refvideo.json',
    group: 'advanced',
    meta_found: true,
    warning: null,
  },
]

function list(overrides: Partial<TemplateList> = {}): TemplateList {
  return { dir: 'X:/templates', templates: ENTRIES, warnings: [], ...overrides }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue(list())
  mocks.sample.mockResolvedValue({ mime: 'image/png', data_url: ONE_PIXEL_PNG })
  mocks.updateSettings.mockResolvedValue({ config: {} })
  mocks.loadConfig.mockResolvedValue({
    comfy_template_dir: 'X:/templates',
    comfy_template_path: 'X:/templates/01_standard.json',
  })
})

describe('テンプレート選択モーダル（#139）', () => {
  test('サンプルは既定で非表示で、画像リクエストも出さない', async () => {
    render(<TemplatePickerDialog open onOpenChange={vi.fn()} selectedPath="" />)
    await screen.findByText('標準・艶あり')

    expect(mocks.sample).not.toHaveBeenCalled()
    expect(document.querySelector('img')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'サンプル画像を表示' }))

    await screen.findByAltText('標準・艶あり のサンプル 1')
    expect(mocks.sample).toHaveBeenCalledTimes(2)
    expect(mocks.sample).toHaveBeenCalledWith('03_10eros_full', 'root', 'samples/03/s1.jpg')
  })

  test('Ctrl+Shift+H でもサンプルの表示を切り替えられ、もう一度で隠せる', async () => {
    render(<TemplatePickerDialog open onOpenChange={vi.fn()} selectedPath="" />)
    await screen.findByText('標準・艶あり')

    fireEvent.keyDown(window, { key: 'h', code: 'KeyH', ctrlKey: true, shiftKey: true })
    await screen.findByAltText('標準・艶あり のサンプル 1')

    fireEvent.keyDown(window, { key: 'h', code: 'KeyH', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(document.querySelector('img')).toBeNull())
  })

  test('名前・タグで検索できる', async () => {
    render(<TemplatePickerDialog open onOpenChange={vi.fn()} selectedPath="" />)
    await screen.findByText('標準・艶あり')

    const search = screen.getByRole('textbox', { name: 'テンプレートを検索' })
    fireEvent.change(search, { target: { value: '動画' } })

    expect(screen.queryByText('標準・艶あり')).not.toBeInTheDocument()
    expect(screen.getByText('参照動画')).toBeInTheDocument()

    fireEvent.change(search, { target: { value: '10eros' } })
    expect(screen.getByText('標準・艶あり')).toBeInTheDocument()
    expect(screen.queryByText('参照動画')).not.toBeInTheDocument()
  })

  test('クリックで選択すると comfy_template_path に即保存して閉じる', async () => {
    const onOpenChange = vi.fn()
    const onSelected = vi.fn()
    render(
      <TemplatePickerDialog
        open
        onOpenChange={onOpenChange}
        selectedPath=""
        onSelected={onSelected}
      />,
    )
    await screen.findByText('標準・艶あり')

    fireEvent.click(screen.getByText('標準・艶あり'))

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        comfy_template_path: 'X:/templates/03_10eros_full.json',
      }),
    )
    expect(onSelected).toHaveBeenCalledWith(ENTRIES[1])
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test('↑↓ で移動して Enter で決定できる', async () => {
    const onOpenChange = vi.fn()
    render(<TemplatePickerDialog open onOpenChange={onOpenChange} selectedPath="" />)
    await screen.findByText('標準・艶あり')

    const search = screen.getByRole('textbox', { name: 'テンプレートを検索' })
    // 先頭（01_standard）→ ↓ で 03_10eros_full → Enter
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        comfy_template_path: 'X:/templates/03_10eros_full.json',
      }),
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test('meta が無い項目はファイル名を出し、壊れた meta の警告は一覧を止めない', async () => {
    mocks.list.mockResolvedValue(
      list({
        warnings: ['テンプレ置き場が見つかりません: X:/missing'],
        templates: [
          {
            ...ENTRIES[0],
            warning: 'broken.meta.json を読めませんでした: JSON として読めません',
            meta_found: false,
          },
        ],
      }),
    )
    render(<TemplatePickerDialog open onOpenChange={vi.fn()} selectedPath="" />)

    await screen.findByText('標準')
    expect(screen.getByText('meta なし')).toBeInTheDocument()
    expect(
      screen.getByText('broken.meta.json を読めませんでした: JSON として読めません'),
    ).toBeInTheDocument()
    expect(screen.getByText('テンプレ置き場が見つかりません: X:/missing')).toBeInTheDocument()
  })

  test('一覧が空でも落ちず、設定への案内を出す', async () => {
    mocks.list.mockResolvedValue(
      list({ templates: [], warnings: ['テンプレ置き場が設定されていません'] }),
    )
    render(<TemplatePickerDialog open onOpenChange={vi.fn()} selectedPath="" />)

    await screen.findByText(/テンプレートがありません/)
    expect(screen.getByText('テンプレ置き場が設定されていません')).toBeInTheDocument()
  })

  test('選択中のテンプレートには「選択中」を出す', async () => {
    render(
      <TemplatePickerDialog
        open
        onOpenChange={vi.fn()}
        selectedPath={'X:\\templates\\03_10eros_full.json'}
      />,
    )
    await screen.findByText('選択中')
    expect(screen.getByText('選択中')).toBeInTheDocument()
  })
})

describe('テンプレート一覧の警告', () => {
  test('読み込みに失敗してもエラーを表示して再読み込みできる', async () => {
    mocks.list.mockRejectedValueOnce(new Error('IPC が使えません'))
    render(<TemplatePickerDialog open onOpenChange={vi.fn()} selectedPath="" />)

    await screen.findByRole('alert')
    expect(screen.getByRole('alert')).toHaveTextContent('IPC が使えません')

    fireEvent.click(screen.getByRole('button', { name: 'テンプレートを再読み込み' }))
    await screen.findByText('標準・艶あり')
    expect(mocks.list).toHaveBeenCalledTimes(2)
  })
})

describe('工房の生成ペインからの導線（#139）', () => {
  test('「テンプレ: <label> ▾」を押すとモーダルが開き、選択で表示が更新される', async () => {
    render(<PromptLabView />)

    // 起動時に保存済みパス + 一覧の label を読む。
    const button = await screen.findByRole('button', { name: 'テンプレートを選ぶ' })
    await waitFor(() => expect(button).toHaveTextContent('テンプレ:標準'))

    fireEvent.click(button)
    await screen.findByText('標準・艶あり')
    expect(screen.getByRole('listbox', { name: 'テンプレート一覧' })).toBeInTheDocument()

    fireEvent.click(screen.getByText('参照動画'))
    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        comfy_template_path: 'X:/templates/advanced/06_refvideo.json',
      }),
    )
    await waitFor(() => expect(button).toHaveTextContent('テンプレ:参照動画'))
  })
})
