import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  LayoutTemplate,
  RefreshCw,
  Search,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { api } from '../api'
import type { TemplateEntry, TemplateList } from '../api'
import { describeError } from '../lib/format'
import {
  filterTemplates,
  nextIndex,
  templateLabelForPath,
  templatePathEquals,
} from './templates'

/**
 * #139: テンプレート選択モーダル（工房の生成ペインと設定画面で共用）。
 *
 * - 一覧は `comfy_template_dir` 直下 + `advanced/`
 * - 検索は名前・label・タグ
 * - ↑↓ で移動、Enter で決定、Esc で閉じる
 * - サンプルは**既定で非表示**。表示するまで `comfy_template_sample` を呼ばない
 * - 選択すると `comfy_template_path` に即保存する（`updateSettings`）
 */
type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 現在保存されているテンプレートのフルパス（空 = 未選択）。 */
  selectedPath: string
  /** 保存に成功したとき（呼び出し側の表示更新用）。 */
  onSelected?: (entry: TemplateEntry) => void
}

/** サンプル表示のショートカット（既存のサムネイル表示と同じ作法）。 */
const SAMPLE_TOGGLE = { ctrl: true, shift: true, code: 'KeyH' } as const

export function TemplatePickerDialog({ open, onOpenChange, selectedPath, onSelected }: Props) {
  const [list, setList] = useState<TemplateList | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [samplesVisible, setSamplesVisible] = useState(false)
  const [saving, setSaving] = useState<string | null>(null)
  const activeRef = useRef<HTMLDivElement | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const next = await api.comfyTemplateList()
      setList(next)
    } catch (cause) {
      setList(null)
      setError(describeError(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  // 開くたびに検索語・選択位置・サンプル表示を初期状態へ戻す。
  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
    setSamplesVisible(false)
    setError(null)
    void reload()
  }, [open, reload])

  const filtered = useMemo(
    () => (list ? filterTemplates(list.templates, query) : []),
    [list, query],
  )

  // 絞り込みで件数が減ったとき、選択位置が範囲外にならないようにする。
  useEffect(() => {
    setActive((index) => (filtered.length === 0 ? 0 : Math.min(index, filtered.length - 1)))
  }, [filtered.length])

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active, filtered.length])

  // Ctrl+Shift+H でサンプルの表示 / 非表示を切り替える。
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.ctrlKey === SAMPLE_TOGGLE.ctrl &&
        event.shiftKey === SAMPLE_TOGGLE.shift &&
        event.code === SAMPLE_TOGGLE.code
      ) {
        event.preventDefault()
        setSamplesVisible((value) => !value)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  const choose = useCallback(
    async (entry: TemplateEntry) => {
      if (saving) return
      setSaving(entry.path)
      setError(null)
      try {
        await api.updateSettings({ comfy_template_path: entry.path })
        onSelected?.(entry)
        onOpenChange(false)
      } catch (cause) {
        setError(describeError(cause))
      } finally {
        setSaving(null)
      }
    },
    [onOpenChange, onSelected, saving],
  )

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((index) => nextIndex(index, 1, filtered.length))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => nextIndex(index, -1, filtered.length))
    } else if (event.key === 'Enter') {
      const entry = filtered[active]
      if (entry) {
        event.preventDefault()
        void choose(entry)
      }
    } else if (event.key === 'Escape') {
      // Radix の Esc と二重になっても閉じるだけなので害はない。
      event.preventDefault()
      onOpenChange(false)
    }
  }

  const samples = samplesVisible
  const currentLabel = templateLabelForPath(selectedPath, list?.templates ?? [])
  const warnings = list?.warnings ?? []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[85vh] w-full max-w-2xl flex-col gap-3 sm:max-w-2xl"
        onKeyDown={onKeyDown}
        aria-label="テンプレートを選択"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LayoutTemplate className="size-4 text-[var(--text-tertiary)]" aria-hidden="true" />
            テンプレートを選択
          </DialogTitle>
          <DialogDescription>
            現在: <span className="font-medium text-[var(--text-primary)]">{currentLabel}</span>
            。↑↓ で移動、Enter で決定、Esc で閉じます。サンプル画像は既定で非表示です
            （Ctrl+Shift+H または目アイコンで表示）。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--text-tertiary)]"
              aria-hidden="true"
            />
            <Input
              className="w-full bg-black/25 pl-8"
              value={query}
              placeholder="名前・タグで検索"
              aria-label="テンプレートを検索"
              autoFocus
              spellCheck={false}
              onChange={(event) => {
                setQuery(event.target.value)
                setActive(0)
              }}
            />
          </label>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={samples ? 'サンプル画像を隠す' : 'サンプル画像を表示'}
            aria-pressed={samples}
            title={samples ? 'サンプル画像を隠す（Ctrl+Shift+H）' : 'サンプル画像を表示（Ctrl+Shift+H）'}
            onClick={() => setSamplesVisible((value) => !value)}
          >
            {samples ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="テンプレートを再読み込み"
            title="フォルダの中身を読み直す"
            onClick={() => void reload()}
            disabled={loading}
          >
            <RefreshCw className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          </Button>
        </div>

        {warnings.length > 0 && (
          <div className="flex flex-col gap-1" role="status">
            {warnings.map((warning) => (
              <p
                key={warning}
                className="m-0 flex items-start gap-1.5 text-xs leading-relaxed text-[var(--warning)]"
              >
                <AlertTriangle className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
                {warning}
              </p>
            ))}
          </div>
        )}

        {error && (
          <p className="m-0 text-xs leading-relaxed text-[var(--destructive)]" role="alert">
            {error}
          </p>
        )}

        <div
          className="min-h-0 flex-1 overflow-y-auto rounded-[var(--radius-panel)] border border-[var(--line)]"
          role="listbox"
          aria-label="テンプレート一覧"
        >
          {loading && !list ? (
            <p className="m-0 px-3 py-6 text-center text-xs text-[var(--text-tertiary)]">
              読み込んでいます…
            </p>
          ) : filtered.length === 0 ? (
            <p className="m-0 px-3 py-6 text-center text-xs text-[var(--text-tertiary)]">
              {list && list.templates.length > 0
                ? '条件に合うテンプレートがありません'
                : 'テンプレートがありません（設定 → ComfyUI 連携で置き場を指定してください）'}
            </p>
          ) : (
            filtered.map((entry, index) => {
              const selected = templatePathEquals(entry.path, selectedPath)
              const isActive = index === active
              return (
                <div
                  key={`${entry.group}/${entry.name}`}
                  id={`template-option-${index}`}
                  ref={isActive ? activeRef : undefined}
                  role="option"
                  aria-selected={isActive}
                  data-template-option={entry.name}
                  className={`flex cursor-pointer flex-col gap-1.5 border-b border-[var(--line)] px-3 py-2.5 last:border-b-0 ${
                    isActive ? 'bg-accent/15' : 'hover:bg-accent/10'
                  } ${saving === entry.path ? 'opacity-60' : ''}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => void choose(entry)}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-[var(--text-primary)]">
                      {entry.label}
                    </span>
                    {entry.group === 'advanced' && <Badge variant="secondary">advanced</Badge>}
                    {selected && (
                      <Badge>
                        <Check aria-hidden="true" />
                        選択中
                      </Badge>
                    )}
                    {!entry.meta_found && (
                      <span
                        className="text-[11px] text-[var(--text-tertiary)]"
                        title="<name>.meta.json がありません（ファイル名を表示）"
                      >
                        meta なし
                      </span>
                    )}
                  </div>

                  {entry.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {entry.tags.map((tag) => (
                        <Badge key={tag} variant="outline" className="font-normal">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  )}

                  {entry.note && (
                    <p className="m-0 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {entry.note}
                    </p>
                  )}

                  {entry.warning && (
                    <p className="m-0 flex items-start gap-1 text-[11px] leading-relaxed text-[var(--warning)]">
                      <AlertTriangle className="mt-0.5 size-3 flex-none" aria-hidden="true" />
                      {entry.warning}
                    </p>
                  )}

                  {samples && entry.samples.length > 0 && (
                    <TemplateSampleStrip entry={entry} label={entry.label} />
                  )}
                </div>
              )
            })
          )}
        </div>

        <p className="m-0 text-[11px] text-[var(--text-tertiary)]">
          {list?.dir ? `置き場: ${list.dir}` : '置き場が未設定です'} ・{' '}
          {list ? `${filtered.length} / ${list.templates.length} 件` : '—'}
        </p>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 1 件分のサンプル画像。
 *
 * **表示されているときだけマウントする**ので、非表示中は `comfy_template_sample` を
 * 一切呼ばない（issue #139 の完了条件）。
 */
function TemplateSampleStrip({ entry, label }: { entry: TemplateEntry; label: string }) {
  const [images, setImages] = useState<
    Array<{ file: string; src: string | null; error: string | null }>
  >(() => entry.samples.map((sample) => ({ file: sample.file, src: null, error: null })))
  const samplesKey = entry.samples.map((sample) => sample.file).join('\n')

  useEffect(() => {
    let cancelled = false
    const initial = entry.samples.map((sample) => ({
      file: sample.file,
      src: null as string | null,
      error: null as string | null,
    }))
    setImages(initial)

    entry.samples.forEach((sample, index) => {
      void api
        .comfyTemplateSample(entry.name, entry.group, sample.file)
        .then((result) => {
          if (cancelled) return
          setImages((current) =>
            current.map((item, itemIndex) =>
              itemIndex === index ? { ...item, src: result.data_url } : item,
            ),
          )
        })
        .catch((cause) => {
          if (cancelled) return
          setImages((current) =>
            current.map((item, itemIndex) =>
              itemIndex === index ? { ...item, error: describeError(cause) } : item,
            ),
          )
        })
    })

    return () => {
      cancelled = true
    }
    // `samplesKey` は samples の内容が変わったときだけ再取得するためのキー。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.name, entry.group, samplesKey])

  return (
    <div className="flex flex-wrap gap-1.5">
      {images.map((image, index) => (
        <span
          key={`${image.file}-${index}`}
          className="flex size-16 items-center justify-center overflow-hidden rounded border border-[var(--line)] bg-black/20"
          title={image.error ?? image.file}
        >
          {image.src ? (
            <img
              src={image.src}
              alt={`${label} のサンプル ${index + 1}`}
              className="size-full object-cover"
            />
          ) : image.error ? (
            <AlertTriangle className="size-4 text-[var(--warning)]" aria-hidden="true" />
          ) : (
            <span className="text-[10px] text-[var(--text-tertiary)]">…</span>
          )}
        </span>
      ))}
    </div>
  )
}
