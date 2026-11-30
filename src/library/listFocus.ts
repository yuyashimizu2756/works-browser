/**
 * `j` / `k` と矢印のフォーカス移動（#71 / #86）。
 *
 * 仮想スクロールのグリッドは可視行だけが DOM にあるため、表示中の
 * `[data-work-id]` / `[data-file-id]` を順に辿る。末尾に達したら
 * `onBoundary`（次のページの読み込み）を呼び、少し待ってから再試行する。
 *
 * #86: 矢印は DOM の位置（`getBoundingClientRect`）から左右上下の隣を選ぶ。
 * 端では何もせず、選択（チェック）は変えない。フォーカスだけを移して
 * `scrollIntoView` で追従する。
 */
import type { GridDirection } from '../lib/shortcuts'

type Options = {
  /** 対象セレクタ（`[data-work-id]` または `[data-file-id]`）。 */
  selector: string
  delta: 1 | -1
  /** 末尾で次のページを要求する（未指定なら末尾に留まる）。 */
  onBoundary?: () => void
  /** ページ読み込み後の再試行までの待ち時間（ms）。 */
  retryMs?: number
}

function items(selector: string): HTMLElement[] {
  if (typeof document === 'undefined') return []
  const region = document.querySelector('[data-shortcut-region]') ?? document
  return Array.from(region.querySelectorAll<HTMLElement>(selector))
}

/** フォーカスを 1 つ進める / 戻す。移動できたら true。 */
export function focusAdjacentItem({
  selector,
  delta,
  onBoundary,
  retryMs = 200,
}: Options): boolean {
  const current = items(selector)
  if (current.length === 0) return false

  const active = document.activeElement as HTMLElement | null
  const activeItem = active?.closest<HTMLElement>(selector) ?? null
  const index = activeItem ? current.indexOf(activeItem) : -1
  const next = index < 0 ? (delta > 0 ? 0 : current.length - 1) : index + delta

  if (next < 0) {
    current[0]?.focus()
    current[0]?.scrollIntoView?.({ block: 'nearest' })
    return true
  }

  if (next >= current.length) {
    if (!onBoundary) {
      const last = current[current.length - 1]
      last?.focus()
      last?.scrollIntoView?.({ block: 'nearest' })
      return true
    }
    onBoundary()
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        const grown = items(selector)
        // 追加読み込み後は「直前の末尾の次」ではなく、新しい末尾へ進む
        const target = grown[Math.min(grown.length - 1, next)]
        target?.focus()
        target?.scrollIntoView?.({ block: 'nearest' })
      }, retryMs)
    }
    return false
  }

  const target = current[next]
  target.focus()
  target.scrollIntoView?.({ block: 'nearest' })
  return true
}

/** フォーカス中の行の `data-work-id`（ファイル行は所属作品の id を持つ）。 */
export function focusedWorkId(): number | null {
  if (typeof document === 'undefined') return null
  const active = document.activeElement as HTMLElement | null
  const node = active?.closest<HTMLElement>('[data-work-id]') ?? null
  if (!node) return null
  const id = Number(node.dataset.workId)
  return Number.isFinite(id) && id > 0 ? id : null
}

type Rect = {
  left: number
  right: number
  top: number
  bottom: number
}

function centerX(rect: Rect): number {
  return (rect.left + rect.right) / 2
}

function centerY(rect: Rect): number {
  return (rect.top + rect.bottom) / 2
}

/** 同じ行（縦に重なっている）か。 */
function sameRow(a: Rect, b: Rect): boolean {
  return a.top < b.bottom - 2 && a.bottom > b.top + 2
}

/** 同じ列（横に重なっている）か。 */
function sameColumn(a: Rect, b: Rect): boolean {
  return a.left < b.right - 2 && a.right > b.left + 2
}

/**
 * 矢印 1 回分のフォーカス移動（#86）。
 *
 * - フォーカスがまだ無い → 先頭の項目へ
 * - 左右 … 同じ行で、その方向にある最も近い項目
 * - 上下 … その方向の最も近い行で、いちばん近い列の項目
 * - 端（候補が無い）→ 何もしない（`false`）
 *
 * 移動できたら `true`。`scrollIntoView({ block: 'nearest' })` で追従する。
 */
export function focusGridItem({
  selector,
  direction,
}: {
  selector: string
  direction: GridDirection
}): boolean {
  const current = items(selector)
  if (current.length === 0) return false

  const active = document.activeElement as HTMLElement | null
  const activeItem = active?.closest<HTMLElement>(selector) ?? null
  if (!activeItem) {
    current[0]?.focus()
    current[0]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return true
  }

  const origin = activeItem.getBoundingClientRect()
  let best: HTMLElement | null = null
  let bestScore = Number.POSITIVE_INFINITY

  for (const item of current) {
    if (item === activeItem) continue
    const rect = item.getBoundingClientRect()
    // まだレイアウトされていない要素（幅・高さ 0）は候補にしない
    if (rect.width <= 0 && rect.height <= 0) continue

    let score = Number.POSITIVE_INFINITY
    if (direction === 'right') {
      if (rect.left < origin.right - 2) continue
      const rowPenalty = sameRow(origin, rect) ? 0 : 1_000_000
      score = rowPenalty + (rect.left - origin.right) * 1000 + Math.abs(centerY(rect) - centerY(origin))
    } else if (direction === 'left') {
      if (rect.right > origin.left + 2) continue
      const rowPenalty = sameRow(origin, rect) ? 0 : 1_000_000
      score = rowPenalty + (origin.left - rect.right) * 1000 + Math.abs(centerY(rect) - centerY(origin))
    } else if (direction === 'down') {
      if (rect.top < origin.bottom - 2) continue
      const columnPenalty = sameColumn(origin, rect) ? 0 : 0.01
      score =
        (rect.top - origin.bottom) * 1000 +
        columnPenalty +
        Math.abs(centerX(rect) - centerX(origin))
    } else {
      if (rect.bottom > origin.top + 2) continue
      const columnPenalty = sameColumn(origin, rect) ? 0 : 0.01
      score =
        (origin.top - rect.bottom) * 1000 +
        columnPenalty +
        Math.abs(centerX(rect) - centerX(origin))
    }

    if (score < bestScore) {
      best = item
      bestScore = score
    }
  }

  if (!best) return false
  best.focus()
  best.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  return true
}
