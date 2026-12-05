/**
 * #179: 生成の常設ステータス行の状態機械。
 *
 * `H3Job`（Rust が `h3://progress` で流す）を、画面に出す 1 行へ変換するだけの
 * 純関数。タイマーや通信は [`useGenStatus`](./useGenStatus.ts) と
 * `H3GenerationPanel` が持ち、ここはテストしやすい形に切り出す。
 *
 * 段階は issue の並びに合わせる:
 * 待機 → 投入中 → キュー待ち（前 N 件）→ 生成中（ステップ x/y）
 * → 書き出し中 → 完了 / 失敗 / 中止。
 */

import type { H3Job, H3Phase } from '../api'

/** 画面の段階。`idle` はジョブが無いとき（生成前・再起動直後）。 */
export type GenPhase = 'idle' | H3Phase

export type GenStatus = {
  phase: GenPhase
  /** バッジに出す短い状態名（待機 / 投入中 / キュー待ち …）。 */
  label: string
  /** 補足（キューの位置・工程・ステップ・書き出しなど）。 */
  detail: string | null
  /** 経過秒。分からなければ null。 */
  elapsedSecs: number | null
  /** 目安の残り秒。分からなければ null。 */
  etaSecs: number | null
  /** 残りが概算か（`true` のとき「目安」と添える）。 */
  etaEstimated: boolean
  /** 0–100。`null` は不確定バー（ステップ不明）。 */
  progress: number | null
  step: number | null
  stepTotal: number | null
  queueAhead: number | null
  /** #190: キュー全体の件数（実行中 + 待機）。 */
  queueTotal: number | null
  /** #190: いま実行中のノード名（`class_type`）。 */
  nodeName: string | null
  /** #190: 工程の位置（1 始まり）。 */
  nodeIndex: number | null
  /** #190: ワークフローのノード数（工程の分母）。 */
  nodeTotal: number | null
  /** #190: 再利用（`execution_cached`）されたノード数。 */
  cachedCount: number
  /** 失敗の理由（HTTP ステータス・node_errors の要約を含む）。 */
  error: string | null
}

/** バッジの文言。issue の状態名そのまま。 */
export const GEN_PHASE_LABELS: Record<GenPhase, string> = {
  idle: '待機',
  submitting: '投入中',
  queued: 'キュー待ち',
  running: '生成中',
  saving: '書き出し中',
  done: '完了',
  error: '失敗',
  cancelled: '中止',
}

/**
 * 576×864 / 124f / 4 steps がおよそ 60 秒になる係数。
 *
 * H3（蒸留モデル）の実測をもとにした **目安**。GPU やテンプレートで変わるので、
 * 画面では必ず「目安」と添える。外れても状態表示の代わりには使わない。
 */
export const SECONDS_PER_FRAME_STEP_MEGAPIXEL = 0.24

/** frames × steps × 解像度（メガピクセル）から、所要時間の目安を出す。 */
export function estimateJobSeconds(
  frames: number,
  steps: number,
  width: number,
  height: number,
): number {
  const megapixels = (Math.max(1, width) * Math.max(1, height)) / 1_000_000
  const work = Math.max(1, frames) * Math.max(1, steps) * megapixels
  return Math.max(10, Math.round(work * SECONDS_PER_FRAME_STEP_MEGAPIXEL))
}

/** ジョブの段階。古いペイロード（`phase` なし）でも `state` から推定する。 */
export function jobPhase(job: H3Job): H3Phase {
  if (job.phase) return job.phase
  switch (job.state) {
    case 'queued':
      return job.prompt_id ? 'queued' : 'submitting'
    case 'running':
      return /書き出し|結果を取得/.test(job.stage) ? 'saving' : 'running'
    case 'done':
      return 'done'
    case 'error':
      return 'error'
    case 'cancelled':
      return 'cancelled'
  }
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round(value)))
}

/**
 * 経過秒。実行中は `created_at` から数え直す（Rust の 1 秒更新を待たずに進む）。
 * 終わったジョブは記録された所要時間を優先する。
 */
export function jobElapsedSecs(job: H3Job, nowMs: number): number {
  const started = job.created_at > 0 ? job.created_at : null
  if (job.finished_at !== null && started !== null) {
    return Math.max(0, Math.round((job.finished_at - started) / 1000))
  }
  if (started !== null) {
    return Math.max(job.elapsed_secs, Math.floor((nowMs - started) / 1000), 0)
  }
  return Math.max(0, job.elapsed_secs)
}

/**
 * 残り時間の目安。
 *
 * 1. `/ws` のステップが分かるなら、1 ステップあたりの実測から残りを出す。
 * 2. 分からなければ frames × steps × 解像度から全体を概算し、経過を引く。
 */
function estimateRemainingSecs(job: H3Job, elapsedSecs: number): number {
  const step = job.step ?? null
  const total = job.step_total ?? null
  if (step !== null && total !== null && step > 0 && elapsedSecs > 0) {
    return Math.max(0, Math.round((elapsedSecs / step) * (total - step)))
  }
  const totalSecs = estimateJobSeconds(job.frames, job.steps, job.width, job.height)
  return Math.max(0, totalSecs - elapsedSecs)
}

function queuedDetail(queueAhead: number | null, queueTotal: number | null): string {
  if (queueAhead === null) {
    return queueTotal !== null
      ? `全体 ${queueTotal} 件（位置を確認しています）`
      : 'ComfyUI のキューを確認しています'
  }
  const total = queueTotal !== null ? ` / 全体 ${queueTotal} 件` : ''
  return queueAhead > 0 ? `前に ${queueAhead} 件${total}` : `先頭（次に実行）${total}`
}

/**
 * #190: 実行中の 1 行。ノード名とステップを 1 つにまとめる。
 * 例: `いま: KSampler（3/4 step）`。どちらかしか分からなければ分かる方だけ。
 */
export function runningDetail(
  nodeName: string | null,
  step: number | null,
  stepTotal: number | null,
): string | null {
  const name = nodeName?.trim() ? nodeName.trim() : null
  const stepText =
    step !== null && stepTotal !== null && stepTotal > 0 ? `${step}/${stepTotal} step` : null
  if (name && stepText) return `いま: ${name}（${stepText}）`
  if (name) return `いま: ${name}`
  if (step !== null && stepTotal !== null && stepTotal > 0) return `ステップ ${step}/${stepTotal}`
  return null
}

/** ジョブと現在時刻から、常設ステータス行の内容を作る。 */
export function deriveGenStatus(
  job: H3Job | null,
  options: { starting?: boolean; nowMs?: number; error?: string | null } = {},
): GenStatus {
  const nowMs = options.nowMs ?? Date.now()
  const idleMeta = {
    queueTotal: null,
    nodeName: null,
    nodeIndex: null,
    nodeTotal: null,
    cachedCount: 0,
  }
  if (!job) {
    // 投入前の検証エラーなど（ジョブが作られなかった失敗）も「失敗」で出す。
    if (!options.starting && options.error) {
      return {
        phase: 'error',
        label: GEN_PHASE_LABELS.error,
        detail: null,
        elapsedSecs: null,
        etaSecs: null,
        etaEstimated: false,
        progress: null,
        step: null,
        stepTotal: null,
        queueAhead: null,
        ...idleMeta,
        error: options.error,
      }
    }
    if (options.starting) {
      return {
        phase: 'submitting',
        label: GEN_PHASE_LABELS.submitting,
        detail: 'ComfyUI にプロンプトを送っています',
        elapsedSecs: 0,
        etaSecs: null,
        etaEstimated: false,
        progress: null,
        step: null,
        stepTotal: null,
        queueAhead: null,
        ...idleMeta,
        error: null,
      }
    }
    return {
      phase: 'idle',
      label: GEN_PHASE_LABELS.idle,
      detail: '生成を押すと、ここに進み具合が出ます',
      elapsedSecs: null,
      etaSecs: null,
      etaEstimated: false,
      progress: null,
      step: null,
      stepTotal: null,
      queueAhead: null,
      ...idleMeta,
      error: null,
    }
  }

  const phase = options.starting ? 'submitting' : jobPhase(job)
  const elapsedSecs = jobElapsedSecs(job, nowMs)
  const step = job.step ?? null
  const stepTotal = job.step_total ?? null
  const queueAhead = job.queue_ahead ?? null
  // #190: 全体件数は `/queue` を優先し、無ければ `/ws` の queue_remaining を使う。
  const queueTotal = job.queue_total ?? job.queue_remaining ?? null
  const nodeName = job.node_name?.trim() || null
  const nodeIndex = job.node_index ?? null
  const nodeTotal = job.node_total ?? null
  const cachedCount = Math.max(0, job.cached_count ?? 0)

  const base = {
    phase,
    label: GEN_PHASE_LABELS[phase],
    elapsedSecs,
    step,
    stepTotal,
    queueAhead,
    queueTotal,
    nodeName,
    nodeIndex,
    nodeTotal,
    cachedCount,
    error: null as string | null,
    etaSecs: null as number | null,
    etaEstimated: false,
    progress: null as number | null,
    detail: null as string | null,
  }

  switch (phase) {
    case 'submitting':
      return { ...base, detail: 'ComfyUI にプロンプトを送っています' }
    case 'queued':
      return { ...base, detail: queuedDetail(queueAhead, queueTotal), progress: null }
    case 'running': {
      const hasSteps = step !== null && stepTotal !== null && stepTotal > 0
      // DEMO は Rust が模擬時間と割合を持っているので、そのまま使う。
      const demoEta = job.demo ? (job.eta_secs ?? null) : null
      // #190: `/ws` の実測（1 ステップ目 + 移動平均）があればそちらを優先する。
      const measuredEta = !job.demo && job.eta_secs !== null ? job.eta_secs : null
      return {
        ...base,
        detail:
          runningDetail(nodeName, step, stepTotal) ??
          (job.demo ? job.stage : 'ステップは不明（不確定バー）'),
        progress: hasSteps
          ? clampPercent((step / stepTotal) * 100)
          : job.demo
            ? clampPercent(job.progress)
            : null,
        etaSecs: demoEta ?? measuredEta ?? estimateRemainingSecs(job, elapsedSecs),
        etaEstimated: true,
      }
    }
    case 'saving':
      return { ...base, detail: '生成結果を書き出しています', progress: null }
    case 'done':
      return {
        ...base,
        detail:
          job.results.length > 0 ? `${job.results.length} テイクを保存しました` : job.stage,
        progress: 100,
      }
    case 'error':
      return { ...base, detail: null, error: job.error ?? '理由が分からない失敗です' }
    case 'cancelled':
      return { ...base, detail: 'ユーザーが中止しました' }
  }
}
