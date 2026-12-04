/**
 * #120: weight の変換（純関数）。
 *
 * プロトタイプ `prototype/public/app.js` の `wrapWeight` / `buildPositive` と
 * 同じ結果になることが完了条件なので、丸めや空白の畳み方もそのまま写している。
 *
 * - 1.00 は括弧を付けない（`Math.abs(w - 1) < 0.001`）
 * - それ以外は `(text:1.25)`。小数は常に 2 桁（`toFixed(2)`）
 * - テキスト中の `\` `(` `)` はバックスラッシュでエスケープする
 */

/** スライダーの下限（issue #120 は 0.5–1.5）。 */
export const MIN_WEIGHT = 0.5
/** スライダーの上限。 */
export const MAX_WEIGHT = 1.5
/** スライダーの刻み。 */
export const WEIGHT_STEP = 0.05

/** 生成プロンプトへ埋め込む前に、括弧とバックスラッシュをエスケープする。 */
export function escapePromptText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/** 数値でない weight は 1 として扱う（プロトタイプの `Number(w) || 1`）。 */
export function coerceWeight(weight: number): number {
  return Number(weight) || 1
}

/** UI / 保存値の weight を 0.5–1.5 に収める。非数は 1。 */
export function clampWeight(weight: number): number {
  const value = coerceWeight(weight)
  return Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, value))
}

/**
 * 1 チップ分の生成用テキスト。
 *
 * 元のプロトタイプと同じく、weight が 1 でも括弧だけはエスケープする。
 */
export function wrapWeight(chip: { text: string; weight: number }): string {
  const text = escapePromptText(chip.text)
  const weight = coerceWeight(chip.weight)
  return Math.abs(weight - 1) < 0.001 ? text : `(${text}:${weight.toFixed(2)})`
}

/**
 * 採用チップ全体を 1 本のプロンプトにする。
 *
 * チップ間は半角スペース 1 つ。空チップがあっても連続空白は 1 つへ畳む
 * （プロトタイプの `.join(" ").replace(/\s+/g, " ").trim()`）。
 */
export function buildPositivePrompt(chips: readonly { text: string; weight: number }[]): string {
  return chips
    .map(wrapWeight)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}
