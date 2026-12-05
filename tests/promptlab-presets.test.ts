import { describe, expect, it } from 'vitest'
import type { GenPreset, TemplateEntry } from '../src/api'
import {
  activePresets,
  duplicatePreset,
  duplicatePresetName,
  findPreset,
  presetSettingsPatch,
  presetSummary,
  presetTemplateName,
  presetTemplatePath,
  presetToH3Params,
  restorePreset,
  softDeletePreset,
  upsertPreset,
} from '../src/promptlab/presets'

function preset(overrides: Partial<GenPreset> = {}): GenPreset {
  return {
    name: '標準',
    width: 768,
    height: 1024,
    frames: 240,
    steps: 4,
    lora: '',
    refs: [],
    template: '03_10eros_full',
    deleted: false,
    ...overrides,
  }
}

function template(name: string, label = name): TemplateEntry {
  return {
    name,
    label,
    tags: [],
    note: '',
    samples: [],
    path: `X:\\templates\\${name}.json`,
    group: 'root',
    meta_found: false,
    warning: null,
  }
}

describe('生成プリセット（#167）', () => {
  it('プリセット → 生成パラメータ（範囲外は丸める）', () => {
    expect(presetToH3Params(preset())).toEqual({
      width: 768,
      height: 1024,
      frames: 240,
      steps: 4,
    })
    expect(
      presetToH3Params(preset({ width: 10, height: 99_999, frames: 0, steps: 1_000 })),
    ).toEqual({ width: 64, height: 4_096, frames: 1, steps: 100 })
  })

  it('削除済みは選択肢から外すが、名前では引ける', () => {
    const list = [preset(), preset({ name: 'notice', deleted: true })]
    expect(activePresets(list).map((item) => item.name)).toEqual(['標準'])
    expect(findPreset(list, 'notice')?.deleted).toBe(true)
    expect(findPreset(list, 'missing')).toBeUndefined()
    expect(findPreset(list, '')).toBeUndefined()
  })

  it('テンプレ名を一覧の名前・label・パスで解決する', () => {
    const entries = [template('03_10eros_full', '標準セット'), template('01_dasiwa_turbo')]
    expect(presetTemplatePath(preset(), entries)).toBe(entries[0].path)
    expect(presetTemplatePath(preset({ template: '標準セット' }), entries)).toBe(entries[0].path)
    expect(presetTemplatePath(preset({ template: entries[1].path }), entries)).toBe(entries[1].path)
    expect(presetTemplatePath(preset({ template: '' }), entries)).toBeNull()
    expect(presetTemplatePath(preset({ template: 'unknown' }), entries)).toBeNull()
  })

  it('一覧が空でも古い実パスはそのまま使う', () => {
    expect(presetTemplatePath(preset({ template: 'X:\\templates\\h3.json' }), [])).toBe(
      'X:\\templates\\h3.json',
    )
  })

  it('パスから保存するテンプレ名を作る（一覧優先・無ければファイル名）', () => {
    const entries = [template('03_10eros_full')]
    expect(presetTemplateName(entries[0].path, entries)).toBe('03_10eros_full')
    expect(presetTemplateName('X:\\templates\\advanced\\cover.json', entries)).toBe('cover')
    expect(presetTemplateName('', entries)).toBe('')
  })

  it('選択時の設定差分に参照・テンプレ・最後の名前を入れる', () => {
    const entries = [template('03_10eros_full')]
    expect(
      presetSettingsPatch(preset({ refs: ['ref1.png', 'ref2.png', 'ref3.png'] }), entries),
    ).toEqual({
      comfy_ref_image: 'ref1.png',
      comfy_ref_image2: 'ref2.png',
      comfy_template_path: entries[0].path,
      last_gen_preset: '標準',
    })
    // 参照なしは空にして、前の設定を引きずらない。
    expect(presetSettingsPatch(preset({ template: '' }), entries)).toEqual({
      comfy_ref_image: '',
      comfy_ref_image2: '',
      last_gen_preset: '標準',
    })
  })

  it('要約はサイズ・尺・steps・テンプレ・LoRA・参照を並べる', () => {
    expect(presetSummary(preset())).toBe('768×1024 · 240f · 4 steps · テンプレ 03_10eros_full')
    expect(
      presetSummary(
        preset({ template: '', lora: 'detail_x', refs: ['a.png', 'b.png'] }),
      ),
    ).toBe('768×1024 · 240f · 4 steps · LoRA detail_x · 参照 2 枚')
  })

  it('保存は同名を上書きし、論理削除を復活させる', () => {
    const list = [preset(), preset({ name: 'notice', deleted: true })]
    const updated = upsertPreset(list, preset({ width: 1_024 }))
    expect(updated).toHaveLength(2)
    expect(updated[0].width).toBe(1_024)
    expect(upsertPreset(list, preset({ name: 'notice', width: 576 }))[1]).toMatchObject({
      name: 'notice',
      deleted: false,
      width: 576,
    })
    expect(upsertPreset(list, preset({ name: 'new' }))).toHaveLength(3)
  })

  it('複製名は重ならない（元の配列は変えない）', () => {
    expect(duplicatePresetName('標準', ['標準'])).toBe('標準 のコピー')
    expect(duplicatePresetName('標準', ['標準', '標準 のコピー'])).toBe('標準 のコピー 2')

    const list = [preset()]
    const { presets: next, created } = duplicatePreset(list, '標準')
    expect(created?.name).toBe('標準 のコピー')
    expect(created?.deleted).toBe(false)
    expect(next).toHaveLength(2)
    expect(list).toHaveLength(1)
    expect(duplicatePreset(list, 'missing').created).toBeNull()
  })

  it('削除は対象だけ論理削除し、復元できる', () => {
    const list = [preset(), preset({ name: 'notice' })]
    const deleted = softDeletePreset(list, '標準')
    expect(deleted[0].deleted).toBe(true)
    expect(deleted[1].deleted).toBe(false)
    expect(list[0].deleted).toBe(false)
    expect(restorePreset(deleted, '標準')[0].deleted).toBe(false)
  })
})
