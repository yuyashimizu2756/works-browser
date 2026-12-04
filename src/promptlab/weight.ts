/**
 * #120: weight の生成用変換（純関数）。
 *
 * プロトタイプ `prototype/public/app.js` の `wrapWeight` / `buildPositive` と
 * 同じ結果になることが完了条件なので、丸めや空白の畳み方もそのまま写している。
 * weight の範囲・正規化は #122 の `composition.ts` を正とする。
 *
 * - 1.00 は括弧を付けない（`Math.abs(w - 1) < 0.001`）
 * - それ以外は `(text:1.25)`。小数は常に 2 桁（`toFixed(2)`）
 * - テキスト中の `\` `(` `)` はバックスラッシュでエスケープする
 */

/** スライダーの刻み（composition.ts の 0.5–1.5 に合わせる）。 */
export const WEIGHT_STEP = 0.05

/** 生成プロンプトへ埋め込む前に、括弧とバックスラッシュをエスケープする。 */
export function escapePromptText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

/**
 * 1 チップ分の生成用テキスト。
 *
 * 元のプロトタイプと同じく、weight が 1 でも括弧だけはエスケープする。
 * 数値でない weight は 1 として扱う（`Number(w) || 1`）。
 */
export function wrapWeight(chip: { text: string; weight: number }): string {
  const text = escapePromptText(chip.text)
  const weight = Number(chip.weight) || 1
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
