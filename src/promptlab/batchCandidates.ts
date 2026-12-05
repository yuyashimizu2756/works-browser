/**
 * #121: 同じバッチの「他のクリップ」から未使用チャンクを候補として集める。
 *
 * チャンク分割とロール推定は #117 の Rust 実装（`src-tauri/src/promptlab/chunk.rs`）
 * を `chunk_prompt` コマンド経由で使う。ここは **分割済みのチャンクをまとめる
 * 純粋関数だけ** を持ち、React や Tauri IPC に依存しない。
 *
 * - 対象クリップと同じバッチ（`batchPath`、無ければバッチ名）の他クリップだけを見る
 * - 採用中のチップ（`adoptedTexts`）と同一テキストは候補にしない
 * - 既に候補ボードにあるテキスト（削除済みも含む）は追加しない
 * - 同じ本文が複数のクリップに出ても 1 件にまとめる（全角半角・大小文字を正規化）
 */
import type { PromptChunk } from '../api'
import {
  cleanCandidateText,
  isNoiseCandidate,
  normalizeForSearch,
  type NewCandidateInput,
} from './candidateModel'
import type { PromptLabClip } from './clipModel'
import { normalizePathForCompare } from './outputRoot'

/** 1 クリップ分の分割結果。`clipId` は表示用（重複判定には使わない）。 */
export type ChunkedClip = {
  clipId: string
  chunks: readonly PromptChunk[]
}

export type CollectChunkOptions = {
  /** 採用中チップの本文（`normalizeForSearch` 済み）。 */
  adoptedTexts: ReadonlySet<string>
  /** 既に候補ボードにある本文（`normalizeForSearch` 済み）。省略時は空。 */
  existingTexts?: ReadonlySet<string>
}

const EMPTY_TEXTS: ReadonlySet<string> = new Set()

/**
 * バッチを識別するキー。パスが分かるクリップはパスで比較し、
 * 同じ名前のバッチが別ルートにあっても混ざらないようにする。
 * どちらも無い（フラット出力など）場合は `null`。
 */
export function promptBatchKey(clip: {
  batch?: string | null
  batchPath?: string | null
}): string | null {
  const path = clip.batchPath?.trim()
  if (path) return `path:${normalizePathForCompare(path)}`

  const name = clip.batch?.trim()
  if (name) return `name:${name.toLowerCase()}`
  return null
}

/**
 * 対象クリップと同じバッチの「他のクリップ」を、一覧の順のまま返す。
 *
 * プロンプトが無い / 空 / 読めていないクリップは候補を作れないため含めない。
 * 対象クリップ自身も含めない。バッチが特定できなければ空。
 */
export function batchSiblingClips(
  clips: readonly PromptLabClip[],
  target: Pick<PromptLabClip, 'id' | 'batch' | 'batchPath'>,
): PromptLabClip[] {
  const key = promptBatchKey(target)
  if (!key) return []

  const targetId = String(target.id)
  return clips.filter(
    (clip) =>
      String(clip.id) !== targetId &&
      promptBatchKey(clip) === key &&
      typeof clip.prompt === 'string' &&
      clip.prompt.trim().length > 0,
  )
}

/**
 * 分割済みチャンクを候補の入力へ変換する。
 *
 * 並びはクリップ順 → チャンク順。同じ本文は最初の 1 件だけを残す。
 * カテゴリは #205 の分類器（Rust が付ける `category`）を使い、
 * 古い応答で `category` が無いときだけ #117 の `role` に倒す。
 * 種類・言語は候補モデルが推定する。
 */
export function collectUnusedChunks(
  chunked: readonly ChunkedClip[],
  options: CollectChunkOptions,
): NewCandidateInput[] {
  const adoptedTexts = options.adoptedTexts
  const existingTexts = options.existingTexts ?? EMPTY_TEXTS
  const seen = new Set<string>()
  const collected: NewCandidateInput[] = []

  for (const source of chunked) {
    for (const chunk of source.chunks) {
      const text = cleanCandidateText(chunk.text)
      const key = normalizeForSearch(text)
      if (!key || isNoiseCandidate(text) || seen.has(key)) continue
      if (adoptedTexts.has(key) || existingTexts.has(key)) continue

      seen.add(key)
      collected.push({ text, role: chunk.category ?? chunk.role })
    }
  }

  return collected
}
