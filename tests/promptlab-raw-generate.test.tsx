/**
 * #203: 最終プロンプトの生テキスト（逃げ道）。
 *
 * - 読み取り専用プレビューに effective prompt（ネガティブ込み）を出す
 * - コピーできる
 * - 編集して「この本文で生成」すると、その本文だけが H3 へ渡る
 * - 生成してもチップ（構成）は書き換わらない
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Job } from '../src/api'
import type { PromptComposition } from '../src/promptlab/composition'
import { H3GenerationPanel } from '../src/promptlab/H3GenerationPanel'

const job: H3Job = {
  id: 'job_raw',
  prompt_id: null,
  state: 'queued',
  phase: 'submitting',
  progress: 0,
  stage: 'キュー投入',
  queue_ahead: null,
  step: null,
  step_total: null,
  node: null,
  node_name: null,
  node_index: null,
  node_total: null,
  cached_count: 0,
  queue_remaining: null,
  queue_total: null,
  elapsed_secs: 0,
  eta_secs: null,
  error: null,
  demo: true,
  positive: 'a woman',
  negative: 'blurry',
  width: 576,
  height: 864,
  frames: 124,
  steps: 4,
  seed: 1,
  results: [],
  created_at: 0,
  finished_at: null,
}

const { h3Start } = vi.hoisted(() => ({
  h3Start: vi.fn(async () => job),
}))

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/api', () => ({
  api: {
    loadConfig: vi.fn(async () => ({
      comfy_demo: true,
      comfy_output_dir: 'X:\\out',
      comfy_template_path: '',
      comfy_ref_image: '',
      comfy_ref_image2: '',
      gen_presets: [],
      last_gen_preset: '',
    })),
    h3Status: vi.fn(async () => null),
    h3Results: vi.fn(async () => []),
    h3Start,
    h3History: vi.fn(async () => []),
    comfyRefList: vi.fn(async () => ({ images: [], warnings: [] })),
    comfyTemplateRefs: vi.fn(async () => null),
  },
}))

const composition: PromptComposition = {
  adopted: [{ text: 'a woman', role: 'identity', weight: 1 }],
  negative: [{ text: 'blurry', role: 'action', weight: 1 }],
}

function renderPanel() {
  return render(<H3GenerationPanel composition={composition} onResults={() => {}} />)
}

function rawToggle() {
  return screen.getByRole('button', { name: /^最終プロンプト（生テキスト）/ })
}

const writeText = vi.fn(async () => {})

beforeEach(() => {
  h3Start.mockClear()
  writeText.mockClear()
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
})

describe('#203 最終プロンプトの生テキスト', () => {
  it('プレビューに finalPromptText（Avoid 付き）を読み取り専用で出す', () => {
    renderPanel()

    const preview = screen.getByTestId('h3-raw-preview')
    expect(preview.textContent).toBe('a woman\nAvoid: blurry')
    expect(rawToggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('h3-raw-editor')).toBeNull()
  })

  it('コピーはネガティブ込みの最終プロンプトを書き出す', async () => {
    renderPanel()

    fireEvent.click(screen.getByRole('button', { name: /コピー/ }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('a woman\nAvoid: blurry'))
    expect(await screen.findByText('コピーしました')).toBeInTheDocument()
  })

  it('編集した生テキストで生成でき、チップの本文は変わらない', async () => {
    renderPanel()
    fireEvent.click(rawToggle())

    const editor = screen.getByTestId('h3-raw-editor') as HTMLTextAreaElement
    expect(editor.value).toBe('a woman')

    fireEvent.change(editor, { target: { value: 'custom (soft light:1.25) body' } })
    fireEvent.click(screen.getByRole('button', { name: 'この本文で生成' }))

    await waitFor(() => expect(h3Start).toHaveBeenCalledTimes(1))
    expect(h3Start.mock.calls[0][0]).toMatchObject({
      positive: 'custom (soft light:1.25) body',
      negative: 'blurry',
    })

    // チップ（構成）はそのまま。閉じるとプレビューも元の effective prompt。
    fireEvent.click(rawToggle())
    expect(screen.getByTestId('h3-raw-preview').textContent).toBe('a woman\nAvoid: blurry')
    expect(composition.adopted.map((chip) => chip.text)).toEqual(['a woman'])
  })

  it('「チップから読み直す」で編集内容をチップの本文へ戻す', () => {
    renderPanel()
    fireEvent.click(rawToggle())

    const editor = screen.getByTestId('h3-raw-editor') as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: 'stale raw text' } })
    fireEvent.click(screen.getByRole('button', { name: 'チップから読み直す' }))

    expect(editor.value).toBe('a woman')
  })
})
