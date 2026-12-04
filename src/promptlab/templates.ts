/**
 * #139: テンプレート選択モーダルの純粋なヘルパー。
 *
 * 一覧の検索・選択中ラベルの決定・キーボード移動の添字計算だけを持つ。
 * API や React に依存しないので `tests/template-picker.test.ts` から直接叩ける。
 */
import type { TemplateEntry } from '../api'

/** 名前・表示名・タグを大文字小文字を無視して部分一致で絞る。 */
export function filterTemplates(
  entries: readonly TemplateEntry[],
  query: string,
): TemplateEntry[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return [...entries]
  return entries.filter((entry) => {
    if (entry.name.toLocaleLowerCase().includes(needle)) return true
    if (entry.label.toLocaleLowerCase().includes(needle)) return true
    return entry.tags.some((tag) => tag.toLocaleLowerCase().includes(needle))
  })
}

/** Windows / POSIX どちらの区切りでもファイル名だけを取り出す。 */
export function fileNameFromPath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const name = normalized.slice(normalized.lastIndexOf('/') + 1)
  return name || path
}

/** パスから拡張子なしの名前を取る（表示名のフォールバック）。 */
export function templateStemFromPath(path: string): string {
  const name = fileNameFromPath(path)
  return name.replace(/\.json$/i, '')
}

/** パスの比較（Windows なので大文字小文字を無視する）。 */
export function templatePathEquals(a: string, b: string): boolean {
  if (!a || !b) return false
  return a.replace(/\\/g, '/').toLocaleLowerCase() === b.replace(/\\/g, '/').toLocaleLowerCase()
}

/**
 * 選択中テンプレートの表示名。
 *
 * 一覧に同じパスがあれば meta の label、無ければファイル名、未選択なら「未設定」。
 */
export function templateLabelForPath(
  path: string,
  entries: readonly TemplateEntry[],
): string {
  if (!path.trim()) return '未設定'
  const found = entries.find((entry) => templatePathEquals(entry.path, path))
  if (found) return found.label || found.name
  return templateStemFromPath(path) || '未設定'
}

/** ↑↓ で端から端へ回り込む添字。件数 0 は常に 0。 */
export function nextIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0
  if (!Number.isFinite(index)) return 0
  return ((Math.trunc(index) + delta) % count + count) % count
}
