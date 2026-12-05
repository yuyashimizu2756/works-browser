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
 * 候補のカテゴリは #205 / #221 の 17 種類。Rust の `promptlab::category` が唯一の
 * 分類器で、このファイルの `inferRole` はブラウザ単体（`npm run dev`）と
 * 入力中のプレビュー用に同じ規則を写したフォールバック。
 */
import type { PromptRole } from './composition'

/** #205 のカテゴリ（表示順）。 */
export const CANDIDATE_CATEGORIES = [
  'identity',
  'face',
  'hair',
  'body',
  'outfit',
  'nude',
  'pose',
  'action',
  'expression',
  'camera',
  'lighting',
  'place',
  'props',
  'style',
  'quality',
  'negative',
  'dialogue',
] as const

export type CandidateCategory = (typeof CANDIDATE_CATEGORIES)[number]

/** #117 の旧ロール。DB に残っていても読めるよう受け入れる。 */
export const LEGACY_CANDIDATE_ROLES = ['light', 'audio'] as const

/** 画面・DB が受け付ける値（新カテゴリ + 旧ロール）。 */
export const CANDIDATE_ROLES = [
  ...CANDIDATE_CATEGORIES,
  ...LEGACY_CANDIDATE_ROLES,
] as const

export type CandidateRole = (typeof CANDIDATE_ROLES)[number]

export const ROLE_LABELS: Record<CandidateRole, string> = {
  identity: 'ID',
  face: 'FACE',
  hair: 'HAIR',
  body: 'BODY',
  outfit: 'OUT',
  nude: 'NUDE',
  pose: 'POSE',
  action: 'ACT',
  expression: 'EXPR',
  camera: 'CAM',
  lighting: 'LIGHT',
  place: 'PLACE',
  props: 'PROP',
  style: 'STYLE',
  quality: 'QUAL',
  negative: 'NEG',
  dialogue: 'SAY',
  light: 'LIGHT',
  audio: 'AUD',
}

/** カテゴリごとの色。CSS 変数が無い環境でも読めるよう値を同梱する。 */
export const ROLE_COLORS: Record<CandidateRole, string> = {
  identity: '#6aa8ff',
  face: '#f2a0a0',
  hair: '#c7a3ff',
  body: '#e0b07a',
  outfit: '#7fd1a8',
  nude: '#e08fb0',
  pose: '#8ec6ff',
  action: '#86d98c',
  expression: '#ff9ec4',
  camera: '#b08cff',
  lighting: '#f2c46b',
  place: '#79c7c0',
  props: '#c9b28f',
  style: '#5fd6cf',
  quality: '#a0e060',
  negative: '#ff7a7a',
  dialogue: '#ff8fb8',
  light: '#f2c46b',
  audio: '#93a1b8',
}

/** 検索語でもカテゴリに当たるようにする日本語の別名。 */
const ROLE_SEARCH_TERMS: Record<CandidateRole, string> = {
  identity: '人物 キャラ 被写体 ポートレート',
  face: '顔 瞳 目 唇 頬 表情の部位',
  hair: '髪 前髪 ヘアスタイル ポニーテール',
  body: '体 身体 肌 胸 腰 脚 シルエット',
  outfit: '服 衣装 服装 コート シャツ 靴 アクセサリー',
  nude: '裸 全裸 ヌード 露出 はだか',
  pose: 'ポーズ 立ち姿 座り 振り返り 構え',
  action: '動作 動き 歩く 走る 開ける 持つ',
  expression: '表情 笑顔 泣く 怒る 驚く',
  camera: 'カメラ 構図 アングル レンズ ショット',
  lighting: '光 照明 ライティング 逆光 影 ネオン',
  place: '場所 背景 部屋 街 森 海 駅',
  props: '小物 道具 家具 机 椅子 傘 本',
  style: 'スタイル 画風 質感 イラスト 水彩 モノクロ',
  quality: '品質 高画質 高精細 8k フォトリアル',
  negative: 'ネガティブ 除外 避ける 低品質 破綻',
  dialogue: 'セリフ 台詞 話す 囁く 声',
  light: '光 照明 ライティング',
  audio: '音 音楽 効果音',
}

/**
 * 候補カテゴリを、採用チップ（#122）の 7 ロールへ寄せる。
 * チップの語彙は #117 のままなので、細かいカテゴリは近い役割にまとめる。
 */
export function candidateChipRole(role: CandidateRole): PromptRole {
  switch (candidateCategory(role)) {
    case 'identity':
    case 'face':
    case 'hair':
    case 'body':
    case 'outfit':
    case 'nude':
      return 'identity'
    case 'pose':
    case 'action':
    case 'expression':
      return 'action'
    case 'camera':
      return 'camera'
    case 'lighting':
      return 'light'
    case 'place':
    case 'props':
    case 'style':
    case 'quality':
    case 'negative':
      return 'style'
    case 'dialogue':
      return 'dialogue'
  }
}

/** 旧ロールを新しいカテゴリへ寄せる（表示・絞り込みの両方で使う）。 */
export function candidateCategory(role: CandidateRole): CandidateCategory {
  if ((CANDIDATE_CATEGORIES as readonly string[]).includes(role)) {
    return role as CandidateCategory
  }
  return role === 'light' ? 'lighting' : 'style'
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
  if (filters.roles.length > 0) {
    const category = candidateCategory(candidate.role)
    if (!filters.roles.some((role) => candidateCategory(role) === category)) return false
  }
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

const CATEGORY_PATTERNS: Readonly<Record<CandidateCategory, RegExp>> = {
  camera:
    /\b(?:camera|shot|lens|angle|pov|pan|tilt|zoom|focus)\b|close-up|closeup|wide shot|medium shot|full shot|framing|composition|point of view|handheld|fisheye|locked-off|locked off|dolly|bokeh|35mm|50mm|85mm|24fps|aperture|depth of field|over the shoulder|frame edges|frame border|in frame|out of frame|肩越し|構図|カメラ|アングル|俯瞰|煽り|望遠|広角/i,
  lighting:
    /\b(?:lighting|light|lit|neon|lamp|lantern|glow|shadow|shadows|flash|daylight|sunlight|moonlight|sun|midday|overcast|dusk|twilight|dawn|candle|candlelight|fluorescent)\b|window light|natural light|ambient light|rim light|backlight|backlit|golden hour|blue hour|studio light|softbox|ハイキー|ローキー|光|照明|ライティング|逆光|影|ネオン|夕日|朝日/i,
  outfit:
    /\b(?:wearing|dressed|outfit|clothes|clothing|shirt|t-shirt|coat|jacket|skirt|dress|pants|jeans|trousers|shorts|sweater|hoodie|uniform|suit|tie|necktie|hat|cap|glasses|sunglasses|scarf|gloves|boots|shoes|sneakers|heels|lingerie|swimsuit|bikini|armor|costume|jewelry|necklace|earrings)\b|buttoned|opaque|服|衣装|着て|着た|コート|シャツ|スカート|ドレス|制服|帽子|眼鏡|靴/i,
  nude: /\b(?:nude|naked|topless|bottomless|bare|undressed)\b|completely nude|fully nude|全裸|裸/i,
  hair: /\b(?:hair|hairstyle|bob|bangs|ponytail|braid|braids|bun|curls|curly|wavy|blonde|brunette|redhead)\b|long hair|short hair|silver hair|white hair|black hair|髪|前髪|ポニーテール|三つ編み|お団子|金髪|銀髪|黒髪/i,
  body: /\b(?:body|skin|breast|breasts|chest|waist|thighs|legs|curves|slim|slender|muscular|athletic|pregnant|tattoo)\b|pale skin|matte skin|肌|身体|体|胸|腰|脚|太もも/i,
  face: /\b(?:face|facial|eyes|eye|lips|mouth|nose|cheeks|eyebrows|eyelashes|freckles|dimples|jawline|gaze)\b|exact face|顔|瞳|目|唇|鼻|頬|眉毛|そばかす/i,
  pose: /\b(?:pose|posing|standing|sitting|kneeling|lying|leaning|crouching)\b|crossed arms|hands on hips|looking back|looking away|contrapposto|ポーズ|立ち|座り|膝|横たわ|振り返|腕組み|手を腰/i,
  action:
    /\b(?:walking|walk|running|run|jumping|jump|dancing|dance|turning|turns|opens|opening|holds|holding|reaches|reaching|pouring|reading|writing|fighting|driving|flying|swimming|eating|drinking|throws)\b|picks up|動作|歩|走|跳|踊|振|開け|持|読|書|戦/i,
  expression:
    /\b(?:expression|smile|smiling|grin|laugh|laughing|cry|crying|tears|sad|angry|surprised|serious|frown|pout|blush|smirk)\b|表情|微笑|笑|泣|怒|驚|真剣|照れ/i,
  place:
    /\b(?:place|room|street|city|town|village|forest|woods|beach|ocean|sea|mountain|desert|station|platform|interior|exterior|background|setting|landscape|alley|rooftop|cafe|office|school|hospital|house|home|garden)\b|路地|部屋|街|森|海|山|砂漠|駅|背景|屋内|屋外|屋上|教室|病院/i,
  props:
    /\b(?:props|prop|table|chair|desk|cup|mug|book|umbrella|sword|knife|gun|phone|car|bicycle|window|door|mirror|vase|flowers|bottle|glass|bag|clock|rope|chain)\b|小物|机|椅子|テーブル|コップ|本|傘|提灯|剣|銃|電話|車|窓|ドア|鏡|花/i,
  style:
    /\b(?:style|anime|manga|illustration|painting|watercolor|sketch|comic|cinematic|monochrome|sepia|vhs|analog|candid|amateur|documentary|photograph|realistic|surreal)\b|line art|cel-shaded|cel shaded|3d render|film grain|画風|水彩|油絵|イラスト|アニメ|漫画|質感|フィルム|モノクロ|写実/i,
  quality:
    /\b(?:8k|4k|uhd|hd)\b|photorealistic|photo-realistic|masterpiece|best quality|high quality|high resolution|ultra[ -]detailed|sharp focus|professional|no watermark|without watermark|高画質|高精細|最高品質/i,
  identity:
    /\b(?:1girl|1boy|2girls|2boys|woman|women|man|men|girl|boy|character|person|people|portrait|figure|subject|adult|teen|child)\b|人物|女性|男性|少女|少年|被写体|キャラ|大人/i,
  negative:
    /negative prompt|bad anatomy|worst quality|low quality|lowres|low-res|blurry|deformed|disfigured|extra fingers|extra limbs|jpeg artifacts|do not|\bavoid\b|\bwithout\b|no text|no logo|ネガティブ|避け|除外/i,
  dialogue:
    /<d>|<\/d>|\[japanese\]|\b(?:says?|said|whisper(?:s|ed)?|voice|moan|breath|speech|dialogue)\b|と[呟囁言]|セリフ|台詞/i,
}

/**
 * Rust `promptlab::category::RULES` と同じ判定順。
 * `camera > lighting > nude > outfit > hair > body > face > pose > action > expression >
 * place > props > style > quality > identity > negative > dialogue`。
 */
const CATEGORY_PRIORITY: readonly CandidateCategory[] = [
  'camera',
  'lighting',
  'nude',
  'outfit',
  'hair',
  'body',
  'face',
  'pose',
  'action',
  'expression',
  'place',
  'props',
  'style',
  'quality',
  'identity',
  'negative',
  'dialogue',
]

/** 本文からカテゴリを推定する。判定できなければ STYLE。 */
export function inferRole(text: string): CandidateCategory {
  const normalized = normalizeForSearch(text)
  const compact = normalized.replace(/\s+/g, '')
  const japanese = /[\u3040-\u30ff\u3400-\u9fff]/.test(text)
  // `……` や `...` だけの行、日本語の `……` を挟む話し言葉はセリフ。
  if (/^[.…。]{2,}$/.test(compact) || (japanese && text.includes('…'))) return 'dialogue'
  if (
    japanese &&
    /(?:[?？]|よ。|ね。|の。|わ。|かな。|だよ|でよ|ください|ます。|ました。|ません。|だめ|やだ|よ|ね)$/.test(
      normalized,
    )
  ) {
    return 'dialogue'
  }

  // 音のカテゴリは廃止。環境音の決まり文句だけ style として先に見る。
  if (/room tone|soundscape|ambient|sound design/i.test(normalized)) return 'style'

  for (const category of CATEGORY_PRIORITY) {
    // 否定文は action / place ではなく quality に倒す。
    if (category === 'action' && /\b(?:no|never|without)\b/i.test(normalized)) {
      return 'quality'
    }
    if (CATEGORY_PATTERNS[category].test(normalized)) return category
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

/**
 * 候補にしない断片か（Rust `importer::is_noise_text` と同じ考え方）。
 * 括弧だけのメタ情報、5 語未満で動詞句の途中から始まる断片を弾く。
 */
export function isNoiseCandidate(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  const lower = trimmed.toLowerCase()
  const wrapped =
    (trimmed.startsWith('(') && trimmed.endsWith(')')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  if (wrapped && /\d/.test(lower)) return true

  const words = lower.split(/\s+/).filter(Boolean)
  if (words.length < 5) {
    const first = words[0] ?? ''
    if (
      [
        'and',
        'define',
        'defines',
        'give',
        'gives',
        'keep',
        'keeps',
        'show',
        'shows',
        'make',
        'makes',
        'take',
        'takes',
      ].includes(first)
    ) {
      return true
    }
  }
  return false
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
        role: CANDIDATE_CATEGORIES[index % CANDIDATE_CATEGORIES.length],
        id: `perf-${index + 1}`,
        now: now - index * 1000,
      }),
      favorite: index % 17 === 0,
      usage: index % 5 === 0 ? 0 : index % 3,
    }
  })
}
