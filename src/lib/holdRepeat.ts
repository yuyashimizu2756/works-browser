/**
 * #86: キー長押しのリピート間隔（純粋関数）。
 *
 * ライトボックスの ← / →（画像）と Shift+← / →（動画）、グリッドの矢印は
 * 押している間だけ自前のタイマーで連続移動する。OS のキーリピートは環境で
 * 速度が違うため使わず、ここで決めた間隔（最初 300ms・以降 80ms）を共有する。
 */

/** 押し始めから最初の自動移動までの待ち時間（ms）。 */
export const HOLD_INITIAL_MS = 300

/** 2 回目以降の自動移動の間隔（ms）。 */
export const HOLD_REPEAT_MS = 80

/**
 * 押し始めから `repeatCount` 回目の自動移動までに待つ時間。
 *
 * `repeatCount === 0` が最初の 1 回（300ms）、1 以上は以降の間隔（80ms）。
 * 単発の押下はキーダウン時の 1 回だけで、タイマーが動く前にキーアップする。
 */
export function holdDelayMs(
  repeatCount: number,
  initialMs: number = HOLD_INITIAL_MS,
  repeatMs: number = HOLD_REPEAT_MS,
): number {
  if (!Number.isFinite(repeatCount) || repeatCount <= 0) return initialMs
  return repeatMs
}
