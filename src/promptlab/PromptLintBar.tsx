/**
 * #164 / #219: 採用プロンプトの lint バッジ。
 *
 * 常時出すのは件数入りの小さなボタン 1 つだけ（`⚠ 1` / `ERR 2`）で、
 * 採用ペインの左下へ `absolute` で浮かせる。レイアウトの高さは取らない。
 * クリックで上向きのポップオーバーに指摘一覧を出し、行ごとの `×` で
 * その指摘だけを隠せる。非表示は `lintDismissed` がクリップごとに保存する。
 *
 * 本文側のハイライト（`PromptEditor` の `lintChips`）は隠しても消さない。
 */
import { useEffect, useRef, useState } from 'react'
import { CircleAlert, TriangleAlert, X } from 'lucide-react'
import { cn } from 'cn'
import type { LintFinding } from './lint'
import {
  dismissFinding,
  dismissFindings,
  findingKey,
  readDismissed,
  restoreDismissed,
} from './lintDismissed'

export type PromptLintBarProps = {
  findings: readonly LintFinding[]
  /** クリップごとの非表示を分けるキー（`clip:1` など）。 */
  draftId: string
  className?: string
}

export function PromptLintBar({ findings, draftId, className }: PromptLintBarProps) {
  const [dismissed, setDismissed] = useState<string[]>(() => readDismissed(draftId))
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  // クリップを切り替えたら、そのクリップの保存済み非表示へ追従する。
  useEffect(() => {
    setDismissed(readDismissed(draftId))
    setOpen(false)
  }, [draftId])

  // Esc と外側クリックで閉じる（開いている間だけ購読する）。
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && rootRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  if (findings.length === 0) return null

  const dismissedSet = new Set(dismissed)
  const visible = findings.filter((finding) => !dismissedSet.has(findingKey(finding)))
  const hiddenCount = findings.length - visible.length
  const errorCount = visible.filter((finding) => finding.level === 'error').length
  const warnCount = visible.length - errorCount

  const level = errorCount > 0 ? 'error' : warnCount > 0 ? 'warn' : 'hidden'
  const Icon = level === 'error' ? CircleAlert : TriangleAlert
  const badgeLabel =
    level === 'error'
      ? `ERR ${errorCount}`
      : level === 'warn'
        ? `⚠ ${warnCount}`
        : `隠した ${hiddenCount}`
  const badgeTitle =
    level === 'error'
      ? `生成前に直したい矛盾が ${errorCount} 件あります（クリックで指摘を表示）`
      : level === 'warn'
        ? `確認したい点が ${warnCount} 件あります（クリックで指摘を表示）`
        : `指摘を ${hiddenCount} 件隠しています（クリックで戻す）`

  const handleDismiss = (finding: LintFinding) => {
    setDismissed(dismissFinding(draftId, finding))
  }
  const handleDismissAll = () => {
    setDismissed(dismissFindings(draftId, findings))
  }
  const handleRestore = () => {
    restoreDismissed(draftId)
    setDismissed([])
  }

  return (
    <div
      ref={rootRef}
      data-promptlab-lint={level}
      className={cn(
        'pointer-events-none absolute bottom-2 left-2 z-30 flex flex-col items-start',
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-label={badgeTitle}
        title={badgeTitle}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          'pointer-events-auto inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[10px] font-semibold tabular-nums shadow-[var(--shadow-panel)] backdrop-blur transition-colors',
          level === 'error'
            ? 'border-destructive/40 bg-destructive/15 text-destructive hover:bg-destructive/25'
            : level === 'warn'
              ? 'border-warning/40 bg-warning/15 text-warning hover:bg-warning/25'
              : 'border-[var(--line-strong)] bg-[var(--raised)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]',
        )}
      >
        <Icon className="size-3 flex-none" aria-hidden="true" />
        <span>{badgeLabel}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="lint の指摘"
          data-promptlab-lint-panel=""
          className="pointer-events-auto absolute bottom-full left-0 mb-1.5 flex max-h-[min(60vh,22rem)] w-80 max-w-[calc(100vw_-_2rem)] flex-col rounded-[var(--radius-panel)] border border-[var(--border-strong)] bg-[var(--raised)] p-2 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-panel)]"
        >
          <div className="flex items-center justify-between gap-2 px-1 pb-1">
            <span className="font-semibold">
              指摘 {visible.length} 件
              {hiddenCount > 0 && (
                <span className="ml-1 font-normal text-[var(--text-tertiary)]">
                  （隠した {hiddenCount} 件）
                </span>
              )}
            </span>
            <button
              type="button"
              aria-label="閉じる"
              onClick={() => setOpen(false)}
              className="grid size-5 flex-none place-items-center rounded-md text-[var(--text-tertiary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          </div>

          {visible.length === 0 ? (
            <p className="m-0 px-1 py-2 text-[var(--text-tertiary)]">
              このクリップの指摘はすべて隠しています。
            </p>
          ) : (
            <ul className="m-0 flex min-h-0 list-none flex-col gap-1 overflow-y-auto p-0">
              {visible.map((finding) => (
                <li
                  key={findingKey(finding)}
                  data-lint-finding=""
                  data-lint-level={finding.level}
                  className="flex items-start gap-1.5 rounded-md px-1 py-0.5 hover:bg-[var(--surface)]"
                >
                  <span
                    className={cn(
                      'mt-px flex-none rounded-sm border border-current px-1 text-[9px] font-bold',
                      finding.level === 'error' ? 'text-destructive' : 'text-warning',
                    )}
                  >
                    {finding.level === 'error' ? 'ERR' : 'WARN'}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{finding.message}</span>
                  <button
                    type="button"
                    aria-label="この指摘を隠す"
                    title="この指摘を隠す"
                    onClick={() => handleDismiss(finding)}
                    className="mt-px grid size-4 flex-none place-items-center rounded-sm text-[var(--text-tertiary)] hover:bg-[var(--raised)] hover:text-[var(--text-primary)]"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-1.5 flex items-center gap-1 border-t border-[var(--line)] px-1 pt-1.5">
            <button
              type="button"
              onClick={handleDismissAll}
              disabled={visible.length === 0}
              className="rounded-md px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            >
              すべて隠す
            </button>
            <button
              type="button"
              onClick={handleRestore}
              disabled={hiddenCount === 0}
              className="ml-auto rounded-md px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)] disabled:cursor-default disabled:opacity-40"
            >
              隠した指摘を戻す（{hiddenCount}）
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
