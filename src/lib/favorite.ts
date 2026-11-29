/**
 * #57: お気に入りフォルダの純粋ロジック。
 *
 * ブラウザのブックマークと同じ操作感にするための規則だけを持ち、API 呼び出しや
 * トーストは `library/favoriteFolders.ts`（ストア）と画面側が担当する。
 */

/** 一覧に必要な最小限のフォルダ情報（`api.FavoriteFolder` と互換）。 */
export type FavoriteFolderNode = {
  id: number
  parent_id: number | null
  name: string
  sort_order: number
  count: number
}

/** ★の 1 クリックで行うこと。 */
export type FavoriteClick = {
  /** 保存後の状態（true = お気に入りにする / false = 外す）。 */
  next: boolean
  /** 保存先。`next = false` なら常に null。 */
  folderId: number | null
}

/**
 * ★の 1 クリック（ブラウザ準拠）。
 *
 * - 登録済み → 解除（フォルダは触らない）
 * - 未登録 → 最後に使ったフォルダ。無ければ未分類
 *
 * `folders` を渡すと、削除済みのフォルダ id が残っていても未分類へ倒す。
 */
export function resolveFavoriteClick(
  file: { favorite: boolean },
  lastFolderId: number | null,
  folders?: readonly FavoriteFolderNode[],
): FavoriteClick {
  if (file.favorite) return { next: false, folderId: null }
  const folderId =
    lastFolderId === null
      ? null
      : folders && !folders.some((folder) => folder.id === lastFolderId)
        ? null
        : lastFolderId
  return { next: true, folderId }
}

/** 保存後のトースト文言。未分類は「未分類」と明示する。 */
export function favoriteToastMessage(
  options: { wasFavorite: boolean; next: boolean; folderName?: string | null },
): string {
  if (!options.next) return 'お気に入りから外しました'
  const label = options.folderName ?? '未分類'
  return options.wasFavorite
    ? `お気に入りのフォルダを変更しました（${label}）`
    : `お気に入りに追加しました（${label}）`
}

/** `config.json` の最後のフォルダを、いま存在するフォルダだけに丸める。 */
export function normalizeLastFavoriteFolder(
  lastFolderId: number | null | undefined,
  folders: readonly FavoriteFolderNode[],
): number | null {
  if (lastFolderId === null || lastFolderId === undefined) return null
  return folders.some((folder) => folder.id === lastFolderId) ? lastFolderId : null
}

/** フォルダ名（見つからなければ null）。 */
export function favoriteFolderName(
  folders: readonly FavoriteFolderNode[],
  id: number | null,
): string | null {
  if (id === null) return null
  return folders.find((folder) => folder.id === id)?.name ?? null
}

/** 祖先を含めた表示用パス（例 `参考 / 人物`）。見つからなければ null。 */
export function favoriteFolderPath(
  folders: readonly FavoriteFolderNode[],
  id: number | null,
): string | null {
  if (id === null) return null
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const parts: string[] = []
  const seen = new Set<number>()
  let current = byId.get(id)
  while (current) {
    if (seen.has(current.id)) break
    seen.add(current.id)
    parts.unshift(current.name)
    current = current.parent_id === null ? undefined : byId.get(current.parent_id)
  }
  return parts.length > 0 ? parts.join(' / ') : null
}

/**
 * ツリー順（親 → 子、兄弟は並び順 → id）のフラット配列。
 *
 * 一覧 API はすでにこの順で返すが、UI 側で部分的に並べ替えたときや、
 * 壊れた `parent_id`（親が消えた行）でも安定して描けるようにここで組み直す。
 * 孤児は最後に並べる。
 */
export function flattenFavoriteFolders(
  folders: readonly FavoriteFolderNode[],
): Array<FavoriteFolderNode & { depth: number }> {
  const byParent = new Map<number | null, FavoriteFolderNode[]>()
  for (const folder of folders) {
    const key = folder.parent_id
    const list = byParent.get(key)
    if (list) list.push(folder)
    else byParent.set(key, [folder])
  }
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  for (const list of byParent.values()) {
    list.sort((left, right) => left.sort_order - right.sort_order || left.id - right.id)
  }

  const out: Array<FavoriteFolderNode & { depth: number }> = []
  const visited = new Set<number>()
  const visit = (folder: FavoriteFolderNode, depth: number) => {
    if (visited.has(folder.id)) return
    visited.add(folder.id)
    out.push({ ...folder, depth })
    for (const child of byParent.get(folder.id) ?? []) visit(child, depth + 1)
  }
  for (const top of byParent.get(null) ?? []) visit(top, 0)
  // 親が消えた行・循環は深さ 0 として拾う（表示から漏らさない）
  for (const folder of folders) {
    if (visited.has(folder.id)) continue
    if (folder.parent_id !== null && !byId.has(folder.parent_id)) visit(folder, 0)
  }
  for (const folder of folders) visit(folder, 0)
  return out
}
