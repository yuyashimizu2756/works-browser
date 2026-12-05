/**
 * #178: 再生失敗の理由づくり（純粋関数）。
 */
import { describe, expect, it } from 'vitest'
import {
  clipFailureFromMedia,
  clipFailureWithStatus,
  isAutoplayBlocked,
  mediaErrorLabel,
} from '../src/promptlab/clipFailure'

describe('#178 clipFailure', () => {
  it('MediaError.code を表示名にする', () => {
    expect(mediaErrorLabel(1)).toContain('ABORTED')
    expect(mediaErrorLabel(2)).toContain('NETWORK')
    expect(mediaErrorLabel(3)).toContain('DECODE')
    expect(mediaErrorLabel(4)).toContain('SRC_NOT_SUPPORTED')
    expect(mediaErrorLabel(null)).toContain('読み込めませんでした')
  })

  it('デコード系のエラーにはコーデックの補足を付ける', () => {
    expect(clipFailureFromMedia(4).hint).toContain('HEVC')
    expect(clipFailureFromMedia(2).hint).toBeNull()
  })

  it('配信できないときはサーバの理由と HTTP ステータスを優先する', () => {
    const failure = clipFailureWithStatus(clipFailureFromMedia(4), {
      status: 403,
      message: 'プロンプトのフォルダの外は配信できません',
      bytes: 0,
      mime: 'application/octet-stream',
      playable: false,
    })
    expect(failure.status).toBe(403)
    expect(failure.reason).toBe('プロンプトのフォルダの外は配信できません')
    expect(failure.hint).toContain('HTTP 403')
  })

  it('配信は正常なら形式（コーデック / CSP）を疑う補足にする', () => {
    const failure = clipFailureWithStatus(clipFailureFromMedia(4), {
      status: 200,
      message: '再生できます',
      bytes: 10,
      mime: 'video/mp4',
      playable: true,
    })
    expect(failure.status).toBe(200)
    expect(failure.reason).toContain('SRC_NOT_SUPPORTED')
    expect(failure.hint).toContain('HTTP 200')
  })

  it('調査結果が無ければそのまま返す', () => {
    const failure = clipFailureFromMedia(2)
    expect(clipFailureWithStatus(failure, null)).toEqual(failure)
  })

  it('NotAllowedError だけを自動再生ブロックとみなす', () => {
    expect(isAutoplayBlocked({ name: 'NotAllowedError' })).toBe(true)
    expect(isAutoplayBlocked(new Error('other'))).toBe(false)
    expect(isAutoplayBlocked(null)).toBe(false)
    expect(isAutoplayBlocked('NotAllowedError')).toBe(false)
  })
})
