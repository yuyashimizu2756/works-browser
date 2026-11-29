/**
 * #53: サムネイルを非表示のままバックグラウンド生成している間の、
 * 小さな進捗表示（`⟳ サムネ 45 / 361`）のための純粋ロジック。
 *
 * - 画像は一切扱わない（#22）。数字とツールチップの文字だけを組み立てる。
 * - データは既存の `thumb_status` と `thumbs://progress` だけを使う。
 * - 生成中以外・対象 0 件のときは `null` を返し、DOM を出さない。
 */
import type { ThumbProgress, ThumbStatusInfo } from '../api'
import { formatCount } from './format'

/**
 * アイドル中も `thumb_status` を見に行く間隔。
 *
 * バックグラウンド生成は走査完了後に始まるため、開始時にはイベントが来ない。
 * イベントだけでは開始を拾えないので、低頻度（5 秒）で確認する（#53）。
 */
export const THUMB_POLL_INTERVAL_MS = 5000

/**
 * ウィンドウが非アクティブ（`document.visibilityState === 'hidden'`）のときの間隔。
 *
 * 負荷を増やさないよう 30 秒まで延ばす（停止はしない。戻ってきたときに
 * 次のポーリングで追いつく）。
 */
export const THUMB_POLL_HIDDEN_INTERVAL_MS = 30000

export type ThumbPollVisibility = 'visible' | 'hidden'

/** ウィンドウの可視状態に応じたポーリング間隔。 */
export function thumbPollInterval(visibility: ThumbPollVisibility): number {
  return visibility === 'hidden' ? THUMB_POLL_HIDDEN_INTERVAL_MS : THUMB_POLL_INTERVAL_MS
}

/**
 * インジケータを出す状態か。
 *
 * `generating` は `thumb_status` の値、`progress` は最後に届いたイベント。
 * 生成が終わると `thumb_status` が `generating: false` を返し、`progress` は
 * 呼び出し側で捨てるため、どちらも無くなった時点で消える。
 */
export function thumbActivityActive(input: {
  generating: boolean
  progress: ThumbProgress | null
}): boolean {
  return input.generating || input.progress !== null
}

/**
 * 表示する「処理済み / 対象」。
 *
 * 実行中はイベントの `done / total`（その回の対象件数）を優先する。
 * イベントがまだ来ていない開始直後は、`thumb_status` の未生成件数を
 * 対象件数の代わりにする（処理済みは 0）。
 */
export function thumbActivityCounts(
  status: Pick<ThumbStatusInfo, 'queue'>,
  progress: ThumbProgress | null,
): { done: number; total: number } {
  if (progress) return { done: progress.done, total: progress.total }
  return { done: 0, total: status.queue.pending }
}

/**
 * ヘッダーに出す短いラベル。対象 0 件なら `null`（DOM を出さない）。
 *
 * 例: `サムネ 45 / 361`
 */
export function thumbActivityLabel(done: number, total: number): string | null {
  if (!Number.isFinite(total) || total <= 0) return null
  return `サムネ ${formatCount(Math.max(0, done))} / ${formatCount(total)}`
}

/**
 * ツールチップの内訳。未生成・生成中・失敗・並列数を文字で示す。
 */
export function thumbActivityTooltip(input: {
  done: number
  total: number
  pending: number
  inFlight: number
  failed: number
  parallelism: number
}): string {
  return [
    `サムネイルを生成中: ${formatCount(Math.max(0, input.done))} / ${formatCount(input.total)}`,
    `未生成 ${formatCount(input.pending)} / 生成中 ${formatCount(input.inFlight)} / 失敗 ${formatCount(input.failed)}`,
    `並列 ${input.parallelism}`,
  ].join('\n')
}
