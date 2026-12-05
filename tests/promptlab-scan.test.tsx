/**
 * #152: 工房のクリップ一覧に走査結果が渡る。
 *
 * 以前は `<PromptLabView />` を props なしで描画していたため一覧が常に空だった。
 * `scanPromptRoots` をモックして、次の 4 点を確認する。
 *
 * - タブを開くと 1 回走査し、項目が一覧に並ぶ
 * - 走査中 / 0 件 / 失敗をそれぞれ分けて表示する
 * - 再走査ボタンで件数が更新される
 * - 画像非表示の既定では `<img>` を作らない
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptItem, PromptScanSummary } from '../src/api'
import { promptLabClipFromItem } from '../src/promptlab/clipModel'
import { resetPromptScanForTests } from '../src/promptlab/promptScan'

const mocks = vi.hoisted(() => ({
  scan: vi.fn(),
}))

vi.mock('../src/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api')>()
  return {
    ...actual,
    api: { ...actual.api, scanPromptRoots: mocks.scan },
  }
})

import App from '../src/App'

/** ダミーの走査結果 1 件（実在しないパスだけを使う）。 */
function item(overrides: Partial<PromptItem> = {}): PromptItem {
  return {
    id: 'p01',
    root: 'X:/prompts',
    batch: 'batch-01',
    batch_path: 'X:/prompts/batch-01',
    prompt: 'an adult woman with a bob\ncamera slowly pans left',
    prompt_path: 'X:/prompts/batch-01/prompts/p01.txt',
    clip_path: 'X:/prompts/batch-01/clips/p01_a.mp4',
    clips: [
      'X:/prompts/batch-01/clips/p01_a.mp4',
      'X:/prompts/batch-01/clips/p01_b.mp4',
    ],
    reference: 'ref.jpg',
    face_sim: 0.62,
    modified_ms: 1_764_000_000_000,
    duration_ms: 3041,
    width: 576,
    height: 1024,
    status: 'neutral',
    ...overrides,
  }
}

function summary(entries: PromptItem[]): PromptScanSummary {
  return {
    roots: [],
    totals: {
      batches: 1,
      items: entries.length,
      prompts: entries.length,
      clips: entries.length,
      with_ref: 0,
      with_face_sim: 0,
      missing_prompts: 0,
      missing_clips: 0,
      empty_prompts: 0,
    },
    missing_roots: 0,
    duration_ms: 3,
    errors: [],
    entries,
  }
}

function clipPane(): HTMLElement {
  return screen.getByRole('region', { name: 'クリップ' })
}

beforeEach(() => {
  vi.clearAllMocks()
  window.localStorage.clear()
  window.history.replaceState({}, '', '/?tab=prompt&bench=24&thumbs=hidden')
  resetPromptScanForTests()
})

describe('#152 工房のクリップ一覧', () => {
  it('タブを開くと走査結果が一覧に並ぶ', async () => {
    mocks.scan.mockResolvedValue(summary([item(), item({ id: 'p02' })]))

    render(<App />)

    expect(await screen.findByText('batch-01 / p01')).toBeInTheDocument()
    expect(screen.getByText('batch-01 / p02')).toBeInTheDocument()
    expect(mocks.scan).toHaveBeenCalledTimes(1)
    const rows = within(clipPane()).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    // 画像非表示の既定: サムネイルがあっても <img> を作らない（走査結果は thumbSrc 無し）。
    expect(document.querySelectorAll('img')).toHaveLength(0)
    expect(
      within(clipPane()).getAllByRole('button', { name: /のサムネイルを表示$/ }),
    ).toHaveLength(2)
  })

  it('走査中は読み込み中の案内を出す', async () => {
    let resolve: (value: PromptScanSummary) => void = () => {}
    mocks.scan.mockReturnValue(
      new Promise<PromptScanSummary>((done) => {
        resolve = done
      }),
    )

    render(<App />)

    expect(await screen.findByText('クリップを読み込んでいます…')).toBeInTheDocument()
    resolve(summary([item()]))
    expect(await screen.findByText('batch-01 / p01')).toBeInTheDocument()
  })

  it('0 件ならルート追加の案内を出す', async () => {
    mocks.scan.mockResolvedValue(summary([]))

    render(<App />)

    expect(await screen.findByText('クリップがまだありません')).toBeInTheDocument()
    expect(within(clipPane()).queryAllByRole('listitem')).toHaveLength(0)
  })

  it('走査に失敗しても落ちず、エラーを表示する', async () => {
    mocks.scan.mockRejectedValue(new Error('走査に失敗しました'))

    render(<App />)

    expect(await screen.findByText('クリップを読み込めませんでした')).toBeInTheDocument()
    expect(screen.getByText('走査に失敗しました')).toBeInTheDocument()
    // 失敗しても再走査は押せる
    expect(screen.getByRole('button', { name: 'プロンプトを再走査' })).toBeEnabled()
  })

  it('再走査ボタンで一覧が更新される', async () => {
    mocks.scan
      .mockResolvedValueOnce(summary([item()]))
      .mockResolvedValueOnce(summary([item(), item({ id: 'p99', batch: 'batch-02' })]))

    render(<App />)
    expect(await screen.findByText('batch-01 / p01')).toBeInTheDocument()
    expect(within(clipPane()).getAllByRole('listitem')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'プロンプトを再走査' }))

    expect(await screen.findByText('batch-02 / p99')).toBeInTheDocument()
    expect(within(clipPane()).getAllByRole('listitem')).toHaveLength(2)
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(2))
  })
})

describe('#152 PromptItem → PromptLabClip の変換', () => {
  it('id / title / batch / prompt / パス / reference / face_sim を写す', () => {
    const clip = promptLabClipFromItem(item())

    expect(clip.id).toBe('X:/prompts/batch-01/clips/p01_a.mp4')
    expect(clip.title).toBe('batch-01 / p01')
    expect(clip.name).toBe('batch-01 / p01')
    expect(clip.batch).toBe('batch-01')
    expect(clip.prompt).toBe('an adult woman with a bob\ncamera slowly pans left')
    expect(clip.promptPath).toBe('X:/prompts/batch-01/prompts/p01.txt')
    expect(clip.clipPath).toBe('X:/prompts/batch-01/clips/p01_a.mp4')
    expect(clip.clips).toHaveLength(2)
    expect(clip.path).toBe('X:/prompts/batch-01/clips/p01_a.mp4')
    expect(clip.reference).toBe('ref.jpg')
    expect(clip.faceSim).toBe(0.62)
    expect(clip.modifiedMs).toBe(1_764_000_000_000)
    expect(clip.durationMs).toBe(3041)
    expect(clip.width).toBe(576)
    expect(clip.height).toBe(1024)
    expect(clip.takeId).toBe('p01')
    expect(clip.status).toBe('neutral')
    expect(clip.thumbSrc).toBeNull()
  })

  it('クリップが無ければプロンプトのパスを id / 参照元にする', () => {
    const clip = promptLabClipFromItem(
      item({ clip_path: null, clips: [], prompt: null, reference: null, face_sim: null }),
    )

    expect(clip.id).toBe('X:/prompts/batch-01/prompts/p01.txt')
    expect(clip.path).toBe('X:/prompts/batch-01/prompts/p01.txt')
    expect(clip.detail).toBe('プロンプトなし')
    expect(clip.clips).toEqual([])
    expect(clip.reference).toBeNull()
    expect(clip.faceSim).toBeNull()
  })
})
