/**
 * #82: 再生できない動画の案内（HEVC / H.264 / 不明）の出し分け。
 */
import { describe, expect, it } from 'vitest'
import {
  canConvertToH264,
  codecLabel,
  convertProgressText,
  isH264,
  isHevc,
  playbackReason,
} from '../src/lib/mediaCodec'
import type { MediaProbe } from '../src/lib/mediaCodec'

function probe(video: string | null, audio: string | null = 'aac'): MediaProbe {
  return {
    container: 'mov,mp4,m4a,3gp,3g2,mj2',
    video_codec: video,
    audio_codec: audio,
    duration_ms: 88_860,
  }
}

describe('#82 コーデック判定', () => {
  it('HEVC（hevc / hvc1 / h265）を判定する', () => {
    for (const codec of ['hevc', 'HEVC', 'hvc1', 'hev1', 'h265']) {
      expect(isHevc(codec)).toBe(true)
      expect(isH264(codec)).toBe(false)
    }
  })

  it('H.264（h264 / avc1）を判定する', () => {
    for (const codec of ['h264', 'H.264', 'avc1', 'avc3']) {
      expect(isH264(codec)).toBe(true)
      expect(isHevc(codec)).toBe(false)
    }
  })

  it('表示用の名前を返し、知らない名前はそのまま使う', () => {
    expect(codecLabel('hevc')).toBe('HEVC（H.265）')
    expect(codecLabel('h264')).toBe('H.264')
    expect(codecLabel('vp9')).toBe('VP9')
    expect(codecLabel('mystery')).toBe('MYSTERY')
    expect(codecLabel(null)).toBeNull()
  })
})

describe('#82 ライトボックスに残す案内', () => {
  it('HEVC は理由と H.264 への変換を案内する', () => {
    expect(playbackReason(probe('hevc'))).toBe(
      'この動画は HEVC（H.265）のため再生できません。H.264 に変換すると見られる場合があります。',
    )
  })

  it('判別できないときは「コーデック: 不明」を出す', () => {
    expect(playbackReason(null)).toBe('この動画を再生できません（コーデック: 不明）。')
    expect(playbackReason(probe(null))).toBe(
      'この動画を再生できません（コーデック: 不明）。',
    )
  })

  it('H.264 では HEVC の案内を出さない（従来どおりの表示）', () => {
    const message = playbackReason(probe('h264'))
    expect(message).toBe('この動画を再生できません（コーデック: H.264）。')
    expect(message).not.toContain('HEVC')
  })

  it('その他のコーデックは判別できた名前を出す', () => {
    expect(playbackReason(probe('vp9'))).toBe(
      'この動画を再生できません（コーデック: VP9）。',
    )
  })
})

describe('#82 変換ボタンの出し分け（#86 で全ケースに）', () => {
  it('再生に失敗したら、コーデックが何であっても変換できる', () => {
    expect(canConvertToH264(probe('hevc'))).toBe(true)
    expect(canConvertToH264(probe(null))).toBe(true)
    expect(canConvertToH264(null)).toBe(true)
    expect(canConvertToH264(probe('vp9'))).toBe(true)
    // H.264-in-MKV のような「コーデックは対応だがコンテナで再生できない」場合も
    expect(canConvertToH264(probe('h264'))).toBe(true)
  })
})

describe('#82 変換の進捗表示', () => {
  it('0% はスピナーだけ、途中はパーセントを出す', () => {
    expect(convertProgressText(0)).toBe('変換中…')
    expect(convertProgressText(42.4)).toBe('変換中… 42%')
    expect(convertProgressText(100)).toBe('変換中… 100%')
    expect(convertProgressText(130)).toBe('変換中… 100%')
  })
})
