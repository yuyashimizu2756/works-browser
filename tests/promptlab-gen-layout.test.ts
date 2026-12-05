/**
 * #180: 生成パネルの折りたたみとヘッダー要約。
 *
 * - 初回（保存無し）は閉じている
 * - 壊れた保存値・欠けたキー・真偽値以外は閉じる
 * - 開閉を保存し、読み直せる
 * - ヘッダーの 1 行要約
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  GEN_SECTIONS_STORAGE_KEY,
  closedGenSections,
  genPresetSummary,
  genRefsSummary,
  parseGenSections,
  readGenSections,
  saveGenSections,
  serializeGenSections,
  toggleGenSection,
} from '../src/promptlab/genLayout'

beforeEach(() => {
  window.localStorage.clear()
})

describe('#180 設定アコーディオンの開閉', () => {
  it('初回はすべて閉じている', () => {
    expect(readGenSections()).toEqual({ presets: false, refs: false })
    expect(parseGenSections(null)).toEqual(closedGenSections())
    expect(parseGenSections('')).toEqual(closedGenSections())
  })

  it('保存値を読み、欠けたキー・真偽値以外は閉じる', () => {
    expect(parseGenSections('{"presets":true,"refs":false}')).toEqual({
      presets: true,
      refs: false,
    })
    expect(parseGenSections('{"presets":true}')).toEqual({ presets: true, refs: false })
    expect(parseGenSections('{"presets":"yes","refs":1}')).toEqual(closedGenSections())
    expect(parseGenSections('{')).toEqual(closedGenSections())
    expect(parseGenSections('[]')).toEqual(closedGenSections())
  })

  it('開閉を保存して読み直せる', () => {
    saveGenSections({ presets: true, refs: false })
    expect(window.localStorage.getItem(GEN_SECTIONS_STORAGE_KEY)).toBe(
      serializeGenSections({ presets: true, refs: false }),
    )
    expect(readGenSections()).toEqual({ presets: true, refs: false })
  })

  it('toggle は指定した 1 つだけを反転する', () => {
    const opened = toggleGenSection(closedGenSections(), 'refs')
    expect(opened).toEqual({ presets: false, refs: true })
    expect(toggleGenSection(opened, 'presets')).toEqual({ presets: true, refs: true })
    expect(toggleGenSection(opened, 'refs')).toEqual(closedGenSections())
  })
})

describe('#180 ヘッダーの要約', () => {
  it('プリセット名と生成パラメータを 1 行にする', () => {
    expect(
      genPresetSummary({
        presetName: '標準',
        width: 768,
        height: 1024,
        frames: 240,
        steps: 4,
      }),
    ).toBe('標準 768×1024 / 240f / 4 steps')
    expect(
      genPresetSummary({ presetName: ' ', width: 576, height: 864, frames: 124, steps: 4 }),
    ).toBe('カスタム 576×864 / 124f / 4 steps')
  })

  it('参照枚数に LoRA とテンプレを足す（未設定は省く）', () => {
    expect(genRefsSummary({ filled: 2, total: 3, lora: '', template: '' })).toBe('参照 2/3 枚')
    expect(
      genRefsSummary({
        filled: 1,
        total: 2,
        lora: 'detail_x.safetensors',
        template: '標準セット',
      }),
    ).toBe('参照 1/2 枚 · LoRA detail_x.safetensors · テンプレ 標準セット')
  })
})
