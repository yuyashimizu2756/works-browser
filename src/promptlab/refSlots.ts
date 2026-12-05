/**
 * #168: 参照スロットの純粋なヘルパー。
 *
 * テンプレートの `LoadImage`（`TemplateRefInfo.slots`）と設定の
 * `comfy_ref_image` / `comfy_ref_image2` から、UI に出すスロットを組み立てる。
 * API や React に依存しないので `tests/promptlab-ref-slots.test.ts` から直接叩ける。
 *
 * - 1〜3 枚を表示する（それ以上は 3 枚目まで）
 * - 先頭 2 枚だけが差し替え可能（Rust の `apply_refs` と同じ）
 * - 3 枚目以降はテンプレート側の固定として読み取り専用にする
 * - 2 枚構成のテンプレートでは 3 枚目を出さない
 */
import type { AppConfig, RefImage, TemplateRefInfo } from '../api'
import { formatBytes } from '../lib/format'
import { fileNameFromPath } from './templates'

/** 画面に出す最大スロット数。 */
export const MAX_REF_SLOTS = 3
/** アプリから差し替えられるスロット数（Rust 側 `apply_refs` と同じ）。 */
export const SETTABLE_REF_SLOTS = 2
/** テンプレートが未確認のときに出すスロット数。 */
const FALLBACK_SLOTS = 2
/** 「最近使った参照」に残す件数。 */
const MAX_RECENT_REFS = 8

export type RefSlotSource = 'setting' | 'template' | 'empty'

/** 画面に出す参照スロット 1 件。 */
export type RefSlot = {
  /** 0 始まり（設定の `comfy_ref_image` = 0）。 */
  index: number
  /** 1 始まり（表示用）。 */
  number: number
  /** 実際に使われる画像名（設定 → テンプレートの値の順）。 */
  value: string
  /** 値の出どころ。 */
  source: RefSlotSource
  /** 差し替えできるか。 */
  editable: boolean
  /** テンプレート側の固定（3 枚目以降）。 */
  fixed: boolean
  /** `ComfyUI/input` の一覧にあるか（一覧を読んでいないときは `null`）。 */
  known: boolean | null
  /** 一覧から引けたバイト数。 */
  bytes: number | null
}

/**
 * テンプレートと設定からスロットを組み立てる。
 *
 * `images` を渡すと、各スロットのサイズと「一覧にあるか」を埋める
 * （未指定ならサイズは `null`）。
 */
export function buildRefSlots(
  template: TemplateRefInfo | null,
  refs: readonly (string | null | undefined)[],
  images?: readonly RefImage[] | null,
): RefSlot[] {
  const templateSlots = template?.slots ?? []
  const templateCount = templateSlots.length
  const count = Math.min(
    MAX_REF_SLOTS,
    Math.max(1, templateCount > 0 ? templateCount : FALLBACK_SLOTS),
  )
  const slots: RefSlot[] = []
  for (let index = 0; index < count; index += 1) {
    if (index < SETTABLE_REF_SLOTS) {
      const setting = (refs[index] ?? '').trim()
      const templateImage = (templateSlots[index]?.image ?? '').trim()
      const value = setting || templateImage
      const source: RefSlotSource = setting
        ? 'setting'
        : templateImage
          ? 'template'
          : 'empty'
      slots.push({
        index,
        number: index + 1,
        value,
        source,
        // テンプレートが 1 枚しか持たないなら 2 枚目は出さない（count で切れる）。
        editable: true,
        fixed: false,
        ...imageInfo(value, images),
      })
      continue
    }
    const value = (templateSlots[index]?.image ?? '').trim()
    slots.push({
      index,
      number: index + 1,
      value,
      source: value ? 'template' : 'empty',
      editable: false,
      fixed: true,
      ...imageInfo(value, images),
    })
  }
  return slots
}

function imageInfo(
  value: string,
  images: readonly RefImage[] | null | undefined,
): { known: boolean | null; bytes: number | null } {
  if (!value || !images) return { known: images ? false : null, bytes: null }
  const found = findRefImage(images, value)
  return { known: Boolean(found), bytes: found?.bytes ?? null }
}

/** 一覧から名前で探す（Windows なので大文字小文字を無視する）。 */
export function findRefImage(
  images: readonly RefImage[],
  name: string,
): RefImage | undefined {
  const wanted = name.trim().toLocaleLowerCase()
  if (!wanted) return undefined
  return images.find((image) => image.name.toLocaleLowerCase() === wanted)
}

/**
 * スロットの注意書き。
 *
 * テンプレート情報の警告 → 2 枚目が使われない → 3 枚目以降は固定、の順。
 */
export function refSlotsNote(
  template: TemplateRefInfo | null,
  refs: readonly (string | null | undefined)[],
): string | null {
  if (template?.warning) return template.warning
  const count = template?.slots.length ?? 0
  if (count === 1 && (refs[1] ?? '').trim()) {
    return 'このテンプレートは 1 枚参照です（2 枚目の設定は使われません）'
  }
  if (count > 3) {
    return `このテンプレートは ${count} 枚参照です（3 枚目まで表示・3 枚目以降はテンプレート固定）`
  }
  if (count >= 3) {
    return '3 枚目はテンプレート側の固定です（アプリからは差し替えできません）'
  }
  return null
}

/** スロットの値が「設定」由来か（保存するときにどちらを更新するか）。 */
export function isSettingRef(slot: RefSlot): boolean {
  return slot.index < SETTABLE_REF_SLOTS && slot.editable
}

/** 最近使った参照（現在値 → プリセット → 追加分）。重複は除く。 */
export function recentRefNames(
  config: AppConfig | null,
  extra: readonly (string | null | undefined)[] = [],
): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  const push = (value: string | null | undefined) => {
    const trimmed = (value ?? '').trim()
    if (!trimmed) return
    const key = trimmed.toLocaleLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    names.push(trimmed)
  }
  push(config?.comfy_ref_image)
  push(config?.comfy_ref_image2)
  for (const preset of config?.gen_presets ?? []) {
    if (preset.deleted) continue
    for (const ref of preset.refs ?? []) push(ref)
  }
  for (const value of extra) push(value)
  return names.slice(0, MAX_RECENT_REFS)
}

/** 一覧の検索（名前の部分一致・大文字小文字を無視）。 */
export function filterRefImages(
  images: readonly RefImage[],
  query: string,
): RefImage[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return [...images]
  return images.filter((image) => image.name.toLocaleLowerCase().includes(needle))
}

/** 表示用のファイル名（サブフォルダは落とす）。 */
export function refDisplayName(value: string): string {
  const trimmed = value.trim()
  return trimmed ? fileNameFromPath(trimmed) : '未設定'
}

/** 表示用のサイズ（未取得は `—`）。 */
export function refSizeLabel(bytes: number | null): string {
  return bytes == null ? '—' : formatBytes(bytes)
}
