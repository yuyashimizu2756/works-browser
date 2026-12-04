import { useState } from 'react'
import type { ReactNode } from 'react'
import { Bookmark, BookmarkPlus, Boxes, FlaskConical, Inbox, PlaySquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ThumbnailToggle } from '../library/Toolbar'
import {
  EMPTY_PROMPT_COMPOSITION,
  clonePromptComposition,
  isEmptyPromptComposition,
  normalizePromptComposition,
  type PromptComposition,
} from './composition'
import { PromptBookmarksPanel } from './PromptBookmarksPanel'
import { PromptCompositionView } from './PromptCompositionView'
import { PromptMediaRow, type PromptMediaItem } from './PromptMediaRow'
import { usePromptBookmarks } from './usePromptBookmarks'
import { usePromptLabThumbnails } from './usePromptLabThumbnails'

export type PromptLabClip = PromptMediaItem
export type PromptLabTake = PromptMediaItem

export type PromptLabViewProps = {
  /** #116 / #119 が用意するクリップ一覧。未指定なら空の案内を出す。 */
  clips?: readonly PromptLabClip[]
  /** #123 が積む生成結果。未指定なら空の案内を出す。 */
  takes?: readonly PromptLabTake[]
  /**
   * テスト / 将来の復元用の初期構成。#120 のチップ編集が入るまでは
   * ここから保存→復元の流れを確認できる。
   */
  initialComposition?: PromptComposition
}

/**
 * #115 / #122: プロンプト工房タブ。
 *
 * H3 のプロンプトを「文単位のチップ」に分けて組み替える画面。
 * 3 ペインの配置は #115 のままに、#122 で次の 2 つを通した:
 *
 * - **ブクマ**: 現在の構成（採用・weight・ネガティブ）を保存 / 復元 / 改名 / 削除
 * - **画像の表示 / 非表示**: 起動時は非表示、`Ctrl+Shift+H`、行末の目で 1 件だけ表示
 *
 * 画像の実効値は App の `useThumbnailVisible` を共有する（新しい状態は作らない）。
 * 非表示中は `<img>` 自体を作らないので、画像リクエストも発生しない。
 */
export function PromptLabView({
  clips = [],
  takes = [],
  initialComposition = EMPTY_PROMPT_COMPOSITION,
}: PromptLabViewProps = {}) {
  const { bookmarks, activeId, save, rename, remove, restore } = usePromptBookmarks()
  const thumbnails = usePromptLabThumbnails()
  const [composition, setComposition] = useState<PromptComposition>(() =>
    clonePromptComposition(normalizePromptComposition(initialComposition)),
  )
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [status, setStatus] = useState('')

  const handleSave = () => {
    const saved = save(composition)
    setBookmarksOpen(true)
    setStatus(`「${saved.name}」をブクマに保存しました`)
  }

  const handleRestore = (id: string) => {
    const restored = restore(id)
    if (!restored) return
    const bookmark = bookmarks.find((item) => item.id === id)
    setComposition(restored)
    setStatus(`「${bookmark?.name ?? 'ブクマ'}」を復元しました`)
  }

  const handleRename = (id: string, name: string) => {
    rename(id, name)
    setStatus(`ブクマ名を「${name}」に変更しました`)
  }

  const handleDelete = (id: string) => {
    const name = bookmarks.find((item) => item.id === id)?.name
    remove(id)
    // 画面の構成は消さない。ブクマだけを消し、編集中の内容はそのまま残す。
    setStatus(name ? `「${name}」を削除しました` : 'ブクマを削除しました')
  }

  const emptyComposition = isEmptyPromptComposition(composition)

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-11 flex-none items-center gap-3 border-b border-[var(--line)] px-4">
        <FlaskConical className="size-4 text-[var(--text-tertiary)]" aria-hidden="true" />
        <h1 className="m-0 text-sm font-semibold text-[var(--text-primary)]">プロンプト工房</h1>
        <p className="m-0 truncate text-xs text-[var(--text-secondary)]">
          生成済みクリップのプロンプトを分解して組み替える
        </p>

        <div className="ml-auto flex flex-none items-center gap-1">
          <span
            role="status"
            aria-live="polite"
            data-prompt-status
            className="max-w-[28ch] truncate text-[11px] text-[var(--text-tertiary)]"
          >
            {status}
          </span>

          <ThumbnailToggle
            variant="labeled"
            visible={thumbnails.allVisible}
            onToggle={thumbnails.toggleAll}
            scope="global"
          />

          <Button
            size="xs"
            variant="outline"
            aria-label="現在の構成をブクマに保存"
            title="現在の構成をブクマに保存"
            onClick={handleSave}
          >
            <BookmarkPlus className="size-3.5" aria-hidden="true" />
            構成を保存
          </Button>

          <Button
            size="xs"
            variant="ghost"
            aria-pressed={bookmarksOpen}
            aria-label={bookmarksOpen ? 'ブクマ一覧を閉じる' : 'ブクマ一覧を表示'}
            title={bookmarksOpen ? 'ブクマ一覧を閉じる' : 'ブクマ一覧を表示'}
            onClick={() => setBookmarksOpen((open) => !open)}
          >
            <Bookmark className="size-3.5" aria-hidden="true" />
            ブクマ
            <span className="tabular-nums">{bookmarks.length}</span>
          </Button>
        </div>
      </div>

      <PromptBookmarksPanel
        open={bookmarksOpen}
        bookmarks={bookmarks}
        activeId={activeId}
        onRestore={handleRestore}
        onRename={handleRename}
        onDelete={handleDelete}
      />

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(200px,260px)_minmax(0,1fr)_minmax(260px,340px)] divide-x divide-[var(--line)]">
        <section className="flex min-h-0 flex-col" aria-label="クリップ">
          <PaneHeader title="クリップ" count={clips.length} />
          {clips.length === 0 ? (
            <PaneEmpty
              icon={<Boxes className="size-6" aria-hidden="true" />}
              title="クリップがまだありません"
              detail="プロンプトのフォルダを追加すると、ここに一覧が出ます。"
            />
          ) : (
            <ul className="m-0 flex min-h-0 list-none flex-col gap-0.5 overflow-y-auto p-1.5">
              {clips.map((clip) => (
                <PromptMediaRow
                  key={clip.id}
                  item={clip}
                  kind="クリップ"
                  thumbnails={thumbnails}
                  selected={selectedClipId === String(clip.id)}
                  onSelect={(item) => setSelectedClipId(String(item.id))}
                />
              ))}
            </ul>
          )}
        </section>

        <section className="flex min-h-0 flex-col" aria-label="プロンプト">
          <PaneHeader title="採用プロンプト" count={composition.adopted.length} />
          {emptyComposition ? (
            <PaneEmpty
              icon={<Inbox className="size-6" aria-hidden="true" />}
              title="左のクリップを選んでください"
              detail="プロンプトが文単位のチップに分かれて並びます。保存したブクマはここへ復元できます。"
            />
          ) : (
            <PromptCompositionView composition={composition} />
          )}
        </section>

        <section className="flex min-h-0 flex-col" aria-label="生成結果">
          <PaneHeader title="生成結果" count={takes.length} />
          {takes.length === 0 ? (
            <PaneEmpty
              icon={<PlaySquare className="size-6" aria-hidden="true" />}
              title="まだ生成していません"
              detail="生成したテイクがここに積まれます。"
            />
          ) : (
            <ul className="m-0 flex min-h-0 list-none flex-col gap-0.5 overflow-y-auto p-1.5">
              {takes.map((take) => (
                <PromptMediaRow key={take.id} item={take} kind="テイク" thumbnails={thumbnails} />
              ))}
            </ul>
          )}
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
