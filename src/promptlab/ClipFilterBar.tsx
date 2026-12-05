/**
 * #170: クリップ一覧（左ペイン）の検索・絞り込み・並べ替え。
 *
 * ペイン幅が狭いので、よく使う検索・バッチ・並び順だけを常時出し、
 * 日付 / 長さ / 解像度 / face_sim は「絞り込み」を開いたときだけ出す。
 * 条件と件数（`12 / 395`）は見出し側に出す。
 */
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ListFilter, Search, X } from 'lucide-react'
import { cn } from 'cn'
import {
  CLIP_SORT_KEYS,
  CLIP_SORT_LABELS,
  clipFilterCount,
  type ClipBatchOption,
  type ClipFilters,
  type ClipSortKey,
} from './clipFilters'

export type ClipFilterBarProps = {
  filters: ClipFilters
  /** バッチ選択の候補（全クリップから作る）。 */
  batches: readonly ClipBatchOption[]
  onChange: (patch: Partial<ClipFilters>) => void
  onReset: () => void
}

const FACE_SIM_PRESETS = [0.6, 0.7, 0.8] as const

const FIELD_CLASS =
  'h-7 w-full rounded-md border border-[var(--line-strong)] bg-[var(--surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:border-[var(--brand)]'

const LABEL_CLASS = 'flex min-w-0 flex-col gap-1 text-[10px] text-[var(--text-tertiary)]'

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 入力途中の `0.` などで値を潰さないよう、表示用の文字列を別に持つ数値欄。 */
function NumberField({
  label,
  value,
  min,
  max,
  step,
  onCommit,
}: {
  label: string
  value: number | null
  min: number
  max: number
  step?: number
  onCommit: (value: number | null) => void
}) {
  const [draft, setDraft] = useState(value === null ? '' : String(value))

  useEffect(() => {
    setDraft(value === null ? '' : String(value))
  }, [value])

  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={label}
      value={draft}
      min={min}
      max={max}
      step={step}
      onChange={(event) => {
        const raw = event.target.value
        setDraft(raw)
        if (!raw.trim()) {
          onCommit(null)
          return
        }
        const parsed = Number(raw)
        if (Number.isFinite(parsed)) onCommit(clamp(parsed, min, max))
      }}
      onBlur={() => setDraft(value === null ? '' : String(value))}
      className={FIELD_CLASS}
    />
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className={LABEL_CLASS}>
      <span>{label}</span>
      {children}
    </label>
  )
}

export function ClipFilterBar({ filters, batches, onChange, onReset }: ClipFilterBarProps) {
  const [open, setOpen] = useState(false)
  const activeCount = clipFilterCount(filters)
  const query = filters.search
  // 保存済みのバッチが今の走査結果に無いこともある（フォルダを外した等）。
  const selectedBatchMissing =
    !!filters.batchPath && !batches.some((batch) => batch.path === filters.batchPath)

  return (
    <div
      className="flex flex-none flex-col gap-1.5 border-b border-[var(--line)] px-2 py-1.5"
      data-promptlab-clip-filters
      role="group"
      aria-label="クリップの絞り込み"
    >
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-[var(--text-tertiary)]"
          aria-hidden="true"
        />
        <input
          type="search"
          value={query}
          onChange={(event) => onChange({ search: event.target.value })}
          placeholder="プロンプトを検索"
          aria-label="クリップを検索（プロンプト本文）"
          className="h-7 w-full rounded-md border border-[var(--line-strong)] bg-[var(--surface)] pr-7 pl-7 text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:border-[var(--brand)] [&::-webkit-search-cancel-button]:hidden"
        />
        {query ? (
          <button
            type="button"
            onClick={() => onChange({ search: '' })}
            aria-label="検索をクリア"
            className="absolute top-1/2 right-1 grid size-5 -translate-y-1/2 place-items-center rounded text-[var(--text-tertiary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className="flex items-center gap-1">
        <select
          value={filters.batchPath ?? ''}
          onChange={(event) => onChange({ batchPath: event.target.value || null })}
          aria-label="バッチで絞り込み"
          title="バッチで絞り込み"
          className={cn(FIELD_CLASS, 'min-w-0 flex-1')}
        >
          <option value="">すべてのバッチ</option>
          {selectedBatchMissing ? (
            <option value={filters.batchPath ?? ''}>
              {filters.batchPath}（見つかりません）
            </option>
          ) : null}
          {batches.map((batch) => (
            <option key={batch.path} value={batch.path}>
              {batch.label}（{batch.count}）
            </option>
          ))}
        </select>
        <select
          value={filters.sort}
          onChange={(event) => onChange({ sort: event.target.value as ClipSortKey })}
          aria-label="並べ替え"
          title="並べ替え"
          className={cn(FIELD_CLASS, 'w-[92px] flex-none')}
        >
          {CLIP_SORT_KEYS.map((key) => (
            <option key={key} value={key}>
              {CLIP_SORT_LABELS[key]}
            </option>
          ))}
        </select>
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? '絞り込み条件を閉じる' : '絞り込み条件を表示'}
          onClick={() => setOpen((current) => !current)}
          className={cn(
            'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors',
            activeCount > 0 || open
              ? 'border-[var(--brand)] text-[var(--text-primary)]'
              : 'border-[var(--line-strong)] text-[var(--text-secondary)] hover:border-[var(--brand)] hover:text-[var(--text-primary)]',
          )}
        >
          <ListFilter className="size-3" aria-hidden="true" />
          絞り込み
          {activeCount > 0 ? (
            <span className="tabular-nums text-[10px] text-[var(--text-tertiary)]">
              {activeCount}
            </span>
          ) : null}
        </button>
        {activeCount > 0 ? (
          <button
            type="button"
            onClick={onReset}
            aria-label="絞り込みを解除"
            className="inline-flex h-6 items-center rounded-md px-1.5 text-[11px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
          >
            解除
          </button>
        ) : null}
      </div>

      {open ? (
        <div
          data-promptlab-clip-filter-panel
          className="flex flex-col gap-2 rounded-md border border-[var(--line)] bg-[var(--surface)] p-2"
        >
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">日付</span>
            <div className="grid grid-cols-2 gap-1">
              <Field label="から">
                <input
                  type="date"
                  value={filters.dateFrom ?? ''}
                  onChange={(event) => onChange({ dateFrom: event.target.value || null })}
                  aria-label="日付（から）"
                  className={FIELD_CLASS}
                />
              </Field>
              <Field label="まで">
                <input
                  type="date"
                  value={filters.dateTo ?? ''}
                  onChange={(event) => onChange({ dateTo: event.target.value || null })}
                  aria-label="日付（まで）"
                  className={FIELD_CLASS}
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">長さ（秒）</span>
            <div className="grid grid-cols-2 gap-1">
              <Field label="以上">
                <NumberField
                  label="長さの下限（秒）"
                  value={filters.minSeconds}
                  min={0}
                  max={86_400}
                  step={0.5}
                  onCommit={(value) => onChange({ minSeconds: value })}
                />
              </Field>
              <Field label="以下">
                <NumberField
                  label="長さの上限（秒）"
                  value={filters.maxSeconds}
                  min={0}
                  max={86_400}
                  step={0.5}
                  onCommit={(value) => onChange({ maxSeconds: value })}
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
              解像度（短辺 px）
            </span>
            <div className="grid grid-cols-2 gap-1">
              <Field label="以上">
                <NumberField
                  label="解像度の下限（短辺 px）"
                  value={filters.minShortSide}
                  min={0}
                  max={100_000}
                  step={1}
                  onCommit={(value) => onChange({ minShortSide: value })}
                />
              </Field>
              <Field label="以下">
                <NumberField
                  label="解像度の上限（短辺 px）"
                  value={filters.maxShortSide}
                  min={0}
                  max={100_000}
                  step={1}
                  onCommit={(value) => onChange({ maxShortSide: value })}
                />
              </Field>
            </div>
            <span className="text-[10px] leading-snug text-[var(--text-tertiary)]">
              縦横どちらでも短い辺で比べます（情報が無いクリップは外れます）。
            </span>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold text-[var(--text-secondary)]">face_sim</span>
            <div className="grid grid-cols-2 gap-1">
              <Field label="以上">
                <NumberField
                  label="face_sim の下限"
                  value={filters.minFaceSim}
                  min={0}
                  max={1}
                  step={0.01}
                  onCommit={(value) => onChange({ minFaceSim: value })}
                />
              </Field>
              <Field label="以下">
                <NumberField
                  label="face_sim の上限"
                  value={filters.maxFaceSim}
                  min={0}
                  max={1}
                  step={0.01}
                  onCommit={(value) => onChange({ maxFaceSim: value })}
                />
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {FACE_SIM_PRESETS.map((preset) => {
                const active = filters.minFaceSim === preset && filters.maxFaceSim === null
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={active}
                    aria-label={`face_sim ${preset} 以上`}
                    onClick={() =>
                      onChange(
                        active
                          ? { minFaceSim: null }
                          : { minFaceSim: preset, maxFaceSim: null },
                      )
                    }
                    className={cn(
                      'inline-flex h-6 items-center rounded-full border px-2 text-[10px] tabular-nums transition-colors',
                      active
                        ? 'border-[var(--brand)] text-[var(--text-primary)]'
                        : 'border-[var(--line)] text-[var(--text-secondary)] hover:border-[var(--line-strong)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {preset} 以上
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
