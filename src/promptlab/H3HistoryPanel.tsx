import { AlertTriangle, History, Loader2, RefreshCw, RotateCcw, Search } from 'lucide-react'

import type { H3HistoryEntry, H3HistoryStatus } from '../api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatDurationMs, takeTimestamp } from '../lib/h3'

/**
 * #169: 生成履歴のペイン。
 *
 * - 新しい順の一覧と状態フィルタ（すべて / 成功 / 失敗 / 中止）、プロンプト検索。
 * - 行を押すと当時のプロンプトを工房の構成へ戻す（`onOpenPrompt`）。
 * - 失敗した行だけ「同じ設定で再試行」を出す（`onRetry`）。
 *
 * 取得は親（`PromptLabView`）が行い、ここは表示と操作だけを持つ。
 */
export const HISTORY_FILTERS = ['all', 'success', 'error', 'canceled'] as const
export type HistoryFilter = (typeof HISTORY_FILTERS)[number]

export const HISTORY_FILTER_LABELS: Record<HistoryFilter, string> = {
  all: 'すべて',
  success: '成功',
  error: '失敗',
  canceled: '中止',
}

const STATUS_LABELS: Record<H3HistoryStatus, string> = {
  success: '成功',
  error: '失敗',
  canceled: '中止',
}

export function H3HistoryPanel({
  entries,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  onOpenPrompt,
  onRetry,
  onRefresh,
  loading = false,
}: {
  entries: H3HistoryEntry[]
  filter: HistoryFilter
  onFilterChange: (filter: HistoryFilter) => void
  query: string
  onQueryChange: (query: string) => void
  /** 行を押したとき（当時のプロンプトを開く）。 */
  onOpenPrompt: (entry: H3HistoryEntry) => void
  /** 「同じ設定で再試行」。 */
  onRetry: (entry: H3HistoryEntry) => void
  /** 一覧の再読み込み（生成直後など）。 */
  onRefresh?: () => void
  loading?: boolean
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-h3-history-panel>
      <div className="flex flex-none flex-wrap items-center gap-1.5 border-b border-[var(--line)] px-2 py-1.5">
        <div
          role="group"
          aria-label="履歴の状態フィルタ"
          className="flex flex-wrap items-center gap-1"
        >
          {HISTORY_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => onFilterChange(value)}
              className={
                filter === value
                  ? 'rounded-md bg-[var(--surface)] px-2 py-1 text-[11px] font-semibold text-[var(--text-primary)]'
                  : 'rounded-md px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]'
              }
            >
              {HISTORY_FILTER_LABELS[value]}
            </button>
          ))}
        </div>
        <label className="relative ml-auto flex min-w-0 items-center">
          <Search
            className="pointer-events-none absolute left-1.5 size-3 text-[var(--text-tertiary)]"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="履歴のプロンプトを検索"
            placeholder="プロンプトを検索"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            className="h-6 w-40 bg-black/25 pl-6 text-[11px]"
          />
        </label>
        {onRefresh && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="履歴を更新"
            title="履歴を更新"
            onClick={onRefresh}
            disabled={loading}
          >
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <History className="size-6 text-[var(--text-tertiary)]" aria-hidden="true" />
          <p className="m-0 text-xs font-medium text-[var(--text-secondary)]">
            履歴はまだありません
          </p>
          <p className="m-0 max-w-[36ch] text-pretty text-[11px] leading-relaxed text-[var(--text-tertiary)]">
            生成が終わる（成功・失敗・中止）と、ここに 1 行ずつ残ります。削除はしません。
          </p>
        </div>
      ) : (
        <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1 overflow-y-auto p-1.5">
          {entries.map((entry) => (
            <li key={entry.id}>
              <HistoryRow
                entry={entry}
                onOpenPrompt={onOpenPrompt}
                onRetry={onRetry}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function HistoryRow({
  entry,
  onOpenPrompt,
  onRetry,
}: {
  entry: H3HistoryEntry
  onOpenPrompt: (entry: H3HistoryEntry) => void
  onRetry: (entry: H3HistoryEntry) => void
}) {
  const failed = entry.status === 'error'
  return (
    <div
      data-history-id={entry.id}
      data-history-status={entry.status}
      className={
        failed
          ? 'rounded-md border border-destructive/40 bg-destructive/10'
          : 'rounded-md border border-[var(--line)] bg-black/20'
      }
    >
      <button
        type="button"
        onClick={() => onOpenPrompt(entry)}
        aria-label={`履歴 ${entry.job_id} のプロンプトを開く`}
        title="当時のプロンプトを工房で開く"
        className="flex w-full flex-col gap-1 px-2 py-1.5 text-left hover:bg-black/20 focus-visible:ring-1 focus-visible:ring-[var(--brand)] focus-visible:outline-none"
      >
        <div className="flex w-full items-center gap-1.5">
          <Badge variant={failed ? 'destructive' : 'secondary'}>
            {STATUS_LABELS[entry.status]}
          </Badge>
          <span className="whitespace-nowrap text-[10px] tabular-nums text-[var(--text-tertiary)]">
            {takeTimestamp(entry.started_at)}
          </span>
          <span className="whitespace-nowrap text-[10px] tabular-nums text-[var(--text-tertiary)]">
            所要 {formatDurationMs(entry.duration_ms)}
          </span>
          <span className="ml-auto whitespace-nowrap text-[10px] tabular-nums text-[var(--text-tertiary)]">
            {entry.params.width}×{entry.params.height} / {entry.params.frames}f /{' '}
            {entry.params.steps} steps
          </span>
          {entry.params.demo && <Badge variant="outline">DEMO</Badge>}
          {entry.params.prompt_mode === 'manual' && (
            <Badge variant="outline">直接編集</Badge>
          )}
        </div>
        <p className="m-0 line-clamp-2 text-[11px] leading-snug break-words text-[var(--text-secondary)]">
          {entry.prompt}
        </p>
        {failed && entry.error && (
          <p className="m-0 flex items-start gap-1 text-[10px] leading-snug text-destructive">
            <AlertTriangle className="mt-0.5 size-3 flex-none" aria-hidden="true" />
            <span className="line-clamp-2 break-words">{entry.error}</span>
          </p>
        )}
      </button>
      {failed && (
        <div className="flex items-center gap-1.5 border-t border-[var(--line)] px-2 py-1">
          <Button
            size="xs"
            variant="outline"
            aria-label={`${entry.job_id} を同じ設定で再試行`}
            title="同じプロンプト・パラメータで新しく生成します"
            onClick={() => onRetry(entry)}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            同じ設定で再試行
          </Button>
          <span className="min-w-0 truncate text-[10px] text-[var(--text-tertiary)]">
            {entry.job_id}
          </span>
        </div>
      )}
    </div>
  )
}
