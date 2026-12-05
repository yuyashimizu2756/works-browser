import type { H3Result } from '../api'
import { formatBytes } from '../lib/format'
import { takeSrc, takeTimestamp } from '../lib/h3'

/**
 * #123: 生成結果（テイク）の一覧。
 *
 * 既存のクリップ一覧が入るまでの最小の表示。`plmedia://` は Range 配信なので
 * `<video>` のシークもそのまま動く。読み込みに失敗したときはパスを出す
 * （ComfyUI 停止とは無関係に、保存先が消えた場合の案内）。
 */
export function TakeList({ results }: { results: H3Result[] }) {
  if (results.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="m-0 text-xs font-medium text-[var(--text-secondary)]">まだ生成していません</p>
        <p className="m-0 max-w-[34ch] text-pretty text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          左のプロンプトから生成すると、テイクがここに積まれます。
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2.5">
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        {results.map((take) => (
          <li key={take.id}>
            <TakeCard take={take} />
          </li>
        ))}
      </ul>
    </div>
  )
}

function TakeCard({ take }: { take: H3Result }) {
  const src = takeSrc(take.rel_path)
  return (
    <article className="overflow-hidden rounded-lg border border-[var(--line)] bg-black/25">
      <div className="aspect-video w-full bg-black">
        {src ? (
          <video
            className="size-full object-contain"
            src={src}
            controls
            playsInline
            preload="metadata"
            aria-label={`${take.label}（${take.file_name}）`}
          />
        ) : (
          <div className="flex size-full items-center justify-center px-3 text-center text-[11px] text-[var(--text-tertiary)]">
            この環境では動画を表示できません
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 px-2 py-1.5">
        <span className="text-[11px] font-medium text-[var(--text-secondary)]">{take.label}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-tertiary)]">
          {take.file_name}
        </span>
        <span className="whitespace-nowrap text-[10px] tabular-nums text-[var(--text-tertiary)]">
          {takeTimestamp(take.at)} · {formatBytes(take.bytes)}
        </span>
      </div>
      <p
        className="m-0 truncate border-t border-[var(--line)] px-2 py-1 text-[10px] text-[var(--text-tertiary)]"
        title={take.path}
      >
        {take.path}
      </p>
    </article>
  )
}
