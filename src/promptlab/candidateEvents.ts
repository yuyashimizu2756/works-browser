/**
 * #195: 候補の保存先が外から変わったことを知らせるイベント。
 *
 * 「インポート…」（#193）はファイル選択と Tauri コマンドを CandidatePane が
 * 直接呼ぶため、フックへ戻り値が渡らない。取り込みが終わったらこのイベントを
 * 出し、`useCandidateBoard` が一覧を読み直す（画面を触らず即座に反映する）。
 */
export const PROMPT_UNITS_IMPORTED_EVENT = 'works-browser:prompt-units-imported'

export type PromptUnitsImportedDetail = {
  added: number
  skipped: number
  failed: number
}

/** 取り込み完了を通知する。イベント非対応の環境では何もしない。 */
export function notifyPromptUnitsImported(detail: PromptUnitsImportedDetail): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<PromptUnitsImportedDetail>(PROMPT_UNITS_IMPORTED_EVENT, { detail }))
}
