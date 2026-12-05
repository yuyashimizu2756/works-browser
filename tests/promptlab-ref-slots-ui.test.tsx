/**
 * #168: 参照スロットの UI 接続。
 *
 * - スロットのサムネ・ファイル名・サイズを出す
 * - 差し替えると設定へ保存され、表示が更新される
 * - 2 枚テンプレでは 3 枚目を出さない / 3 枚テンプレでは「テンプレ固定」
 * - 非表示中はサムネイル（画像リクエスト）を出さない
 * - テイクを選ぶと `index.json` の参照（記録）が見える
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig, TemplateEntry, TemplateRefInfo } from '../src/api'
import type { PromptComposition } from '../src/promptlab/composition'
import { H3GenerationPanel } from '../src/promptlab/H3GenerationPanel'
import type { PromptLabThumbnails } from '../src/promptlab/usePromptLabThumbnails'
import { resetRefThumbsForTests } from '../src/promptlab/refThumbs'

const TEMPLATE: TemplateEntry = {
  name: 'h3_refs',
  label: '標準セット',
  tags: [],
  note: '',
  samples: [],
  path: 'X:\\templates\\h3_refs.json',
  group: 'root',
  meta_found: false,
  warning: null,
}

const TWO_REFS: TemplateRefInfo = {
  template: TEMPLATE.path,
  template_name: 'h3_refs',
  slots: [
    { node_id: '20', image: 'template_a.png', editable: true },
    { node_id: '21', image: 'template_b.png', editable: true },
  ],
  warning: null,
}

const THREE_REFS: TemplateRefInfo = {
  ...TWO_REFS,
  slots: [
    ...TWO_REFS.slots,
    { node_id: '22', image: 'fixed_c.png', editable: false },
  ],
}

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    view_mode: 'works',
    thumbnails_visible: false,
    shield_hotkey: 'Ctrl+Shift+P',
    shield_hold_ms: 1000,
    shield_start_hidden: false,
    shield_appearance: 'files',
    exclude_patterns: [],
    ffmpeg_path: '',
    thumb_quality: 75,
    thumb_cache_limit_mb: 512,
    thumb_background: true,
    remember_volume: false,
    show_intermediate_files: false,
    comfy_url: 'http://127.0.0.1:8188',
    comfy_workflows_dir: '',
    comfy_output_dir: 'X:\\out',
    comfy_batch_name: '',
    output_layout: 'batch',
    comfy_template_path: TEMPLATE.path,
    comfy_template_dir: 'X:\\templates',
    comfy_ref_image: 'ref1.png',
    comfy_ref_image2: 'ref2.png',
    comfy_input_dir: 'X:\\ComfyUI\\input',
    comfy_demo: true,
    last_favorite_folder: null,
    prompt_roots: [],
    gen_presets: [
      {
        name: '標準',
        width: 768,
        height: 1024,
        frames: 240,
        steps: 4,
        lora: 'detail_x.safetensors',
        refs: ['ref1.png', 'ref2.png'],
        template: 'h3_refs',
        deleted: false,
      },
    ],
    last_gen_preset: '標準',
    ...overrides,
  }
}

const { mocks } = vi.hoisted(() => {
  const state = { config: null as unknown as Record<string, unknown> }
  const images = [
    { name: 'ref1.png', bytes: 2048, modified_ms: 3 },
    { name: 'ref2.png', bytes: 1024, modified_ms: 2 },
    { name: 'new.png', bytes: 4096, modified_ms: 1 },
  ]
  const mocks = {
    state,
    images,
    templateRefs: {
      current: {
        template: 'X:\\templates\\h3_refs.json',
        template_name: 'h3_refs',
        slots: [
          { node_id: '20', image: 'template_a.png', editable: true },
          { node_id: '21', image: 'template_b.png', editable: true },
        ],
        warning: null,
      } as TemplateRefInfo,
    },
    updateSettings: vi.fn(async (patch: Record<string, unknown>) => {
      state.config = { ...state.config, ...patch }
      return { config: state.config }
    }),
    comfyRefList: vi.fn(async () => ({
      dir: 'X:\\ComfyUI\\input',
      images,
      warnings: [],
    })),
    comfyTemplateRefs: vi.fn(async () => mocks.templateRefs.current),
    comfyRefThumb: vi.fn(async () => ({
      mime: 'image/png',
      data_url: 'data:image/png;base64,eA==',
    })),
  }
  return { mocks }
})

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/api', () => ({
  api: {
    loadConfig: vi.fn(async () => mocks.state.config),
    h3Status: vi.fn(async () => null),
    h3Results: vi.fn(async () => []),
    h3Start: vi.fn(),
    h3Cancel: vi.fn(async () => null),
    updateSettings: mocks.updateSettings,
    comfyRefList: mocks.comfyRefList,
    comfyTemplateRefs: mocks.comfyTemplateRefs,
    comfyRefThumb: mocks.comfyRefThumb,
  },
}))

const composition: PromptComposition = {
  adopted: [{ text: 'a woman', role: 'identity', weight: 1 }],
  negative: [],
}

function thumbs(visible: boolean): PromptLabThumbnails {
  return {
    allVisible: visible,
    hidden: !visible,
    revealed: new Set<string>(),
    visibleFor: () => visible,
    isRevealed: () => false,
    toggleAll: () => {},
    toggleReveal: () => {},
  }
}

function renderPanel(options: {
  thumbnails?: PromptLabThumbnails
  takeLabel?: string
  takeRefs?: readonly string[]
} = {}) {
  render(
    <H3GenerationPanel
      composition={composition}
      onResults={() => {}}
      templateEntries={[TEMPLATE]}
      thumbnails={options.thumbnails}
      takeLabel={options.takeLabel}
      takeRefs={options.takeRefs}
    />,
  )
  // #180: 参照・LoRA は既定で閉じている。テストでは開いてから操作する。
  fireEvent.click(screen.getByRole('button', { name: /^参照・LoRA/ }))
}

function slot(number: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-ref-slot="${number}"]`)
}

beforeEach(() => {
  window.localStorage.clear()
  vi.clearAllMocks()
  resetRefThumbsForTests()
  mocks.state.config = makeConfig() as unknown as Record<string, unknown>
  mocks.templateRefs.current = TWO_REFS
  mocks.comfyRefThumb.mockResolvedValue({
    mime: 'image/png',
    data_url: 'data:image/png;base64,eA==',
  })
})

describe('#168 参照スロットの表示', () => {
  it('2 枚テンプレでは 2 枚だけ出し、3 枚目は出さない', async () => {
    renderPanel({ thumbnails: thumbs(false) })

    const first = await waitFor(() => {
      const node = slot(1)
      expect(node).not.toBeNull()
      return node as HTMLElement
    })
    expect(within(first).getByText('ref1.png')).toBeInTheDocument()
    expect(within(first).getByText('2.0 KB')).toBeInTheDocument()

    const second = slot(2) as HTMLElement
    expect(second).not.toBeNull()
    expect(within(second).getByText('ref2.png')).toBeInTheDocument()
    expect(within(second).getByText('1.0 KB')).toBeInTheDocument()

    expect(slot(3)).toBeNull()
    expect(screen.queryByLabelText('参照 3 を差し替え')).toBeNull()
  })

  it('LoRA とテンプレートを同じカードに出す', async () => {
    renderPanel({ thumbnails: thumbs(false) })
    await waitFor(() => expect(slot(1)).not.toBeNull())

    expect(document.querySelector('[data-ref-lora]')).toHaveTextContent(
      'detail_x.safetensors',
    )
    expect(document.querySelector('[data-ref-template]')).toHaveTextContent('標準セット')
  })

  it('3 枚テンプレでは 3 枚目を「テンプレ固定」にして差し替えさせない', async () => {
    mocks.templateRefs.current = THREE_REFS
    renderPanel({ thumbnails: thumbs(false) })

    const third = await waitFor(() => {
      const node = slot(3)
      expect(node).not.toBeNull()
      return node as HTMLElement
    })
    expect(third).toHaveAttribute('data-ref-fixed', 'true')
    expect(within(third).getByText('テンプレ固定')).toBeInTheDocument()
    expect(within(third).getByText('fixed_c.png')).toBeInTheDocument()
    expect(screen.queryByLabelText('参照 3 を差し替え')).toBeNull()
  })

  it('テイクを選ぶと index.json に記録された参照が見える', async () => {
    renderPanel({
      thumbnails: thumbs(false),
      takeLabel: 'batch-01 / p01',
      takeRefs: ['old_a.png', 'old_b.png'],
    })

    const take = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-ref-take]')
      expect(node).not.toBeNull()
      return node as HTMLElement
    })
    expect(take).toHaveTextContent('batch-01 / p01')
    expect(take).toHaveTextContent('old_a.png')
    expect(take).toHaveTextContent('old_b.png')
  })
})

describe('#168 参照スロットの差し替え', () => {
  it('input の画像を選ぶと設定へ保存し、表示が更新される', async () => {
    renderPanel({ thumbnails: thumbs(false) })
    await waitFor(() => expect(slot(1)).not.toBeNull())

    fireEvent.click(screen.getByLabelText('参照 1 を差し替え'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('最近使った参照')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByLabelText('「new.png」を参照 1 に使う'))

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({ comfy_ref_image: 'new.png' }),
    )
    await waitFor(() =>
      expect(within(slot(1) as HTMLElement).getByText('new.png')).toBeInTheDocument(),
    )
  })

  it('解除は空文字で保存する', async () => {
    renderPanel({ thumbnails: thumbs(false) })
    await waitFor(() => expect(slot(1)).not.toBeNull())

    fireEvent.click(screen.getByLabelText('参照 2 を差し替え'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText('参照 2 を空にする'))

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({ comfy_ref_image2: '' }),
    )
  })
})

describe('#168 サムネイルの既定非表示', () => {
  it('非表示中は参照画像のリクエストを出さない', async () => {
    renderPanel({ thumbnails: thumbs(false) })
    await waitFor(() => expect(slot(1)).not.toBeNull())
    await waitFor(() => expect(mocks.comfyRefList).toHaveBeenCalled())

    expect(mocks.comfyRefThumb).not.toHaveBeenCalled()
  })

  it('表示 ON なら参照画像を 1 回だけ要求する', async () => {
    renderPanel({ thumbnails: thumbs(true) })

    await waitFor(() => expect(mocks.comfyRefThumb).toHaveBeenCalledWith('ref1.png'))
    expect(mocks.comfyRefThumb).toHaveBeenCalledWith('ref2.png')
    expect(mocks.comfyRefThumb).toHaveBeenCalledTimes(2)
  })
})
