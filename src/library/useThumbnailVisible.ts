import { useCallback, useMemo, useState } from 'react'
import type { ThumbnailScopeState, ThumbnailScopeTarget } from '../lib/thumbnailScope'
import {
  INITIAL_THUMBNAIL_SCOPE,
  hasAnyVisibleThumbnail,
  resolveRootThumbnailVisible,
  resolveThumbnailVisible,
  thumbnailScopeInheritedFrom,
  toggleAllThumbnailScopes,
  toggleThumbnailScope,
} from '../lib/thumbnailScope'

/**
 * サムネイル表示トグル（#21 / #41）。
 *
 * 状態は「全体 → ルート → 作品」の 3 階層。下位が上位を上書きし、
 * 未設定は継承する:
 *
 * ```
 * effective(work) = works[work.id] ?? roots[work.root_id] ?? global
 * ```
 *
 * このフックを経由しないとサムネイルを読みに行かない、というのが約束:
 * - `WorkCard` / `FileTile` は実効値が false のとき `convertFileSrc` を呼ばない
 * - ホバープレビューも実効値が false なら無効
 * - `ThumbStatus` は 1 つも表示中でないとき `generate_thumbs` をキックせず、購読も張らない
 *
 * 状態は保存しない（#22）。起動のたびに必ず非表示から初期化し、
 * セッション内のトグルだけを保持する。
 *
 * #70: ヘッダーの目だけは例外で、`toggleAll` が全スコープの明示設定を
 * クリアして全体を反転する（押した瞬間だけの一括リセット）。
 */
export function useThumbnailVisible(defaultGlobal = false) {
  const [state, setState] = useState<ThumbnailScopeState>(() => ({
    ...INITIAL_THUMBNAIL_SCOPE,
    global: defaultGlobal,
  }))

  const toggle = useCallback((target: ThumbnailScopeTarget) => {
    setState((current) => toggleThumbnailScope(current, target))
  }, [])

  /** #70: ヘッダーの一括トグル（明示設定をクリアして全体を反転）。 */
  const toggleAll = useCallback(() => {
    setState((current) => toggleAllThumbnailScopes(current))
  }, [])

  return useMemo(
    () => ({
      state,
      /** 全体スコープの値（各画面のラベル付きトグル用）。 */
      thumbnailsVisible: state.global,
      /** #70: どこか 1 つでも表示中か（ヘッダーの目アイコン用）。 */
      anyVisible: hasAnyVisibleThumbnail(state),
      toggle,
      toggleAll,
      resolve: (workId: number | null | undefined, rootId: number | null | undefined) =>
        resolveThumbnailVisible(state, workId, rootId),
      resolveRoot: (rootId: number | null | undefined) =>
        resolveRootThumbnailVisible(state, rootId),
      inheritedFrom: (target: ThumbnailScopeTarget) =>
        thumbnailScopeInheritedFrom(state, target),
    }),
    [state, toggle, toggleAll],
  )
}
