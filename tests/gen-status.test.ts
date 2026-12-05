/**
 * #179: 生成の常設ステータス行（状態機械）。
 *
 * 投入 → キュー待ち → 生成中 → 書き出し中 → 完了 の流れと、
 * 失敗・中止・ステップ不明（不確定バー）を純関数で確かめる。
 */
import { describe, expect, it } from 'vitest'
import type { H3Job } from '../src/api'
import {
  deriveGenStatus,
  estimateJobSeconds,
  jobElapsedSecs,
  runningDetail,
} from '../src/promptlab/genStatus'

function job(overrides: Partial<H3Job> = {}): H3Job {
  return {
    id: 'job_1',
    prompt_id: 'p1',
    state: 'queued',
    phase: 'queued',
    progress: 4,
    stage: 'キュー待ち',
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
    finished_at: null,
    ...overrides,
  }
}

describe('#179 生成の状態', () => {
  it('ジョブが無いときは「待機」、押した直後は「投入中」', () => {
    const idle = deriveGenStatus(null)
    expect(idle.phase).toBe('idle')
    expect(idle.label).toBe('待機')
    expect(idle.progress).toBeNull()

    const submitting = deriveGenStatus(null, { starting: true })
    expect(submitting.phase).toBe('submitting')
    expect(submitting.label).toBe('投入中')
    expect(submitting.detail).toContain('プロンプトを送っています')

    // ジョブが作られなかった検証エラーも「失敗」として出す。
    const failed = deriveGenStatus(null, { error: '採用プロンプトが空です' })
    expect(failed.phase).toBe('error')
    expect(failed.label).toBe('失敗')
    expect(failed.error).toBe('採用プロンプトが空です')
  })

  it('投入 → キュー待ち（前 N 件）→ 生成中（ステップ x/y）→ 完了', () => {
    const submitting = deriveGenStatus(job({ prompt_id: null, phase: 'submitting' }))
    expect(submitting.label).toBe('投入中')

    const queued = deriveGenStatus(job({ queue_ahead: 3 }))
    expect(queued.label).toBe('キュー待ち')
    expect(queued.queueAhead).toBe(3)
    expect(queued.detail).toBe('前に 3 件')
    // ステップが分からない待機中は進捗を出さない（不確定バー）。
    expect(queued.progress).toBeNull()

    const running = deriveGenStatus(
      job({ state: 'running', phase: 'running', step: 2, step_total: 4, elapsed_secs: 30 }),
    )
    expect(running.label).toBe('生成中')
    expect(running.detail).toBe('ステップ 2/4')
    expect(running.progress).toBe(50)
    expect(running.etaEstimated).toBe(true)
    // 1 ステップ 15 秒で残り 2 ステップ → 30 秒。
    expect(running.etaSecs).toBe(30)

    const saving = deriveGenStatus(job({ state: 'running', phase: 'saving' }))
    expect(saving.label).toBe('書き出し中')
    expect(saving.progress).toBeNull()

    const done = deriveGenStatus(
      job({
        state: 'done',
        phase: 'done',
        progress: 100,
        finished_at: 60_000,
        results: [
          {
            id: 'take_1',
            job_id: 'job_1',
            file_name: 'a.mp4',
            rel_path: 'batch/clips/a.mp4',
            path: 'X:/out/batch/clips/a.mp4',
            bytes: 1,
            label: 'take 1',
            at: 1,
            batch: 'batch',
            prompt_path: null,
          },
        ],
      }),
    )
    expect(done.label).toBe('完了')
    expect(done.progress).toBe(100)
    expect(done.detail).toBe('1 テイクを保存しました')
  })

  it('ステップが取れない実行中は不確定バーにし、目安だけ出す', () => {
    const status = deriveGenStatus(
      job({ state: 'running', phase: 'running', elapsed_secs: 10 }),
    )
    expect(status.label).toBe('生成中')
    expect(status.progress).toBeNull()
    expect(status.detail).toContain('ステップは不明')
    const estimated = estimateJobSeconds(124, 4, 576, 864)
    expect(status.etaSecs).toBe(Math.max(0, estimated - 10))
  })

  it('#190 工程名とステップを 1 行にし、実測の残り時間を優先する', () => {
    const status = deriveGenStatus(
      job({
        state: 'running',
        phase: 'running',
        node: '2',
        node_name: 'KSampler',
        node_index: 2,
        node_total: 4,
        cached_count: 1,
        step: 2,
        step_total: 4,
        eta_secs: 17,
        elapsed_secs: 30,
      }),
    )
    expect(status.detail).toBe('いま: KSampler（2/4 step）')
    expect(status.etaSecs).toBe(17)
    expect(status.etaEstimated).toBe(true)
    expect(status.nodeName).toBe('KSampler')
    expect(status.nodeIndex).toBe(2)
    expect(status.nodeTotal).toBe(4)
    expect(status.cachedCount).toBe(1)
  })

  it('#190 工程名だけ・ステップだけでも 1 行にする', () => {
    expect(runningDetail('VAEDecode', null, null)).toBe('いま: VAEDecode')
    expect(runningDetail(null, 3, 4)).toBe('ステップ 3/4')
    expect(runningDetail(null, null, null)).toBeNull()
    // ノード名が空文字ならステップ表示へ落とす。
    expect(runningDetail(' ', 1, 4)).toBe('ステップ 1/4')
  })

  it('#190 キューは「前に N 件 / 全体 M 件」を出す', () => {
    const queued = deriveGenStatus(job({ queue_ahead: 2, queue_total: 5 }))
    expect(queued.detail).toBe('前に 2 件 / 全体 5 件')
    expect(queued.queueAhead).toBe(2)
    expect(queued.queueTotal).toBe(5)

    const head = deriveGenStatus(job({ queue_ahead: 0, queue_total: 2 }))
    expect(head.detail).toBe('先頭（次に実行） / 全体 2 件')

    // 位置がまだ分からないときも全体件数だけは出す。
    const unknown = deriveGenStatus(job({ queue_ahead: null, queue_total: 3 }))
    expect(unknown.detail).toContain('全体 3 件')
  })

  it('#190 /ws が使えない（工程もステップも無い）ときはポーリングの目安に戻る', () => {
    const status = deriveGenStatus(
      job({ state: 'running', phase: 'running', elapsed_secs: 10, eta_secs: null }),
    )
    expect(status.nodeName).toBeNull()
    expect(status.cachedCount).toBe(0)
    expect(status.detail).toContain('ステップは不明')
    expect(status.etaEstimated).toBe(true)
    const estimated = estimateJobSeconds(124, 4, 576, 864)
    expect(status.etaSecs).toBe(Math.max(0, estimated - 10))
  })

  it('失敗は HTTP ステータスと node_errors の要約をそのまま持つ', () => {
    const message =
      'ComfyUI がリクエストを拒否しました（HTTP 400）: Prompt outputs failed validation（missing model） / node_errors: ノード 4（CheckpointLoaderSimple）: Value not in list'
    const status = deriveGenStatus(
      job({ state: 'error', phase: 'error', error: message, finished_at: 12_000 }),
    )
    expect(status.label).toBe('失敗')
    expect(status.error).toContain('HTTP 400')
    expect(status.error).toContain('node_errors')
    expect(status.error).toContain('ノード 4')
  })

  it('中止は理由を出さず「中止」にする', () => {
    const status = deriveGenStatus(job({ state: 'cancelled', phase: 'cancelled' }))
    expect(status.label).toBe('中止')
    expect(status.detail).toContain('中止')
    expect(status.error).toBeNull()
  })

  it('経過は created_at / finished_at から数え、目安は解像度・steps に比例する', () => {
    const running = job({ state: 'running', created_at: 1_000_000, elapsed_secs: 3 })
    expect(jobElapsedSecs(running, 1_007_000)).toBe(7)
    const finished = job({
      state: 'done',
      created_at: 1_000_000,
      finished_at: 1_065_000,
      elapsed_secs: 0,
    })
    expect(jobElapsedSecs(finished, 9_999_999)).toBe(65)

    const small = estimateJobSeconds(32, 2, 512, 512)
    const large = estimateJobSeconds(124, 4, 576, 864)
    expect(large).toBeGreaterThan(small)
    expect(small).toBeGreaterThanOrEqual(10)
  })
})
