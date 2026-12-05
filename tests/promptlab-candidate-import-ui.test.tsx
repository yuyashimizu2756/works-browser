/**
 * #193: 候補ペインの「インポート…」メニュー。
 *
 * ファイル選択と Tauri コマンドはモジュールごと差し替え、UI の流れだけを見る。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CandidatePane } from '../src/promptlab/CandidatePane'
import { createCandidate, type CandidateBoard } from '../src/promptlab/candidateModel'
import { importPromptUnits, pickPromptUnitsFile } from '../src/promptlab/importUnits'

vi.mock('../src/promptlab/importUnits', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/promptlab/importUnits')>()
  return {
    ...actual,
    pickPromptUnitsFile: vi.fn(),
    importPromptUnits: vi.fn(),
  }
})

const pick = vi.mocked(pickPromptUnitsFile)
const importUnits = vi.mocked(importPromptUnits)

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return 640
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return 800
    },
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    },
  )
})

beforeEach(() => {
  pick.mockReset()
  importUnits.mockReset()
})

function boardWith(text: string): CandidateBoard {
  return {
    candidates: [createCandidate({ id: 'c1', text, role: 'light', now: 1 })],
  }
}

function renderPane(board: CandidateBoard = boardWith('neon light')) {
  return render(
    <CandidatePane
      board={board}
      adoptedTexts={new Set()}
      onAdd={(input) => {
        const candidate = createCandidate({ id: 'new', text: input.text, now: 2 })
        return {
          board: { candidates: [...board.candidates, candidate] },
          candidate,
          created: true,
        }
      }}
      onAdopt={() => {}}
      onDemote={() => {}}
      onDelete={() => {}}
      onRestore={() => {}}
      onToggleFavorite={() => {}}
    />,
  )
}

async function openImportMenu() {
  fireEvent.click(screen.getByLabelText('候補メニュー'))
  return screen.getByRole('menuitem', { name: 'インポート…' })
}

describe('#193 候補のインポート', () => {
  it('メニューに「インポート…」がある', async () => {
    renderPane()
    expect(screen.queryByRole('menuitem', { name: 'インポート…' })).toBeNull()
    expect(await openImportMenu()).toBeInTheDocument()
  })

  it('選んだ JSON を取り込み、件数を表示する', async () => {
    pick.mockResolvedValue('seed_all.json')
    importUnits.mockResolvedValue({ added: 391, skipped: 2, failed: 1 })
    renderPane()

    fireEvent.click(await openImportMenu())

    await waitFor(() => {
      expect(screen.getByText('インポート完了: 追加 391 / スキップ 2 / 失敗 1')).toBeInTheDocument()
    })
    expect(pick).toHaveBeenCalledTimes(1)
    expect(importUnits).toHaveBeenCalledWith('seed_all.json')
  })

  it('ファイル選択をキャンセルしたら取り込まない', async () => {
    pick.mockResolvedValue(null)
    renderPane()

    fireEvent.click(await openImportMenu())

    await waitFor(() => {
      expect(screen.getByText('インポートをキャンセルしました')).toBeInTheDocument()
    })
    expect(importUnits).not.toHaveBeenCalled()
  })

  it('失敗したときは理由をステータスに出す', async () => {
    pick.mockResolvedValue('broken.json')
    importUnits.mockRejectedValue(new Error('JSON を解析できません: expected value'))
    renderPane()

    fireEvent.click(await openImportMenu())

    await waitFor(() => {
      expect(screen.getByText('JSON を解析できません: expected value')).toBeInTheDocument()
    })
  })
})
