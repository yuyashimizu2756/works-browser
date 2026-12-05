/**
 * #217: 狭い採用ペインでもエディタのヘッダーが折り返さないこと。
 *
 * 幅はクラスで担保する（360–400px ではヒントを隠し、ボタンはアイコンのみ）。
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PromptEditor } from '../src/promptlab/PromptEditor'
import type { PromptBlock } from '../src/promptlab/composition'

const blocks: PromptBlock[] = [
  { id: 'a', text: 'A woman walks.', role: 'action', enabled: true, weight: 1 },
]

function renderEditor() {
  render(
    <PromptEditor
      blocks={blocks}
      original={blocks}
      onBlocksChange={() => {}}
      onDemote={() => {}}
      onSaveBookmark={() => {}}
      onCollapse={() => {}}
    />,
  )
}

describe('#217 エディタのヘッダー', () => {
  it('1 行に固定し、タイトルと件数は縮まない', () => {
    renderEditor()
    const title = screen.getByRole('heading', { name: 'プロンプト編集' })
    const header = title.parentElement as HTMLElement
    expect(header.className).toContain('flex-nowrap')
    expect(title.className).toContain('whitespace-nowrap')
    expect(title.className).toContain('shrink-0')
    const count = header.querySelector('span.tabular-nums')
    expect(count?.className).toContain('shrink-0')
  })

  it('狭いときはヒントを隠し、ボタンはアイコンのみ', () => {
    renderEditor()
    const hint = screen.getByText('1 文 = 1 ブロック / Enter で分割')
    expect(hint.className.split(/\s+/)).toContain('hidden')
    expect(hint.className).not.toContain('sm:inline')
    expect(hint.className).not.toContain('lg:inline')

    const collapse = screen.getByRole('button', { name: 'エディタを折りたたむ（Ctrl+E）' })
    expect(collapse.className).toContain('flex-none')
    const label = collapse.querySelector('span')
    expect(label?.className.split(/\s+/)).toContain('hidden')
  })
})
