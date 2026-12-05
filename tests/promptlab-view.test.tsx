/**
 * #122: 工房タブの画像表示 / 非表示とブクマ。
 *
 * - 起動時（全体が非表示）は `<img>` を 1 つも作らない
 * - 行末の目で 1 件だけ表示できる
 * - `Ctrl+Shift+H` で全体を切り替え、個別表示はリセットされる
 * - 保存 → 再マウント → 復元で構成が一致する
 * - 画面の構成を変えてもブクマは消えない
 */
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { ThumbnailVisibilityContext } from '../src/library/thumbnailVisibility'
import type { ThumbnailVisibilityValue } from '../src/library/thumbnailVisibility'
import { useThumbnailVisible } from '../src/library/useThumbnailVisible'
import { PromptLabView, type PromptLabViewProps } from '../src/promptlab/PromptLabView'
import {
  PROMPT_BOOKMARKS_STORAGE_KEY,
  readPromptBookmarks,
} from '../src/promptlab/bookmarks'
import type { PromptComposition } from '../src/promptlab/composition'

const COMPOSITION: PromptComposition = {
  adopted: [
    { text: 'an adult woman with a bob', role: 'identity', weight: 1.25 },
    { text: 'camera slowly pans left', role: 'camera', weight: 1 },
  ],
  negative: [{ text: 'blurry', role: 'action', weight: 1 }],
  manual: false,
  raw: '',
}

function Harness(props: PromptLabViewProps): ReactNode {
  const thumbnails = useThumbnailVisible(false)
  const value: ThumbnailVisibilityValue = {
    state: thumbnails.state,
    resolve: thumbnails.resolve,
    resolveRoot: thumbnails.resolveRoot,
    inheritedFrom: thumbnails.inheritedFrom,
    toggle: thumbnails.toggle,
  }
  return (
    <ThumbnailVisibilityContext.Provider value={value}>
      <PromptLabView {...props} />
    </ThumbnailVisibilityContext.Provider>
  )
}

function pressThumbnailShortcut() {
  fireEvent.keyDown(window, {
    key: 'h',
    ctrlKey: true,
    shiftKey: true,
    code: 'KeyH',
  })
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#122 工房の画像表示 / 非表示', () => {
  it('非表示中は <img> を作らず、行末の目で 1 件だけ表示できる', () => {
    const { container } = render(
      <Harness
        clips={[
          { id: 1, name: 'clip-a', thumbSrc: 'wbm://thumb/1' },
          { id: 2, name: 'clip-b', thumbSrc: 'wbm://thumb/2' },
        ]}
      />,
    )

    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(screen.getAllByRole('button', { name: /のサムネイルを表示$/ })).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: '「clip-a」のサムネイルを表示' }))

    expect(container.querySelectorAll('img')).toHaveLength(1)
    expect(
      container.querySelector('[data-prompt-media-id="1"]')?.querySelector('img'),
    ).not.toBeNull()
    expect(
      container.querySelector('[data-prompt-media-id="2"]')?.querySelector('img'),
    ).toBeNull()
    expect(
      screen.getByRole('button', { name: '「clip-a」のサムネイルを隠す' }),
    ).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('button', { name: '「clip-a」のサムネイルを隠す' }))
    expect(container.querySelectorAll('img')).toHaveLength(0)
  })

  it('Ctrl+Shift+H で全体を切り替え、個別表示はリセットされる', () => {
    const { container } = render(
      <Harness
        clips={[
          { id: 1, name: 'clip-a', thumbSrc: 'wbm://thumb/1' },
          { id: 2, name: 'clip-b', thumbSrc: 'wbm://thumb/2' },
        ]}
        takes={[{ id: 3, name: 'take-a', thumbSrc: 'wbm://thumb/3' }]}
      />,
    )

    const toggle = container.querySelector<HTMLElement>('[data-thumb-toggle="labeled"]')!
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(container.querySelectorAll('img')).toHaveLength(0)

    // 1 件だけ表示 → 全体トグルで全表示（個別の目は消える）
    fireEvent.click(screen.getByRole('button', { name: '「clip-a」のサムネイルを表示' }))
    expect(container.querySelectorAll('img')).toHaveLength(1)

    pressThumbnailShortcut()
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(container.querySelectorAll('img')).toHaveLength(3)
    expect(
      screen.queryByRole('button', { name: /のサムネイルを表示$/ }),
    ).toBeNull()

    // 戻すと全非表示。直前の個別表示は引き継がない
    pressThumbnailShortcut()
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(container.querySelectorAll('img')).toHaveLength(0)
    expect(screen.getAllByRole('button', { name: /のサムネイルを表示$/ })).toHaveLength(3)
  })

  it('一行だけ表示しても、ほかの行の <img> は作らない', () => {
    const { container } = render(
      <Harness takes={[{ id: 10, name: 'take-10', thumbSrc: 'wbm://thumb/10' }]} />,
    )

    fireEvent.click(screen.getByRole('button', { name: '「take-10」のサムネイルを表示' }))
    expect(container.querySelectorAll('img')).toHaveLength(1)
    expect(container.querySelector('img')?.getAttribute('src')).toBe('wbm://thumb/10')
  })
})

describe('#122 工房のブクマ', () => {
  it('保存した構成を再マウント後に復元でき、内容が一致する', () => {
    const first = render(<Harness initialComposition={COMPOSITION} />)
    expect(screen.getByText('an adult woman with a bob')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '現在の構成をブクマに保存' }))
    expect(screen.getByRole('status')).toHaveTextContent('「ブクマ 1」をブクマに保存しました')
    expect(readPromptBookmarks()).toHaveLength(1)
    expect(readPromptBookmarks()[0].composition.adopted).toHaveLength(2)

    first.unmount()

    // 画面の構成は空から始め、保存済みのブクマだけを復元する
    render(<Harness initialComposition={{ adopted: [], negative: [] }} />)
    expect(screen.queryByText('an adult woman with a bob')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'ブクマ一覧を表示' }))
    fireEvent.click(screen.getByRole('button', { name: '「ブクマ 1」を復元' }))

    expect(screen.getByRole('status')).toHaveTextContent('「ブクマ 1」を復元しました')
    expect(screen.getByText('an adult woman with a bob')).toBeInTheDocument()
    expect(screen.getByText('camera slowly pans left')).toBeInTheDocument()
    expect(screen.getByText('blurry')).toBeInTheDocument()
    expect(readPromptBookmarks()[0].composition).toEqual(COMPOSITION)
  })

  it('改名・削除ができ、画面の構成は削除しても消えない', () => {
    render(<Harness initialComposition={COMPOSITION} />)

    fireEvent.click(screen.getByRole('button', { name: '現在の構成をブクマに保存' }))
    fireEvent.click(screen.getByRole('button', { name: '「ブクマ 1」を改名' }))

    const input = screen.getByLabelText('「ブクマ 1」の新しい名前')
    fireEvent.change(input, { target: { value: '夜景' } })
    fireEvent.submit(input.closest('form')!)

    expect(screen.getByRole('button', { name: '「夜景」を復元' })).toBeInTheDocument()
    expect(readPromptBookmarks()[0].name).toBe('夜景')

    fireEvent.click(screen.getByRole('button', { name: '「夜景」を削除' }))

    expect(screen.queryByRole('button', { name: '「夜景」を復元' })).toBeNull()
    expect(readPromptBookmarks()).toHaveLength(0)
    // ブクマを消しても、いま画面にある構成は残る
    expect(screen.getByText('an adult woman with a bob')).toBeInTheDocument()
  })

  it('保存し直しても、前のブクマは書き換わらない', () => {
    render(<Harness initialComposition={COMPOSITION} />)

    fireEvent.click(screen.getByRole('button', { name: '現在の構成をブクマに保存' }))
    fireEvent.click(screen.getByRole('button', { name: '現在の構成をブクマに保存' }))

    const saved = readPromptBookmarks()
    expect(saved).toHaveLength(2)
    expect(saved.map((bookmark) => bookmark.name)).toEqual(['ブクマ 2', 'ブクマ 1'])
    expect(saved[1].composition).toEqual(COMPOSITION)
    expect(window.localStorage.getItem(PROMPT_BOOKMARKS_STORAGE_KEY)).not.toBeNull()
  })
})

describe('#147 パス基準のブクマ', () => {
  const CLIP_PATH = 'C:/dummy/promptlab/clip-01.mp4'

  function selectClip(container: HTMLElement, id: number | string) {
    fireEvent.click(
      container.querySelector<HTMLElement>(`[data-prompt-media-id="${id}"] button`)!,
    )
  }

  it('フォルダ移動で ID が振り直されても、パスが同じクリップに紐づく', () => {
    const first = render(
      <Harness
        clips={[{ id: 1, name: 'clip-a', thumbSrc: null, path: 'C:\\dummy\\promptlab\\clip-01.mp4' }]}
        initialComposition={COMPOSITION}
      />,
    )
    selectClip(first.container, 1)
    fireEvent.click(screen.getByRole('button', { name: '現在の構成をブクマに保存' }))

    const saved = readPromptBookmarks()
    expect(saved).toHaveLength(1)
    expect(saved[0].sourceItemId).toBe(1)
    expect(saved[0].sourcePath).toBe(CLIP_PATH)

    first.unmount()

    // 再スキャンで ID が 1 → 99 に振り直された想定（パスは同じ）
    const second = render(
      <Harness
        clips={[{ id: 99, name: 'clip-a-moved', thumbSrc: null, path: CLIP_PATH }]}
        initialComposition={{ adopted: [], negative: [] }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'ブクマ一覧を表示' }))
    fireEvent.click(screen.getByRole('button', { name: '「ブクマ 1」を復元' }))

    expect(second.container.querySelector('[data-prompt-media-id="99"]')).toHaveAttribute(
      'data-selected',
      'true',
    )
    expect(screen.getByText('an adult woman with a bob')).toBeInTheDocument()
  })

  it('参照先が見つからなくてもブクマは消えず、その旨を表示する', () => {
    const first = render(
      <Harness
        clips={[{ id: 1, name: 'clip-gone', thumbSrc: null, path: 'C:/dummy/promptlab/gone.mp4' }]}
        initialComposition={COMPOSITION}
      />,
    )
    selectClip(first.container, 1)
    fireEvent.click(screen.getByRole('button', { name: '現在の構成をブクマに保存' }))
    expect(readPromptBookmarks()).toHaveLength(1)

    first.unmount()

    render(
      <Harness
        clips={[{ id: 2, name: 'clip-other', thumbSrc: null, path: 'C:/dummy/promptlab/other.mp4' }]}
        initialComposition={{ adopted: [], negative: [] }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'ブクマ一覧を表示' }))

    expect(screen.getByText('参照先が見つかりません')).toBeInTheDocument()
    expect(readPromptBookmarks()).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '「ブクマ 1」を復元' }))
    expect(screen.getByText('an adult woman with a bob')).toBeInTheDocument()
    // 復元してもブクマは残る
    expect(readPromptBookmarks()).toHaveLength(1)
    expect(screen.getByText('参照先が見つかりません')).toBeInTheDocument()
  })
})
