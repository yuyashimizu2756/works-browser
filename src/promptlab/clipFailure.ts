/**
 * #178: 工房のクリップを再生できなかったときの理由。
 *
 * `<video>` の `MediaError` はコード（1〜4）しか持たず、403 / 404 / CSP の
 * 区別が付かない。そこで Rust の `clip_media_status`（`plclip` と同じ判定）を
 * 合わせ、**コード・HTTP ステータス・パス**を画面に出すための値を作る。
 *
 * DOM に依存しない純粋関数だけを置き、単体テストで確認する。
 */
import type { ClipMediaStatus } from '../api'

export type ClipFailure = {
  /** `<video>` の `MediaError.code`（1〜4）。取れなければ null。 */
  mediaCode: number | null
  /** `plclip` の HTTP ステータス。調べられなければ null。 */
  status: number | null
  /** 画面に出す 1 行の理由。 */
  reason: string
  /** 補足（HTTP ステータスの意味・コーデックの当たりなど）。 */
  hint: string | null
}

/** `MediaError.code` の表示名。 */
export function mediaErrorLabel(code: number | null): string {
  switch (code) {
    case 1:
      return '読み込みが中止されました（ABORTED）'
    case 2:
      return '通信エラー（NETWORK）'
    case 3:
      return 'データをデコードできません（DECODE）'
    case 4:
      return 'この形式を再生できません（SRC_NOT_SUPPORTED）'
    default:
      return '動画を読み込めませんでした'
  }
}

/** 再生できなかった直後（HTTP ステータスを調べる前）の値。 */
export function clipFailureFromMedia(code: number | null): ClipFailure {
  const decodeHint =
    code === 3 || code === 4
      ? 'HEVC（H.265）や mkv など、WebView がデコードできない形式の可能性があります。H.264 の mp4 に変換すると再生できます。'
      : null
  return {
    mediaCode: code,
    status: null,
    reason: mediaErrorLabel(code),
    hint: decodeHint,
  }
}

/** `clip_media_status` の結果を足して、配信側の理由を優先する。 */
export function clipFailureWithStatus(
  failure: ClipFailure,
  status: ClipMediaStatus | null | undefined,
): ClipFailure {
  if (!status) return failure
  if (status.playable) {
    return {
      ...failure,
      status: status.status,
      hint:
        status.status === 200
          ? '配信は正常です（HTTP 200）。形式（コーデック）か CSP を確認してください。'
          : failure.hint,
    }
  }
  return {
    ...failure,
    status: status.status,
    reason: status.message || mediaErrorLabel(failure.mediaCode),
    hint: `クリップを配信できません（HTTP ${status.status}）。`,
  }
}

/** 自動再生がブラウザに拒否されたか（ユーザー操作が要る）。 */
export function isAutoplayBlocked(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  return (error as { name?: unknown }).name === 'NotAllowedError'
}
