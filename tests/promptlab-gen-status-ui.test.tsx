/**
 * #179: 生成パネルの常設ステータス行。
 *
 * - 生成していなくても「待機」を出す
 * - 失敗は HTTP ステータスと node_errors を同じ場所に出す
 * - 直近 5 件は #169 の履歴から読む
 * - 完了したテイクは結果ペインでフォーカスできる
 */
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3HistoryEntry, H3Job, H3Result } from '../src/api'
import type { PromptComposition } from '../src/promptlab/composition'
import { H3GenerationPanel } from '../src/promptlab/H3GenerationPanel'
import type { PromptLabThumbnails } from '../src/promptlab/usePromptLabThumbnails'
import { TakeList } from '../src/promptlab/TakeList'

function failedJob(): H3Job {
  return {
    id: 'job_fail',
    prompt_id: 'p1',
    state: 'error',
    phase: 'error',
    progress: 4,
    stage: 'エラー',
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
    elapsed_secs: 3,
    eta_secs: 0,
    error:
      'ComfyUI がリクエストを拒否しました（HTTP 400）: Prompt outputs failed validation（missing model） / node_errors: ノード 4（CheckpointLoaderSimple）: Value not in list',
    demo: false,
    positive: 'a woman walks',
    negative: '',
    width: 576,
    height: 864,
    frames: 124,
    steps: 4,
    seed: 42,
    results: [],
    created_at: 0,
    finished_at: 3_000,
  }
}

function historyEntry(index: number, overrides: Partial<H3HistoryEntry> = {}): H3HistoryEntry {
  return {
    id: index,
    job_id: `job_${index}`,
    started_at: new Date(2026, 11, 5, 10, index).getTime(),
    finished_at: new Date(2026, 11, 5, 10, index).getTime() + 60_000,
    status: 'success',
    duration_ms: 60_000,
    prompt: `prompt ${index}`,
    negative: '',
    params: { width: 576, height: 864, frames: 124, steps: 4, seed: index, demo: false },
    output_path: `batch/clips/take_${index}.mp4`,
    error: null,
    ...overrides,
  }
}

const { state, listeners } = vi.hoisted(() => ({
  state: { job: null as H3Job | null, history: [] as H3HistoryEntry[] },
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (event: string, handler: (payload: { payload: unknown }) => void) => {
    listeners.set(event, handler)
    return () => listeners.delete(event)
  },
}))
vi.mock('../src/api', () => ({
  api: {
    loadConfig: vi.fn(async () => ({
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
      comfy_demo: false,
      last_favorite_folder: null,
      prompt_roots: [],
      gen_presets: [],
      last_gen_preset: null,
    })),
    h3Status: vi.fn(async () => state.job),
    h3Results: vi.fn(async () => []),
    h3History: vi.fn(async () => state.history),
    h3Start: vi.fn(),
    h3Cancel: vi.fn(async () => null),
    scanPromptRoots: vi.fn(async () => ({
      roots: [],
      totals: {
        batches: 0,
        items: 0,
        prompts: 0,
        clips: 0,
        with_ref: 0,
        with_face_sim: 0,
        missing_prompts: 0,
        missing_clips: 0,
        empty_prompts: 0,
      },
      missing_roots: 0,
      duration_ms: 0,
      errors: [],
      entries: [],
    })),
  },
}))

const composition: PromptComposition = {
  adopted: [{ text: 'a woman', role: 'identity', weight: 1 }],
  negative: [],
}

beforeEach(() => {
  state.job = null
  state.history = Array.from({ length: 5 }, (_, index) => historyEntry(index + 1))
})

describe('#179 生成の常設ステータス行', () => {
  it('生成していなくても「待機」と直近 5 件を出す', async () => {
    const { container } = render(
      <H3GenerationPanel composition={composition} onResults={() => {}} />,
    )

    const status = container.querySelector('[data-h3-status]')
    expect(status).not.toBeNull()
    expect(status?.getAttribute('data-phase')).toBe('idle')
    expect(screen.getByText('待機')).toBeInTheDocument()

    await screen.findByText('直近のジョブ')
    const rows = container.querySelectorAll('[data-recent-status]')
    expect(rows).toHaveLength(5)
    expect(screen.getByText('prompt 1')).toBeInTheDocument()
    expect(screen.getByText('prompt 5')).toBeInTheDocument()
  })

  it('失敗は HTTP ステータスと node_errors をステータス行に出す', async () => {
    state.job = failedJob()
    state.history = [
      historyEntry(9, { status: 'error', error: 'ComfyUI に接続できません', prompt: '' }),
      ...state.history,
    ]
    const { container } = render(
      <H3GenerationPanel composition={composition} onResults={() => {}} />,
    )

    const status = await screen.findByRole('region', { name: '生成の状態' })
    expect(status.getAttribute('data-phase')).toBe('error')
    expect(status.textContent).toContain('失敗')
    const alert = container.querySelector('[data-h3-error]')
    expect(alert?.textContent).toContain('HTTP 400')
    expect(alert?.textContent).toContain('node_errors')
    expect(alert?.textContent).toContain('ノード 4')
  })

  it('完了イベントで新しいテイクを親へ渡す（自動フォーカスの起点）', async () => {
    const onFinished = vi.fn()
    render(
      <H3GenerationPanel composition={composition} onResults={() => {}} onFinished={onFinished} />,
    )
    await waitFor(() => expect(listeners.has('h3://done')).toBe(true))

    const result: H3Result = {
      id: 'take_done',
      job_id: 'job_1',
      file_name: 'take_done_00001_.mp4',
      rel_path: 'batch/clips/take_done_00001_.mp4',
      path: 'X:/out/batch/clips/take_done_00001_.mp4',
      bytes: 10,
      label: 'take 1',
      at: Date.now(),
      batch: 'batch',
      prompt_path: null,
    }
    const payload: H3Job = {
      ...failedJob(),
      state: 'done',
      phase: 'done',
      progress: 100,
      error: null,
      finished_at: 10_000,
      results: [result],
    }
    listeners.get('h3://done')?.({ payload })

    expect(onFinished).toHaveBeenCalledWith([result])
  })

  it('完了したテイクを結果ペインでフォーカスできる', () => {
    const take: H3Result = {
      id: 'take_new',
      job_id: 'job_1',
      file_name: 'take_new_00001_.mp4',
      rel_path: 'batch/clips/take_new_00001_.mp4',
      path: 'X:/out/batch/clips/take_new_00001_.mp4',
      bytes: 10,
      label: 'take 1',
      at: Date.now(),
      batch: 'batch',
      prompt_path: null,
    }
    const { container } = render(<TakeList results={[take]} focusPath={take.rel_path} />)

    const card = container.querySelector(`[data-take-id="${take.id}"]`)
    expect(card).not.toBeNull()
    expect(card?.getAttribute('data-focused')).toBe('true')
  })
})

/** #190: 詳細進捗（工程・キュー・再利用・プレビュー）。 */
const PREVIEW = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

describe('#190 生成中の詳細進捗', () => {
  function runningJob(): H3Job {
    return {
      ...failedJob(),
      state: 'running',
      phase: 'running',
      progress: 50,
      stage: 'いま: KSampler（2/4 step）',
      error: null,
      node: '2',
      node_name: 'KSampler',
      node_index: 2,
      node_total: 4,
      cached_count: 1,
      queue_ahead: 2,
      queue_total: 5,
      step: 2,
      step_total: 4,
      eta_secs: 12,
      finished_at: null,
    }
  }

  function thumbnails(allVisible: boolean): PromptLabThumbnails {
    return {
      allVisible,
      hidden: !allVisible,
      revealed: new Set<string>(),
      visibleFor: () => allVisible,
      isRevealed: () => false,
      toggleAll: () => {},
      toggleReveal: () => {},
    }
  }

  it('工程名・工程の位置・キュー全体・再利用をステータス行に出す', async () => {
    state.job = runningJob()
    const { container } = render(
      <H3GenerationPanel composition={composition} onResults={() => {}} />,
    )

    const status = await screen.findByRole('region', { name: '生成の状態' })
    expect(status.getAttribute('data-phase')).toBe('running')
    expect(status.textContent).toContain('いま: KSampler（2/4 step）')
    expect(container.querySelector('[data-h3-node]')?.textContent).toContain('工程 2/4')
    expect(container.querySelector('[data-h3-queue]')?.textContent).toContain('全体 5 件')
    expect(container.querySelector('[data-h3-cached]')?.textContent).toContain('再利用 1')
    expect(status.textContent).toContain('残り 0:12（目安）')
  })

  it('プレビューは既定で非表示（画像表示が OFF のままでは出さない）', async () => {
    state.job = runningJob()
    const { container } = render(
      <H3GenerationPanel composition={composition} onResults={() => {}} />,
    )
    await screen.findByRole('region', { name: '生成の状態' })
    await waitFor(() => expect(listeners.has('h3://preview')).toBe(true))

    act(() => {
      listeners.get('h3://preview')?.({ payload: { job_id: 'job_fail', data_url: PREVIEW } })
    })
    expect(container.querySelector('[data-h3-preview]')).toBeNull()
  })

  it('画像表示が ON なら b_preview を小さく出す', async () => {
    state.job = runningJob()
    const { container } = render(
      <H3GenerationPanel
        composition={composition}
        onResults={() => {}}
        thumbnails={thumbnails(true)}
      />,
    )
    await screen.findByRole('region', { name: '生成の状態' })
    await waitFor(() => expect(listeners.has('h3://preview')).toBe(true))

    act(() => {
      listeners.get('h3://preview')?.({ payload: { job_id: 'job_fail', data_url: PREVIEW } })
    })
    const img = container.querySelector('[data-h3-preview] img')
    expect(img?.getAttribute('src')).toBe(PREVIEW)
    expect(img?.getAttribute('alt')).toBe('生成中のプレビュー')
  })

  it('b_preview が来ないサーバーでも壊れない', async () => {
    state.job = runningJob()
    const { container } = render(
      <H3GenerationPanel
        composition={composition}
        onResults={() => {}}
        thumbnails={thumbnails(true)}
      />,
    )
    const status = await screen.findByRole('region', { name: '生成の状態' })
    expect(status.getAttribute('data-phase')).toBe('running')
    expect(container.querySelector('[data-h3-preview]')).toBeNull()
  })
})
