/**
 * #180: 生成パネルのレイアウト（固定ボタン・折りたたみ）。
 *
 * ここには React に依存しない部分だけを置く。
 *
 * - 設定アコーディオン（プリセット / 参照・LoRA）の開閉状態
 * - 折りたたみ中にヘッダーへ出す 1 行の要約
 *
 * 開閉状態は localStorage へ保存するが、**初回（キーが無いとき）は閉**。
 * 既存の `works-browser.promptlab-*` の作法に合わせる。
 */

export const GEN_SECTIONS_STORAGE_KEY = 'works-browser.promptlab-gen-sections.v1'

export const GEN_SECTION_IDS = ['presets', 'refs'] as const
export type GenSectionId = (typeof GEN_SECTION_IDS)[number]
export type GenSections = Record<GenSectionId, boolean>

/** 初回起動の状態（すべて閉じる）。 */
export function closedGenSections(): GenSections {
  return { presets: false, refs: false }
}

/**
 * 保存値を読む。壊れた JSON・欠けたキー・真偽値でない値は閉じる。
 *
 * 初回起動（`null`）は閉。保存済みの `true` だけを開として扱う。
 */
export function parseGenSections(raw: string | null | undefined): GenSections {
  const closed = closedGenSections()
  if (!raw) return closed
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return closed
    const record = parsed as Record<string, unknown>
    const next = closed
    for (const id of GEN_SECTION_IDS) {
      if (record[id] === true) next[id] = true
    }
    return next
  } catch {
    return closed
  }
}

export function serializeGenSections(sections: GenSections): string {
  return JSON.stringify(sections)
}

/** localStorage から読む（読めなければ閉じた状態）。 */
export function readGenSections(): GenSections {
  if (typeof window === 'undefined') return closedGenSections()
  try {
    return parseGenSections(window.localStorage.getItem(GEN_SECTIONS_STORAGE_KEY))
  } catch {
    return closedGenSections()
  }
}

/** localStorage へ書く（失敗してもその場の開閉は効く）。 */
export function saveGenSections(sections: GenSections): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(GEN_SECTIONS_STORAGE_KEY, serializeGenSections(sections))
  } catch {
    // 保存できなくても表示は続ける。
  }
}

/** 1 つのアコーディオンだけを反転する（ほかは変えない）。 */
export function toggleGenSection(current: GenSections, id: GenSectionId): GenSections {
  return { ...current, [id]: !current[id] }
}

/** プリセットのヘッダー要約。例: `標準 768×1024 / 240f / 4 steps`。 */
export function genPresetSummary(values: {
  presetName: string
  width: number
  height: number
  frames: number
  steps: number
}): string {
  const name = values.presetName.trim() || 'カスタム'
  return `${name} ${values.width}×${values.height} / ${values.frames}f / ${values.steps} steps`
}

/**
 * 参照・LoRA のヘッダー要約。例: `参照 2/3 枚 · LoRA detail.safetensors · テンプレ 標準`。
 *
 * LoRA とテンプレは未設定なら省く（1 行に収めるため）。
 */
export function genRefsSummary(values: {
  filled: number
  total: number
  lora?: string | null
  template?: string | null
}): string {
  const parts = [`参照 ${values.filled}/${values.total} 枚`]
  const lora = (values.lora ?? '').trim()
  if (lora) parts.push(`LoRA ${lora}`)
  const template = (values.template ?? '').trim()
  if (template) parts.push(`テンプレ ${template}`)
  return parts.join(' · ')
}
