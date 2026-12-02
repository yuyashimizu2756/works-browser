import { api } from '../api'
import { describeError } from './format'

/**
 * #24: ファイル ID からフルパスを Rust（`file_path`）で解決してコピーする。
 *
 * UI 側でルートの実パスと相対パスを繋がない（保存形式や区切り文字の扱いを
 * Rust の `db::join_root` と 1 箇所に揃える）。呼び出し側は結果を通知に使う。
 */
export type PathCopyResult =
  | { ok: true; path: string }
  | { ok: false; message: string }

/**
 * #102: 貼り付け先（opencode など）が画像パスとして解釈しないよう、
 * バッククォートで囲む。前後に空白は入れない。
 */
const PATH_QUOTE = '`'

export function quotePath(path: string): string {
  return `${PATH_QUOTE}${path}${PATH_QUOTE}`
}

/**
 * #102: 括弧を付けるかどうかはオプションで切り替える。既存の呼び出し
 * （`copyFilePath(fileId)`）はそのままの文字列をコピーし、挙動を変えない。
 */
export async function copyFilePath(
  fileId: number,
  options: { quote?: boolean } = {},
): Promise<PathCopyResult> {
  let path: string
  try {
    path = await api.filePath(fileId)
  } catch (cause) {
    return {
      ok: false,
      message: `パスを取得できませんでした: ${describeError(cause)}`,
    }
  }

  if (typeof path !== 'string' || path.trim() === '') {
    return { ok: false, message: 'パスを取得できませんでした' }
  }

  try {
    await navigator.clipboard.writeText(options.quote ? quotePath(path) : path)
    return { ok: true, path }
  } catch (cause) {
    return {
      ok: false,
      message: `クリップボードにコピーできませんでした: ${describeError(cause)}`,
    }
  }
}

/** #102: バッククォート付きでコピーする（既存の `copyFilePath` はそのまま）。 */
export function copyFilePathQuoted(fileId: number): Promise<PathCopyResult> {
  return copyFilePath(fileId, { quote: true })
}
