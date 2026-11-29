/**
 * #59: お気に入り管理画面（フォルダツリー＋一覧）の純粋ロジック。
 *
 * 画面（`library/FavoritesView.tsx`）は「どの行を出すか」「ドロップしたら
 * どこへ移すか」「件数はいくつか」だけをここから受け取る。DB の変更は
 * `library/favoriteFolders.ts` と `api.moveFavoriteFolder` が担当する。
 */

import type { FavoriteFolderNode } from './favorite'
import { flattenFavoriteFolders } from './favorite'

/** 左ペインの選択。数値はフォルダ id。 */
export type FavoriteScope = 'all' | 'uncategorized' | number

export type FavoriteTreeRow = FavoriteFolderNode & {
  depth: number
  /** 子フォルダを持つか（開閉矢印を出すか）。 */
  hasChildren: boolean
  /** いま開いているか。 */
  expanded: boolean
}

/** `scope` を `list_files` の引数へ変換する。 */
export function favoriteScopeQuery(scope: FavoriteScope): {
  favoriteFolderId: number | null
  favoriteUncategorized: boolean
} {
  if (scope === 'all') return { favoriteFolderId: null, favoriteUncategorized: false }
  if (scope === 'uncategorized') {
    return { favoriteFolderId: null, favoriteUncategorized: true }
  }
  return { favoriteFolderId: scope, favoriteUncategorized: false }
}

/** スクロール位置・resetKey に使う安定キー。 */
export function favoriteScopeKey(scope: FavoriteScope): string {
  return scope === 'all' ? 'all' : scope === 'uncategorized' ? 'uncategorized' : String(scope)
}

/** 画面に出すラベル（「すべて」「未分類」またはフォルダ名）。 */
export function favoriteScopeLabel(
  scope: FavoriteScope,
  folders: readonly FavoriteFolderNode[],
): string {
  if (scope === 'all') return 'すべて'
  if (scope === 'uncategorized') return '未分類'
  return folders.find((folder) => folder.id === scope)?.name ?? 'フォルダ'
}

/**
 * ツリーの表示行。折りたたんだフォルダの子孫は出さない。
 *
 * 並びは API と同じ「親 → 子、兄弟は並び順 → id」。壊れた `parent_id`
 * （親が消えた行）は `flattenFavoriteFolders` が最後に拾う。
 */
export function favoriteTreeRows(
  folders: readonly FavoriteFolderNode[],
  collapsed: ReadonlySet<number>,
): FavoriteTreeRow[] {
  const flat = flattenFavoriteFolders(folders)
  const parents = new Set(
    folders
      .map((folder) => folder.parent_id)
      .filter((parentId): parentId is number => parentId !== null),
  )
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const rows: FavoriteTreeRow[] = []
  for (const folder of flat) {
    // 祖先が 1 つでも折りたたまれていれば隠す
    let hidden = false
    let current = folder.parent_id
    const seen = new Set<number>()
    while (current !== null && !seen.has(current)) {
      seen.add(current)
      if (collapsed.has(current)) {
        hidden = true
        break
      }
      current = byId.get(current)?.parent_id ?? null
    }
    if (hidden) continue
    rows.push({
      ...folder,
      hasChildren: parents.has(folder.id),
      expanded: !collapsed.has(folder.id),
    })
  }
  return rows
}

/** `id` とその子孫の id（循環していても止まる）。 */
export function favoriteFolderSubtreeIds(
  folders: readonly FavoriteFolderNode[],
  id: number,
): number[] {
  const children = new Map<number, number[]>()
  for (const folder of folders) {
    if (folder.parent_id === null) continue
    const list = children.get(folder.parent_id)
    if (list) list.push(folder.id)
    else children.set(folder.parent_id, [folder.id])
  }
  const out: number[] = []
  const seen = new Set<number>()
  const visit = (current: number) => {
    if (seen.has(current)) return
    seen.add(current)
    out.push(current)
    for (const child of children.get(current) ?? []) visit(child)
  }
  visit(id)
  return out
}

/** `candidateId` が `ancestorId` 自身またはその子孫か（D&D の循環防止）。 */
export function favoriteFolderInSubtree(
  folders: readonly FavoriteFolderNode[],
  ancestorId: number,
  candidateId: number,
): boolean {
  return favoriteFolderSubtreeIds(folders, ancestorId).includes(candidateId)
}

/** フォルダを消したときに未分類へ移る件数（子孫を含む）。 */
export function favoriteFolderRemovedCount(
  folders: readonly FavoriteFolderNode[],
  id: number,
): number {
  const ids = new Set(favoriteFolderSubtreeIds(folders, id))
  return folders.reduce((total, folder) => (ids.has(folder.id) ? total + folder.count : total), 0)
}

/** 同じ親の中での兄弟（自分を除く）。 */
export function favoriteSiblings(
  folders: readonly FavoriteFolderNode[],
  parentId: number | null,
  excludeId?: number,
): FavoriteFolderNode[] {
  return folders
    .filter((folder) => folder.parent_id === parentId && folder.id !== excludeId)
    .sort((left, right) => left.sort_order - right.sort_order || left.id - right.id)
}

/**
 * #61: フォルダ名の入力チェック。空名・同じ階層の同名（大文字小文字を無視）を弾く。
 *
 * 名前変更では `currentName` に元の名前を渡す（自分自身とは同名でもよい）。
 * 問題が無ければ null。
 */
export function favoriteFolderNameError(
  name: string,
  siblings: readonly { name: string }[],
  currentName?: string | null,
): string | null {
  const trimmed = name.trim()
  if (trimmed === '') return 'フォルダ名を入力してください'
  const current = currentName?.trim().toLowerCase() ?? null
  const lowered = trimmed.toLowerCase()
  if (current !== null && lowered === current) return null
  if (siblings.some((folder) => folder.name.trim().toLowerCase() === lowered)) {
    return `「${trimmed}」は同じ階層に既にあります`
  }
  return null
}

/** 新しいフォルダの初期名（同じ親に同名があれば連番を付ける）。 */
export function nextFavoriteFolderName(
  folders: readonly FavoriteFolderNode[],
  parentId: number | null,
): string {
  const used = new Set(
    folders
      .filter((folder) => folder.parent_id === parentId)
      .map((folder) => folder.name.toLowerCase()),
  )
  const base = '新しいフォルダ'
  if (!used.has(base.toLowerCase())) return base
  for (let index = 2; index < 10_000; index += 1) {
    const name = `${base} ${index}`
    if (!used.has(name.toLowerCase())) return name
  }
  return `${base} ${Date.now()}`
}

/** D&D の落とす位置。`before` / `after` は同じ階層の並び替え。 */
export type FavoriteDropPosition = 'before' | 'inside' | 'after'

export type FavoriteFolderDrop = {
  /** 移動先の親（null は最上位）。 */
  parentId: number | null
  /** 移動先の兄弟の中での位置。 */
  index: number
  /** 実行できるか。false のときは `reason` をトーストに出す。 */
  valid: boolean
  reason: string | null
}

/**
 * フォルダをドロップしたときの移動先を決める。
 *
 * `targetId = null` は「すべて」（最上位の末尾）。自分自身・自分の子孫へは
 * 移動できない（ブラウザと同じ）。
 */
export function favoriteFolderDrop(options: {
  folders: readonly FavoriteFolderNode[]
  draggedId: number
  targetId: number | null
  position: FavoriteDropPosition
}): FavoriteFolderDrop {
  const { folders, draggedId, targetId, position } = options
  if (targetId === null) {
    const siblings = favoriteSiblings(folders, null, draggedId)
    return { parentId: null, index: siblings.length, valid: true, reason: null }
  }
  if (draggedId === targetId) {
    return { parentId: null, index: 0, valid: false, reason: '同じフォルダへは移動できません' }
  }
  if (favoriteFolderInSubtree(folders, draggedId, targetId)) {
    return {
      parentId: null,
      index: 0,
      valid: false,
      reason: '自分自身の子フォルダへは移動できません',
    }
  }
  const target = folders.find((folder) => folder.id === targetId)
  if (!target) {
    return { parentId: null, index: 0, valid: false, reason: 'フォルダが見つかりません' }
  }
  if (position === 'inside') {
    return {
      parentId: target.id,
      index: favoriteSiblings(folders, target.id, draggedId).length,
      valid: true,
      reason: null,
    }
  }
  const siblings = favoriteSiblings(folders, target.parent_id, draggedId)
  const targetIndex = siblings.findIndex((folder) => folder.id === target.id)
  const index = targetIndex < 0 ? siblings.length : targetIndex + (position === 'after' ? 1 : 0)
  return { parentId: target.parent_id, index, valid: true, reason: null }
}

/** ドラッグ中のフォルダを、落とした位置に応じた表示用の印。 */
export function favoriteDropPosition(
  event: { clientY: number },
  element: { getBoundingClientRect: () => { top: number; height: number } },
): FavoriteDropPosition {
  const rect = element.getBoundingClientRect()
  const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5
  if (ratio < 0.25) return 'before'
  if (ratio > 0.75) return 'after'
  return 'inside'
}
