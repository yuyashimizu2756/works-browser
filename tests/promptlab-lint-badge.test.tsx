/**
 * #219: lint をバッジ化し、クリップごとに個別に隠す。
 *
 * - 常時は件数入りのバッジだけ（一覧は閉じている）
 * - `×` でその 1 件だけ隠す / 「すべて隠す」「戻す」
 * - 非表示は draftId ごとに localStorage へ保存し、再マウントで復元する
 * - 別の draftId には影響しない / 壊れた保存値でも落ちない
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { LintFinding } from '../src/promptlab/lint'
import { LINT_DISMISSED_KEY } from '../src/promptlab/lintDismissed'
import { PromptLintBar } from '../src/promptlab/PromptLintBar'

const FINDINGS: LintFinding[] = [
  {
    level: 'warn',
    message: '露出の判断が分かれる衣装（towel）がありますが、被覆の指定がありません',
    chip: 'towel',
  },
  {
    level: 'warn',
    message: '参照画像「bob-ref.png」はボブですが、プロンプトは「long hair」です',
    chip: 'long hair',
  },
  {
    level: 'error',
    message: '裸（nude）と着衣（wearing）が同時に指定されています',
    chip: 'nude figure',
  },
]

function bar(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-promptlab-lint]')!
}

function panel(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-promptlab-lint-panel]')
}

function openPanel(draftId = 'clip:1') {
  render(<PromptLintBar findings={FINDINGS} draftId={draftId} />)
  fireEvent.click(within(bar()).getByRole('button'))
  return panel()!
}

function rowFor(text: RegExp): HTMLElement {
  const row = screen.getByText(text).closest<HTMLElement>('[data-lint-finding]')
  if (!row) throw new Error('lint の行が見つかりません')
  return row
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#219 lint のバッジと個別の非表示', () => {
  it('指摘があっても常時はバッジだけで、クリックで一覧を開く', () => {
    render(<PromptLintBar findings={FINDINGS} draftId="clip:1" />)

    expect(bar()).toHaveAttribute('data-promptlab-lint', 'error')
    expect(bar()).toHaveTextContent('ERR 1')
    // 一覧は閉じている。
    expect(panel()).toBeNull()
    expect(screen.queryByText(/towel/)).toBeNull()

    fireEvent.click(within(bar()).getByRole('button'))
    expect(panel()).not.toBeNull()
    expect(panel()).toHaveTextContent('towel')
    expect(panel()).toHaveTextContent('bob-ref.png')
    expect(panel()).toHaveTextContent('nude')
  })

  it('× でその 1 件だけ隠し、他の指摘は残る', () => {
    openPanel()

    const before = document.querySelectorAll('[data-lint-finding]')
    expect(before).toHaveLength(3)

    fireEvent.click(within(rowFor(/towel/)).getByRole('button', { name: 'この指摘を隠す' }))

    const rows = [...document.querySelectorAll<HTMLElement>('[data-lint-finding]')]
    expect(rows).toHaveLength(2)
    expect(rows.some((row) => row.textContent?.includes('towel'))).toBe(false)
    expect(rows.some((row) => row.textContent?.includes('bob-ref.png'))).toBe(true)
    expect(rows.some((row) => row.textContent?.includes('nude'))).toBe(true)
  })

  it('同じ draftId で再マウントすると隠した状態が復元される', () => {
    const first = render(<PromptLintBar findings={FINDINGS} draftId="clip:1" />)
    fireEvent.click(within(bar()).getByRole('button'))
    fireEvent.click(within(rowFor(/towel/)).getByRole('button', { name: 'この指摘を隠す' }))
    first.unmount()

    render(<PromptLintBar findings={FINDINGS} draftId="clip:1" />)
    fireEvent.click(within(bar()).getByRole('button'))
    const rows = [...document.querySelectorAll<HTMLElement>('[data-lint-finding]')]
    expect(rows).toHaveLength(2)
    expect(rows.some((row) => row.textContent?.includes('towel'))).toBe(false)
  })

  it('別の draftId では隠れていない', () => {
    const first = render(<PromptLintBar findings={FINDINGS} draftId="clip:1" />)
    fireEvent.click(within(bar()).getByRole('button'))
    fireEvent.click(within(rowFor(/towel/)).getByRole('button', { name: 'この指摘を隠す' }))
    first.unmount()

    render(<PromptLintBar findings={FINDINGS} draftId="clip:2" />)
    fireEvent.click(within(bar()).getByRole('button'))
    const rows = [...document.querySelectorAll<HTMLElement>('[data-lint-finding]')]
    expect(rows).toHaveLength(3)
    expect(rows.some((row) => row.textContent?.includes('towel'))).toBe(true)
  })

  it('「すべて隠す」のあと「戻す」で全件復活する', () => {
    openPanel()

    fireEvent.click(screen.getByRole('button', { name: 'すべて隠す' }))
    expect(document.querySelectorAll('[data-lint-finding]')).toHaveLength(0)
    expect(bar()).toHaveTextContent('隠した 3')

    fireEvent.click(screen.getByRole('button', { name: /隠した指摘を戻す/ }))
    expect(document.querySelectorAll('[data-lint-finding]')).toHaveLength(3)
    expect(bar()).toHaveTextContent('ERR 1')
  })

  it('指摘 0 件・非表示 0 件なら何も描画しない', () => {
    const { container } = render(<PromptLintBar findings={[]} draftId="clip:1" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('壊れた localStorage でも落ちずにバッジを出す', () => {
    window.localStorage.setItem(LINT_DISMISSED_KEY, '{壊れた JSON')
    const first = render(<PromptLintBar findings={FINDINGS} draftId="clip:1" />)
    expect(bar()).toHaveAttribute('data-promptlab-lint', 'error')
    fireEvent.click(within(bar()).getByRole('button'))
    expect(document.querySelectorAll('[data-lint-finding]')).toHaveLength(3)
    first.unmount()

    // 型違い（配列でない値）も空として扱う。
    window.localStorage.setItem(LINT_DISMISSED_KEY, JSON.stringify({ 'clip:1': 'oops' }))
    render(<PromptLintBar findings={FINDINGS} draftId="clip:1" />)
    expect(bar()).toHaveAttribute('data-promptlab-lint', 'error')
    fireEvent.click(within(bar()).getByRole('button'))
    expect(document.querySelectorAll('[data-lint-finding]')).toHaveLength(3)
  })
})
