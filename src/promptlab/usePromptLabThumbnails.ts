import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useThumbnailVisibility } from '../library/thumbnailVisibility'
import { isEditableTarget, matchesShortcut } from '../lib/shortcuts'

export type PromptLabThumbnails = {
  /** 全体のサムネ表示（シールド中は false）。 */
  allVisible: boolean
  /** 個別表示の目アイコンを出すか（＝全体が非表示）。 */
  hidden: boolean
  revealed: ReadonlySet<string>
  /** その行のサムネを実際に描画してよいか。 */
  visibleFor: (id: number | string) => boolean
  isRevealed: (id: number | string) => boolean
  /** `Ctrl+Shift+H` / ヘッダーの目と同じ「全体」トグル。 */
  toggleAll: () => void
  /** 行末の目。1 件だけ表示 / 非表示。 */
  toggleReveal: (id: number | string) => void
}

function keyOf(id: number | string): string {
  return String(id)
}

/**
 * プロンプト工房のサムネ表示（#122）。
 *
 * 状態そのものは App の `useThumbnailVisible` が持っており、ここでは
 * `ThumbnailVisibilityContext` から読むだけ（新しい表示状態は作らない）。
 * 行末の目だけは工房のセッション内状態で、`localStorage` には保存しない。
 *
 * - 起動時は全体が非表示（#22 と同じ）
 * - `Ctrl+Shift+H` … 全体を切り替え
 * - 行末の目 … 全体が非表示のときだけ、その 1 件を表示
 * - 全体を切り替えたら個別表示はリセット（ライブラリの #52 と同じ）
 *
 * #187: 動画プレビュー（ClipPreview / 生成結果）の表示も、この全体の
 * `allVisible` をそのまま使う。`<video>` は表示中のときだけ作り、起動ごとに
 * 非表示から始まる（保存しない）。
 */
export function usePromptLabThumbnails(): PromptLabThumbnails {
  const visibility = useThumbnailVisibility()
  // `resolve(null, null)` は「全体」の実効値。シールド中は false に畳み込まれる。
  const allVisible = visibility ? visibility.resolve(null, null) : false
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set<string>())
  const previousVisible = useRef(allVisible)

  useEffect(() => {
    if (previousVisible.current === allVisible) return
    previousVisible.current = allVisible
    setRevealed(new Set<string>())
  }, [allVisible])

  const toggleAll = useCallback(() => {
    visibility?.toggle({ kind: 'global' })
  }, [visibility])

  const toggleReveal = useCallback((id: number | string) => {
    const key = keyOf(id)
    setRevealed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  // 工房タブを開いている間だけ `Ctrl+Shift+H` を受ける。ライブラリ側の
  // `useLibraryShortcuts` はこのタブでは enabled=false なので二重処理にならない。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (!matchesShortcut('thumbnails', event)) return
      if (isEditableTarget(event.target)) return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      toggleAll()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleAll])

  return useMemo(
    () => ({
      allVisible,
      hidden: !allVisible,
      revealed,
      visibleFor: (id: number | string) => allVisible || revealed.has(keyOf(id)),
      isRevealed: (id: number | string) => !allVisible && revealed.has(keyOf(id)),
      toggleAll,
      toggleReveal,
    }),
    [allVisible, revealed, toggleAll, toggleReveal],
  )
}
