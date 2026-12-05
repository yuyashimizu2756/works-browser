/**
 * #168: 参照スロットの純粋なヘルパー。
 *
 * - テンプレートの LoadImage 数に合わせて 1〜3 枚を出す
 * - 2 枚テンプレで 3 枚目を出さない
 * - 3 枚目以降はテンプレート固定（差し替え不可）
 * - 設定の参照 → テンプレートの値の順で「実際に使われる名前」を出す
 */
import { describe, expect, it } from 'vitest'
import type { AppConfig, RefImage, TemplateRefInfo } from '../src/api'
import {
  buildRefSlots,
  filterRefImages,
  findRefImage,
  recentRefNames,
  refDisplayName,
  refSizeLabel,
  refSlotsNote,
} from '../src/promptlab/refSlots'

function template(images: (string | null)[]): TemplateRefInfo {
  return {
    template: 'X:/templates/h3.json',
    template_name: 'h3',
    slots: images.map((image, index) => ({
      node_id: String(20 + index),
      image,
      editable: index < 2,
    })),
    warning: null,
  }
}

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    view_mode: 'works',
    thumbnails_visible: false,
    shield_hotkey: 'Ctrl+Shift+P',
    shield_hold_ms: 1000,
    shield_start_hidden: false,
    shield_appearance: 'files',
    exclude_patterns: [],
    ffmpeg_path: '',
    thumb_quality: 75,
    thumb_cache_limit_mb: 512,
    thumb_background: true,
    remember_volume: false,
    show_intermediate_files: false,
    comfy_url: 'http://127.0.0.1:8188',
    comfy_workflows_dir: '',
    comfy_output_dir: '',
    comfy_batch_name: '',
    output_layout: 'batch',
    comfy_template_path: '',
    comfy_template_dir: '',
    comfy_ref_image: '',
    comfy_ref_image2: '',
    comfy_input_dir: '',
    comfy_demo: true,
    last_favorite_folder: null,
    prompt_roots: [],
    gen_presets: [],
    last_gen_preset: null,
    ...overrides,
  }
}

const IMAGES: RefImage[] = [
  { name: 'ref1.png', bytes: 2048, modified_ms: 2 },
  { name: 'ref2.png', bytes: 1024, modified_ms: 1 },
]

describe('#168 参照スロットの組み立て', () => {
  it('2 枚構成のテンプレートでは 2 枚だけ出す', () => {
    const slots = buildRefSlots(template(['a.png', 'b.png']), ['ref1.png', 'ref2.png'], IMAGES)
    expect(slots).toHaveLength(2)
    expect(slots.map((slot) => slot.value)).toEqual(['ref1.png', 'ref2.png'])
    expect(slots.every((slot) => slot.editable)).toBe(true)
    expect(slots[0].bytes).toBe(2048)
    expect(slots[1].known).toBe(true)
    expect(refSlotsNote(template(['a.png', 'b.png']), ['ref1.png', 'ref2.png'])).toBeNull()
  })

  it('3 枚目はテンプレート側の固定（差し替えない）', () => {
    const slots = buildRefSlots(
      template(['a.png', 'b.png', 'c.png']),
      ['ref1.png', 'ref2.png'],
    )
    expect(slots).toHaveLength(3)
    expect(slots[2]).toMatchObject({
      value: 'c.png',
      editable: false,
      fixed: true,
      source: 'template',
    })
    expect(refSlotsNote(template(['a.png', 'b.png', 'c.png']), [])).toContain('3 枚目')
  })

  it('テンプレートが未確認なら 2 枚を差し替え可能で出す', () => {
    const slots = buildRefSlots(null, ['ref1.png', ''])
    expect(slots).toHaveLength(2)
    expect(slots[0].source).toBe('setting')
    expect(slots[1].source).toBe('empty')
    expect(slots[1].value).toBe('')
    expect(slots[0].known).toBeNull()
    expect(slots[0].editable).toBe(true)
  })

  it('設定が空ならテンプレートの値を「テンプレの値」として出す', () => {
    const slots = buildRefSlots(template(['a.png', 'b.png']), ['', ''])
    expect(slots.map((slot) => slot.value)).toEqual(['a.png', 'b.png'])
    expect(slots.map((slot) => slot.source)).toEqual(['template', 'template'])
  })

  it('1 枚構成で 2 枚目を設定していたら注意する', () => {
    const slots = buildRefSlots(template(['a.png']), ['ref1.png', 'ref2.png'])
    expect(slots).toHaveLength(1)
    expect(refSlotsNote(template(['a.png']), ['ref1.png', 'ref2.png'])).toContain(
      '1 枚参照',
    )
  })

  it('テンプレートの警告はそのまま出す', () => {
    const broken: TemplateRefInfo = { ...template([]), warning: 'テンプレートを読めません' }
    expect(refSlotsNote(broken, [])).toBe('テンプレートを読めません')
    expect(buildRefSlots(broken, ['ref1.png'])).toHaveLength(2)
  })
})

describe('#168 参照画像の一覧ヘルパー', () => {
  it('名前で探す（大文字小文字を無視）', () => {
    expect(findRefImage(IMAGES, 'REF1.PNG')?.bytes).toBe(2048)
    expect(findRefImage(IMAGES, 'missing.png')).toBeUndefined()
  })

  it('最近使った参照は現在値 → プリセットの順で重複を除く', () => {
    const names = recentRefNames(
      config({
        comfy_ref_image: 'used.png',
        gen_presets: [
          {
            name: 'A',
            width: 576,
            height: 864,
            frames: 124,
            steps: 4,
            lora: '',
            refs: ['used.png', 'preset.png'],
            template: '',
            deleted: false,
          },
          {
            name: 'B',
            width: 576,
            height: 864,
            frames: 124,
            steps: 4,
            lora: '',
            refs: ['deleted.png'],
            template: '',
            deleted: true,
          },
        ],
      }),
      ['take.png', 'USED.PNG'],
    )
    // 2 枚目のスロットが空なので、現在値 → プリセット → 追加分の順。
    expect(names).toEqual(['used.png', 'preset.png', 'take.png'])
  })

  it('検索は名前の部分一致で絞る', () => {
    expect(filterRefImages(IMAGES, 'ref2').map((image) => image.name)).toEqual(['ref2.png'])
    expect(filterRefImages(IMAGES, '')).toHaveLength(2)
  })

  it('表示名はファイル名だけ・サイズは整形する', () => {
    expect(refDisplayName('sub/ref1.png')).toBe('ref1.png')
    expect(refDisplayName('')).toBe('未設定')
    expect(refSizeLabel(2048)).toBe('2.0 KB')
    expect(refSizeLabel(null)).toBe('—')
  })
})
