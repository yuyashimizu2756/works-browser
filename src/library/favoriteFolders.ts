/**
 * #57: お気に入りフォルダのストア（読み込み・保存・最後に使ったフォルダ）。
 *
 * 実アプリは Tauri コマンド（`config.json` の `last_favorite_folder` を含む）。
 * ベンチ / headless では読み込みに失敗しても空のまま動かし、★の保存だけは
 * 呼び出し側がベンチ判定する（画面を止めない）。
 */
import { useSyncExternalStore } from 'react'
import { api } from '../api'
import type { FavoriteFolder } from '../api'
import {
  normalizeLastFavoriteFolder,
  resolveFavoriteClick,
} from '../lib/favorite'
import type { FavoriteClick } from '../lib/favorite'

export type FavoriteFoldersState = {
  folders: FavoriteFolder[]
  /** 1 クリックで使うフォルダ。null は未分類。 */
  lastFolderId: number | null
  /** 一度でも読み込みを試したか。 */
  loaded: boolean
}

const EMPTY: FavoriteFoldersState = { folders: [], lastFolderId: null, loaded: false }

let state: FavoriteFoldersState = EMPTY
let loading: Promise<FavoriteFoldersState> | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function setState(next: FavoriteFoldersState) {
  state = next
  emit()
}

/** 現在の値を同期的に読む（トーストのフォルダ名など）。 */
export function favoriteFoldersState(): FavoriteFoldersState {
  return state
}

/** 画面から購読する。 */
export function useFavoriteFolders(): FavoriteFoldersState {
  return useSyncExternalStore(subscribe, favoriteFoldersState, favoriteFoldersState)
}

async function load(): Promise<FavoriteFoldersState> {
  try {
    const [folders, config] = await Promise.all([
      api.listFavoriteFolders(),
      api.loadConfig(),
    ])
    setState({
      folders,
      // 削除済みのフォルダが残っていても未分類へ倒す
      lastFolderId: normalizeLastFavoriteFolder(config.last_favorite_folder, folders),
      loaded: true,
    })
  } catch {
    setState({ ...state, loaded: true })
  }
  return state
}

/** まだ読んでいなければ読む（既に読んでいればそのまま）。 */
export function ensureFavoriteFolders(): Promise<FavoriteFoldersState> {
  if (state.loaded) return Promise.resolve(state)
  if (loading) return loading
  loading = load().finally(() => {
    loading = null
  })
  return loading
}

/** 強制的に読み直す（フォルダ作成・削除、外部からの変更後）。 */
export function refreshFavoriteFolders(): Promise<FavoriteFoldersState> {
  if (loading) return loading
  loading = load().finally(() => {
    loading = null
  })
  return loading
}

function rememberLastFolder(folderId: number | null) {
  if (state.lastFolderId === folderId) return
  setState({ ...state, lastFolderId: folderId })
}

/**
 * ★の保存。`next = true` のときだけフォルダを渡す（未分類は null）。
 *
 * 既存のテスト / 呼び出しに合わせ、未分類は 2 引数で呼ぶ（`folderId` を
 * 送らない = Rust 側も `None`）。
 */
export async function saveFileFavorite(
  fileId: number,
  next: boolean,
  folderId: number | null,
): Promise<void> {
  if (next && folderId !== null) await api.setFileFavorite(fileId, next, folderId)
  else await api.setFileFavorite(fileId, next)
  if (next) rememberLastFolder(folderId)
}

/**
 * ★の 1 クリック。最後に使ったフォルダ（無ければ未分類）を決めて保存する。
 */
export async function clickFileFavorite(
  file: { id: number; favorite: boolean },
): Promise<FavoriteClick> {
  const current = state
  const target = resolveFavoriteClick(file, current.lastFolderId, current.folders)
  // 初回は読み込みが間に合わないことがある。保存は未分類で即行い、読み込みは裏で続ける。
  if (!current.loaded) void ensureFavoriteFolders()
  await saveFileFavorite(file.id, target.next, target.folderId)
  return target
}

/**
 * #88: ★ポップオーバーの複数選択を保存する（全量）。
 *
 * 空配列は「未分類」なので、お気に入り自体は外さない。チェックを付けたときだけ
 * その最後のフォルダを「次回の 1 クリック」に覚える（外しただけでは変えない）。
 */
export async function saveFileFolders(
  fileId: number,
  folderIds: readonly number[],
): Promise<number[]> {
  const saved = await api.setFileFolders(fileId, folderIds)
  if (folderIds.length > 0) rememberLastFolder(folderIds[folderIds.length - 1])
  return saved
}

/** フォルダを作る。同名エラーは呼び出し側がトーストで見せる。 */
export async function createFavoriteFolder(
  name: string,
  parentId: number | null = null,
): Promise<FavoriteFolder> {
  const folder = await api.createFavoriteFolder(parentId, name)
  await refreshFavoriteFolders()
  return folder
}

/** フォルダ名を変える。同名エラーは呼び出し側がトーストで見せる。 */
export async function renameFavoriteFolder(id: number, name: string): Promise<FavoriteFolder> {
  const folder = await api.renameFavoriteFolder(id, name)
  await refreshFavoriteFolders()
  return folder
}

/** フォルダを消す（中身は未分類へ移動）。 */
export async function deleteFavoriteFolder(id: number): Promise<void> {
  await api.deleteFavoriteFolder(id)
  // 削除されたフォルダが「最後」なら、読み直しで未分類へ倒れる。
  await refreshFavoriteFolders()
}

/** テスト用: ストアを空へ戻す。 */
export function resetFavoriteFoldersForTests() {
  loading = null
  setState(EMPTY)
}
