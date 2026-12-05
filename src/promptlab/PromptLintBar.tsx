/**
 * #164: 採用プロンプト上部の警告バー。
 *
 * `lintComposition` の指摘をそのまま並べるだけの表示コンポーネント。
 * error が 1 件でもあれば赤、warn だけなら黄。該当チップのハイライトは
 * `PromptEditor` が `lintHighlights` を受けて行う。
 */
import { CircleAlert, TriangleAlert } from 'lucide-react'
import { cn } from 'cn'
import type { LintFinding } from './lint'

export function PromptLintBar({ findings }: { findings: readonly LintFinding[] }) {
  if (findings.length === 0) return null

  const errorCount = findings.filter((finding) => finding.level === 'error').length
  const level = errorCount > 0 ? 'error' : 'warn'
  const Icon = level === 'error' ? CircleAlert : TriangleAlert

  return (
    <div
      data-promptlab-lint={level}
      role={level === 'error' ? 'alert' : 'status'}
      aria-live="polite"
      className={cn(
        'flex-none border-b px-3 py-2 text-[11px] leading-relaxed',
        level === 'error'
          ? 'border-destructive/40 bg-destructive/10 text-destructive'
          : 'border-warning/40 bg-warning/10 text-warning',
      )}
    >
      <div className="flex items-center gap-1.5 font-semibold">
        <Icon className="size-3.5 flex-none" aria-hidden="true" />
        <span>
          {level === 'error'
            ? `生成前に直したい矛盾が ${errorCount} 件あります`
            : `確認したい点が ${findings.length} 件あります`}
        </span>
      </div>
      <ul className="mt-1 mb-0 flex list-none flex-col gap-0.5 p-0">
        {findings.map((finding, index) => (
          <li
            key={`${finding.level}-${index}-${finding.message}`}
            data-lint-level={finding.level}
            data-lint-chip={finding.chip}
            className={cn(
              'flex items-start gap-1.5',
              finding.level === 'error' ? 'text-destructive' : 'text-warning',
            )}
          >
            <span className="mt-px flex-none rounded-sm border border-current px-1 text-[9px] font-bold">
              {finding.level === 'error' ? 'ERR' : 'WARN'}
            </span>
            <span className="min-w-0 flex-1 break-words">{finding.message}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
