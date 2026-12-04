import type { DragEvent } from 'react'
import { Undo2 } from 'lucide-react'
import type { PromptChip, PromptComposition, PromptRole } from './composition'
import { formatPromptWeight } from './composition'

const ROLE_LABELS: Record<PromptRole, string> = {
  identity: '人物',
  camera: 'カメラ',
  style: 'スタイル',
  light: '照明',
  dialogue: 'セリフ',
  audio: '音',
  action: '動作',
}

export type PromptCompositionViewProps = {
  composition: PromptComposition
  /**
   * #133: 採用チップをクリック / Enter したとき、候補へ戻す。
   * 未指定なら読み取り専用（#122 時点の表示）。
   */
  onDemote?: (index: number) => void
}

function ChipList({
  title,
  chips,
  tone,
  onDemote,
}: {
  title: string
  chips: readonly PromptChip[]
  tone: 'adopted' | 'negative'
  onDemote?: (index: number) => void
}) {
  if (chips.length === 0) return null
  return (
    <section className="flex flex-col gap-1.5" aria-label={title}>
      <div className="flex items-center gap-2">
        <h3 className="m-0 text-[11px] font-semibold tracking-[0.08em] text-[var(--text-tertiary)] uppercase">
          {title}
        </h3>
        {tone === 'adopted' && onDemote ? (
          <span className="text-[10px] text-[var(--text-tertiary)]">
            クリック / Enter で候補へ戻す
          </span>
        ) : null}
      </div>
      <ol className="m-0 flex list-none flex-col gap-1 p-0">
        {chips.map((chip, index) => {
          const body = (
            <>
              <span
                className={
                  tone === 'negative'
                    ? 'mt-0.5 flex-none rounded-sm bg-[color-mix(in_srgb,var(--warning)_18%,transparent)] px-1 text-[10px] text-[var(--warning)]'
                    : 'mt-0.5 flex-none rounded-sm bg-[var(--bg)] px-1 text-[10px] text-[var(--text-tertiary)]'
                }
              >
                {ROLE_LABELS[chip.role]}
              </span>
              <span className="min-w-0 flex-1 text-pretty text-xs leading-relaxed text-[var(--text-primary)]">
                {chip.text}
              </span>
              {chip.weight !== 1 && (
                <span className="mt-0.5 flex-none text-[10px] tabular-nums text-[var(--text-tertiary)]">
                  {formatPromptWeight(chip.weight)}
                </span>
              )}
              {tone === 'adopted' && onDemote ? (
                <Undo2
                  className="mt-0.5 size-3 flex-none text-[var(--text-tertiary)]"
                  aria-hidden="true"
                />
              ) : null}
            </>
          )

          const interactive = tone === 'adopted' && onDemote
          return (
            <li
              key={`${chip.text}-${index}`}
              data-prompt-chip={tone}
              data-role={chip.role}
              data-weight={chip.weight}
              className="m-0"
            >
              {interactive ? (
                <button
                  type="button"
                  draggable
                  onClick={() => onDemote(index)}
                  onDragStart={(event: DragEvent<HTMLButtonElement>) => {
                    event.dataTransfer.effectAllowed = 'move'
                    try {
                      event.dataTransfer.setData('text/plain', chip.text)
                      event.dataTransfer.setData('application/x-promptlab-adopted', String(index))
                    } catch {
                      // jsdom など dataTransfer が最小限でもクリック操作は使える。
                    }
                  }}
                  aria-label={`「${chip.text}」を候補へ戻す`}
                  title="クリックで候補へ戻す"
                  className="flex w-full cursor-grab items-start gap-2 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-left hover:border-[var(--line-strong)] hover:bg-[var(--raised)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                >
                  {body}
                </button>
              ) : (
                <div className="flex items-start gap-2 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5">
                  {body}
                </div>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** 現在の構成（採用 + ネガティブ）の表示。#133 では採用チップを候補へ戻せる。 */
export function PromptCompositionView({ composition, onDemote }: PromptCompositionViewProps) {
  return (
    <div
      data-prompt-composition
      className="flex min-h-0 flex-col gap-4 p-3"
    >
      <ChipList title="採用" chips={composition.adopted} tone="adopted" onDemote={onDemote} />
      <ChipList title="ネガティブ" chips={composition.negative} tone="negative" />
    </div>
  )
}
