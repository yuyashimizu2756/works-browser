/**
 * #203: 生成に渡す「最終プロンプト」を決める唯一の場所。
 *
 * チップで組み立てた本文と、直接編集した本文を二重管理しないため、
 * `manual === true` なら `raw`、それ以外はチップから組み立てる。
 * 画面・ブクマ・履歴はこの関数の結果をそのまま表示・保存する。
 *
 * - チップの連結は #120 の生成時と同じ（weight 1 は括弧なし、それ以外は
 *   `(text:1.25)`。チップ間は半角スペース 1 つ）。
 * - 直接編集の本文は改行・空行をそのまま返す（trim しない）。
 * - ネガティブは従来どおり別の文字列として返し、Rust 側が末尾へ `Avoid:` を付ける。
 */
import { formatPromptWeight, type PromptComposition } from './composition'

/** 生成履歴・ブクマに残す編集モード。 */
export type PromptMode = 'chips' | 'manual'

/** チップ 1 列を 1 本の文字列にする（#120 の `composePromptText` と同じ規則）。 */
export function composeChipsPrompt(
  chips: readonly { text: string; weight: number }[],
  separator = ' ',
): string {
  return chips
    .map((chip) =>
      chip.weight === 1 ? chip.text : `(${chip.text}:${formatPromptWeight(chip.weight)})`,
    )
    .join(separator)
}

/** 構成から生成に使うポジティブ本文を決める（唯一の入口）。 */
export function effectivePositivePrompt(composition: PromptComposition): string {
  if (composition.manual) return composition.raw
  return composeChipsPrompt(composition.adopted, ' ')
}

/** ネガティブは従来どおりチップから組み立てる（モードに依存しない）。 */
export function effectiveNegativePrompt(composition: PromptComposition): string {
  return composeChipsPrompt(composition.negative, ', ')
}

/** この構成がどちらのモードで生成されるか。 */
export function promptModeOf(composition: PromptComposition): PromptMode {
  return composition.manual ? 'manual' : 'chips'
}

/**
 * 直接編集した本文を、チップから作り直した本文で上書きするときの初期値。
 * 生成される文字列と一致させる（改行は入れない）。
 */
export function regenerateRawFromChips(composition: PromptComposition): string {
  return composeChipsPrompt(composition.adopted, ' ')
}

/**
 * トークン数の目安。CJK は 1 文字 1 トークン、英数字は 4 文字 1 トークンとして数える。
 * 正確な値ではなく、長すぎるかを判断するための表示用。
 */
export function estimatePromptTokens(text: string): number {
  if (!text) return 0
  const cjk = text.match(/[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/g) ?? []
  const rest = text.replace(/[\u3000-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/g, ' ')
  const latinChars = rest.replace(/\s+/g, '').length
  return cjk.length + Math.ceil(latinChars / 4)
}
