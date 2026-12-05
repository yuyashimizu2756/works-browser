/**
 * #154: 工房のクリップを再生するための URL。
 *
 * クリップは索引（`wbm`）にも生成結果（`plmedia`）にも属さない、設定の
 * `prompt_roots` 配下の任意のパスにある。Rust 側の `plclip` スキームが
 * `Range` 対応で配信する（`src-tauri/src/promptlab/media.rs`）。
 *
 * 画像の非表示（#122）とは別扱いで、**ユーザーが行を選んだときだけ**呼ぶ
 * （サムネイルと違って、明示操作なので再生してよい）。
 */
import { convertFileSrc } from '@tauri-apps/api/core'

export function clipSrc(path: string | null | undefined): string | null {
  if (!path) return null
  // Tauri の外（テスト / headless / デモ）では URL を作らない。
  const internals = (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  if (!internals) return null
  try {
    return convertFileSrc(path, 'plclip')
  } catch {
    return null
  }
}

/** 動画として再生できそうな拡張子か。 */
const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'wmv', 'flv']

export function isVideoPath(path: string | null | undefined): boolean {
  if (!path) return false
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot < 0) return false
  return VIDEO_EXTENSIONS.includes(name.slice(dot + 1).toLowerCase())
}
