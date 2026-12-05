import { useMemo, useState } from 'react'
import { Image, ImagePlus, RefreshCw, Search } from 'lucide-react'
import type { AppConfig, RefImage, TemplateRefInfo } from '../api'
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
import { PromptLabThumb } from './PromptLabThumb'
import {
  buildRefSlots,
  filterRefImages,
  recentRefNames,
  refDisplayName,
  refSizeLabel,
  refSlotsNote,
  type RefSlot,
} from './refSlots'
import { useRefThumb } from './refThumbs'
import type { PromptLabThumbnails } from './usePromptLabThumbnails'

/** サムネイル 1 枚（非表示中は `<img>` を作らない）。 */
function RefThumb({
  name,
  visible,
  className,
}: {
  name: string
  visible: boolean
  className?: string
}) {
  const src = useRefThumb(name, visible && Boolean(name))
  return (
    <PromptLabThumb
      src={src}
      alt={name ? `${refDisplayName(name)} のサムネイル` : '参照画像なし'}
      visible={visible && Boolean(src)}
      className={className}
      fallback={<Image className="size-4" aria-hidden="true" />}
    />
  )
}

/**
 * #168: 生成パネルの参照スロット。
 *
 * - 1〜3 枚のスロット（サムネ・ファイル名・サイズ）
 * - 差し替え（`ComfyUI/input` の一覧 + 最近使った参照）
 * - 3 枚目以降は「テンプレート固定」（差し替え不可）
 * - LoRA / テンプレート / このテイクの参照（記録）を同じカードに出す
 *
 * サムネイルは既定非表示（`thumbnails.visibleFor` が true のときだけ要求）。
 */
export function RefSlotsCard({
  config,
  template,
  templateLabel,
  lora,
  presetName,
  images,
  listNote,
  thumbnails,
  takeLabel,
  takeRefs = [],
  busy = false,
  onRefreshImages,
  onSelect,
}: {
  config: AppConfig | null
  template: TemplateRefInfo | null
  /** 選択中テンプレートの表示名。 */
  templateLabel: string
  /** 選択中プリセットの LoRA（表示のみ）。 */
  lora: string
  presetName: string
  images: readonly RefImage[]
  /** 一覧の警告（未設定・欠損など）。 */
  listNote: string | null
  thumbnails?: PromptLabThumbnails
  /** 選択中テイクの見出し（未選択なら undefined）。 */
  takeLabel?: string
  /** 選択中テイクが使った参照（`index.json` の記録）。 */
  takeRefs?: readonly string[]
  busy?: boolean
  onRefreshImages?: () => void
  onSelect: (index: number, name: string) => void
}) {
  const [picking, setPicking] = useState<RefSlot | null>(null)
  const [query, setQuery] = useState('')

  const refs = useMemo(
    () => [config?.comfy_ref_image ?? '', config?.comfy_ref_image2 ?? ''],
    [config],
  )
  const slots = useMemo(
    () => buildRefSlots(template, refs, images),
    [template, refs, images],
  )
  const note = useMemo(() => refSlotsNote(template, refs), [template, refs])
  const recent = useMemo(
    () => recentRefNames(config, takeRefs),
    [config, takeRefs],
  )
  const visible = (id: string) => thumbnails?.visibleFor(id) ?? false
  const filtered = useMemo(() => filterRefImages(images, query), [images, query])

  const choose = (name: string) => {
    if (!picking) return
    onSelect(picking.index, name)
    setPicking(null)
    setQuery('')
  }

  const openPicker = (slot: RefSlot) => {
    setPicking(slot)
    setQuery('')
    onRefreshImages?.()
  }

  return (
    <section
      data-ref-slots
      aria-label="参照スロット"
      className="mt-2 flex flex-col gap-1.5 rounded-md border border-[var(--line)] bg-black/20 p-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="m-0 text-[11px] font-semibold text-[var(--text-secondary)]">
          参照スロット
        </h4>
        <span className="text-[11px] text-[var(--text-tertiary)]">
          {slots.filter((slot) => slot.value).length} / {slots.length} 枚
        </span>
        {presetName && (
          <Badge variant="outline" className="max-w-[16ch] truncate">
            プリセット {presetName}
          </Badge>
        )}
      </div>

      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {slots.map((slot) => (
          <li
            key={slot.number}
            data-ref-slot={slot.number}
            data-ref-fixed={slot.fixed ? 'true' : undefined}
            className="flex items-center gap-2 rounded-md border border-[var(--line)] bg-black/15 px-1.5 py-1"
          >
            <RefThumb
              name={slot.value}
              visible={visible(`ref-slot:${slot.number}`)}
              className="size-10"
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="flex-none text-[11px] text-[var(--text-tertiary)]">
                  参照 {slot.number}
                </span>
                <span
                  data-ref-name
                  className="truncate text-xs text-[var(--text-primary)]"
                  title={slot.value || '未設定'}
                >
                  {refDisplayName(slot.value)}
                </span>
                {slot.source === 'template' && !slot.fixed && (
                  <span className="flex-none text-[11px] text-[var(--text-tertiary)]">
                    テンプレの値
                  </span>
                )}
              </span>
              <span className="truncate text-[11px] tabular-nums text-[var(--text-tertiary)]">
                {slot.value ? refSizeLabel(slot.bytes) : '画像なし'}
                {slot.value && slot.known === false ? ' · 一覧に見つかりません' : ''}
              </span>
            </span>
            {slot.fixed ? (
              <Badge variant="outline" title="テンプレート側の値を使います">
                テンプレ固定
              </Badge>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                aria-label={`参照 ${slot.number} を差し替え`}
                title={`参照 ${slot.number} を ComfyUI/input から選ぶ`}
                onClick={() => openPicker(slot)}
              >
                <ImagePlus data-icon="inline-start" aria-hidden="true" />
                差し替え
              </Button>
            )}
          </li>
        ))}
      </ul>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-tertiary)]">
        <span data-ref-lora>
          LoRA: <span className="text-[var(--text-secondary)]">{lora || '—'}</span>
        </span>
        <span data-ref-template>
          テンプレ:{' '}
          <span className="text-[var(--text-secondary)]">{templateLabel || '未設定'}</span>
        </span>
      </div>

      {note && (
        <p role="status" className="m-0 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          {note}
        </p>
      )}

      {takeLabel && (
        <div
          data-ref-take
          className="flex flex-wrap items-center gap-1.5 border-t border-[var(--line)] pt-1.5 text-[11px] text-[var(--text-tertiary)]"
        >
          <span className="truncate">このテイクの参照（{takeLabel}）:</span>
          {takeRefs.length === 0 ? (
            <span>記録なし（旧形式）</span>
          ) : (
            takeRefs.map((name, index) => (
              <span
                key={`${index}-${name}`}
                data-ref-take-name={name}
                className="flex min-w-0 items-center gap-1 rounded border border-[var(--line)] px-1 py-0.5"
                title={name}
              >
                <RefThumb
                  name={name}
                  visible={visible(`take-ref:${index}`)}
                  className="size-5"
                />
                <span className="max-w-[16ch] truncate text-[var(--text-secondary)]">
                  {refDisplayName(name)}
                </span>
              </span>
            ))
          )}
        </div>
      )}

      <Dialog
        open={Boolean(picking)}
        onOpenChange={(open) => {
          if (!open) {
            setPicking(null)
            setQuery('')
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>参照 {picking?.number} を差し替え</DialogTitle>
            <DialogDescription>
              ComfyUI の input フォルダにある画像から選びます。選ぶと設定へ保存し、次の生成から
              使われます。
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-1.5">
            <Input
              className="h-8 min-w-0 flex-1 bg-black/25 text-xs"
              value={query}
              placeholder="ファイル名で絞り込む"
              aria-label="参照画像を検索"
              onChange={(event) => setQuery(event.target.value)}
            />
            {onRefreshImages && (
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="参照画像の一覧を更新"
                title="一覧を読み直す"
                onClick={onRefreshImages}
              >
                <RefreshCw />
              </Button>
            )}
          </div>

          {recent.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-tertiary)]">最近使った参照</span>
              <div className="flex flex-wrap gap-1">
                {recent.map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-label={`最近の参照「${name}」を使う`}
                    title={name}
                    className="flex min-w-0 items-center gap-1 rounded border border-[var(--line)] px-1 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)]"
                    onClick={() => choose(name)}
                  >
                    <RefThumb
                      name={name}
                      visible={visible(`ref-recent:${name}`)}
                      className="size-5"
                    />
                    <span className="max-w-[18ch] truncate">{refDisplayName(name)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {listNote && (
            <p role="status" className="m-0 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              {listNote}
            </p>
          )}

          <ul className="m-0 flex max-h-[46vh] list-none flex-col gap-0.5 overflow-y-auto p-0">
            {filtered.length === 0 ? (
              <li className="flex items-center gap-1.5 px-1 py-2 text-[11px] text-[var(--text-tertiary)]">
                <Search className="size-3.5" aria-hidden="true" />
                {images.length === 0
                  ? '参照画像がありません（設定 → ComfyUI の input フォルダ）'
                  : '条件に一致する画像がありません'}
              </li>
            ) : (
              filtered.map((image) => (
                <li key={image.name}>
                  <button
                    type="button"
                    data-ref-pick={image.name}
                    aria-label={`「${image.name}」を参照 ${picking?.number} に使う`}
                    title={image.name}
                    className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-[var(--surface)]"
                    onClick={() => choose(image.name)}
                  >
                    <RefThumb
                      name={image.name}
                      visible={visible(`ref-image:${image.name}`)}
                      className="size-8"
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-xs text-[var(--text-primary)]">
                        {refDisplayName(image.name)}
                      </span>
                      <span className="truncate text-[11px] text-[var(--text-tertiary)]">
                        {image.name !== refDisplayName(image.name) ? `${image.name} · ` : ''}
                        {refSizeLabel(image.bytes)}
                      </span>
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => choose('')}
              disabled={!picking}
              aria-label={`参照 ${picking?.number} を空にする`}
            >
              解除（空にする）
            </Button>
            <Button variant="outline" onClick={() => setPicking(null)}>
              キャンセル
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
