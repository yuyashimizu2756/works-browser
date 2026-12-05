/**
 * #167: 生成プリセットの純粋なヘルパー。
 *
 * プリセット → 生成パラメータ（幅・高さ・frames・steps）の反映、テンプレ名の
 * 解決（#137 / #139 の一覧と突き合わせる）、保存・複製・論理削除の配列操作を持つ。
 * 設定の保存（`updateSettings`）は呼び出さないので、`tests/promptlab-presets.test.ts`
 * から直接叩ける。
 */
import type { GenPreset, SettingsPatch, TemplateEntry } from '../api'
import { templatePathEquals, templateStemFromPath } from './templates'

/** H3 の入力範囲（Rust 側 `h3::clamp_range` と同じ）。 */
export const PRESET_WIDTH_MIN = 64
export const PRESET_WIDTH_MAX = 4_096
export const PRESET_FRAMES_MIN = 1
export const PRESET_FRAMES_MAX = 1_000
export const PRESET_STEPS_MIN = 1
export const PRESET_STEPS_MAX = 100

/**
 * #167: 同梱する初期プリセット（Rust 側 `config::GenPreset::defaults` と同じ）。
 *
 * 設定が読めない（headless / 初回起動前）ときの表示用。
 */
export const DEFAULT_GEN_PRESETS: readonly GenPreset[] = [
  {
    name: '標準',
    width: 768,
    height: 1024,
    frames: 240,
    steps: 4,
    lora: '',
    refs: [],
    template: '03_10eros_full',
    deleted: false,
  },
  {
    name: 'notice',
    width: 576,
    height: 1024,
    frames: 240,
    steps: 4,
    lora: '',
    refs: [],
    template: '01_dasiwa_turbo',
    deleted: false,
  },
]

/** プリセットが持つ H3 の生成パラメータ。 */
export type PresetH3Params = {
  width: number
  height: number
  frames: number
  steps: number
}

/** 削除済みを除いた一覧（選択肢に出すのはこちら）。 */
export function activePresets(presets: readonly GenPreset[]): GenPreset[] {
  return presets.filter((preset) => !preset.deleted)
}

/** 名前（完全一致）で探す。削除済みも返す（最後に使った名前の解決用）。 */
export function findPreset(
  presets: readonly GenPreset[],
  name: string | null | undefined,
): GenPreset | undefined {
  const wanted = name?.trim()
  if (!wanted) return undefined
  return presets.find((preset) => preset.name === wanted)
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

/**
 * プリセット → 生成パラメータ。
 *
 * 壊れた設定（範囲外）でも生成時に弾かれないよう、H3 と同じ範囲へ丸める。
 */
export function presetToH3Params(preset: GenPreset): PresetH3Params {
  return {
    width: clampInt(preset.width, PRESET_WIDTH_MIN, PRESET_WIDTH_MAX),
    height: clampInt(preset.height, PRESET_WIDTH_MIN, PRESET_WIDTH_MAX),
    frames: clampInt(preset.frames, PRESET_FRAMES_MIN, PRESET_FRAMES_MAX),
    steps: clampInt(preset.steps, PRESET_STEPS_MIN, PRESET_STEPS_MAX),
  }
}

/** パスらしき文字列か（古いプリセットが実パスを持つ場合の後方互換）。 */
function looksLikePath(value: string): boolean {
  return /[\\/]/.test(value) || /\.json$/i.test(value)
}

/**
 * プリセットのテンプレ名 → 実パス。
 *
 * テンプレ一覧（`comfy_template_dir`）の名前・label・パスと照合する。
 * 見つからない（置き場未設定など）なら `null`。パスらしき文字列は
 * そのまま返す（一覧が空でも選択を失わないため）。
 */
export function presetTemplatePath(
  preset: GenPreset,
  entries: readonly TemplateEntry[],
): string | null {
  const wanted = preset.template.trim()
  if (!wanted) return null
  const byName = entries.find(
    (entry) => entry.name.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
  )
  if (byName) return byName.path
  const byLabel = entries.find(
    (entry) => entry.label.toLocaleLowerCase() === wanted.toLocaleLowerCase(),
  )
  if (byLabel) return byLabel.path
  const byPath = entries.find((entry) => templatePathEquals(entry.path, wanted))
  if (byPath) return byPath.path
  return looksLikePath(wanted) ? wanted : null
}

/**
 * テンプレの実パス → プリセットに保存する名前。
 *
 * 一覧にあれば拡張子なしの名前（#137 / #139 と同じ表記）、無ければファイル名。
 */
export function presetTemplateName(
  path: string | null | undefined,
  entries: readonly TemplateEntry[],
): string {
  const trimmed = (path ?? '').trim()
  if (!trimmed) return ''
  const found = entries.find((entry) => templatePathEquals(entry.path, trimmed))
  if (found) return found.name
  return templateStemFromPath(trimmed)
}

/**
 * プリセットを選んだときに保存する設定差分。
 *
 * 解像度・frames・steps はフォームへ、参照画像・テンプレ・最後に使った名前は
 * 設定へ反映する（REAL 生成は設定の参照画像とテンプレを読むため）。
 * テンプレが見つからないときは `comfy_template_path` を触らない。
 */
export function presetSettingsPatch(
  preset: GenPreset,
  entries: readonly TemplateEntry[],
): SettingsPatch {
  const refs = preset.refs
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
  const patch: SettingsPatch = {
    comfy_ref_image: refs[0] ?? '',
    comfy_ref_image2: refs[1] ?? '',
    last_gen_preset: preset.name,
  }
  const templatePath = presetTemplatePath(preset, entries)
  if (templatePath) patch.comfy_template_path = templatePath
  return patch
}

/** 一覧の 1 行に出す要約（例 `768×1024 / 240f / 4 steps · テンプレ 03_10eros_full`）。 */
export function presetSummary(preset: GenPreset): string {
  const params = presetToH3Params(preset)
  const parts = [`${params.width}×${params.height}`, `${params.frames}f`, `${params.steps} steps`]
  const template = preset.template.trim()
  if (template) parts.push(`テンプレ ${template}`)
  const lora = preset.lora.trim()
  if (lora) parts.push(`LoRA ${lora}`)
  const refs = preset.refs.map((value) => value.trim()).filter(Boolean)
  if (refs.length > 0) parts.push(`参照 ${refs.length} 枚`)
  return parts.join(' · ')
}

/**
 * 保存（同じ名前は上書き）。
 *
 * 論理削除済みの名前を保存し直したら復活させる。
 */
export function upsertPreset(presets: readonly GenPreset[], preset: GenPreset): GenPreset[] {
  const next = { ...preset, deleted: false }
  const index = presets.findIndex((item) => item.name === next.name)
  if (index < 0) return [...presets, next]
  return presets.map((item, position) => (position === index ? next : item))
}

/** `base` と重ならない複製名（`base のコピー`、`base のコピー 2` …）。 */
export function duplicatePresetName(base: string, names: readonly string[]): string {
  const taken = new Set(names)
  const stem = `${base} のコピー`
  if (!taken.has(stem)) return stem
  for (let index = 2; index < 1_000; index += 1) {
    const candidate = `${stem} ${index}`
    if (!taken.has(candidate)) return candidate
  }
  return `${stem} ${Date.now()}`
}

/** 複製して末尾に足す。元の名前が無ければ何もしない。 */
export function duplicatePreset(
  presets: readonly GenPreset[],
  name: string,
): { presets: GenPreset[]; created: GenPreset | null } {
  const source = findPreset(presets, name)
  if (!source) return { presets: [...presets], created: null }
  const created: GenPreset = {
    ...source,
    name: duplicatePresetName(
      source.name,
      presets.map((preset) => preset.name),
    ),
    refs: [...source.refs],
    deleted: false,
  }
  return { presets: [...presets, created], created }
}

/** 論理削除。行は残し、`deleted` を立てるだけ。 */
export function softDeletePreset(presets: readonly GenPreset[], name: string): GenPreset[] {
  return presets.map((preset) =>
    preset.name === name ? { ...preset, deleted: true } : preset,
  )
}

/** 論理削除を取り消す（設定画面からの復元用）。 */
export function restorePreset(presets: readonly GenPreset[], name: string): GenPreset[] {
  return presets.map((preset) =>
    preset.name === name ? { ...preset, deleted: false } : preset,
  )
}
