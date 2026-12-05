/**
 * #193: 候補の一括インポート（UI 側の入口）。
 *
 * ファイル選択は Tauri の dialog、取り込みは Rust の `import_prompt_units`。
 * ブラウザ単体（`npm run dev`）では動かせないので、その旨を返す。
 */
import { invoke, isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { notifyPromptUnitsImported } from './candidateEvents'

/** Rust 側 `importer::ImportSummary` と対応。 */
export type ImportUnitsResult = {
  added: number
  skipped: number
  failed: number
}

export const NOT_DESKTOP_IMPORT_MESSAGE =
  'インポートはデスクトップアプリで使えます（npm run tauri dev または配布版）'

/**
 * 取り込む JSON を 1 つ選ばせる。キャンセルなら `null`。
 * ブラウザ単体では `NOT_DESKTOP_IMPORT_MESSAGE` で失敗する。
 */
export async function pickPromptUnitsFile(): Promise<string | null> {
  if (!isTauri()) throw new Error(NOT_DESKTOP_IMPORT_MESSAGE)
  const selected = await open({
    multiple: false,
    directory: false,
    title: 'プロンプト候補の JSON を選択',
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  if (selected === null) return null
  return Array.isArray(selected) ? (selected[0] ?? null) : selected
}

/** JSON を取り込み、追加 / スキップ / 失敗の件数を受け取る。 */
export async function importPromptUnits(path: string): Promise<ImportUnitsResult> {
  const result = await invoke<ImportUnitsResult>('import_prompt_units', { path })
  // #195: 取り込んだ候補が候補ペインへ即座に出るよう、読み直しを促す。
  notifyPromptUnitsImported(result)
  return result
}

/** 画面のステータス行に出す 1 行。 */
export function formatImportResult(result: ImportUnitsResult): string {
  return `インポート完了: 追加 ${result.added} / スキップ ${result.skipped} / 失敗 ${result.failed}`
}
