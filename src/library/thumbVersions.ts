/**
 * #42: サムネイル URL のキャッシュ・バスター。
 *
 * `thumb` スキームは `Cache-Control: immutable`（1 年）を返すため、再試行で同じ
 * `<hash>.webp` の中身が変わっても、URL が同じだとブラウザが古い画像を使う。
 *
 * 再試行したファイルのバージョンを**モジュールに保持**する（一覧を読み直して
 * タイルが作り直されても残る）。`localStorage` には保存しない（セッション内だけ）。
 */
import { useSyncExternalStore } from 'react'

const versions = new Map<number, number>()
const listeners = new Set<() => void>()

/** 再試行が成功したら 1 つ進める。 */
export function bumpThumbVersion(fileId: number): void {
  versions.set(fileId, (versions.get(fileId) ?? 0) + 1)
  for (const listener of listeners) listener()
}

/** そのファイルの現在のバージョン（未再試行は 0）。 */
export function thumbVersionOf(fileId: number): number {
  return versions.get(fileId) ?? 0
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** タイルが購読するフック。再試行で URL が変わる。 */
export function useThumbVersion(fileId: number): number {
  return useSyncExternalStore(
    subscribe,
    () => thumbVersionOf(fileId),
    () => 0,
  )
}
