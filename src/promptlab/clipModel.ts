import type { PromptItem, TakeStatus } from '../api'
import type { PromptMediaItem } from './PromptMediaRow'

/**
 * #152: 工房のクリップ一覧に載せる 1 件。
 *
 * 一覧の行（`PromptMediaRow`）が使う `PromptMediaItem` に、走査結果
 * （`PromptItem`）の情報を足したもの。`title` 以降は #152 で追加した
 * 表示・受け渡し用の項目で、テストなど既存の呼び出しのために任意にしてある。
 */
export type PromptLabClip = PromptMediaItem & {
  /** 一覧に出す見出し（バッチ名 / id）。 */
  title?: string
  /** バッチフォルダの名前。 */
  batch?: string
  /** #121: バッチフォルダの絶対パス（同名バッチの取り違えを防ぐ）。 */
  batchPath?: string | null
  /** プロンプト本文。ファイル欠損は null、空ファイルは ''。 */
  prompt?: string | null
  promptPath?: string | null
  clipPath?: string | null
  /** 一致したクリップの絶対パス（名前順）。 */
  clips?: readonly string[]
  /** `index.json` の `ref`（参照画像）。 */
  reference?: string | null
  /** #168: 生成に使った参照画像の一覧（`index.json` の `refs`）。 */
  refs?: readonly string[]
  /** `index.json` の `face_sim`。 */
  faceSim?: number | null
  /** #170: クリップ / プロンプトの最終更新（UNIX エポックからのミリ秒）。 */
  modifiedMs?: number | null
  /** #170: 先頭クリップの尺（ミリ秒）。 */
  durationMs?: number | null
  /** #170: 先頭クリップの幅（px）。 */
  width?: number | null
  /** #170: 先頭クリップの高さ（px）。 */
  height?: number | null
  /** #166: バッチ内の id（`index.json` の状態更新に使う）。 */
  takeId?: string
  /** #166: 採用 / 却下。未指定は neutral。 */
  status?: TakeStatus
  /** #165: 生成時の seed（比較タイルの表示用）。 */
  seed?: number | null
  /** #165: 生成時刻（ミリ秒）。 */
  createdAt?: number | null
}

/** 一覧の見出し。バッチ名があれば「バッチ / id」にする。 */
export function promptClipTitle(item: PromptItem): string {
  return item.batch ? `${item.batch} / ${item.id}` : item.id
}

/** プロンプト本文の 1 行目を一覧の補足に使う（長すぎるときは切る）。 */
export function promptClipDetail(item: PromptItem): string {
  const text = item.prompt?.replace(/\s+/g, ' ').trim() ?? ''
  if (!text) return item.prompt === '' ? '空のプロンプト' : 'プロンプトなし'
  return text.length > 90 ? `${text.slice(0, 90)}…` : text
}

/**
 * 走査結果の 1 件を工房のクリップへ変換する（#152）。
 *
 * `id` はバッチ内でしか一意でないため、パス → バッチパス + id の順で
 * 一覧全体で重ならない値にする。React の key と選択状態に使う。
 */
export function promptLabClipFromItem(item: PromptItem): PromptLabClip {
  const title = promptClipTitle(item)
  return {
    id: item.clip_path ?? item.prompt_path ?? `${item.batch_path}/${item.id}`,
    name: title,
    title,
    // 走査結果はサムネイルのパスを持たない（#122 の画像非表示の既定を守る）。
    thumbSrc: null,
    detail: promptClipDetail(item),
    path: item.clip_path ?? item.prompt_path ?? null,
    batch: item.batch,
    batchPath: item.batch_path,
    prompt: item.prompt,
    promptPath: item.prompt_path,
    clipPath: item.clip_path,
    clips: item.clips,
    reference: item.reference,
    refs: item.refs ?? (item.reference ? [item.reference] : []),
    faceSim: item.face_sim,
    modifiedMs: item.modified_ms,
    durationMs: item.duration_ms,
    width: item.width,
    height: item.height,
    takeId: item.id,
    status: item.status,
    seed: item.seed ?? null,
    createdAt: item.created_at ?? null,
  }
}

/** 走査結果の一覧をまとめて変換する。 */
export function promptLabClipsFromItems(
  items: readonly PromptItem[],
): PromptLabClip[] {
  return items.map(promptLabClipFromItem)
}
