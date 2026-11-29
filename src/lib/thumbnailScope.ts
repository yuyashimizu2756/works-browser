/**
 * サムネイル表示の階層スコープ（#41）。
 *
 * 「全体 → 走査ルート → 作品」の 3 階層で保持し、**下位が上位を上書き**する。
 * 未設定は継承（`works[workId] ?? roots[rootId] ?? global`）。
 *
 * 状態はセッション内だけ。`localStorage` / `config.json` には保存しない（#22）。
 */

/** サムネイル表示のスコープ状態。数値キーは JS では文字列になるため Record で持つ。 */
export type ThumbnailScopeState = {
  global: boolean
  roots: Readonly<Record<number, boolean>>
  works: Readonly<Record<number, boolean>>
}

/** トグルの対象。`global` はヘッダー / 絞り込みなしのライブラリ、`root` はルート絞り込み中、`work` は作品詳細。 */
export type ThumbnailScopeTarget =
  | { kind: 'global' }
  | { kind: 'root'; rootId: number }
  | { kind: 'work'; workId: number; rootId?: number | null }

/** 継承元。直接の設定が無いときにどこを見ているかを表す。 */
export type ThumbnailScopeParent = 'root' | 'global'

/** 起動時の状態（#22: すべて非表示から始める）。 */
export const INITIAL_THUMBNAIL_SCOPE: ThumbnailScopeState = {
  global: false,
  roots: {},
  works: {},
}

function owns(record: Readonly<Record<number, boolean>>, key: number): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

/** ルートの実効値。ルート個別の設定が無ければ全体を継承する。 */
export function resolveRootThumbnailVisible(
  state: ThumbnailScopeState,
  rootId: number | null | undefined,
): boolean {
  if (rootId !== null && rootId !== undefined && owns(state.roots, rootId)) {
    return state.roots[rootId]
  }
  return state.global
}

/** 作品の実効値。作品 → ルート → 全体の順に継承する。 */
export function resolveThumbnailVisible(
  state: ThumbnailScopeState,
  workId: number | null | undefined,
  rootId: number | null | undefined,
): boolean {
  if (workId !== null && workId !== undefined && owns(state.works, workId)) {
    return state.works[workId]
  }
  return resolveRootThumbnailVisible(state, rootId)
}

/** そのスコープが直接設定を持っているか（＝継承していないか）。 */
export function thumbnailScopeInheritedFrom(
  state: ThumbnailScopeState,
  target: ThumbnailScopeTarget,
): ThumbnailScopeParent | null {
  if (target.kind === 'root') {
    return owns(state.roots, target.rootId) ? null : 'global'
  }
  if (target.kind === 'work') {
    if (owns(state.works, target.workId)) return null
    if (
      target.rootId !== null &&
      target.rootId !== undefined &&
      owns(state.roots, target.rootId)
    ) {
      return 'root'
    }
    return 'global'
  }
  return null
}

/**
 * 現在のスコープだけを反転する。ほかのスコープには触らない。
 * 反転の基準は「そのスコープの実効値」なので、継承中の作品を押すと
 * 明示的な設定（`works[workId]`）が生まれる。
 */
export function toggleThumbnailScope(
  state: ThumbnailScopeState,
  target: ThumbnailScopeTarget,
): ThumbnailScopeState {
  if (target.kind === 'global') {
    return { ...state, global: !state.global }
  }
  if (target.kind === 'root') {
    return {
      ...state,
      roots: {
        ...state.roots,
        [target.rootId]: !resolveRootThumbnailVisible(state, target.rootId),
      },
    }
  }
  return {
    ...state,
    works: {
      ...state.works,
      [target.workId]: !resolveThumbnailVisible(state, target.workId, target.rootId),
    },
  }
}

/** どのスコープでも 1 つでも表示中なら true（生成キックの可否に使う）。 */
export function hasAnyVisibleThumbnail(state: ThumbnailScopeState): boolean {
  return (
    state.global ||
    Object.values(state.roots).some(Boolean) ||
    Object.values(state.works).some(Boolean)
  )
}

/**
 * #70: ヘッダーの一括トグル。
 *
 * 作品 / ルートの明示設定をすべてクリアし、全体だけを反転する。
 * 反転の基準は「どこか 1 つでも表示中か」:
 * - どこか表示中 → 全非表示
 * - 全部非表示 → 全表示
 *
 * 押した瞬間だけ全スコープを上書きするリセットボタンであり、押していない間は
 * 従来の階層解決（作品 > ルート > 全体）がそのまま効く。
 */
export function toggleAllThumbnailScopes(state: ThumbnailScopeState): ThumbnailScopeState {
  return {
    global: !hasAnyVisibleThumbnail(state),
    roots: {},
    works: {},
  }
}
