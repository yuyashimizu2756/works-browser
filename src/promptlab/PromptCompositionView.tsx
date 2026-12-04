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

function ChipList({
  title,
  chips,
  tone,
}: {
  title: string
  chips: readonly PromptChip[]
  tone: 'adopted' | 'negative'
}) {
  if (chips.length === 0) return null
  return (
    <section className="flex flex-col gap-1.5" aria-label={title}>
      <h3 className="m-0 text-[11px] font-semibold tracking-[0.08em] text-[var(--text-tertiary)] uppercase">
        {title}
      </h3>
      <ol className="m-0 flex list-none flex-col gap-1 p-0">
        {chips.map((chip, index) => (
          <li
            key={`${chip.text}-${index}`}
            data-prompt-chip={tone}
            data-role={chip.role}
            data-weight={chip.weight}
            className="flex items-start gap-2 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5"
          >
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
          </li>
        ))}
      </ol>
    </section>
  )
}

/** 現在の構成（採用 + ネガティブ）の読み取り表示。#120 の編集 UI が入るまでの土台。 */
export function PromptCompositionView({ composition }: { composition: PromptComposition }) {
  return (
    <div
      data-prompt-composition
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3"
    >
      <ChipList title="採用" chips={composition.adopted} tone="adopted" />
      <ChipList title="ネガティブ" chips={composition.negative} tone="negative" />
    </div>
  )
}
