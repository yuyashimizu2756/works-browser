/**
 * #206: セリフ・音声指示（`PromptComposition.dialogue`）の純関数。
 *
 * 視覚プロンプト（`blocks`）とは別配列として扱い、生成時にだけ
 * `<d>[Japanese] …</d>` の台詞タグへ組み立てる。React には依存しない。
 *
 * データ型・正規化・旧データの移行は `composition.ts` を正とする。
 */
import {
  DEFAULT_DIALOGUE_START_SECONDS,
  DIALOGUE_STEP_SECONDS,
  createDialogueId,
  dialogueSeconds,
  formatDialogueTime,
  normalizeDialogueTime,
  type PromptDialogueLine,
} from './composition'

const FALLBACK_AT = '00:03.0'

/** セリフ行の表示・保存フォーマット（既存の生成スクリプトと同じ形）。 */
export function dialogueLineText(line: Pick<PromptDialogueLine, 'at' | 'text'>): string {
  const text = line.text.trim()
  return `At ${line.at} she whispers or murmurs, lips barely moving: <d>[Japanese] ${text}</d>`
}

/** 時刻順に並べたセリフ本文（改行区切り）。セリフが無ければ空文字。 */
export function dialoguePromptText(lines: readonly PromptDialogueLine[]): string {
  return sortDialogueLines(lines)
    .filter((line) => line.text.trim().length > 0)
    .map((line) => dialogueLineText(line))
    .join('\n')
}

/** 時刻の昇順（同時刻は元の並びを保つ）。 */
export function sortDialogueLines(
  lines: readonly PromptDialogueLine[],
): PromptDialogueLine[] {
  return lines
    .map((line, index) => ({ line, index, seconds: dialogueSeconds(line.at) }))
    .sort((a, b) => {
      const left = a.seconds ?? Number.POSITIVE_INFINITY
      const right = b.seconds ?? Number.POSITIVE_INFINITY
      if (left !== right) return left - right
      return a.index - b.index
    })
    .map((entry) => ({ ...entry.line }))
}

/** 次に追加するセリフの時刻。最後の +5 秒（無ければ 3.0 秒）。 */
export function nextDialogueTime(lines: readonly PromptDialogueLine[]): string {
  let max = -1
  for (const line of lines) {
    const seconds = dialogueSeconds(line.at)
    if (seconds !== null) max = Math.max(max, seconds)
  }
  const next =
    max < 0 ? DEFAULT_DIALOGUE_START_SECONDS : max + DIALOGUE_STEP_SECONDS
  return formatDialogueTime(next) ?? FALLBACK_AT
}

export type NewDialogueLineInput = {
  text?: string
  at?: string | number | null
  id?: string
}

/** 1 行を作る（本文が空でもよい＝追加直後の行）。 */
export function createDialogueLine(input: NewDialogueLineInput = {}): PromptDialogueLine {
  return {
    id: input.id ?? createDialogueId(),
    at: normalizeDialogueTime(input.at) ?? FALLBACK_AT,
    text: input.text ?? '',
  }
}

/** `index`（挿入後の位置）へ 1 行を差し込む。範囲外は端へ丸める。 */
export function insertDialogueLineAt(
  lines: readonly PromptDialogueLine[],
  index: number,
  input: NewDialogueLineInput = {},
): { lines: PromptDialogueLine[]; line: PromptDialogueLine } {
  const line = createDialogueLine({ at: nextDialogueTime(lines), ...input })
  const next = lines.map((entry) => ({ ...entry }))
  const to = Math.max(0, Math.min(next.length, Math.trunc(index)))
  next.splice(to, 0, line)
  return { lines: next, line }
}

/** 末尾へ 1 行を追加する。 */
export function addDialogueLine(
  lines: readonly PromptDialogueLine[],
  input: NewDialogueLineInput = {},
): { lines: PromptDialogueLine[]; line: PromptDialogueLine } {
  return insertDialogueLineAt(lines, lines.length, input)
}

export function updateDialogueText(
  lines: readonly PromptDialogueLine[],
  id: string,
  text: string,
): PromptDialogueLine[] {
  return lines.map((line) => (line.id === id ? { ...line, text } : line))
}

/** 時刻を変える。解釈できない入力は変えない（編集中の空欄を壊さない）。 */
export function updateDialogueTime(
  lines: readonly PromptDialogueLine[],
  id: string,
  at: string,
): PromptDialogueLine[] {
  const normalized = normalizeDialogueTime(at)
  if (!normalized) return lines.map((line) => ({ ...line }))
  return lines.map((line) => (line.id === id ? { ...line, at: normalized } : line))
}

export function removeDialogueLine(
  lines: readonly PromptDialogueLine[],
  id: string,
): PromptDialogueLine[] {
  return lines.filter((line) => line.id !== id)
}

/** `id` の行を `index`（移動後の配列での位置）へ移す。 */
export function moveDialogueLineToIndex(
  lines: readonly PromptDialogueLine[],
  id: string,
  index: number,
): PromptDialogueLine[] {
  const from = lines.findIndex((line) => line.id === id)
  if (from < 0) return lines.map((line) => ({ ...line }))
  const next = lines.map((line) => ({ ...line }))
  const [line] = next.splice(from, 1)
  const to = Math.max(0, Math.min(next.length, Math.trunc(index)))
  next.splice(to, 0, line)
  return next
}

/** キーボード（↑↓ ボタン）用。端では動かさない。 */
export function moveDialogueLineBy(
  lines: readonly PromptDialogueLine[],
  id: string,
  delta: number,
): PromptDialogueLine[] {
  const from = lines.findIndex((line) => line.id === id)
  if (from < 0) return lines.map((line) => ({ ...line }))
  const to = Math.max(0, Math.min(lines.length - 1, from + delta))
  if (to === from) return lines.map((line) => ({ ...line }))
  return moveDialogueLineToIndex(lines, id, to)
}

/** 本文・時刻の比較（ID は無視）。 */
export function dialogueLinesEqual(
  a: readonly PromptDialogueLine[],
  b: readonly PromptDialogueLine[],
): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (line, index) =>
      line.at === b[index].at && line.text.trim() === b[index].text.trim(),
  )
}

/** 下書き保存用の比較文字列。 */
export function dialogueSignature(lines: readonly PromptDialogueLine[]): string {
  return JSON.stringify(lines.map(({ at, text }) => [at, text]))
}
