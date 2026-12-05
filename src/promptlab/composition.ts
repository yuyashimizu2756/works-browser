/**
 * プロンプト工房の「現在の構成」（#122）。
 *
 * 採用チップとネガティブチップを、表示に必要な最小限の形で持つ。
 * 並び順がプロンプトの意味を持つため、配列の順序をそのまま保存・復元する。
 *
 * ここは **保存・復元の形だけ** を定義する。チップの並べ替えや weight の
 * 編集 UI は #120 の担当で、この型へ読み書きする形に揃えてもらう。
 */

/** `src-tauri/src/promptlab/chunk.rs` の `Role` と同じ語彙。 */
export const PROMPT_ROLES = [
  'identity',
  'camera',
  'style',
  'light',
  'dialogue',
  'audio',
  'action',
] as const

export type PromptRole = (typeof PROMPT_ROLES)[number]

/** チップ 1 枚。`text` は前後の空白を落とした本文、`weight` は 0.5–1.5。 */
export type PromptChip = {
  text: string
  role: PromptRole
  weight: number
}

/**
 * #208: 本文の 1 文ぶんのブロック。
 *
 * 保存する構成はこちらが正で、`adopted` は「有効なブロックをチップにした
 * もの」を後方互換のために持つ（lint / ブクマ / 生成はそのまま使える）。
 * `id` は画面の並べ替え・分割・結合のキーで、保存時の比較には使わない。
 */
export type PromptBlock = {
  id: string
  text: string
  role: PromptRole
  enabled: boolean
  weight: number
}

/**
 * #206: セリフ・音声指示の 1 行。
 *
 * 視覚プロンプト（`blocks`）とは別枠で持ち、生成時にだけ
 * `At 00:03.0 she whispers or murmurs, lips barely moving: <d>[Japanese] …</d>`
 * の形へ合成する。`at` は `00:03.0`（MM:SS.s）に正規化して保存する。
 */
export type PromptDialogueLine = {
  id: string
  /** 正規化済みの時刻（`MM:SS.s`）。順序は生成時に時刻で並べる。 */
  at: string
  text: string
}

/** 画面の「採用 / ネガティブ」2 列ぶんの構成。候補は保存しない。 */
export type PromptComposition = {
  adopted: PromptChip[]
  negative: PromptChip[]
  /**
   * #208: 本文のブロック。未指定の旧データは `adopted` から
   * `blocksFromChips` で 1 チップ = 1 ブロックに移行する。
   */
  blocks?: PromptBlock[]
  /**
   * #206: セリフ・音声指示。`blocks` とは別配列で、視覚プロンプトには
   * 混ぜない。未指定の旧データは、台詞だけのブロックを移行して作る。
   */
  dialogue?: PromptDialogueLine[]
}

export const MIN_PROMPT_WEIGHT = 0.5
export const MAX_PROMPT_WEIGHT = 1.5
export const DEFAULT_PROMPT_WEIGHT = 1

export const EMPTY_PROMPT_COMPOSITION: PromptComposition = {
  adopted: [],
  negative: [],
}

/** 入力値をロールとして扱えるか。未知の値は `action` に丸める。 */
export function isPromptRole(value: unknown): value is PromptRole {
  return typeof value === 'string' && (PROMPT_ROLES as readonly string[]).includes(value)
}

/**
 * weight を 0.5–1.5 に丸める。数値でない / 有限でない値は 1.0。
 * 表示と再生成で同じ値になるよう、小数第 2 位までに揃える。
 */
export function normalizePromptWeight(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_PROMPT_WEIGHT
  const clamped = Math.min(MAX_PROMPT_WEIGHT, Math.max(MIN_PROMPT_WEIGHT, value))
  return Math.round(clamped * 100) / 100
}

/** チップ 1 枚を検証して複製する。本文が空なら `null`（保存しない）。 */
export function normalizePromptChip(value: unknown): PromptChip | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Record<keyof PromptChip, unknown>>
  if (typeof raw.text !== 'string') return null
  const text = raw.text.trim()
  if (!text) return null
  return {
    text,
    role: isPromptRole(raw.role) ? raw.role : 'action',
    weight: normalizePromptWeight(raw.weight),
  }
}

/* ------------------------------------------------------------------ dialogue */

/** セリフの初期時刻（秒）と、次の行の刻み（#206）。 */
export const DEFAULT_DIALOGUE_START_SECONDS = 3
export const DIALOGUE_STEP_SECONDS = 5

let dialogueIdCounter = 0

/** セリフ行の安定キー。保存はしない（読み込み時に振り直してよい）。 */
export function createDialogueId(): string {
  dialogueIdCounter += 1
  return `dlg-${Date.now().toString(36)}-${dialogueIdCounter.toString(36)}`
}

/**
 * 秒を `MM:SS.s` へ。負数・NaN は `null`。
 * 小数第 1 位へ丸め、分は 2 桁以上（60 分を超えてもよい）。
 */
export function formatDialogueTime(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null
  const tenths = Math.round(seconds * 10)
  const minutes = Math.floor(tenths / 600)
  const rest = tenths % 600
  const value = Math.floor(rest / 10)
  const tenth = rest % 10
  return `${String(minutes).padStart(2, '0')}:${String(value).padStart(2, '0')}.${tenth}`
}

/**
 * 入力された時刻を `MM:SS.s` へ正規化する（#206）。
 *
 * `00:03.0` / `0:03` / `1:02.5` / `3` / `3.5` / 数値の秒を受け付ける。
 * 全角の数字・コロンは NFKC で吸収する。解釈できなければ `null`。
 */
export function normalizeDialogueTime(value: unknown): string | null {
  if (typeof value === 'number') return formatDialogueTime(value)
  if (typeof value !== 'string') return null
  const text = value.normalize('NFKC').trim()
  if (!text) return null

  const mmss = /^(\d{1,4}):(\d{1,2}(?:\.\d+)?)$/.exec(text)
  if (mmss) {
    const minutes = Number(mmss[1])
    const seconds = Number(mmss[2])
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || seconds >= 60) return null
    return formatDialogueTime(minutes * 60 + seconds)
  }

  if (/^\d+(?:\.\d+)?$/.test(text)) return formatDialogueTime(Number(text))
  return null
}

/** 正規化済みの時刻を秒へ。壊れていれば `null`。 */
export function dialogueSeconds(at: string): number | null {
  const match = /^(\d+):(\d{2})\.(\d)$/.exec(at.trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 10
}

/** 台詞らしい本文か（移行の目安）。日本語で `……` を含む行、またはタグ付き。 */
export function isDialogueBlockText(text: string): boolean {
  const value = text.trim()
  if (!value) return false
  if (/<\/?d>|\[Japanese\]/i.test(value)) return true
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(value) && /…|\.{3,}/.test(value)
}

/**
 * 抽出した台詞 1 件。`at` は直前の `At mm:ss.s`（無ければ `null`）。
 * 既定時刻の割り当ては呼び出し側（読み込み時の並び順）が決める。
 */
export type ExtractedDialogueTag = {
  at: string | null
  text: string
}

export type DialogueTagExtraction = {
  /** 台詞の指示（`At … <d>[Japanese] …</d>`）を取り除いた残りの本文。 */
  text: string
  /** 出現順の台詞。 */
  lines: ExtractedDialogueTag[]
}

/** 行内の `At mm:ss.s`（空白で区切られた語として）を後ろから探す。 */
function lastDialogueAtBefore(
  line: string,
  from: number,
  to: number,
): { at: string; start: number } | null {
  const region = line.slice(from, to)
  const pattern = /(^|\s)At\s+(\d{1,4}:\d{1,2}(?:\.\d+)?)\b/gi
  let found: { at: string; start: number } | null = null
  let match: RegExpExecArray | null
  while ((match = pattern.exec(region)) !== null) {
    const at = normalizeDialogueTime(match[2])
    if (!at) continue
    found = { at, start: from + match.index + match[1].length }
  }
  return found
}

/**
 * #217: 本文中の `<d>[Japanese] …</d>` をすべて抜き出す。
 *
 * - 1 行に複数のタグがあってもよい（出現順）
 * - 各タグの直前（同じ行内・前のタグより後ろ）の `At mm:ss.s` を時刻にする。
 *   見つからなければ `at: null`（呼び出し側で 3.0 秒から 5 秒刻み）
 * - タグと、その台詞の指示（`At … …:` の前置き）を取り除いた本文を返す。
 *   台詞の指示だけの行は空になり、ブロックは作られない（従来と同じ）
 *
 * 台詞が 1 つも無ければ `text` は入力と同じ（改行コードだけ揃える）。
 */
export function extractDialogueTags(text: string): DialogueTagExtraction {
  const source = text.replace(/\r\n?/g, '\n')
  const keptLines: string[] = []
  const lines: ExtractedDialogueTag[] = []

  for (const line of source.split('\n')) {
    const removals: { start: number; end: number }[] = []
    // 前のタグの後ろから次のタグの手前までを、そのタグの時刻の探索範囲にする。
    let windowStart = 0
    const tagPattern = /<d>\s*\[Japanese\]\s*([\s\S]*?)\s*<\/d>/gi
    let tag: RegExpExecArray | null
    while ((tag = tagPattern.exec(line)) !== null) {
      const tagStart = tag.index
      const tagEnd = tagStart + tag[0].length
      const body = tag[1].trim()
      let clauseStart = tagStart
      if (!body) {
        // 中身が空のタグは台詞ではない。従来どおり本文として残す。
        windowStart = tagEnd
        continue
      }
      const cue = lastDialogueAtBefore(line, windowStart, tagStart)
      if (cue) clauseStart = cue.start
      lines.push({ at: cue?.at ?? null, text: body })
      removals.push({ start: clauseStart, end: tagEnd })
      windowStart = tagEnd
    }

    let kept = ''
    let cursor = 0
    for (const removal of removals) {
      kept += line.slice(cursor, removal.start)
      cursor = removal.end
    }
    keptLines.push(kept + line.slice(cursor))
  }

  return { text: keptLines.join('\n'), lines }
}

/**
 * `<d>[Japanese] …</d>` 付きの 1 行を、時刻と本文へ分ける。
 * 生成済みプロンプト（既存スクリプトと同じ形式）を読み戻すときに使う。
 */
export function parseDialogueTagLine(
  text: string,
): { at: string | null; text: string } | null {
  const value = text.trim()
  const tag = /<d>\s*\[Japanese\]\s*([\s\S]*?)\s*<\/d>/i.exec(value)
  if (!tag) return null
  const body = tag[1].trim()
  if (!body) return null
  const prefix = /^At\s+(\d{1,4}:\d{1,2}(?:\.\d+)?)\b/i.exec(value)
  return { at: prefix ? normalizeDialogueTime(prefix[1]) : null, text: body }
}

function defaultDialogueAt(index: number): string {
  return (
    formatDialogueTime(DEFAULT_DIALOGUE_START_SECONDS + index * DIALOGUE_STEP_SECONDS) ??
    '00:03.0'
  )
}

function dialogueFromBlock(block: PromptBlock): { at: string | null; text: string } | null {
  const tagged = parseDialogueTagLine(block.text)
  if (tagged) return tagged
  if (block.role === 'dialogue' || isDialogueBlockText(block.text)) {
    return { at: null, text: block.text.trim() }
  }
  return null
}

/**
 * 旧データの「台詞だけのブロック」を `dialogue` へ振り分ける（#206）。
 *
 * 時刻が無い行は 3.0 秒から 5 秒刻みで置く。台詞が 1 つも無ければ
 * 引数のブロックをそのまま複製して返す（出力は従来と一致）。
 */
export function splitDialogueFromBlocks(blocks: readonly PromptBlock[]): {
  blocks: PromptBlock[]
  dialogue: PromptDialogueLine[]
} {
  const kept: PromptBlock[] = []
  const dialogue: PromptDialogueLine[] = []
  for (const block of blocks) {
    const parsed = dialogueFromBlock(block)
    if (!parsed) {
      kept.push({ ...block })
      continue
    }
    dialogue.push({
      id: createDialogueId(),
      at: parsed.at ?? defaultDialogueAt(dialogue.length),
      text: parsed.text,
    })
  }
  return { blocks: kept, dialogue }
}

/** 保存値・IPC 応答のセリフ 1 行を検証する。本文が空・時刻不明なら `null`。 */
export function normalizePromptDialogue(value: unknown): PromptDialogueLine | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Record<keyof PromptDialogueLine, unknown>>
  if (typeof raw.text !== 'string') return null
  const text = raw.text.trim()
  if (!text) return null
  const at = normalizeDialogueTime(raw.at)
  if (!at) return null
  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0
      ? raw.id.trim()
      : createDialogueId()
  return { id, at, text }
}

function normalizePromptDialogueList(value: unknown): PromptDialogueLine[] {
  if (!Array.isArray(value)) return []
  const out: PromptDialogueLine[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const line = normalizePromptDialogue(item)
    if (!line) continue
    if (seen.has(line.id)) line.id = createDialogueId()
    seen.add(line.id)
    out.push(line)
  }
  return out
}

/* ------------------------------------------------------------------ blocks */

let blockIdCounter = 0

/** ブロックの安定キー。保存はしない（読み込み時に振り直してよい）。 */
export function createBlockId(): string {
  blockIdCounter += 1
  return `blk-${Date.now().toString(36)}-${blockIdCounter.toString(36)}`
}

/**
 * 保存値・IPC 応答の 1 ブロックを検証する。本文が空なら `null`。
 * 前後の空白は落とす（本文の途中の改行・空白はそのまま残す）。
 */
export function normalizePromptBlock(value: unknown): PromptBlock | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Record<keyof PromptBlock, unknown>>
  if (typeof raw.text !== 'string') return null
  const text = raw.text.trim()
  if (!text) return null
  const id =
    typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : createBlockId()
  return {
    id,
    text,
    role: isPromptRole(raw.role) ? raw.role : 'action',
    enabled: raw.enabled !== false,
    weight: normalizePromptWeight(raw.weight),
  }
}

/** 旧データのチップを、1 チップ = 1 ブロックとして本文の文書へ移行する（#208）。 */
export function blocksFromChips(chips: readonly PromptChip[]): PromptBlock[] {
  return chips
    .filter((chip) => chip.text.trim().length > 0)
    .map((chip) => ({
      id: createBlockId(),
      text: chip.text.trim(),
      role: chip.role,
      enabled: true,
      weight: normalizePromptWeight(chip.weight),
    }))
}

/** 有効なブロックだけをチップにする（lint / 生成 / 旧 UI との橋渡し）。 */
export function chipsFromBlocks(blocks: readonly PromptBlock[]): PromptChip[] {
  return blocks
    .filter((block) => block.enabled && block.text.trim().length > 0)
    .map((block) => ({
      text: block.text.trim(),
      role: block.role,
      weight: normalizePromptWeight(block.weight),
    }))
}

/**
 * 構成のブロックを返す。`blocks` が無い旧構成はチップから移行する。
 * 呼ぶたびに ID が変わるため、画面状態では `materializePromptComposition` を使う。
 */
export function promptBlocks(composition: PromptComposition): PromptBlock[] {
  return composition.blocks ?? blocksFromChips(composition.adopted)
}

/** ブロックを正にして `adopted`（有効分のチップ）を揃えた構成を返す。 */
export function withPromptBlocks(
  composition: PromptComposition,
  blocks: readonly PromptBlock[],
): PromptComposition {
  const nextBlocks = blocks.map((block) => ({ ...block }))
  return {
    adopted: chipsFromBlocks(nextBlocks),
    negative: composition.negative.map((chip) => ({ ...chip })),
    blocks: nextBlocks,
    ...(composition.dialogue
      ? { dialogue: composition.dialogue.map((line) => ({ ...line })) }
      : {}),
  }
}

/** #206: セリフだけを差し替えた構成を返す（本文ブロックは触らない）。 */
export function withPromptDialogue(
  composition: PromptComposition,
  dialogue: readonly PromptDialogueLine[],
): PromptComposition {
  return {
    ...composition,
    adopted: composition.adopted.map((chip) => ({ ...chip })),
    negative: composition.negative.map((chip) => ({ ...chip })),
    ...(composition.blocks ? { blocks: composition.blocks.map((block) => ({ ...block })) } : {}),
    dialogue: dialogue.map((line) => ({ ...line })),
  }
}

/** 旧構成にも必ず `blocks` を持たせる（画面の初期状態・復元用）。 */
export function materializePromptComposition(value: unknown): PromptComposition {
  const normalized = normalizePromptComposition(value)
  if (normalized.blocks) return normalized
  return withPromptBlocks(normalized, blocksFromChips(normalized.adopted))
}

/**
 * 読み込んだクリップ・履歴の本文を文単位に分ける（#208）。
 *
 * - 改行は文の区切り
 * - 英文明の `.` `!` `?` は後ろに空白があるときだけ区切る（`1.25` を割らない）
 * - 日本語の `。` `！` `？` は空白が無くても区切る
 *
 * 返すのは前後の空白を落とした、空でない文だけ。
 */
export function splitPromptSentences(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const english = trimmed.split(/(?<=[.!?])\s+/)
    for (const part of english) {
      const japanese = part.split(/(?<=[。！？])/)
      for (const sentence of japanese) {
        const value = sentence.trim()
        if (value) out.push(value)
      }
    }
  }
  return out
}

function normalizePromptChipList(value: unknown): PromptChip[] {
  if (!Array.isArray(value)) return []
  const out: PromptChip[] = []
  for (const item of value) {
    const chip = normalizePromptChip(item)
    if (chip) out.push(chip)
  }
  return out
}

/** 保存値・IPC 応答を、現在の構成の形へ丸める。 */
export function normalizePromptComposition(value: unknown): PromptComposition {
  if (!value || typeof value !== 'object') return clonePromptComposition(EMPTY_PROMPT_COMPOSITION)
  const raw = value as {
    adopted?: unknown
    negative?: unknown
    blocks?: unknown
    dialogue?: unknown
  }
  const negative = normalizePromptChipList(raw.negative)
  const rawDialogue = Array.isArray(raw.dialogue)
    ? normalizePromptDialogueList(raw.dialogue)
    : null
  // #208: `blocks` があるときは、有効なブロックを正として `adopted` を揃える。
  if (Array.isArray(raw.blocks)) {
    const normalized = normalizePromptBlockList(raw.blocks) ?? []
    // #206: `dialogue` を持たない旧データは、台詞だけのブロックを振り分ける。
    const migrated = rawDialogue ? null : splitDialogueFromBlocks(normalized)
    const blocks = migrated ? migrated.blocks : normalized
    const dialogue = rawDialogue ?? migrated?.dialogue ?? []
    const result: PromptComposition = {
      adopted: chipsFromBlocks(blocks),
      negative,
      blocks,
    }
    if (dialogue.length > 0 || rawDialogue) result.dialogue = dialogue
    return result
  }
  const adopted = normalizePromptChipList(raw.adopted)
  // #206: 旧チップのみの構成も、台詞だけのチップがあればブロック化して移行する。
  if (!rawDialogue) {
    const migrated = splitDialogueFromBlocks(blocksFromChips(adopted))
    if (migrated.dialogue.length > 0) {
      return {
        adopted: chipsFromBlocks(migrated.blocks),
        negative,
        blocks: migrated.blocks,
        dialogue: migrated.dialogue,
      }
    }
  }
  return {
    adopted,
    negative,
    ...(rawDialogue ? { dialogue: rawDialogue } : {}),
  }
}

function normalizePromptBlockList(value: readonly unknown[]): PromptBlock[] | null {
  const blocks: PromptBlock[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const block = normalizePromptBlock(item)
    if (!block) continue
    if (seen.has(block.id)) block.id = createBlockId()
    seen.add(block.id)
    blocks.push(block)
  }
  return blocks
}

/** ブクマの実体と画面の編集中状態が同じオブジェクトを指さないよう、必ず複製する。 */
export function clonePromptComposition(composition: PromptComposition): PromptComposition {
  return {
    adopted: composition.adopted.map((chip) => ({ ...chip })),
    negative: composition.negative.map((chip) => ({ ...chip })),
    ...(composition.blocks
      ? { blocks: composition.blocks.map((block) => ({ ...block })) }
      : {}),
    ...(composition.dialogue
      ? { dialogue: composition.dialogue.map((line) => ({ ...line })) }
      : {}),
  }
}

/** 構成が空か（有効なブロック・ネガティブ・本文のあるセリフがどれも無い）。 */
export function isEmptyPromptComposition(composition: PromptComposition): boolean {
  return (
    promptBlocks(composition).length === 0 &&
    composition.negative.length === 0 &&
    !(composition.dialogue ?? []).some((line) => line.text.trim().length > 0)
  )
}

/**
 * #155: 生成時のプロンプト（`prompts/<id>.txt`）を画面の構成へ戻す。
 *
 * #208: 行ではなく**文単位**でブロックにする（改行・空行は畳む）。
 * 生成時と同じ本文をそのまま編集・再生成できるようにするのが目的で、
 * ロールは推定しない。
 *
 * #206: `<d>[Japanese] …</d>` の行はセリフ枠へ戻す（視覚ブロックに混ぜない）。
 * #217: 1 行に本文とタグが混ざっていても、タグ（と直前の `At …:`）だけを
 * セリフへ移し、残りの本文はブロックとして残す。行内のタグはすべて拾う。
 *
 * #169: 履歴からはネガティブも戻せる。保存時は `, ` で連結しているので、
 * カンマ区切りの 1 行をネガティブのチップにする（本文は変えない）。
 */
export function promptCompositionFromText(
  text: string,
  negative = '',
): PromptComposition {
  const blocks: PromptBlock[] = []
  const dialogue: PromptDialogueLine[] = []
  const extracted = extractDialogueTags(text)
  for (const line of extracted.lines) {
    dialogue.push({
      id: createDialogueId(),
      at: line.at ?? defaultDialogueAt(dialogue.length),
      text: line.text,
    })
  }
  for (const sentence of splitPromptSentences(extracted.text)) {
    blocks.push({
      id: createBlockId(),
      text: sentence,
      role: 'action',
      enabled: true,
      weight: DEFAULT_PROMPT_WEIGHT,
    })
  }
  const negativeChips: PromptChip[] = negative
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({ text: part, role: 'action', weight: DEFAULT_PROMPT_WEIGHT }))
  return {
    adopted: chipsFromBlocks(blocks),
    negative: negativeChips,
    blocks,
    ...(dialogue.length > 0 ? { dialogue } : {}),
  }
}

function chipsEqual(a: readonly PromptChip[], b: readonly PromptChip[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (chip, index) =>
      chip.text === b[index].text &&
      chip.role === b[index].role &&
      chip.weight === b[index].weight,
  )
}

function blocksEqualForCompare(a: readonly PromptBlock[], b: readonly PromptBlock[]): boolean {
  if (a.length !== b.length) return false
  return a.every((block, index) => {
    const other = b[index]
    return (
      block.text.trim() === other.text.trim() &&
      block.role === other.role &&
      block.weight === other.weight &&
      block.enabled === other.enabled
    )
  })
}

function dialogueEqual(
  a: readonly PromptDialogueLine[],
  b: readonly PromptDialogueLine[],
): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (line, index) =>
      line.at === b[index].at && line.text.trim() === b[index].text.trim(),
  )
}

/**
 * 2 つの構成が同じ内容か。並び順・weight・有効 / 無効・セリフまで含めて比較する
 * （「復元して再生成しても内容が一致する」の判定に使う）。
 */
export function promptCompositionsEqual(
  a: PromptComposition,
  b: PromptComposition,
): boolean {
  return (
    blocksEqualForCompare(promptBlocks(a), promptBlocks(b)) &&
    chipsEqual(a.negative, b.negative) &&
    dialogueEqual(a.dialogue ?? [], b.dialogue ?? [])
  )
}

/** 安定した比較用の文字列。テストと「未保存の変更」表示に使う。 */
export function promptCompositionSignature(composition: PromptComposition): string {
  const normalized = normalizePromptComposition(composition)
  return JSON.stringify({
    blocks: promptBlocks(normalized).map(({ text, role, weight, enabled }) => [
      text,
      role,
      weight,
      enabled,
    ]),
    negative: normalized.negative.map(({ text, role, weight }) => [text, role, weight]),
    dialogue: (normalized.dialogue ?? []).map(({ at, text }) => [at, text]),
  })
}

/** 表示用。1.0 は `1`、1.25 は `1.25` にする。 */
export function formatPromptWeight(weight: number): string {
  const value = normalizePromptWeight(weight)
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '')
}
