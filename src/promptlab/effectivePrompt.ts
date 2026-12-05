/**
 * #203: 最終プロンプトを組み立てる純関数。
 *
 * チップから生成用のポジティブ / ネガティブを作り、画面に出す「最終プロンプト」
 * までを 1 か所で決める。生成・プレビュー・コピーはすべてこの関数の結果を使い、
 * 呼び出し側で文字列を連結しない。
 *
 * - チップの連結は #120 の生成時と同じ（weight 1 は括弧なし、それ以外は
 *   `(text:1.25)`。チップ間は半角スペース 1 つ）。
 * - ネガティブは従来どおり末尾へ `Avoid:` で付加する（Rust 側の
 *   `prompt_with_negative` と同じ形）。
 * - 生テキストは「逃げ道」として別に渡せるが、この関数はチップだけを見る。
 *   生テキストで生成してもチップ（構成）は書き換えない。
 */
import { formatPromptWeight, type PromptComposition } from './composition'
import { effectivePromptText } from './blocks'
import { dialoguePromptText } from './dialogue'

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

/**
 * 生成に渡すポジティブ本文（有効なブロック、無ければチップから組み立てる）。
 * #206: セリフは本文の末尾へ時刻順に付加する（視覚ブロックには混ぜない）。
 */
export function effectivePositivePrompt(composition: PromptComposition): string {
  const body = composition.blocks
    ? effectivePromptText(composition.blocks)
    : composeChipsPrompt(composition.adopted, ' ')
  const dialogue = dialoguePromptText(composition.dialogue ?? [])
  return [body, dialogue].filter((part) => part.trim().length > 0).join('\n')
}

/** 生成に渡すネガティブ本文（チップから組み立てる）。 */
export function effectiveNegativePrompt(composition: PromptComposition): string {
  return composeChipsPrompt(composition.negative, ', ')
}

/**
 * 画面に出す最終プロンプト。ネガティブが無ければポジティブだけ。
 * Rust の `prompt_with_negative` と同じく `\nAvoid: ...` を付ける。
 */
export function finalPromptText(positive: string, negative: string): string {
  const body = positive.trim()
  const avoid = negative.trim()
  return avoid ? `${body}\nAvoid: ${avoid}` : body
}

export type EffectivePrompt = {
  /** ComfyUI へ渡すポジティブ本文。 */
  positive: string
  /** `Avoid:` を除いたネガティブ本文。 */
  negative: string
  /** コピー・プレビュー用（ネガティブを含む最終形）。 */
  text: string
}

/** 構成から最終プロンプトを組み立てる（唯一の入口）。 */
export function buildEffectivePrompt(composition: PromptComposition): EffectivePrompt {
  const positive = effectivePositivePrompt(composition)
  const negative = effectiveNegativePrompt(composition)
  return { positive, negative, text: finalPromptText(positive, negative) }
}
