import { createContext, useContext } from 'react'
import type {
  ThumbnailScopeParent,
  ThumbnailScopeState,
  ThumbnailScopeTarget,
} from '../lib/thumbnailScope'

/**
 * #41: サムネイル表示の階層スコープを、カード / タイル / タイムラインへ配る
 * コンテキスト。実効値は `works[workId] ?? roots[rootId] ?? global`。
 *
 * シールド中の `false` も `resolve` に畳み込む（画像 URL を作らない約束を
 * 各コンポーネントで二重に判定しないため）。
 */
export type ThumbnailVisibilityValue = {
  state: ThumbnailScopeState
  /** 作品の実効値（シールド中は常に false）。 */
  resolve: (workId: number | null | undefined, rootId: number | null | undefined) => boolean
  /** ルートの実効値（シールド中は常に false）。 */
  resolveRoot: (rootId: number | null | undefined) => boolean
  inheritedFrom: (target: ThumbnailScopeTarget) => ThumbnailScopeParent | null
  toggle: (target: ThumbnailScopeTarget) => void
}

export const ThumbnailVisibilityContext = createContext<ThumbnailVisibilityValue | null>(null)

/** プロバイダが無い（単体テストなど）ときは null。呼び出し側の props へフォールバックする。 */
export function useThumbnailVisibility(): ThumbnailVisibilityValue | null {
  return useContext(ThumbnailVisibilityContext)
}
