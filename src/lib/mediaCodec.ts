/**
 * #82: 再生できない動画の理由（コーデック）を文言にする。
 *
 * WebView2（Chromium）は HEVC を標準でデコードできない。`<video>` の error
 * だけでは原因が分からないため、Rust の `probe_media` が返したコーデック名から
 * ライトボックスに残る案内を作る。DOM に依存しない純粋関数だけを置く。
 */

/** Rust 側 `media_probe::MediaProbe` と対応。 */
export type MediaProbe = {
  /** 例 `mov,mp4,m4a,3gp,3g2,mj2`。読めなければ null。 */
  container: string | null
  /** 例 `hevc` / `h264` / `vp9`。 */
  video_codec: string | null
  /** 例 `aac` / `opus`。音声なしなら null。 */
  audio_codec: string | null
  duration_ms: number | null
}

const CODEC_LABELS: Record<string, string> = {
  hevc: 'HEVC（H.265）',
  h265: 'HEVC（H.265）',
  hvc1: 'HEVC（H.265）',
  hev1: 'HEVC（H.265）',
  h264: 'H.264',
  avc1: 'H.264',
  vp8: 'VP8',
  vp9: 'VP9',
  av1: 'AV1',
  mpeg4: 'MPEG-4',
  mpeg2video: 'MPEG-2',
  prores: 'ProRes',
  dvvideo: 'DV',
  theora: 'Theora',
  wmv3: 'WMV',
}

function normalized(codec: string | null | undefined): string {
  // `H.264` のような表記も `h264` と同じに扱う
  return (codec ?? '').trim().toLowerCase().replaceAll('.', '')
}

/** HEVC（H.265）系か。 */
export function isHevc(codec: string | null | undefined): boolean {
  const value = normalized(codec)
  return value === 'hevc' || value === 'h265' || value === 'hvc1' || value === 'hev1'
}

/** H.264（AVC）系か。 */
export function isH264(codec: string | null | undefined): boolean {
  const value = normalized(codec)
  return value === 'h264' || value === 'avc1' || value === 'avc3'
}

/** 表示用のコーデック名。知らない名前はそのまま大文字で返す。 */
export function codecLabel(codec: string | null | undefined): string | null {
  const value = normalized(codec)
  if (!value) return null
  return CODEC_LABELS[value] ?? value.toUpperCase()
}

/**
 * ライトボックスに残す案内。
 *
 * - HEVC: 原因と「H.264 に変換すると見られる」を出す
 * - 判別できない: `（コーデック: 不明）`
 * - それ以外: 判別できたコーデック名を出す（H.264 は従来どおりの表示）
 */
export function playbackReason(probe: MediaProbe | null | undefined): string {
  const codec = probe?.video_codec ?? null
  if (!codec) {
    return 'この動画を再生できません（コーデック: 不明）。'
  }
  if (isHevc(codec)) {
    return 'この動画は HEVC（H.265）のため再生できません。H.264 に変換すると見られます。'
  }
  const label = codecLabel(codec) ?? codec
  return `この動画を再生できません（コーデック: ${label}）。`
}

/**
 * 「H.264 に変換して開く」を出すか。
 *
 * 既に H.264 なら変換しても解決しないので出さない。コーデックが分からない
 * ときは、コンテナ側の問題でも変換で直る可能性があるため出す。
 */
export function canConvertToH264(probe: MediaProbe | null | undefined): boolean {
  const codec = probe?.video_codec ?? null
  if (!codec) return true
  return !isH264(codec)
}

/** 変換中の表示（尺が読めなくて 0% のままならスピナーだけにする）。 */
export function convertProgressText(percent: number): string {
  const value = Math.round(Math.min(100, Math.max(0, percent)))
  return value > 0 ? `変換中… ${value}%` : '変換中…'
}
