import { useEffect, useRef } from 'react'
import { Eye, EyeOff, FlaskConical } from 'lucide-react'
import type { H3Result } from '../api'
import { Button } from '@/components/ui/button'
import { formatBytes } from '../lib/format'
import { takeSrc, takeTimestamp } from '../lib/h3'
import { compareKeyForResult } from './takeCompare'

/**
 * #123: 生成結果（テイク）の一覧。
 *
 * 既存のクリップ一覧が入るまでの最小の表示。`plmedia://` は Range 配信なので
 * `<video>` のシークもそのまま動く。読み込みに失敗したときはパスを出す
 * （ComfyUI 停止とは無関係に、保存先が消えた場合の案内）。
 *
 * #155: 保存した `prompts/<id>.txt` を工房で開くボタンを各行に足す。
 *
 * #187: 生成結果の再生も既定で非表示。非表示中は `<video>` を作らず、
 * 目のアイコン付きプレースホルダだけを出す。
 */
export function TakeList({
  results,
  focusPath = null,
  onOpenPrompt,
  compareSelected = [],
  onToggleCompare,
  compareLimitReached = false,
  previewVisible = false,
  onTogglePreview,
}: {
  results: H3Result[]
  /**
   * #179: 生成直後にフォーカスするテイク（`rel_path` で照合する）。
   * `id` は保存直後と再読み込みで形が変わるため、パスをキーにする。
   */
  focusPath?: string | null
  /** #155: このテイクのプロンプトを工房で開く（未指定ならボタンを出さない）。 */
  onOpenPrompt?: (take: H3Result) => void
  /** #165: 比較に選ばれているキー。 */
  compareSelected?: readonly string[]
  /** #165: 比較への追加 / 解除。未指定ならボタンを出さない。 */
  onToggleCompare?: (take: H3Result) => void
  /** #165: 4 本選ばれている（追加だけ止める）。 */
  compareLimitReached?: boolean
  /** #187: プレビューの表示状態（既定は非表示）。 */
  previewVisible?: boolean
  /** #187: プレースホルダの「表示」から呼ばれる。 */
  onTogglePreview?: () => void
}) {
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
            <TakeCard
              take={take}
              focused={focusPath !== null && focusPath === take.rel_path}
              onOpenPrompt={onOpenPrompt}
              compareSelected={compareSelected.includes(compareKeyForResult(take))}
              onToggleCompare={
                onToggleCompare ? () => onToggleCompare(take) : undefined
              }
              compareLimitReached={compareLimitReached}
              previewVisible={previewVisible}
              onTogglePreview={onTogglePreview}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}

function TakeCard({
  take,
  focused = false,
  onOpenPrompt,
  compareSelected = false,
  onToggleCompare,
  compareLimitReached = false,
  previewVisible = false,
  onTogglePreview,
}: {
  take: H3Result
  focused?: boolean
  onOpenPrompt?: (take: H3Result) => void
  compareSelected?: boolean
  onToggleCompare?: () => void
  compareLimitReached?: boolean
  previewVisible?: boolean
  onTogglePreview?: () => void
}) {
  // #187: 非表示中は URL も作らない（`convertFileSrc` を呼ばない）。
  const src = previewVisible ? takeSrc(take.rel_path) : null
  const cardRef = useRef<HTMLElement | null>(null)
  // #179: 生成直後は新しいテイクを画面内へ。再生は自動で始めない。
  useEffect(() => {
    if (!focused) return
    const node = cardRef.current
    if (!node) return
    if (typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
    node.focus?.({ preventScroll: true })
  }, [focused])
  return (
    <article
      ref={cardRef}
      data-take-id={take.id}
      data-focused={focused || undefined}
      tabIndex={focused ? -1 : undefined}
      className={
        focused
          ? 'overflow-hidden rounded-lg border-2 border-[var(--brand)] bg-black/25 outline-none'
          : 'overflow-hidden rounded-lg border border-[var(--line)] bg-black/25'
      }
    >
      <div className="aspect-video w-full bg-black">
        {!previewVisible ? (
          <div
            data-take-preview-hidden
            className="flex size-full flex-col items-center justify-center gap-1.5 px-3 text-center"
          >
            <EyeOff className="size-4 text-[var(--text-tertiary)]" aria-hidden="true" />
            <p className="m-0 text-[11px] text-[var(--text-secondary)]">
              プレビューは非表示です
            </p>
            {onTogglePreview && (
              <Button size="xs" variant="outline" onClick={onTogglePreview}>
                <Eye aria-hidden="true" />
                プレビューを表示
              </Button>
            )}
          </div>
        ) : src ? (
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
      {onOpenPrompt && take.prompt_path && (
        <div className="flex items-center gap-2 border-t border-[var(--line)] px-2 py-1.5">
          <Button
            size="xs"
            variant="outline"
            aria-label={`「${take.label}」のプロンプトを工房で開く`}
            title="生成時のプロンプトを工房の構成へ読み込みます"
            onClick={() => onOpenPrompt(take)}
          >
            <FlaskConical className="size-3.5" aria-hidden="true" />
            工房で開く
          </Button>
          {take.batch && (
            <span className="min-w-0 truncate text-[10px] text-[var(--text-tertiary)]">
              バッチ {take.batch}
            </span>
          )}
        </div>
      )}
      {onToggleCompare && (
        <div className="flex items-center gap-2 border-t border-[var(--line)] px-2 py-1.5">
          <Button
            size="xs"
            variant={compareSelected ? 'secondary' : 'outline'}
            aria-pressed={compareSelected}
            aria-label={
              compareSelected
                ? `「${take.label}」を比較から外す`
                : `「${take.label}」を比較に追加`
            }
            title={compareSelected ? '比較から外す' : '比較に追加（2〜4 本）'}
            disabled={compareLimitReached && !compareSelected}
            onClick={onToggleCompare}
          >
            {compareSelected ? '比較から外す' : '比較に追加'}
          </Button>
        </div>
      )}
      <p
        className="m-0 truncate border-t border-[var(--line)] px-2 py-1 text-[10px] text-[var(--text-tertiary)]"
        title={take.path}
      >
        {take.path}
      </p>
    </article>
  )
}
