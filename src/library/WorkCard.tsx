import { memo, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { cn } from 'cn'
import { AlertTriangle, ArrowUpRight, Eye, EyeOff, Film, ImageIcon, ImageOff, Layers, Loader2, Star } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import type { WorkSummary } from '../api'
import { formatBytes, formatCount, formatShortDate } from '../lib/format'
import { workThumbBadge, workThumbTooltip } from '../lib/thumbState'
import { CARD_META_HEIGHT } from './gridMetrics'
import { hueForTitle, initialsForTitle, placeholderFontSize } from './placeholder'
import { useRevealedFiles } from './revealedFiles'
import { useThumbnailVisibility } from './thumbnailVisibility'
import { useThumbInFlight } from './thumbProgress'
import { thumbSrc } from './thumbSrc'
import { MAX_PREVIEW_THUMBS, useHoverPreview } from './useHoverPreview'
import { useHoverVideoPreview } from './useHoverVideoPreview'
import { WORK_DRAG_TYPE } from './moveDrag'

const KIND_LABEL: Record<WorkSummary['kind'], string> = {
  image: '画像',
  video: '動画',
  mixed: '混在',
}

const KIND_ICON: Record<WorkSummary['kind'], typeof ImageIcon> = {
  image: ImageIcon,
  video: Film,
  mixed: Layers,
}

export type WorkSelectModifiers = {
  ctrl: boolean
  shift: boolean
}

type Props = {
  work: WorkSummary
  rootLabel: string
  /** ルートごとのアクセント（CSS 変数）。 */
  accent: string
  selected: boolean
  /** false のときは `convertFileSrc` を呼ばない（#21 のサムネ非表示）。 */
  thumbnailVisible: boolean
  /** ベンチモードではホバー動画プレビューを無効にする（#46）。 */
  bench: boolean
  /** 4:3 のカバー高さ。グリッドの行送りと揃えるために親から渡す（#98）。 */
  coverHeight?: number
  /** 選択のトグル。修飾キーはチェックボックス上でのクリック時だけ渡る（#27）。 */
  onToggle: (work: WorkSummary, modifiers: WorkSelectModifiers) => void
  onOpen: (work: WorkSummary) => void
  /**
   * #49: カードの★。楽観更新したあと保存し、失敗したら reject して元に戻す。
   * 保存・トーストは親（LibraryView）が担当する。
   */
  onToggleFavorite?: (work: WorkSummary, next: boolean) => Promise<void>
  /** #57: ルートへドラッグして移動する。 */
  onDragStart?: (work: WorkSummary) => void
  /** #57: ドラッグ終了（成功 / キャンセルとも）。 */
  onDragEnd?: () => void
}

/**
 * グリッド 1 マス（#98 で Gallery minimal に再設計）。仮想スクロール中の
 * 再描画を抑えるため memo 化する。
 *
 * 見た目:
 * - カバーは 4:3 固定 + `object-fit: cover` + 角丸 12
 * - 画像なしが既定なので、タイトルから生成したタイポグラフィック・カバーを敷く
 *   （色相はタイトルのハッシュ、中央に先頭 1〜2 文字）
 * - メタは 2 行（題名 15px / 補助 12px tabular）。ルート名はツールチップと
 *   `aria-label` にだけ含める（余白を優先）
 * - ホバーは背景を 1 段明るくし、開く / 選択を 160ms で出す
 * - 選択はチェックボックスに加えて、枠 + わずかな背景色でも示す
 *
 * 操作（#27）:
 * - カード本体のクリック（単クリック / ダブルクリック / Enter）→ 詳細を開く。
 *   ダブルクリックの 2 回目は `event.detail` で捨てて二重遷移しない。選択はしない
 * - 選択は右上のチェックボックスのクリック時のみ。Ctrl / Shift はチェックボックス上でのみ効く
 */
export const WorkCard = memo(function WorkCard({
  work,
  rootLabel,
  accent,
  selected,
  thumbnailVisible,
  bench,
  coverHeight,
  onToggle,
  onOpen,
  onToggleFavorite,
  onDragStart,
  onDragEnd,
}: Props) {
  const [thumbFailed, setThumbFailed] = useState(false)
  const [mosaicFailed, setMosaicFailed] = useState(false)
  /** #49: ★は押した瞬間に切り替え、保存に失敗したら戻す（楽観更新）。 */
  const [favorite, setFavorite] = useState(work.favorite)
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  // 一覧を読み直したら保存済みの値に合わせる（楽観更新は work.favorite が
  // 変わるまで維持される）。
  useEffect(() => {
    setFavorite(work.favorite)
  }, [work.id, work.favorite])
  // #121: 全体非表示中でも、この作品だけ一時的にサムネイルを表示できる
  const { enabled: globalHidden, revealedWorks, toggleWork } = useRevealedFiles()
  // #41: 実効値は 作品 → ルート → 全体 の順。プロバイダが無い単体テストでは prop を使う。
  const visibility = useThumbnailVisibility()
  const scopedVisible = visibility ? visibility.resolve(work.id, work.root_id) : thumbnailVisible
  const individuallyRevealed = globalHidden && revealedWorks.has(work.id)
  const thumbVisible = scopedVisible || individuallyRevealed
  /** 単クリック → ダブルクリック / Enter で同じ遷移が二重に走らないためのガード。 */
  const lastOpenRef = useRef(Number.NEGATIVE_INFINITY)
  const openCard = () => {
    const now = performance.now()
    if (now - lastOpenRef.current < 500) return
    lastOpenRef.current = now
    onOpen(work)
  }
  /** #49: ★の楽観更新。親が保存に失敗したら元の値へ戻す。 */
  const toggleFavorite = async () => {
    if (!onToggleFavorite || favoriteBusy) return
    const previous = favorite
    setFavorite(!previous)
    setFavoriteBusy(true)
    try {
      await onToggleFavorite(work, !previous)
    } catch {
      setFavorite(previous)
    } finally {
      setFavoriteBusy(false)
    }
  }
  const favoriteLabel = favorite ? 'お気に入りから外す' : 'お気に入りに追加'
  // 非表示モードでは asset protocol の URL すら作らない
  const coverSrc = thumbVisible && !thumbFailed ? thumbSrc(work.cover_thumb) : null
  const preview = useHoverPreview(work, thumbVisible)
  /**
   * ホバー動画プレビュー（#46）。カバーは動画優先で選ばれるので、動画を含む
   * 作品（`image` 以外）はカバーのファイルを 5 秒だけ無音再生する。
   * サムネ非表示 / シールド中 / ベンチ中は無効。
   */
  const videoPreview = useHoverVideoPreview(
    work.kind === 'image' ? null : work.cover_file_id,
    thumbVisible && !bench,
  )
  /**
   * 余力枠（#21）: 先頭 4 ファイルのサムネイルが揃っていれば 2×2 のモザイク。
   * 1 枚でも読み込みに失敗したらカバー 1 枚へ戻す。
   */
  const mosaic =
    thumbVisible && !mosaicFailed && work.preview_thumbs.length >= MAX_PREVIEW_THUMBS
      ? work.preview_thumbs
          .slice(0, MAX_PREVIEW_THUMBS)
          .map((path) => thumbSrc(path))
          .filter((src): src is string => src !== null)
      : null
  const showMosaic = mosaic !== null && mosaic.length === MAX_PREVIEW_THUMBS
  const shownSrc = preview.previewSrc ?? (showMosaic ? null : coverSrc)
  /** 写真（カバー / プレビュー / モザイク）が出ているか。バッジの見た目を切り替える。 */
  const hasPhoto = Boolean(shownSrc) || showMosaic
  // #42: カバーの状態と、作品内の未生成 / 失敗件数（表示中だけ）。
  const inFlight = useThumbInFlight()
  const coverState = work.cover_thumb_state ?? 'ready'
  const coverGenerating =
    thumbVisible && work.cover_file_id !== null && (inFlight?.has(work.cover_file_id) ?? false)
  const thumbBadge = thumbVisible
    ? workThumbBadge({
        coverState,
        coverGenerating,
        pending: work.thumb_pending ?? 0,
        failed: work.thumb_failed ?? 0,
      })
    : null
  /** タイトルから決まる表紙（ハッシュ色相 + 先頭文字）。同じ作品は常に同じ見た目。 */
  const hue = hueForTitle(work.title)
  const initials = initialsForTitle(work.title)
  const fontSize = placeholderFontSize(coverHeight)
  const KindIcon = KIND_ICON[work.kind]
  const date = formatShortDate(work.mtime)
  const ariaLabel = [
    work.title,
    rootLabel,
    `${formatCount(work.file_count)} ファイル`,
    formatBytes(work.total_bytes),
    date,
  ]
    .filter(Boolean)
    .join('、')

  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={ariaLabel}
      title={`${work.title} — ${rootLabel ? `${rootLabel} / ` : ''}${work.rel_path}`}
      tabIndex={0}
      draggable
      data-work-id={work.id}
      data-selected={selected ? 'true' : undefined}
      data-placeholder={hasPhoto ? undefined : 'typographic'}
      data-placeholder-hue={hasPhoto ? undefined : hue}
      data-previewing={preview.previewSrc ? 'true' : undefined}
      data-video-previewing={videoPreview.playing ? 'true' : undefined}
      className={cn(
        'group/card relative flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] bg-[var(--surface)] text-left',
        'transition-[box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-standard)]',
        // フォーカスは :focus-visible の 2px リング + offset 2（index.css で統一）。
        selected
          ? 'bg-[color-mix(in_srgb,var(--root-accent)_10%,var(--surface))] shadow-[inset_0_0_0_2px_var(--root-accent)]'
          : 'shadow-[inset_0_0_0_1px_var(--line)] hover:bg-[var(--raised)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)]',
      )}
      style={{ '--root-accent': accent } as CSSProperties}
      onDragStart={(event) => {
        // チェックボックス・★からのドラッグは操作なので移動しない
        if (
          (event.target as HTMLElement).closest(
            '[data-work-checkbox-wrapper], [data-work-favorite-wrapper]',
          )
        ) {
          event.preventDefault()
          return
        }
        event.dataTransfer.setData(WORK_DRAG_TYPE, String(work.id))
        event.dataTransfer.effectAllowed = 'move'
        onDragStart?.(work)
      }}
      onDragEnd={() => onDragEnd?.()}
      onPointerEnter={() => {
        preview.startPreview()
        videoPreview.startPreview()
      }}
      onPointerLeave={() => {
        preview.stopPreview()
        videoPreview.stopPreview()
      }}
      onClick={(event) => {
        // 単クリックで開く。ダブルクリックの 2 回目（detail > 1）は二重遷移しないよう捨てる
        if (event.detail > 1) return
        openCard()
      }}
      onDoubleClick={openCard}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          openCard()
        }
      }}
    >
      <span
        data-work-cover
        data-cover-thumb-state={thumbVisible ? coverState : undefined}
        className={cn(
          'relative flex w-full flex-none items-center justify-center overflow-hidden',
          coverHeight === undefined && 'aspect-[4/3]',
        )}
        style={coverHeight === undefined ? undefined : { height: coverHeight }}
      >
        {shownSrc ? (
          <img
            className="absolute inset-0 h-full w-full object-cover"
            src={shownSrc}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => {
              if (preview.previewSrc) preview.stopPreview()
              else setThumbFailed(true)
            }}
          />
        ) : showMosaic ? (
          <span
            className="absolute inset-0 grid grid-cols-2 grid-rows-2 gap-px bg-black/40"
            aria-hidden="true"
          >
            {mosaic.map((src, index) => (
              <img
                key={`${index}:${src}`}
                className="h-full w-full object-cover"
                src={src}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
                onError={() => setMosaicFailed(true)}
              />
            ))}
          </span>
        ) : (
          <WorkPlaceholder initials={initials} hue={hue} fontSize={fontSize} />
        )}

        {/* ホバー動画プレビュー（#46）。再生中だけ共有 <video> が差し込まれる */}
        <span
          ref={videoPreview.videoHostRef}
          aria-hidden="true"
          data-hover-video={videoPreview.playing ? 'playing' : 'idle'}
          className="pointer-events-none absolute inset-0 overflow-hidden"
        />

        {/* #42: カバー生成中のシマー。 */}
        {coverGenerating && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 animate-pulse bg-white/[0.06]"
          />
        )}

        {/*
          #42: カバーの状態と作品内の未生成 / 失敗件数。
          サムネ非表示中は出さない（`convertFileSrc` を呼ばない既存の約束）。
        */}
        {thumbBadge && (
          <span
            data-work-thumb-badge
            data-thumb-state={coverGenerating ? 'generating' : coverState}
            title={workThumbTooltip({
              coverState,
              coverGenerating,
              pending: work.thumb_pending ?? 0,
              failed: work.thumb_failed ?? 0,
            })}
            className={cn(
              'absolute bottom-1.5 left-1.5 z-10 inline-flex max-w-[calc(100%-12px)] items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium backdrop-blur-sm',
              (work.thumb_failed ?? 0) > 0
                ? 'border-[color-mix(in_oklch,var(--warning)_55%,var(--border))] bg-black/75 text-[var(--warning)]'
                : 'border-white/15 bg-black/70 text-white/85',
            )}
          >
            {coverGenerating ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : (work.thumb_failed ?? 0) > 0 ? (
              <AlertTriangle className="size-3" aria-hidden="true" />
            ) : (
              <ImageOff className="size-3" aria-hidden="true" />
            )}
            <span className="truncate">{thumbBadge}</span>
          </span>
        )}

        {/*
          #108: 写真の上はピルをやめ、14px のアイコンだけを 60% で置く。
          種類はツールチップ（title / aria-label）で補う。画像なしのカードは
          従来どおり 20px のアイコン表示を維持する。
        */}
        <span
          data-kind-badge
          data-overlay={hasPhoto ? 'photo' : 'plain'}
          role="img"
          title={KIND_LABEL[work.kind]}
          aria-label={KIND_LABEL[work.kind]}
          className={cn(
            'absolute top-2 left-2 z-10 inline-flex items-center justify-center whitespace-nowrap',
            hasPhoto
              ? 'size-3.5 text-white opacity-60 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]'
              : 'size-5 text-[var(--text-secondary)]',
          )}
        >
          <KindIcon className={hasPhoto ? 'size-3.5' : 'size-5'} aria-hidden="true" />
        </span>

        {/*
          #49: お気に入りの★。既存の「個別表示（Eye）」と「選択（Checkbox）」の左に置く。
          お気に入り済みはホバーしていなくても塗りつぶしで見える。未設定はホバー時のみ。
          押した瞬間に保存し、カードのクリック・ドラッグ・選択とは競合させない。
        */}
        <div
          data-work-favorite-wrapper
          className={cn(
            'absolute top-1.5 z-10 flex size-6 items-center justify-center',
            globalHidden ? 'right-[70px]' : 'right-[38px]',
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === ' ' || event.key === 'Enter') event.stopPropagation()
          }}
        >
          <button
            type="button"
            data-work-favorite
            aria-pressed={favorite}
            aria-label={`${work.title} を${favoriteLabel}`}
            title={favoriteLabel}
            disabled={favoriteBusy}
            onClick={(event) => {
              event.stopPropagation()
              void toggleFavorite()
            }}
            className={cn(
              'flex size-5 items-center justify-center rounded-full border border-white/15 backdrop-blur-sm transition-[opacity,background-color,color] duration-[var(--duration-fast)]',
              favorite
                ? 'bg-black/60 text-[var(--brand)] opacity-100 hover:bg-black/80'
                : 'bg-black/55 text-white/75 hover:bg-black/80 hover:text-white',
              !favorite &&
                'pointer-events-none opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-focus-within/card:pointer-events-auto group-focus-within/card:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100',
            )}
          >
            <Star
              className={cn('size-3.5', favorite && 'fill-current')}
              aria-hidden="true"
            />
          </button>
        </div>

        {/*
          #121: 全体が非表示のときだけ、この作品のサムネイルを表示するトグル。
          #112 と同じく、右上はチェックボックス専用（右端 6px / 24×24）にし、
          目アイコンはその左隣へ 8px 間隔で置く（右端から 38px = 6 + 24 + 8）。
        */}
        {globalHidden && (
          <button
            type="button"
            data-work-reveal
            aria-pressed={individuallyRevealed}
            aria-label={
              individuallyRevealed
                ? 'この作品のサムネイルを隠す'
                : 'この作品のサムネイルを表示'
            }
            title={
              individuallyRevealed
                ? 'この作品のサムネイルを隠す'
                : 'この作品のサムネイルを表示'
            }
            onClick={(event) => {
              event.stopPropagation()
              toggleWork(work.id)
            }}
            onKeyDown={(event) => event.stopPropagation()}
            className={cn(
              // #5: 非表示中は hover / focus のときだけ出す。タッチ環境（hover: none）は
              // index.css の media query で常時表示に戻す。
              'absolute top-1.5 right-[38px] z-10 flex size-6 items-center justify-center rounded-md border border-white/15 backdrop-blur-sm transition-[opacity,background-color,border-color,color]',
              individuallyRevealed
                ? 'bg-[var(--root-accent)]/80 text-white'
                : 'bg-black/60 text-white/75 hover:bg-black/80',
              individuallyRevealed
                ? 'opacity-100'
                : 'pointer-events-none opacity-0 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-focus-within/card:pointer-events-auto group-focus-within/card:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100',
            )}
          >
            {individuallyRevealed ? (
              <EyeOff className="size-3.5" aria-hidden="true" />
            ) : (
              <Eye className="size-3.5" aria-hidden="true" />
            )}
          </button>
        )}

        {/* 開く操作。ホバー / フォーカス内でだけ 160ms かけて出す（クリックはカード本体が受ける）。 */}
        <span
          data-card-action="open"
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute right-2 bottom-2 z-10 flex size-7 items-center justify-center rounded-full border border-white/15 bg-black/55 text-white backdrop-blur-md',
            'opacity-0 transition-opacity duration-[var(--duration-fast)] ease-[var(--ease-standard)]',
            'group-hover/card:opacity-100 group-focus-within/card:opacity-100',
          )}
        >
          <ArrowUpRight className="size-4" />
        </span>

        {selected && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[color-mix(in_srgb,var(--root-accent)_10%,transparent)]"
          />
        )}
      </span>

      {/* メタは 2 行だけ。高さは gridMetrics の CARD_META_HEIGHT と一致させる。 */}
      <span
        data-card-meta
        className="flex flex-none flex-col justify-center gap-1 px-3"
        style={{ height: CARD_META_HEIGHT }}
      >
        <span
          data-card-title
          className="truncate text-[15px] leading-[20px] font-semibold text-[var(--text-primary)]"
        >
          {work.title}
        </span>
        <span
          data-card-subtitle
          className="truncate text-xs leading-[18px] whitespace-nowrap text-[var(--text-secondary)] tabular-nums"
        >
          {formatCount(work.file_count)} ファイル
          <span aria-hidden="true"> · </span>
          {formatBytes(work.total_bytes)}
          <span aria-hidden="true"> · </span>
          {date}
        </span>
      </span>

      {/*
        選択はチェックボックスだけ（#27）。見た目は size-5 のまま、当たり判定だけ
        size-6（24×24px）に広げる。本体クリックへ伝播させない。
        選択中は常時表示、未選択はホバー / フォーカス内で 160ms 表示。
      */}
      <div
        className="absolute top-1.5 right-1.5 z-10 flex size-6 cursor-pointer items-center justify-center"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          // 24×24 の余白を押したときはラッパー側でトグルする
          if (event.target === event.currentTarget) {
            onToggle(work, { ctrl: event.ctrlKey, shift: event.shiftKey })
          }
        }}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          // Space / Enter はチェックのトグルに使うので本体（開く）へ流さない。Esc などは通す。
          if (event.key === ' ' || event.key === 'Enter') event.stopPropagation()
        }}
        data-work-checkbox-wrapper
      >
        <Checkbox
          checked={selected}
          // 修飾キーはチェックボックス上でのクリックだけ有効（#27）
          onClick={(event) => {
            event.stopPropagation()
            onToggle(work, { ctrl: event.ctrlKey, shift: event.shiftKey })
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          aria-label={selected ? `${work.title} の選択を解除` : `${work.title} を選択`}
          className={cn(
            'size-5 border-white/40 bg-black/55 shadow-sm backdrop-blur-sm transition-opacity duration-[var(--duration-fast)]',
            // Radix 既定の大きな擬似要素ヒットエリア（after）は 24×24 ラッパーに任せる
            'after:inset-0',
            selected
              ? 'opacity-100'
              : 'opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 focus-visible:opacity-100',
            'data-checked:border-[var(--root-accent)] data-checked:bg-[var(--root-accent)] data-checked:text-white',
            'data-[state=checked]:border-[var(--root-accent)] data-[state=checked]:bg-[var(--root-accent)] data-[state=checked]:text-white',
          )}
        />
      </div>
    </div>
  )
})

/**
 * 画像なしカードのタイポグラフィック・カバー（#98）。
 *
 * 「暗い空箱」にせず、作品タイトルの先頭文字を大きく薄く置く。色相はタイトルの
 * ハッシュから決め、彩度・明度は固定（作品の色を邪魔しない 8% の面）。
 * 面であることは 1px の内側ボーダーで示す。
 */
function WorkPlaceholder({
  initials,
  hue,
  fontSize,
}: {
  initials: string
  hue: number
  fontSize: number
}) {
  return (
    <span
      className="work-placeholder absolute inset-0"
      style={{ '--placeholder-hue': hue } as CSSProperties}
      aria-hidden="true"
    >
      <span
        data-placeholder-initials
        className="work-placeholder-initials"
        style={{ fontSize }}
      >
        {initials}
      </span>
    </span>
  )
}
