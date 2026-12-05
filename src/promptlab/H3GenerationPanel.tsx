import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { AlertTriangle, Dices, Loader2, Play, Square } from 'lucide-react'

import type { AppConfig, H3Job, H3Result } from '../api'
import { api } from '../api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { describeError } from '../lib/format'
import {
  H3_DEFAULT_FRAMES,
  H3_DEFAULT_HEIGHT,
  H3_DEFAULT_STEPS,
  H3_DEFAULT_WIDTH,
  clampInt,
  formatElapsed,
  h3Percent,
  isH3Busy,
  randomSeed,
} from '../lib/h3'
import { formatPromptWeight, type PromptChip, type PromptComposition } from './composition'
import { hasLintErrors, type LintFinding } from './lint'
import { refreshPromptScan } from './promptScan'

/** チップを H3 に渡す 1 本の文章にする。weight はプロトタイプと同じ括弧記法。 */
export function composePromptText(chips: readonly PromptChip[], separator = ' '): string {
  return chips
    .map((chip) =>
      chip.weight === 1 ? chip.text : `(${chip.text}:${formatPromptWeight(chip.weight)})`,
    )
    .join(separator)
}

/**
 * #123: 工房の H3 生成パネル。
 *
 * 中央の構成（採用 / ネガティブ）をそのまま `POST /prompt` へ渡し、進捗・中止・
 * 結果の再読み込みを行う。完了したテイクは `onResults` で親（結果ペイン）へ渡す。
 */
export function H3GenerationPanel({
  composition,
  onResults,
  templateButton,
  templatePath,
  lintFindings = [],
}: {
  composition: PromptComposition
  onResults: (results: H3Result[]) => void
  /** #139: 生成ペイン上部に出すテンプレート選択ボタン。 */
  templateButton?: ReactNode
  /** #139: 選択中テンプレート（親のモーダルで更新される）。 */
  templatePath?: string
  /** #164: 生成前の lint。error があるときだけ確認ダイアログを出す。 */
  lintFindings?: readonly LintFinding[]
}) {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [width, setWidth] = useState(String(H3_DEFAULT_WIDTH))
  const [height, setHeight] = useState(String(H3_DEFAULT_HEIGHT))
  const [frames, setFrames] = useState(String(H3_DEFAULT_FRAMES))
  const [steps, setSteps] = useState(String(H3_DEFAULT_STEPS))
  const [seed, setSeed] = useState(() => randomSeed())
  const [demo, setDemo] = useState(true)
  const [job, setJob] = useState<H3Job | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [offline, setOffline] = useState(!isTauri())
  // #164: lint の error があるときの「このまま生成しますか？」。
  const [confirmOpen, setConfirmOpen] = useState(false)

  const positive = useMemo(() => composePromptText(composition.adopted, ' '), [composition])
  const negative = useMemo(() => composePromptText(composition.negative, ', '), [composition])
  const busy = starting || isH3Busy(job)
  const percent = h3Percent(job)
  const selectedTemplatePath = (templatePath ?? config?.comfy_template_path ?? '').trim()
  const missingRealSettings = useMemo(
    () => !demo && (!config?.comfy_output_dir.trim() || !selectedTemplatePath),
    [config, demo, selectedTemplatePath],
  )

  const reloadResults = useCallback(async () => {
    try {
      onResults(await api.h3Results())
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [onResults])

  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    void Promise.all([api.loadConfig(), api.h3Status(), api.h3Results()])
      .then(([nextConfig, lastJob, takes]) => {
        if (disposed) return
        setConfig(nextConfig)
        setOffline(false)
        setDemo(nextConfig.comfy_demo)
        setJob(lastJob)
        onResults(takes)
      })
      .catch((cause) => {
        if (!disposed) setError(describeError(cause))
      })

    let unlisten: (() => void) | undefined
    let unlistenDone: (() => void) | undefined
    void listen<H3Job>('h3://progress', (event) => {
      if (!disposed) setJob(event.payload)
    }).then((stop) => {
      unlisten = stop
    })
    void listen<H3Job>('h3://done', (event) => {
      if (disposed) return
      setJob(event.payload)
      if (event.payload.state === 'done') {
        void reloadResults()
        // #155: 保存したバッチを工房のクリップ一覧へすぐ反映する。
        if (event.payload.results.length > 0) void refreshPromptScan()
      }
    }).then((stop) => {
      unlistenDone = stop
    })

    return () => {
      disposed = true
      unlisten?.()
      unlistenDone?.()
    }
  }, [onResults, reloadResults])

  const start = useCallback(async () => {
    setError(null)
    if (!positive.trim()) {
      setError('採用プロンプトが空です。左のクリップから構成を作ってください。')
      return
    }
    setStarting(true)
    try {
      const next = await api.h3Start({
        positive,
        negative,
        width: clampInt(width, 64, 4_096, H3_DEFAULT_WIDTH),
        height: clampInt(height, 64, 4_096, H3_DEFAULT_HEIGHT),
        frames: clampInt(frames, 1, 1_000, H3_DEFAULT_FRAMES),
        steps: clampInt(steps, 1, 100, H3_DEFAULT_STEPS),
        seed,
        demo,
      })
      setJob(next)
      if (next.demo) onResults([])
    } catch (cause) {
      // 設定不備（出力フォルダ・テンプレート・URL）はここに来る
      setError(describeError(cause))
    } finally {
      setStarting(false)
    }
  }, [demo, frames, height, negative, onResults, positive, seed, steps, width])

  const cancel = useCallback(async () => {
    setError(null)
    try {
      setJob(await api.h3Cancel())
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [])

  /** #164: error があるときだけ確認ダイアログを挟む。warn はそのまま生成。 */
  const requestStart = useCallback(() => {
    if (hasLintErrors(lintFindings)) {
      setConfirmOpen(true)
      return
    }
    void start()
  }, [lintFindings, start])

  const lintErrors = lintFindings.filter((finding) => finding.level === 'error')

  const problem = error ?? job?.error ?? null

  return (
    <section
      data-h3-generation
      aria-label="H3 生成"
      className="max-h-[38%] flex-none overflow-y-auto border-t border-[var(--line)] p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">H3 生成</h3>
        <span className="text-[11px] text-[var(--text-tertiary)]">
          採用 {composition.adopted.length} 文 / ネガ {composition.negative.length} 文
        </span>
        {offline && <Badge variant="outline">デスクトップ版で生成できます</Badge>}
        {templateButton && <div className="ml-auto min-w-0">{templateButton}</div>}
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <NumberField label="幅" value={width} onChange={setWidth} min={64} max={4096} />
        <NumberField label="高さ" value={height} onChange={setHeight} min={64} max={4096} />
        <NumberField label="フレーム数" value={frames} onChange={setFrames} min={1} max={1000} />
        <NumberField label="steps" value={steps} onChange={setSteps} min={1} max={100} />
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[var(--text-tertiary)]">seed</span>
          <div className="flex gap-1">
            <Input
              className="h-7 min-w-0 bg-black/25 text-xs tabular-nums"
              inputMode="numeric"
              value={String(seed)}
              onChange={(event) => setSeed(clampInt(event.target.value, 1, 2_147_483_647, 1))}
            />
            <Button
              variant="outline"
              size="icon-sm"
              title="seed を引き直す"
              aria-label="seed を引き直す"
              onClick={() => setSeed(randomSeed())}
            >
              <Dices />
            </Button>
          </div>
        </label>
        <label className="flex items-end gap-2 pb-1 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            className="size-3.5 accent-[var(--accent)]"
            checked={demo}
            onChange={(event) => setDemo(event.target.checked)}
          />
          DEMO（進捗だけ）
        </label>
      </div>

      {missingRealSettings && (
        <p className="mt-2 mb-0 flex items-start gap-1.5 rounded-md border border-[var(--line)] bg-black/20 px-2 py-1.5 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          <AlertTriangle className="mt-0.5 size-3 flex-none" aria-hidden="true" />
          REAL 生成には設定 → ComfyUI の「生成結果のフォルダ」と「H3 テンプレート」が必要です。
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          onClick={requestStart}
          disabled={busy || offline || !positive.trim()}
        >
          {starting ? <Loader2 className="animate-spin" /> : <Play />}
          生成
        </Button>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => void cancel()}
          disabled={!isH3Busy(job) || offline}
        >
          <Square />
          中止
        </Button>
        <span className="ml-auto text-[11px] text-[var(--text-tertiary)]">
          {demo ? 'DEMO は ComfyUI を使いません' : 'REAL: 設定の ComfyUI に投入します'}
        </span>
      </div>

      {job && (
        <section
          aria-label="生成の進捗"
          className="mt-2 flex flex-col gap-1.5 rounded-md border border-[var(--line)] bg-black/20 p-2"
        >
          <div className="flex items-center gap-2">
            <Badge variant={job.state === 'error' ? 'destructive' : 'secondary'}>
              {stateLabel(job.state)}
            </Badge>
            <span className="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]">
              {job.stage}
            </span>
            <span className="text-xs tabular-nums text-[var(--text-tertiary)]">{percent}%</span>
          </div>
          <Progress value={percent} />
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-tertiary)] tabular-nums">
            <span>経過 {formatElapsed(job.elapsed_secs)}</span>
            <span>
              残り {job.demo && job.state === 'running' ? formatElapsed(job.eta_secs) : '—'}
            </span>
            <span>
              {job.width}×{job.height} / {job.frames}f / {job.steps} steps
            </span>
            {job.prompt_id && <span className="truncate">id {job.prompt_id.slice(0, 8)}</span>}
          </div>
          {job.state === 'done' && job.demo && (
            <p className="m-0 text-[11px] text-[var(--text-tertiary)]">
              DEMO のため結果ファイルはありません（進捗の確認用）。
            </p>
          )}
          {job.state === 'done' && job.results.length > 0 && (
            <p className="m-0 text-[11px] text-[var(--text-secondary)]">
              {job.results.length} テイクを保存しました。
            </p>
          )}
        </section>
      )}

      {problem && (
        <div
          role="alert"
          className="mt-2 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] leading-relaxed text-destructive"
        >
          <AlertTriangle className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
          <p className="m-0 break-words whitespace-pre-wrap">{problem}</p>
        </div>
      )}

      {/* #164: error があるときだけ、生成前に確認する。 */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>矛盾があります</DialogTitle>
            <DialogDescription>
              このまま生成すると意図しない結果になります。修正するか、確認して生成してください。
            </DialogDescription>
          </DialogHeader>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs leading-relaxed text-destructive">
            {lintErrors.map((finding, index) => (
              <li key={`${index}-${finding.message}`}>・{finding.message}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              戻って直す
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false)
                void start()
              }}
            >
              このまま生成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  min: number
  max: number
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-[var(--text-tertiary)]">{label}</span>
      <Input
        className="h-7 bg-black/25 text-xs tabular-nums"
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => onChange(String(clampInt(value, min, max, min)))}
      />
    </label>
  )
}

function stateLabel(state: H3Job['state']): string {
  switch (state) {
    case 'queued':
      return '待機中'
    case 'running':
      return '生成中'
    case 'done':
      return '完了'
    case 'cancelled':
      return '中止'
    case 'error':
      return 'エラー'
  }
}
