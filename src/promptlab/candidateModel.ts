/**
 * #133: 候補ペインのデータモデル（モック実装）。
 *
 * #132 のデータ層（4 粒度 CRUD + FTS5）が入るまでの間は、このファイルの
 * 純粋関数と `useCandidateBoard` が localStorage に持つ配列で動かす。
 * 差し替えるときは `useCandidateBoard` の中の load / save と、このファイルの
 * 型（`PromptCandidate`）だけを Tauri コマンドへ置き換えればよい。
 *
 * 検索・分類・論理削除は React に依存しない純粋関数にしてテストで固定する。
 *
 * ロールの語彙は #122 の `composition.ts`（Rust #117 の `Role` と同じ）を
 * 再利用し、ここでは候補固有の分類だけを持つ。
 */
import { PROMPT_ROLES, type PromptRole } from './composition'

/** #122 / #117 と同じロール名。 */
export const CANDIDATE_ROLES = PROMPT_ROLES

export type CandidateRole = PromptRole

export const ROLE_LABELS: Record<CandidateRole, string> = {
  identity: 'ID',
  camera: 'CAM',
  style: 'STYLE',
  light: 'LIGHT',
  dialogue: 'SAY',
  audio: 'AUD',
  action: 'ACT',
}

/** プロトタイプと同じロール色。CSS 変数が無い環境でも読めるよう値を同梱する。 */
export const ROLE_COLORS: Record<CandidateRole, string> = {
  identity: '#6aa8ff',
  camera: '#b08cff',
  style: '#5fd6cf',
  light: '#f2c46b',
  dialogue: '#ff8fb8',
  audio: '#93a1b8',
  action: '#86d98c',
}

/** 検索語でもロールに当たるようにする日本語の別名。 */
const ROLE_SEARCH_TERMS: Record<CandidateRole, string> = {
  identity: '人物 キャラ 被写体',
  camera: 'カメラ 構図 アングル',
  style: 'スタイル 画風 質感',
  light: '光 照明 ライティング',
  dialogue: 'セリフ 台詞 話す',
  audio: '音 音楽 効果音',
  action: '動作 ポーズ 動き',
}

export const CANDIDATE_KINDS = ['word', 'phrase', 'sentence'] as const
export type CandidateKind = (typeof CANDIDATE_KINDS)[number]

export const KIND_LABELS: Record<CandidateKind, string> = {
  word: '単語',
  phrase: 'フレーズ',
  sentence: '文',
}

export const CANDIDATE_LANGUAGES = ['ja', 'en', 'other'] as const
export type CandidateLanguage = (typeof CANDIDATE_LANGUAGES)[number]

export const LANGUAGE_LABELS: Record<CandidateLanguage, string> = {
  ja: '日本語',
  en: '英語',
  other: 'その他',
}

export type PromptCandidate = {
  id: string
  /** 表示・プロンプトに使う原文。前後の空白だけ落とし、中身は変えない。 */
  text: string
  role: CandidateRole
  kind: CandidateKind
  language: CandidateLanguage
  favorite: boolean
  /** 採用した回数。「未使用」フィルタと並びの手がかりに使う。 */
  usage: number
  createdAt: number
  updatedAt: number
  /** 論理削除。null 以外なら一覧から外れ、「削除済み」から復元できる。 */
  deletedAt: number | null
}

export type CandidateFilters = {
  query: string
  roles: readonly CandidateRole[]
  kinds: readonly CandidateKind[]
  languages: readonly CandidateLanguage[]
  favoriteOnly: boolean
  unusedOnly: boolean
}

export const EMPTY_FILTERS: CandidateFilters = {
  query: '',
  roles: [],
  kinds: [],
  languages: [],
  favoriteOnly: false,
  unusedOnly: false,
}

export type CandidateBoard = {
  candidates: PromptCandidate[]
}

export type NewCandidateInput = {
  text: string
  role?: CandidateRole
  kind?: CandidateKind
  language?: CandidateLanguage
  favorite?: boolean
  id?: string
  now?: number
}

export type AddCandidateResult = {
  board: CandidateBoard
  candidate: PromptCandidate
  /** 同じ本文が既にあった場合は false（復元・更新のみ）。 */
  created: boolean
}

/* ------------------------------------------------------------------ search */

/**
 * 全角半角・大文字小文字・連続空白を吸収する。
 * NFKC で「ＮＥＯＮ」「ﾈｵﾝ」を通常の「neon」「ネオン」へ寄せる。
 */
export function normalizeForSearch(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u3000\s]+/g, ' ')
    .trim()
}

/** 空白区切りの語をすべて含むか（AND 検索）。 */
export function matchesQuery(
  candidate: Pick<PromptCandidate, 'text' | 'role' | 'kind' | 'language'>,
  query: string,
): boolean {
  const tokens = normalizeForSearch(query).split(' ').filter(Boolean)
  if (tokens.length === 0) return true

  const haystack = normalizeForSearch(
    [
      candidate.text,
      ROLE_LABELS[candidate.role],
      ROLE_SEARCH_TERMS[candidate.role],
      KIND_LABELS[candidate.kind],
      LANGUAGE_LABELS[candidate.language],
    ].join(' '),
  )

  return tokens.every((token) => haystack.includes(token))
}

export function matchesFilters(
  candidate: PromptCandidate,
  filters: CandidateFilters,
): boolean {
  if (filters.roles.length > 0 && !filters.roles.includes(candidate.role)) return false
  if (filters.kinds.length > 0 && !filters.kinds.includes(candidate.kind)) return false
  if (filters.languages.length > 0 && !filters.languages.includes(candidate.language)) {
    return false
  }
  if (filters.favoriteOnly && !candidate.favorite) return false
  if (filters.unusedOnly && candidate.usage > 0) return false
  return matchesQuery(candidate, filters.query)
}

/** 条件に合うものだけを、元の並びのまま返す。 */
export function filterCandidates(
  candidates: readonly PromptCandidate[],
  filters: CandidateFilters,
): PromptCandidate[] {
  return candidates.filter((candidate) => matchesFilters(candidate, filters))
}

/* ------------------------------------------------------------- classifier */

const ROLE_KEYWORDS: ReadonlyArray<[CandidateRole, RegExp]> = [
  ['camera', /camera|shot|lens|angle|close[- ]?up|wide|framing|構図|カメラ|アングル/i],
  ['light', /light|lighting|rim|backlight|shadow|glow|光|照明|ライティング|逆光/i],
  ['dialogue', /dialogue|says|saying|speech|セリフ|台詞|囁|叫/i],
  ['audio', /audio|sound|music|sfx|noise|音|音楽|効果音|無音/i],
  ['action', /action|pose|running|run|jump|walk|dance|動作|ポーズ|走|跳/i],
  ['identity', /1girl|1boy|woman|man|girl|boy|character|portrait|人物|女性|男性|少女|少年/i],
]

/** 本文からロールをゆるく推定する。判定できなければ STYLE。 */
export function inferRole(text: string): CandidateRole {
  const normalized = normalizeForSearch(text)
  for (const [role, pattern] of ROLE_KEYWORDS) {
    if (pattern.test(normalized)) return role
  }
  return 'style'
}

/**
 * 単語 / フレーズ / 文を推定する。
 * 日本語は空白が無いので、句読点と長さで判断する（完璧さより一貫性を優先）。
 */
export function inferKind(text: string): CandidateKind {
  const trimmed = text.trim()
  if (!trimmed) return 'word'

  const japanese = /[\u3040-\u30ff\u3400-\u9fff]/.test(trimmed)
  if (japanese) {
    const compact = trimmed.replace(/\s+/g, '')
    if (/[。．.!！?？]$/.test(compact) || compact.length >= 40) return 'sentence'
    if (/[\s、,，]/.test(trimmed) || compact.length >= 14) return 'phrase'
    return 'word'
  }

  const words = trimmed.split(/\s+/).filter(Boolean)
  if (/[.!?]$/.test(trimmed) || words.length >= 10) return 'sentence'
  if (words.length >= 2 || trimmed.length > 24) return 'phrase'
  return 'word'
}

export function inferLanguage(text: string): CandidateLanguage {
  if (/[\u3040-\u30ff\u3400-\u9fff]/.test(text)) return 'ja'
  if (/[A-Za-z]/.test(text) && !/[^\x00-\x7F]/.test(text)) return 'en'
  return 'other'
}

/* ------------------------------------------------------------------- CRUD */

let idSequence = 0

export function createCandidateId(now = Date.now()): string {
  idSequence += 1
  return `cand-${now.toString(36)}-${idSequence.toString(36)}`
}

/** 本文を整える。改行は残すが、前後の空白と 3 連以上の改行は詰める。 */
export function cleanCandidateText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function createCandidate(input: NewCandidateInput): PromptCandidate {
  const text = cleanCandidateText(input.text)
  const now = input.now ?? Date.now()
  return {
    id: input.id ?? createCandidateId(now),
    text,
    role: input.role ?? inferRole(text),
    kind: input.kind ?? inferKind(text),
    language: input.language ?? inferLanguage(text),
    favorite: input.favorite ?? false,
    usage: 0,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }
}

function replaceCandidate(
  candidates: readonly PromptCandidate[],
  next: PromptCandidate,
): PromptCandidate[] {
  return candidates.map((candidate) => (candidate.id === next.id ? next : candidate))
}

/**
 * 候補を追加する。同じ本文（正規化して一致）が削除済みで残っていれば
 * 復元して再利用し、重複した行を増やさない。
 */
export function addCandidate(
  board: CandidateBoard,
  input: NewCandidateInput,
): AddCandidateResult {
  const text = cleanCandidateText(input.text)
  const normalized = normalizeForSearch(text)
  const now = input.now ?? Date.now()
  const existing = board.candidates.find(
    (candidate) => normalizeForSearch(candidate.text) === normalized,
  )

  if (existing) {
    const candidate: PromptCandidate = {
      ...existing,
      deletedAt: null,
      favorite: existing.favorite || Boolean(input.favorite),
      role: input.role ?? existing.role,
      kind: input.kind ?? existing.kind,
      language: input.language ?? existing.language,
      updatedAt: now,
    }
    return {
      board: { ...board, candidates: replaceCandidate(board.candidates, candidate) },
      candidate,
      created: false,
    }
  }

  const candidate = createCandidate({ ...input, text, now })
  return {
    board: { candidates: [candidate, ...board.candidates] },
    candidate,
    created: true,
  }
}

export type AddCandidatesResult = {
  board: CandidateBoard
  /** 新しく増えた行数。 */
  added: number
  /** 既存行の復元・更新で済んだ件数（重複は増やさない）。 */
  merged: number
}

/**
 * #121: 複数の候補をまとめて追加する。
 *
 * バッチから抽出した候補を 1 操作で入れるため、`addCandidate` を順に適用する。
 * 同じ本文が入力内に混ざっていても `addCandidate` の重複判定で 1 行にまとまる。
 */
export function addCandidates(
  board: CandidateBoard,
  inputs: readonly NewCandidateInput[],
  now = Date.now(),
): AddCandidatesResult {
  let next = board
  let added = 0
  let merged = 0

  for (const input of inputs) {
    const result = addCandidate(next, { ...input, now })
    next = result.board
    if (result.created) added += 1
    else merged += 1
  }

  return { board: next, added, merged }
}

/** 論理削除。一覧から外れるだけで、本文と履歴は残す。 */
export function softDeleteCandidate(
  board: CandidateBoard,
  id: string,
  now = Date.now(),
): CandidateBoard {
  const target = board.candidates.find((candidate) => candidate.id === id)
  if (!target || target.deletedAt !== null) return board
  const updated: PromptCandidate = { ...target, deletedAt: now, updatedAt: now }
  return {
    candidates: replaceCandidate(board.candidates, updated),
  }
}

/** 削除済み → 候補へ復元。 */
export function restoreCandidate(
  board: CandidateBoard,
  id: string,
  now = Date.now(),
): CandidateBoard {
  const target = board.candidates.find((candidate) => candidate.id === id)
  if (!target || target.deletedAt === null) return board
  const updated: PromptCandidate = { ...target, deletedAt: null, updatedAt: now }
  return { ...board, candidates: replaceCandidate(board.candidates, updated) }
}

export function toggleCandidateFavorite(
  board: CandidateBoard,
  id: string,
  now = Date.now(),
): CandidateBoard {
  const target = board.candidates.find((candidate) => candidate.id === id)
  if (!target) return board
  const updated: PromptCandidate = {
    ...target,
    favorite: !target.favorite,
    updatedAt: now,
  }
  return { ...board, candidates: replaceCandidate(board.candidates, updated) }
}

/** 採用したときに「使用 n 回」を 1 増やす（構成そのものは composition.ts が持つ）。 */
export function recordCandidateUsage(
  board: CandidateBoard,
  id: string,
  now = Date.now(),
): CandidateBoard {
  const target = board.candidates.find((candidate) => candidate.id === id)
  if (!target) return board
  const updated: PromptCandidate = {
    ...target,
    usage: target.usage + 1,
    updatedAt: now,
  }
  return { ...board, candidates: replaceCandidate(board.candidates, updated) }
}

export function countDeleted(board: CandidateBoard): number {
  return board.candidates.filter((candidate) => candidate.deletedAt !== null).length
}

/* ------------------------------------------------------------------- seed */

/** 起動時に見えるサンプル。中身は実データ層が入ったら捨てる。 */
const SEED_ROWS: ReadonlyArray<[string, CandidateRole, boolean, number]> = [
  ['1girl, silver hair, red eyes', 'identity', true, 4],
  ['35mm photograph, shallow depth of field', 'camera', false, 2],
  ['cinematic lighting', 'light', true, 7],
  ['ネオンに滲む雨の路地', 'style', true, 3],
  ['soft rim light from the left', 'light', false, 1],
  ['low angle close-up', 'camera', false, 0],
  ['cell-shaded anime style', 'style', false, 2],
  ['masterpiece, best quality', 'style', false, 9],
  ['振り返る少女、風に揺れる髪', 'action', false, 1],
  ['「まだ帰らないの？」と小さく呟く', 'dialogue', true, 0],
  ['no background music, ambient rain', 'audio', false, 2],
  ['steam rising from the cup', 'action', false, 0],
  ['watercolor texture, visible paper grain', 'style', true, 0],
  ['wide establishing shot of a quiet station', 'camera', false, 1],
  ['深い青の夜、遠くのビル街', 'light', false, 0],
  ['1boy, black coat, tired eyes', 'identity', false, 2],
  ['dolly zoom, 24fps handheld', 'camera', false, 0],
  ['柔らかな朝の光が窓から差し込む', 'light', true, 5],
  ['whispering voice, close mic', 'audio', false, 1],
  ['足音だけが響く廊下', 'audio', false, 0],
  ['青い傘を差して立ち尽くす', 'action', false, 0],
  ['high contrast monochrome', 'style', false, 3],
  ['肩越しにこちらを見る', 'camera', false, 0],
  ['paper lantern glow, warm shadows', 'light', false, 0],
  ['Do not add text, no watermark', 'style', false, 6],
  ['踏切の音が遠ざかっていく', 'audio', false, 0],
  ['portrait, freckles, natural skin', 'identity', false, 0],
  ['フィルムグレイン、軽い色収差', 'style', true, 4],
]

const SEED_TIME = 1_764_000_000_000

export function seedBoard(now = SEED_TIME): CandidateBoard {
  const candidates = SEED_ROWS.map(([text, role, favorite, usage], index) =>
    ({
      ...createCandidate({
        text,
        role,
        favorite,
        id: `seed-${index + 1}`,
        now: now - index * 60_000,
      }),
      usage,
    }) satisfies PromptCandidate,
  )

  // 論理削除の見え方を確認できるよう、2 件だけ削除済みで持つ。
  const deletedIds = new Set(['seed-7', 'seed-20'])
  const withDeleted = candidates.map((candidate) =>
    deletedIds.has(candidate.id)
      ? { ...candidate, deletedAt: now - 3_600_000 }
      : candidate,
  )

  return {
    candidates: withDeleted,
  }
}

/**
 * 仮想スクロールのテスト・デモ用に、決定的な大量候補を作る。
 * 実データ層が入るまでの性能確認に使う。
 */
export function makeCandidates(count: number, now = SEED_TIME): PromptCandidate[] {
  const safeCount = Math.max(0, Math.trunc(count))
  const modifiers = ['cinematic', 'soft', 'neon', 'matte', 'vivid', 'muted', 'warm', 'cold']
  const subjects = ['lighting', 'portrait', 'street', 'interior', 'skyline', 'close-up']

  return Array.from({ length: safeCount }, (_, index) => {
    const modifier = modifiers[index % modifiers.length]
    const subject = subjects[Math.floor(index / modifiers.length) % subjects.length]
    const text = `${modifier} ${subject} #${String(index + 1).padStart(4, '0')}`
    return {
      ...createCandidate({
        text,
        role: CANDIDATE_ROLES[index % CANDIDATE_ROLES.length],
        id: `perf-${index + 1}`,
        now: now - index * 1000,
      }),
      favorite: index % 17 === 0,
      usage: index % 5 === 0 ? 0 : index % 3,
    }
  })
}
