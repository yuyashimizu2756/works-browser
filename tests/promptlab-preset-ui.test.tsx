/**
 * #167: 生成プリセットの UI 接続。
 *
 * - プリセットを選ぶと幅・高さ・frames・steps が一括で入る
 * - 選んだ名前・参照・テンプレを設定へ保存する
 * - 再起動（再マウント）後も最後に使ったプリセットが選ばれている
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig, GenPreset, TemplateEntry } from '../src/api'
import type { PromptComposition } from '../src/promptlab/composition'
import { H3GenerationPanel } from '../src/promptlab/H3GenerationPanel'
import { DEFAULT_GEN_PRESETS } from '../src/promptlab/presets'

const TEMPLATE: TemplateEntry = {
  name: '03_10eros_full',
  label: '標準セット',
  tags: [],
  note: '',
  samples: [],
  path: 'X:\\templates\\03_10eros_full.json',
  group: 'root',
  meta_found: false,
  warning: null,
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
    comfy_template_path: '',
    comfy_template_dir: 'X:\\templates',
    comfy_ref_image: '',
    comfy_ref_image2: '',
    comfy_demo: true,
    last_favorite_folder: null,
    prompt_roots: [],
    gen_presets: [...DEFAULT_GEN_PRESETS] as GenPreset[],
    last_gen_preset: null,
    ...overrides,
  }
}

const { updateSettings, state } = vi.hoisted(() => {
  const state = { config: null as unknown as Record<string, unknown> }
  const updateSettings = vi.fn(async (patch: Record<string, unknown>) => {
    state.config = { ...state.config, ...patch }
    return { config: state.config }
  })
  return { updateSettings, state }
})

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/api', () => ({
  api: {
    loadConfig: vi.fn(async () => state.config),
    h3Status: vi.fn(async () => null),
    h3Results: vi.fn(async () => []),
    h3Start: vi.fn(),
    h3Cancel: vi.fn(async () => null),
    updateSettings,
  },
}))

const composition: PromptComposition = {
  adopted: [{ text: 'a woman', role: 'identity', weight: 1 }],
  negative: [],
}

function renderPanel(onTemplateSelected = vi.fn()) {
  render(
    <H3GenerationPanel
      composition={composition}
      onResults={() => {}}
      templateEntries={[TEMPLATE]}
      onTemplateSelected={onTemplateSelected}
    />,
  )
  // #180: プリセットは既定で閉じている。テストでは開いてから操作する。
  fireEvent.click(screen.getByRole('button', { name: /^プリセット・パラメータ/ }))
  return onTemplateSelected
}

beforeEach(() => {
  window.localStorage.clear()
  updateSettings.mockClear()
  state.config = makeConfig() as unknown as Record<string, unknown>
})

describe('#167 生成プリセットの選択', () => {
  it('選ぶと生成パラメータが一括で入り、参照・テンプレ・名前を保存する', async () => {
    const onTemplateSelected = renderPanel()
    const select = await screen.findByLabelText('生成プリセット')

    // 初期値は H3 の既定（576x864/124f）。
    expect(screen.getByLabelText('幅')).toHaveValue('576')

    fireEvent.change(select, { target: { value: '標準' } })

    await waitFor(() => expect(screen.getByLabelText('幅')).toHaveValue('768'))
    expect(screen.getByLabelText('高さ')).toHaveValue('1024')
    expect(screen.getByLabelText('フレーム数')).toHaveValue('240')
    expect(screen.getByLabelText('steps')).toHaveValue('4')
    expect(select).toHaveValue('標準')

    await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1))
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        comfy_ref_image: '',
        comfy_ref_image2: '',
        comfy_template_path: TEMPLATE.path,
        last_gen_preset: '標準',
      }),
    )
    expect(onTemplateSelected).toHaveBeenCalledWith(TEMPLATE)
  })

  it('再起動後（再マウント）も最後に使ったプリセットで始まる', async () => {
    state.config = makeConfig({
      last_gen_preset: 'notice',
    }) as unknown as Record<string, unknown>
    renderPanel()

    const select = await screen.findByLabelText('生成プリセット')
    await waitFor(() => expect(select).toHaveValue('notice'))
    expect(screen.getByLabelText('幅')).toHaveValue('576')
    expect(screen.getByLabelText('高さ')).toHaveValue('1024')
    expect(screen.getByLabelText('フレーム数')).toHaveValue('240')
    // 復元は表示だけ（設定の書き換えはしない）。
    expect(updateSettings).not.toHaveBeenCalled()
  })
})
