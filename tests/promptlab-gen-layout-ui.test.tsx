/**
 * #180: 生成ボタンの固定と設定アコーディオンの UI。
 *
 * - 起動直後は設定が閉じ、ヘッダーに要約が 1 行出る
 * - 開閉は保存され、再マウント（再起動）後も維持される
 * - 生成ボタンはペイン下部の sticky バーにあり、幅いっぱい
 * - Ctrl+Enter でも生成し、生成中は「中止」に切り替わる
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig, GenPreset, H3Job } from '../src/api'
import type { PromptComposition } from '../src/promptlab/composition'
import { GEN_SECTIONS_STORAGE_KEY } from '../src/promptlab/genLayout'
import { H3GenerationPanel } from '../src/promptlab/H3GenerationPanel'
import { DEFAULT_GEN_PRESETS } from '../src/promptlab/presets'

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
    comfy_template_path: 'X:\\templates\\03_10eros_full.json',
    comfy_template_dir: 'X:\\templates',
    comfy_ref_image: '',
    comfy_ref_image2: '',
    comfy_demo: true,
    last_favorite_folder: null,
    prompt_roots: [],
    gen_presets: [...DEFAULT_GEN_PRESETS] as GenPreset[],
    last_gen_preset: '標準',
    ...overrides,
  }
}

const RUNNING_JOB: H3Job = {
  demo: true,
  state: 'running',
  stage: 'サンプリング',
  percent: 10,
  elapsed_secs: 3,
  eta_secs: 20,
  width: 768,
  height: 1024,
  frames: 240,
  steps: 4,
  seed: 1,
  prompt_id: 'prompt-1',
  results: [],
  error: null,
}

const { h3Start, h3Cancel } = vi.hoisted(() => ({
  h3Start: vi.fn(async () => ({
    demo: true,
    state: 'queued' as const,
    stage: '待機中',
    percent: 0,
    elapsed_secs: 0,
    eta_secs: 0,
    width: 768,
    height: 1024,
    frames: 240,
    steps: 4,
    seed: 1,
    prompt_id: null,
    results: [],
    error: null,
  })),
  h3Cancel: vi.fn(async () => null as H3Job | null),
}))

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/api', () => ({
  api: {
    loadConfig: vi.fn(async () => makeConfig()),
    h3Status: vi.fn(async () => null),
    h3Results: vi.fn(async () => []),
    h3Start,
    h3Cancel,
    updateSettings: vi.fn(async (patch: Record<string, unknown>) => ({
      config: { ...makeConfig(), ...patch },
    })),
  },
}))

const composition: PromptComposition = {
  adopted: [{ text: 'a woman', role: 'identity', weight: 1 }],
  negative: [],
}

function renderPanel() {
  return render(<H3GenerationPanel composition={composition} onResults={() => {}} />)
}

function presetsToggle() {
  return screen.getByRole('button', { name: /^プリセット・パラメータ/ })
}

function refsToggle() {
  return screen.getByRole('button', { name: /^参照・LoRA/ })
}

beforeEach(() => {
  window.localStorage.clear()
  h3Start.mockClear()
  h3Cancel.mockClear()
})

describe('#180 設定アコーディオン', () => {
  it('起動直後は閉じていて、ヘッダーに 1 行の要約が出る', async () => {
    renderPanel()

    // ヘッダーはすぐ出る。要約は設定の読み込み後に「標準」へ変わる。
    expect(presetsToggle()).toHaveAttribute('aria-expanded', 'false')
    expect(refsToggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('生成プリセット')).toBeNull()

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^プリセット・パラメータ/ })).toHaveTextContent(
        '標準 768×1024 / 240f / 4 steps',
      ),
    )
    expect(screen.getByRole('button', { name: /^参照・LoRA/ })).toHaveTextContent('参照 0/2 枚')
    // 閉じている間は生成パラメータの入力欄も作らない。
    expect(screen.queryByLabelText('幅')).toBeNull()
  })

  it('開閉を保存し、再マウント後も同じ状態で始まる', async () => {
    const first = renderPanel()
    fireEvent.click(presetsToggle())

    expect(screen.getByLabelText('生成プリセット')).toBeInTheDocument()
    expect(presetsToggle()).toHaveAttribute('aria-expanded', 'true')
    expect(JSON.parse(window.localStorage.getItem(GEN_SECTIONS_STORAGE_KEY) ?? '{}')).toEqual({
      presets: true,
      refs: false,
    })

    // 閉じれば保存値も戻る（初回だけ閉じる、ではない）。
    fireEvent.click(presetsToggle())
    expect(screen.queryByLabelText('生成プリセット')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem(GEN_SECTIONS_STORAGE_KEY) ?? '{}')).toEqual({
      presets: false,
      refs: false,
    })

    // 再び開いてから「再起動」。
    fireEvent.click(presetsToggle())
    first.unmount()
    renderPanel()

    expect(presetsToggle()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText('生成プリセット')).toBeInTheDocument()
    expect(refsToggle()).toHaveAttribute('aria-expanded', 'false')
  })

  it('参照・LoRA も個別に開ける', () => {
    renderPanel()
    fireEvent.click(refsToggle())
    expect(screen.getByRole('button', { name: /^参照・LoRA/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getByText('参照スロット')).toBeInTheDocument()
    expect(screen.queryByLabelText('生成プリセット')).toBeNull()
  })
})

describe('#180 固定された生成ボタン', () => {
  it('ペイン下部の sticky バーに幅いっぱいのボタンを置く', () => {
    const { container } = renderPanel()
    const bar = container.querySelector<HTMLElement>('[data-h3-actions]')
    expect(bar).not.toBeNull()
    expect(bar?.className).toContain('sticky')
    expect(bar?.className).toContain('bottom-0')

    const button = screen.getByRole('button', { name: '生成' })
    expect(button.className).toContain('w-full')
    expect(button).toHaveAttribute('aria-keyshortcuts', 'Control+Enter')
    expect(bar?.contains(button)).toBe(true)
  })

  it('Ctrl+Enter で生成し、生成中は「中止」に切り替わる', async () => {
    renderPanel()
    await waitFor(() => expect(h3Start).not.toHaveBeenCalled())

    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(h3Start).toHaveBeenCalledTimes(1))

    // h3Start が queued を返すので、同じボタンが「中止」になる。
    const cancel = await screen.findByRole('button', { name: '中止' })
    expect(screen.queryByRole('button', { name: '生成' })).toBeNull()

    fireEvent.click(cancel)
    await waitFor(() => expect(h3Cancel).toHaveBeenCalledTimes(1))
  })

  it('採用プロンプトが空なら Ctrl+Enter では生成しない', async () => {
    render(
      <H3GenerationPanel
        composition={{ adopted: [], negative: [] }}
        onResults={() => {}}
      />,
    )
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(h3Start).not.toHaveBeenCalled())
    expect(screen.getByRole('button', { name: '生成' })).toBeDisabled()
  })
})
