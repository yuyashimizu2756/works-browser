import type { ReactNode } from 'react'
import { Boxes, FlaskConical, Inbox, PlaySquare } from 'lucide-react'

/**
 * #115: プロンプト工房タブ（骨格）。
 *
 * H3 のプロンプトを「文単位のチップ」に分けて組み替える画面。
 * この issue では 3 ペインの配置と見出しだけを決め、中身は #116 以降で埋める。
 *
 * レイアウトは本家プロトタイプ（`prototype/`）と同じ:
 *
 * ```
 * クリップ   |  採用 / 候補 / ネガティブ  |  生成結果
 * ```
 */
export function PromptLabView() {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-11 flex-none items-center gap-3 border-b border-[var(--line)] px-4">
        <FlaskConical className="size-4 text-[var(--text-tertiary)]" aria-hidden="true" />
        <h1 className="m-0 text-sm font-semibold text-[var(--text-primary)]">プロンプト工房</h1>
        <p className="m-0 truncate text-xs text-[var(--text-secondary)]">
          生成済みクリップのプロンプトを分解して組み替える
        </p>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(200px,260px)_minmax(0,1fr)_minmax(260px,340px)] divide-x divide-[var(--line)]">
        <section className="flex min-h-0 flex-col" aria-label="クリップ">
          <PaneHeader title="クリップ" count={0} />
          <PaneEmpty
            icon={<Boxes className="size-6" aria-hidden="true" />}
            title="クリップがまだありません"
            detail="プロンプトのフォルダを追加すると、ここに一覧が出ます。"
          />
        </section>

        <section className="flex min-h-0 flex-col" aria-label="プロンプト">
          <PaneHeader title="採用プロンプト" count={0} />
          <PaneEmpty
            icon={<Inbox className="size-6" aria-hidden="true" />}
            title="左のクリップを選んでください"
            detail="プロンプトが文単位のチップに分かれて並びます。"
          />
        </section>

        <section className="flex min-h-0 flex-col" aria-label="生成結果">
          <PaneHeader title="生成結果" count={0} />
          <PaneEmpty
            icon={<PlaySquare className="size-6" aria-hidden="true" />}
            title="まだ生成していません"
            detail="生成したテイクがここに積まれます。"
          />
        </section>
      </div>
    </div>
  )
}

/** 各ペインの見出し（タイトル + 件数）。 */
function PaneHeader({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex h-9 flex-none items-center gap-2 border-b border-[var(--line)] px-3">
      <h2 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">{title}</h2>
      <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">{count}</span>
    </div>
  )
}

/** 中身がまだ無いペインの案内。 */
function PaneEmpty({
  icon,
  title,
  detail,
}: {
  icon: ReactNode
  title: string
  detail: string
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <span className="text-[var(--text-tertiary)]" aria-hidden="true">
        {icon}
      </span>
      <p className="m-0 text-xs font-medium text-[var(--text-secondary)]">{title}</p>
      <p className="m-0 max-w-[34ch] text-pretty text-[11px] leading-relaxed text-[var(--text-tertiary)]">
        {detail}
      </p>
    </div>
  )
}
