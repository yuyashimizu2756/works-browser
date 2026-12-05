/**
 * #164: lint の UI 接続。
 *
 * - 採用プロンプトの上に警告バー（error=赤 / warn=黄）を出す
 * - 指摘のあるチップをハイライトする
 * - 生成ボタンは error があるときだけ確認ダイアログを挟む
 */
import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ThumbnailVisibilityContext } from '../src/library/thumbnailVisibility'
import type { ThumbnailVisibilityValue } from '../src/library/thumbnailVisibility'
import { useThumbnailVisible } from '../src/library/useThumbnailVisible'
import type { PromptComposition } from '../src/promptlab/composition'
import { H3GenerationPanel } from '../src/promptlab/H3GenerationPanel'
import { lintComposition } from '../src/promptlab/lint'
import { PromptLabView, type PromptLabViewProps } from '../src/promptlab/PromptLabView'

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

function composition(lines: readonly string[]): PromptComposition {
  return {
    adopted: lines.map((text) => ({ text, role: 'action', weight: 1 })),
    negative: [],
  }
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('#164 lint のバッジとチップのハイライト', () => {
  it('矛盾があれば赤いバッジを出し、該当チップを error で縁取る', () => {
    render(<Harness initialComposition={composition(['nude figure', 'wearing a long coat'])} />)

    const bar = document.querySelector('[data-promptlab-lint]')
    expect(bar).toHaveAttribute('data-promptlab-lint', 'error')
    expect(bar).toHaveTextContent('ERR 1')
    // #219: 一覧は閉じている（バッジをクリックすると開く）。
    expect(document.querySelector('[data-promptlab-lint-panel]')).toBeNull()
    fireEvent.click(within(bar as HTMLElement).getByRole('button'))
    expect(document.querySelector('[data-promptlab-lint-panel]')).toHaveTextContent('裸')

    const highlighted = document.querySelectorAll('[data-promptlab-chip][data-lint-level="error"]')
    expect(highlighted).toHaveLength(1)
    expect(highlighted[0]).toHaveTextContent('nude figure')
  })

  it('warn だけなら黄色のバッジにし、生成は止めない', () => {
    render(<Harness initialComposition={composition(['red bikini on the beach'])} />)

    const bar = document.querySelector('[data-promptlab-lint]')
    expect(bar).toHaveAttribute('data-promptlab-lint', 'warn')
    expect(bar).toHaveTextContent('⚠ 1')
    fireEvent.click(within(bar as HTMLElement).getByRole('button'))
    expect(document.querySelector('[data-promptlab-lint-panel]')).toHaveTextContent('bikini')

    const highlighted = document.querySelectorAll('[data-promptlab-chip][data-lint-level="warn"]')
    expect(highlighted).toHaveLength(1)
    expect(highlighted[0]).toHaveTextContent('red bikini on the beach')
  })

  it('指摘が無ければバーを出さない', () => {
    render(<Harness initialComposition={composition(['cinematic lighting', 'black coat'])} />)
    expect(document.querySelector('[data-promptlab-lint]')).toBeNull()
  })

  it('選んだクリップの参照画像を使って矛盾を出す', async () => {
    render(
      <Harness
        clips={[
          {
            id: 1,
            name: 'clip-bob',
            thumbSrc: null,
            reference: 'refs/bob-ref.png',
          },
        ]}
        initialComposition={composition(['an adult woman with long hair'])}
      />,
    )

    // クリップを選ぶと参照画像が lint に渡る（選択前は参照が無いのでバーは出ない）。
    expect(document.querySelector('[data-promptlab-lint]')).toBeNull()
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-prompt-media-id="1"] button')!,
    )

    await waitFor(() =>
      expect(document.querySelector('[data-promptlab-lint]')).toHaveAttribute(
        'data-promptlab-lint',
        'warn',
      ),
    )
    fireEvent.click(
      within(document.querySelector<HTMLElement>('[data-promptlab-lint]')!).getByRole('button'),
    )
    expect(document.querySelector('[data-promptlab-lint-panel]')).toHaveTextContent('bob-ref.png')
  })
})

const { h3Start } = vi.hoisted(() => ({
  h3Start: vi.fn(async () => ({
    demo: true,
    state: 'queued',
    stage: '待機中',
    percent: 0,
    elapsed_secs: 0,
    eta_secs: 0,
    width: 0,
    height: 0,
    frames: 0,
    steps: 0,
    seed: 1,
    prompt_id: null,
    results: [],
    error: null,
  })),
}))

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/api', () => ({
  api: {
    loadConfig: vi.fn(async () => ({
      comfy_output_dir: 'D:/output',
      comfy_template_path: 'template.json',
      comfy_demo: true,
    })),
    h3Status: vi.fn(async () => null),
    h3Results: vi.fn(async () => []),
    h3Start,
    h3Cancel: vi.fn(async () => null),
    comfyTemplateList: vi.fn(async () => ({ templates: [] })),
  },
}))

const onResults = () => {}

describe('#164 生成前の確認ダイアログ', () => {
  beforeEach(() => {
    h3Start.mockClear()
  })

  it('error があるときは確認し、「このまま生成」で初めて生成する', async () => {
    const adopted = composition(['nude figure', 'wearing a coat'])
    render(
      <H3GenerationPanel
        composition={adopted}
        onResults={onResults}
        lintFindings={lintComposition(adopted)}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '生成' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('矛盾があります')
    expect(dialog).toHaveTextContent('nude')
    expect(h3Start).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: '戻って直す' }))
    expect(h3Start).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '生成' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'このまま生成',
      }),
    )
    await waitFor(() => expect(h3Start).toHaveBeenCalledTimes(1))
  })

  it('warn だけならダイアログを挟まずに生成する', async () => {
    const adopted = composition(['red bikini on the beach'])
    render(
      <H3GenerationPanel
        composition={adopted}
        onResults={onResults}
        lintFindings={lintComposition(adopted)}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '生成' }))
    await waitFor(() => expect(h3Start).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
