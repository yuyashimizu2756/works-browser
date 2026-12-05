/**
 * #189: 工房の中央 / 右ペインのタブと、下部の生成バー。
 *
 * - 中央は「プロンプト / 生成」。既定はプロンプトで、切り替えても縦に積まない
 * - 右は「プレビュー / 結果 / 履歴」。既定は結果、プレビューは既定で非表示
 * - 生成バーは中央 + 右の下にまたがり、状態・進捗・生成 / 中止を 1 か所に集約
 * - `Ctrl+E` でプロンプトのエディタを折りたたむ
 * - タブの選択は再マウント（再起動相当）後も復元される
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptComposition } from '../src/promptlab/composition'
import type { PromptLabClip } from '../src/promptlab/clipModel'
import { PromptLabView, type PromptLabTake } from '../src/promptlab/PromptLabView'
import { PROMPT_TABS_STORAGE_KEY } from '../src/promptlab/viewLayout'

vi.mock('../src/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      loadConfig: vi.fn().mockResolvedValue({ comfy_template_path: '' }),
      comfyTemplateList: vi.fn().mockResolvedValue({ templates: [] }),
      h3Status: vi.fn().mockResolvedValue(null),
      h3Results: vi.fn().mockResolvedValue([]),
    },
  }
})

const CLIP: PromptLabClip = {
  id: 'X:/prompts/batch-01/clips/a.mp4',
  name: 'batch-01 / a',
  title: 'batch-01 / a',
  thumbSrc: null,
  path: 'X:/prompts/batch-01/clips/a.mp4',
  clipPath: 'X:/prompts/batch-01/clips/a.mp4',
  prompt: 'an adult woman with a bob\ncamera slowly pans left',
}

const COMPOSITION: PromptComposition = {
  adopted: [
    { text: 'an adult woman with a bob', role: 'identity', weight: 1.25 },
    { text: 'camera slowly pans left', role: 'camera', weight: 1 },
  ],
  negative: [],
}

const TAKE: PromptLabTake = {
  id: 'take-1',
  name: 'take 1',
  thumbSrc: null,
  path: 'X:/out/batch/clips/take-1.mp4',
}

function renderView(props: { takes?: readonly (typeof TAKE)[] } = {}) {
  return render(
    <PromptLabView
      clips={[CLIP]}
      takes={props.takes ?? [TAKE]}
      initialComposition={COMPOSITION}
    />,
  )
}

function tab(name: RegExp): HTMLElement {
  return screen.getByRole('tab', { name })
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#189 中央ペインのタブ', () => {
  it('既定はプロンプトで、生成へ切り替えると設定だけを出す', () => {
    const { container } = renderView()

    expect(tab(/^プロンプト/)).toHaveAttribute('aria-selected', 'true')
    expect(tab(/^生成/)).toHaveAttribute('aria-selected', 'false')
    expect(container.querySelector('#promptlab-panel-prompt')).not.toHaveClass('hidden')
    expect(container.querySelector('#promptlab-panel-gen')).toHaveClass('hidden')
    expect(screen.getByRole('listbox', { name: '候補' })).toBeInTheDocument()

    fireEvent.click(tab(/^生成/))

    expect(tab(/^生成/)).toHaveAttribute('aria-selected', 'true')
    expect(container.querySelector('#promptlab-panel-gen')).not.toHaveClass('hidden')
    expect(container.querySelector('#promptlab-panel-prompt')).toHaveClass('hidden')
    expect(screen.getByRole('heading', { name: 'H3 生成' })).toBeInTheDocument()
    // 生成タブでも下部の生成バーは同じ 1 か所に出る。
    expect(container.querySelectorAll('[data-h3-generate]')).toHaveLength(1)
  })

  it('選んだタブは再マウント（再起動相当）後も復元される', () => {
    const first = renderView()
    fireEvent.click(tab(/^生成/))
    expect(JSON.parse(window.localStorage.getItem(PROMPT_TABS_STORAGE_KEY) ?? '{}')).toMatchObject({
      center: 'gen',
    })
    first.unmount()

    renderView()
    expect(tab(/^生成/)).toHaveAttribute('aria-selected', 'true')
  })

  it('Ctrl+E でエディタを折りたたみ、もう一度で開く', () => {
    const { container } = renderView()

    expect(container.querySelector('[data-promptlab-editor-collapsed]')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'エディタを折りたたむ（Ctrl+E）' }),
    ).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'e', ctrlKey: true })

    expect(container.querySelector('[data-promptlab-editor-collapsed]')).not.toBeNull()
    expect(
      screen.getByRole('button', { name: 'エディタを表示（Ctrl+E）' }),
    ).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'e', ctrlKey: true })
    expect(container.querySelector('[data-promptlab-editor-collapsed]')).toBeNull()
  })
})

describe('#189 右ペインのタブ', () => {
  it('プレビュー / 結果 / 履歴を切り替えられ、結果が既定', () => {
    renderView()

    expect(tab(/^プレビュー$/)).toHaveAttribute('aria-selected', 'false')
    expect(tab(/^結果/)).toHaveAttribute('aria-selected', 'true')
    expect(tab(/^履歴$/)).toHaveAttribute('aria-selected', 'false')

    // クリップを選ぶとプレビューへ移り、既定の非表示プレースホルダを出す（#187）。
    fireEvent.click(
      document
        .querySelector<HTMLElement>(
          '[data-prompt-media-id="X:/prompts/batch-01/clips/a.mp4"]',
        )!
        .querySelector('button')!,
    )
    expect(tab(/^プレビュー$/)).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('プレビューは非表示です')).toBeInTheDocument()

    fireEvent.click(tab(/^履歴$/))
    expect(tab(/^履歴$/)).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(tab(/^結果/))
    expect(screen.getByRole('button', { name: '「take 1」を比較に追加' })).toBeInTheDocument()
  })
})

describe('#189 下部の生成バー', () => {
  it('中央 + 右の下にまたがり、状態・進捗・生成ボタンを 1 つだけ持つ', () => {
    const { container } = renderView()

    const row = container.querySelector<HTMLElement>('[data-promptlab-gen-bar-row]')
    expect(row).not.toBeNull()
    expect(row?.className).toContain('grid-cols-')

    const bar = container.querySelector<HTMLElement>('[data-promptlab-gen-bar]')
    expect(bar).not.toBeNull()
    expect(bar?.className).toContain('col-span-2')
    expect(bar?.contains(row?.firstElementChild)).toBe(false)

    // 左ペイン（クリップ）には生成ボタンを置かない。
    const clipPane = screen.getByRole('region', { name: 'クリップ' })
    expect(within(clipPane).queryByRole('button', { name: '生成' })).toBeNull()

    const actions = container.querySelector<HTMLElement>('[data-h3-actions]')
    expect(actions?.className).toContain('sticky')
    expect(actions?.className).toContain('bottom-0')
    expect(bar?.contains(actions!)).toBe(true)

    const status = container.querySelector('[data-h3-status]')
    expect(bar?.contains(status)).toBe(true)
    expect(container.querySelectorAll('[data-h3-status]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-h3-generate]')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '生成' })).toBeInTheDocument()
  })

  it('中央タブを切り替えても生成バーは同じ場所に残る', () => {
    const { container } = renderView()
    const bar = container.querySelector('[data-promptlab-gen-bar]')
    const button = screen.getByRole('button', { name: '生成' })

    fireEvent.click(tab(/^生成/))
    expect(container.querySelector('[data-promptlab-gen-bar]')).toBe(bar)
    expect(screen.getByRole('button', { name: '生成' })).toBe(button)

    fireEvent.click(tab(/^プロンプト/))
    expect(container.querySelector('[data-promptlab-gen-bar]')).toBe(bar)
    expect(screen.getByRole('button', { name: '生成' })).toBe(button)
  })
})

describe('#217 ペインが下端まで伸びる', () => {
  it('クリップ・中央・右の section は flex-1 で親の高さを埋める', () => {
    renderView()
    for (const name of ['クリップ', 'プロンプトと生成', 'プレビューと生成結果']) {
      const section = screen.getByRole('region', { name })
      expect(section.className.split(/\s+/)).toEqual(
        expect.arrayContaining(['flex', 'flex-col', 'flex-1', 'min-h-0']),
      )
    }
  })

  it('採用ペインとエディタ、候補ペインが縦を埋める構造になっている', () => {
    renderView()
    const center = screen.getByRole('region', { name: 'プロンプトと生成' })
    const zone = center.querySelector<HTMLElement>('[data-promptlab-adopt-zone]')
    expect(zone).not.toBeNull()
    const editorWrapper = zone!.firstElementChild as HTMLElement
    expect(editorWrapper.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['flex', 'flex-col']),
    )

    const header = screen.getByRole('heading', { name: 'プロンプト編集' })
    const editor = header.parentElement?.parentElement as HTMLElement
    expect(editor.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['flex-1', 'min-h-0', 'flex-col']),
    )

    const candidates = document.querySelector<HTMLElement>('[data-promptlab-candidates]')
    expect(candidates).not.toBeNull()
    expect(candidates!.className).toContain('h-full')
  })
})
