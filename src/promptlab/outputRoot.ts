/**
 * #155: 生成結果の保存先が「プロンプトのフォルダ（工房の走査対象）」の
 * 内側にあるかを調べる。
 *
 * 内側にないと生成自体は成功しても、`scan_prompt_roots` がバッチを拾わず
 * 工房のクリップ一覧に出ない。設定画面でその場で気づけるようにする。
 */

/** 比較用にパスをそろえる（区切り・大文字小文字・末尾の `/` を無視）。 */
export function normalizePathForCompare(path: string): string {
  return path
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/** `child` が `parent` と同じか、その内側か。 */
export function isPathInside(child: string, parent: string): boolean {
  const inner = normalizePathForCompare(child)
  const outer = normalizePathForCompare(parent)
  if (!inner || !outer) return false
  return inner === outer || inner.startsWith(`${outer}/`)
}

/**
 * 出力フォルダの警告文。問題なければ `null`。
 *
 * ルート未設定・出力フォルダ未設定は警告しない（未設定は別の案内がある）。
 * `flat` は工房の走査対象（`prompts/` + `clips/`）を作らないため、
 * ルートの内外にかかわらず一覧には出ないことを伝える。
 */
export function outputDirWarning(
  outputDir: string,
  promptRoots: readonly string[],
  layout: 'batch' | 'flat' = 'batch',
): string | null {
  const output = outputDir.trim()
  if (!output) return null
  if (layout === 'flat') {
    return '保存形式が「フラット」のため、生成結果は工房のクリップ一覧に出ません（生成は成功します。「バッチ」に切り替えると出ます）。'
  }
  const roots = promptRoots.map((root) => root.trim()).filter(Boolean)
  if (roots.some((root) => isPathInside(output, root))) return null
  return roots.length === 0
    ? 'プロンプトのフォルダが未設定です。生成は成功しますが、工房のクリップ一覧には出ません（設定 → プロンプトのフォルダに、出力フォルダを含むフォルダを追加してください）。'
    : 'この出力フォルダはプロンプトのフォルダの外にあります。生成は成功しますが、工房のクリップ一覧には出ません（設定 → プロンプトのフォルダに、出力フォルダを含むフォルダを追加してください）。'
}
