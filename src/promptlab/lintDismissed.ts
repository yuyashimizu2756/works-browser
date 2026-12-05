/**
 * #219: lint の指摘をクリップ（draftId）ごとに隠すための保存。
 *
 * localStorage の 1 キーに `{ [draftId]: string[] }` をまとめて持つ。
 * 値は `level|message`（`findingKey`）で、本文を含むため指摘ごとに一意。
 * 壊れた JSON・型違いは空として扱い、表示や編集を止めない。
 */
import type { LintFinding } from './lint'

export const LINT_DISMISSED_KEY = 'works-browser.promptlab.lint-dismissed.v1'

export type DismissedStore = Record<string, string[]>

function storage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    // プライベートモードなどで localStorage 自体が読めない環境でも動かす。
    return null
  }
}

function sanitizeStore(value: unknown): DismissedStore {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const store: DismissedStore = {}
  for (const [draftId, keys] of Object.entries(value as Record<string, unknown>)) {
    if (!draftId || !Array.isArray(keys)) continue
    const clean: string[] = []
    for (const key of keys) {
      if (typeof key !== 'string' || key.length === 0 || clean.includes(key)) continue
      clean.push(key)
    }
    if (clean.length > 0) store[draftId] = clean
  }
  return store
}

function readStore(): DismissedStore {
  const store = storage()
  if (!store) return {}
  try {
    const raw = store.getItem(LINT_DISMISSED_KEY)
    if (!raw) return {}
    return sanitizeStore(JSON.parse(raw) as unknown)
  } catch {
    return {}
  }
}

function writeStore(store: DismissedStore): void {
  const target = storage()
  if (!target) return
  try {
    target.setItem(LINT_DISMISSED_KEY, JSON.stringify(store))
  } catch {
    // 容量超過などで保存できなくても、その場の非表示は効かせる。
  }
}

/** 指摘を一意に識別するキー（本文を含むので指摘ごとに一意）。 */
export function findingKey(finding: LintFinding): string {
  return `${finding.level}|${finding.message}`
}

/** そのクリップで隠した指摘のキー一覧。無い・壊れている場合は空。 */
export function readDismissed(draftId: string): string[] {
  return readStore()[draftId] ?? []
}

/** 1 件を隠して保存し、隠したキー一覧を返す。 */
export function dismissFinding(draftId: string, finding: LintFinding): string[] {
  return dismissFindings(draftId, [finding])
}

/** 複数件（「すべて隠す」）をまとめて隠して保存し、隠したキー一覧を返す。 */
export function dismissFindings(
  draftId: string,
  findings: readonly LintFinding[],
): string[] {
  const store = readStore()
  const current = store[draftId] ?? []
  const next = current.slice()
  for (const finding of findings) {
    const key = findingKey(finding)
    if (!next.includes(key)) next.push(key)
  }
  if (next.length > 0) {
    store[draftId] = next
    writeStore(store)
  }
  return next
}

/** そのクリップの非表示を全解除する。 */
export function restoreDismissed(draftId: string): void {
  const store = readStore()
  if (!(draftId in store)) return
  delete store[draftId]
  writeStore(store)
}
