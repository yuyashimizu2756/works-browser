/**
 * #164: プロンプトの lint（矛盾検出と事前警告）。
 *
 * 生成前に「このままだと破綻する」組み合わせを見つける純関数。
 * `lintComposition(composition, refs)` に採用 / ネガティブのチップと、
 * 参照画像のファイル名（`index.json` の `ref`）を渡す。
 *
 * - ルールは `LINT_RULES` の配列。`LintRule` を 1 本足すだけで拡張できる。
 * - `chip` には該当チップの本文（`PromptChip.text`）を入れる。画面は本文を
 *   正規化してハイライトに使う。
 * - 参照画像との矛盾はファイル名からの推測なので `warn`。語の衝突のように
 *   はっきりした矛盾だけを `error` にして、生成前の確認ダイアログに出す。
 *
 * 誤検知を避けるための線引き:
 * - 長さ・乾湿は対象を限定する（`short hair` × `long hair`、
 *   `dry skin` × `wet skin` など）。`short` × `long` の素の語だけでは
 *   「short hair, long legs」を矛盾としない。
 * - 被覆のルールは、露出の判断が分かれる衣装（水着・下着・タオルなど）と
 *   着替え / 試着のシーンに限る。普通の `wearing a jacket` では出さない。
 * - 否定（`no hat` など）は対象外。プロンプトの否定は生成側の解釈に
 *   委ね、ここでは語の有無だけで判定する。
 */
import {
  MAX_PROMPT_WEIGHT,
  MIN_PROMPT_WEIGHT,
  type PromptChip,
  type PromptComposition,
} from './composition'

export type LintLevel = 'error' | 'warn'

export type LintFinding = {
  level: LintLevel
  /** 画面にそのまま出す短い説明（日本語）。 */
  message: string
  /** 該当チップの本文。UI は正規化した本文でチップをハイライトする。 */
  chip?: string
}

/** ルールに渡す、正規化済みのビュー。 */
export type LintContext = {
  composition: PromptComposition
  /** 参照画像の名前（パスでもよい。最後の要素だけを見る）。 */
  refs: readonly string[]
  /** 採用チップを正規化して 1 本にしたもの。 */
  adoptedText: string
  /** ネガティブチップを正規化して 1 本にしたもの。 */
  negativeText: string
}

export type LintRule = {
  id: string
  check: (context: LintContext) => LintFinding[]
}

/** チップのハイライト用（同じ本文に error と warn が付いたら error を優先）。 */
export type LintHighlight = {
  text: string
  level: LintLevel
}

/* ------------------------------------------------------------- text helpers */

/** 全角半角・大文字小文字・連続空白を吸収する（`candidateModel` と同じ考え方）。 */
function normalizeText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u3000\s]+/g, ' ')
    .trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 英単語として現れるか。`_` `-` も区切りとして扱う
 * （`bob_ref.jpg` の `bob` を拾い、`bobby` は拾わない）。
 */
function includesTerm(text: string, term: string): boolean {
  const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}([^a-z0-9]|$)`)
  return pattern.test(text)
}

function includesAny(text: string, terms: readonly string[]): string | null {
  return terms.find((term) => includesTerm(text, term)) ?? null
}

function chipTextFor(
  chips: readonly PromptChip[],
  terms: readonly string[],
): string | undefined {
  return chips.find((chip) => includesAny(normalizeText(chip.text), terms))?.text
}

function joinChips(chips: readonly PromptChip[]): string {
  return normalizeText(chips.map((chip) => chip.text).join(' '))
}

/* --------------------------------------------------------------- 相反する語 */

type Contradiction = {
  id: string
  left: readonly string[]
  right: readonly string[]
  message: (left: string, right: string) => string
}

const CONTRADICTIONS: readonly Contradiction[] = [
  {
    id: 'nude-vs-clothed',
    left: ['nude', 'naked'],
    right: ['wearing', 'clothed', 'dressed'],
    message: (left, right) => `裸（${left}）と着衣（${right}）が同時に指定されています`,
  },
  {
    id: 'open-vs-buttoned',
    left: ['open', 'unbuttoned'],
    right: ['buttoned', 'closed'],
    message: (left, right) => `「${left}」と「${right}」が同時に指定されています（開閉）`,
  },
  {
    id: 'short-vs-long',
    left: ['short hair', 'short-haired', 'short sleeves', 'short-sleeved', 'short skirt'],
    right: ['long hair', 'long-haired', 'long sleeves', 'long-sleeved', 'long skirt'],
    message: (left, right) => `「${left}」と「${right}」が同時に指定されています（長さ）`,
  },
  {
    id: 'dry-vs-wet',
    left: ['dry skin', 'dry hair'],
    right: ['wet skin', 'wet hair'],
    message: (left, right) => `「${left}」と「${right}」が同時に指定されています（乾湿）`,
  },
]

function contradictionRule(spec: Contradiction): LintRule {
  return {
    id: `contradiction:${spec.id}`,
    check: ({ composition, adoptedText }) => {
      const left = includesAny(adoptedText, spec.left)
      const right = includesAny(adoptedText, spec.right)
      if (!left || !right) return []
      return [
        {
          level: 'error',
          message: spec.message(left, right),
          chip:
            chipTextFor(composition.adopted, spec.left) ??
            chipTextFor(composition.adopted, spec.right),
        },
      ]
    },
  }
}

/* ------------------------------------------------------- 参照画像との矛盾 */

type RefHint = {
  id: string
  /** 参照画像の名前（またはパス）に含まれたら「こちらが正」とみなす語。 */
  reference: readonly string[]
  /** 参照と食い違うプロンプトの語。 */
  conflict: readonly string[]
  message: (refName: string, term: string) => string
}

const REF_HINTS: readonly RefHint[] = [
  {
    id: 'bob-vs-long-hair',
    reference: ['bob', 'bob cut', 'bob-cut'],
    conflict: ['long hair', 'long-haired', 'ponytail'],
    message: (refName, term) =>
      `参照画像「${refName}」はボブですが、プロンプトは「${term}」です`,
  },
  {
    id: 'swimsuit-vs-dress',
    reference: ['swimsuit', 'swimwear', 'bikini'],
    conflict: ['dress', 'gown'],
    message: (refName, term) =>
      `参照画像「${refName}」は水着ですが、プロンプトは「${term}」です`,
  },
]

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function refHintRule(spec: RefHint): LintRule {
  return {
    id: `reference:${spec.id}`,
    check: ({ composition, refs, adoptedText }) => {
      const conflict = includesAny(adoptedText, spec.conflict)
      if (!conflict) return []
      const refName = refs
        .map(fileNameOf)
        .find((name) => includesAny(normalizeText(name), spec.reference))
      if (!refName) return []
      return [
        {
          level: 'warn',
          message: spec.message(refName, conflict),
          chip: chipTextFor(composition.adopted, spec.conflict),
        },
      ]
    },
  }
}

/* --------------------------------------------------------------- 衣装の被覆 */

/** 被覆の有無で仕上がりが変わる衣装。普通の上着は含めない（誤検知対策）。 */
const COVERAGE_GARMENTS = [
  'bikini',
  'swimsuit',
  'swimwear',
  'lingerie',
  'underwear',
  'nightgown',
  'camisole',
  'leotard',
  'towel',
  'robe',
]

/** 着替え・試着のシーン。 */
const DRESSING_SCENES = [
  'getting dressed',
  'putting on clothes',
  'changes into',
  'changing into',
  'trying on',
]

/** 被覆を明示する語（どれか 1 つあれば警告しない）。 */
const COVERAGE_TERMS = [
  'covers completely',
  'fully covered',
  'fully-covered',
  'complete coverage',
  'full coverage',
  'modest coverage',
  'no exposed skin',
  'fully dressed',
]

const coverageRule: LintRule = {
  id: 'clothing:coverage',
  check: ({ composition, adoptedText }) => {
    const garment = includesAny(adoptedText, COVERAGE_GARMENTS)
    const scene = garment ? null : includesAny(adoptedText, DRESSING_SCENES)
    if (!garment && !scene) return []
    if (includesAny(adoptedText, COVERAGE_TERMS)) return []

    return [
      {
        level: 'warn',
        message: garment
          ? `露出の判断が分かれる衣装（${garment}）がありますが、被覆の指定（例: covers completely）がありません`
          : '着替え・試着のシーンですが、被覆の指定（例: covers completely）がありません',
        chip:
          chipTextFor(composition.adopted, COVERAGE_GARMENTS) ??
          chipTextFor(composition.adopted, DRESSING_SCENES),
      },
    ]
  },
}

/* ------------------------------------------------------- 重複と weight 範囲 */

function duplicateFindings(
  chips: readonly PromptChip[],
  label: '採用' | 'ネガティブ',
): LintFinding[] {
  const level: LintLevel = label === '採用' ? 'error' : 'warn'
  const seen = new Set<string>()
  const findings: LintFinding[] = []
  for (const chip of chips) {
    const key = normalizeText(chip.text)
    if (!key) continue
    if (seen.has(key)) {
      findings.push({
        level,
        message: `${label}チップ「${chip.text}」が重複しています`,
        chip: chip.text,
      })
      continue
    }
    seen.add(key)
  }
  return findings
}

const duplicateRule: LintRule = {
  id: 'chip:duplicate',
  check: ({ composition }) => [
    ...duplicateFindings(composition.adopted, '採用'),
    ...duplicateFindings(composition.negative, 'ネガティブ'),
  ],
}

function weightFindings(
  chips: readonly PromptChip[],
  label: '採用' | 'ネガティブ',
): LintFinding[] {
  return chips
    .filter(
      (chip) =>
        !Number.isFinite(chip.weight) ||
        chip.weight < MIN_PROMPT_WEIGHT ||
        chip.weight > MAX_PROMPT_WEIGHT,
    )
    .map((chip) => ({
      level: 'error' as const,
      message: `${label}チップ「${chip.text}」の weight が範囲外です（${MIN_PROMPT_WEIGHT}–${MAX_PROMPT_WEIGHT}）`,
      chip: chip.text,
    }))
}

const weightRule: LintRule = {
  id: 'chip:weight-range',
  check: ({ composition }) => [
    ...weightFindings(composition.adopted, '採用'),
    ...weightFindings(composition.negative, 'ネガティブ'),
  ],
}

/* -------------------------------------------------------------------- 本体 */

/** 追加しやすいよう、ルールは 1 本 1 エントリで並べる。 */
export const LINT_RULES: readonly LintRule[] = [
  ...CONTRADICTIONS.map(contradictionRule),
  ...REF_HINTS.map(refHintRule),
  coverageRule,
  duplicateRule,
  weightRule,
]

export function createLintContext(
  composition: PromptComposition,
  refs: readonly string[] = [],
): LintContext {
  return {
    composition,
    refs,
    adoptedText: joinChips(composition.adopted),
    negativeText: joinChips(composition.negative),
  }
}

/**
 * 構成を検査する。指摘が無ければ空配列。
 * `error` を先に並べ、同じレベルはルールの順（決まった順）で返す。
 */
export function lintComposition(
  composition: PromptComposition,
  refs: readonly string[] = [],
): LintFinding[] {
  return runRules(createLintContext(composition, refs))
}

/**
 * #203: 生成に使う本文（effective prompt）を検査する。
 *
 * チップモードは今までどおり `lintComposition`。直接編集モードは、入力した
 * 本文をそのまま 1 本のテキストとして矛盾・参照画像・被覆のルールへ渡す。
 * チップが無いので「重複」「weight 範囲」は採用側では反応しない（ネガティブは
 * チップのままなので、そちらは今までどおり検査する）。
 *
 * `(text:1.25)` の括弧は本文の一部として保持し、分解しない。
 */
export function lintEffectivePrompt(
  composition: PromptComposition,
  refs: readonly string[] = [],
): LintFinding[] {
  if (!composition.manual) return lintComposition(composition, refs)
  return runRules({
    composition: { ...composition, adopted: [] },
    refs,
    adoptedText: normalizeText(composition.raw),
    negativeText: joinChips(composition.negative),
  })
}

function runRules(context: LintContext): LintFinding[] {
  const seen = new Set<string>()
  const findings: LintFinding[] = []

  for (const rule of LINT_RULES) {
    for (const finding of rule.check(context)) {
      const key = `${finding.level}|${finding.chip ?? ''}|${finding.message}`
      if (seen.has(key)) continue
      seen.add(key)
      findings.push(finding)
    }
  }

  return findings.sort((a, b) => {
    if (a.level === b.level) return 0
    return a.level === 'error' ? -1 : 1
  })
}

export function hasLintErrors(findings: readonly LintFinding[]): boolean {
  return findings.some((finding) => finding.level === 'error')
}

/** チップをハイライトするための一覧。error が付いた本文は error として返す。 */
export function lintHighlights(findings: readonly LintFinding[]): LintHighlight[] {
  const byText = new Map<string, LintLevel>()
  for (const finding of findings) {
    if (!finding.chip) continue
    if (finding.level === 'error' || !byText.has(finding.chip)) {
      byText.set(finding.chip, finding.level)
    }
  }
  return [...byText].map(([text, level]) => ({ text, level }))
}
