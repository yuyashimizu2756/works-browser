/**
 * #74: 「戻る」で最前面の層（モーダル・ポップオーバー・ライトボックス）を閉じる。
 *
 * - 層は開いた順に積み、戻るで一番上だけを閉じる
 * - 再レンダーしても二重登録しない（閉じる関数は最新を使う）
 * - `Dialog` は開いている間だけ自動で登録される
 * - ダイアログを戻るで閉じても履歴は動かず、もう一度戻ると履歴が進む
 * - `Esc` の挙動（各コンポーネント側）と競合しない
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/App'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../src/components/ui/dialog'
import { backLayerDepth, closeBackLayer, useBackLayer } from '../src/lib/backLayer'
import { CompareView } from '../src/library/CompareView'
import { FavoriteFolderPopover } from '../src/library/FavoriteFolderPopover'
import { resetFavoriteFoldersForTests } from '../src/library/favoriteFolders'
import type { CompareItem } from '../src/library/compareItems'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        start: index * 300,
      })),
    getTotalSize: () => options.count * 300,
    measure: () => {},
  }),
}))

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() {
      return 1040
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
  window.localStorage.clear()
  window.history.replaceState({}, '', '/?bench=24&demo=1&thumbs=hidden')
  resetFavoriteFoldersForTests()
})

function pressAltLeft() {
  fireEvent.keyDown(window, { key: 'ArrowLeft', altKey: true })
}

function pressHelp() {
  fireEvent.keyDown(window, { key: '?', code: 'Slash', shiftKey: true })
}

async function waitForLibrary() {
  await waitFor(() => expect(document.querySelector('[data-work-id]')).not.toBeNull(), {
    timeout: 5000,
  })
}

async function openBookmarks() {
  fireEvent.click(screen.getByRole('button', { name: 'ブックマーク' }))
  await waitFor(() => expect(document.querySelector('[data-favorites-view]')).not.toBeNull(), {
    timeout: 5000,
  })
}

function layerProbe(name: string, open: boolean, onClose: () => void) {
  return <LayerProbe name={name} open={open} onClose={onClose} />
}

function LayerProbe({
  name,
  open,
  onClose,
}: {
  name: string
  open: boolean
  onClose: () => void
}) {
  useBackLayer(open, onClose)
  return <span data-layer={name} />
}

describe('#74 層スタック', () => {
  it('開いた順に積み、戻るで一番上だけを閉じる', () => {
    const first = vi.fn()
    const second = vi.fn()
    render(
      <>
        {layerProbe('first', true, first)}
        {layerProbe('second', true, second)}
      </>,
    )
    expect(backLayerDepth()).toBe(2)

    act(() => {
      expect(closeBackLayer()).toBe(true)
    })
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    expect(backLayerDepth()).toBe(1)

    act(() => {
      expect(closeBackLayer()).toBe(true)
    })
    expect(first).toHaveBeenCalledTimes(1)
    expect(backLayerDepth()).toBe(0)

    expect(closeBackLayer()).toBe(false)
  })

  it('再レンダーしても二重登録せず、閉じる関数は最新を使う', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(layerProbe('layer', true, first))
    expect(backLayerDepth()).toBe(1)

    rerender(layerProbe('layer', true, second))
    expect(backLayerDepth()).toBe(1)

    act(() => {
      closeBackLayer()
    })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('open が false になった層はスタックから外れる', () => {
    const onClose = vi.fn()
    const { rerender } = render(layerProbe('layer', true, onClose))
    expect(backLayerDepth()).toBe(1)

    rerender(layerProbe('layer', false, onClose))
    expect(backLayerDepth()).toBe(0)
    expect(closeBackLayer()).toBe(false)
  })
})

describe('#74 Dialog は開いている間だけ登録する', () => {
  function TestDialog() {
    const [open, setOpen] = useState(true)
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>テストのダイアログ</DialogTitle>
          <DialogDescription>戻るで閉じることを確認する</DialogDescription>
        </DialogContent>
      </Dialog>
    )
  }

  it('戻るで Dialog を閉じ、スタックからも外れる', async () => {
    render(<TestDialog />)
    expect(backLayerDepth()).toBe(1)

    act(() => {
      expect(closeBackLayer()).toBe(true)
    })
    await waitFor(() => expect(screen.queryByText('テストのダイアログ')).toBeNull())
    expect(backLayerDepth()).toBe(0)
  })

  it('Esc で閉じたあとは層が残らない（戻るは履歴へ進む）', async () => {
    render(<TestDialog />)
    expect(backLayerDepth()).toBe(1)

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('テストのダイアログ')).toBeNull())
    expect(backLayerDepth()).toBe(0)
    expect(closeBackLayer()).toBe(false)
  })
})

describe('#74 CompareView / 保存先ポップオーバー', () => {
  function compareItem(index: number): CompareItem {
    return {
      key: `file-${index}`,
      title: `サンプル ${index}`,
      subtitle: '作品 1',
      kind: 'image',
      fileId: null,
      thumbPath: null,
    }
  }

  it('比較ビューを戻るで閉じる', () => {
    const onClose = vi.fn()
    render(
      <CompareView items={[compareItem(1), compareItem(2)]} bench onClose={onClose} />,
    )
    expect(backLayerDepth()).toBe(1)

    act(() => {
      expect(closeBackLayer()).toBe(true)
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(backLayerDepth()).toBe(0)
  })

  it('お気に入りの保存先ポップオーバーを戻るで閉じ、トリガーへフォーカスを戻す', () => {
    const onClose = vi.fn()
    const returnFocus = vi.fn()
    render(
      <FavoriteFolderPopover
        fileId={1}
        currentFolderId={null}
        anchor={{ x: 100, y: 100 }}
        onSelect={async () => {}}
        onClose={onClose}
        returnFocus={returnFocus}
      />,
    )
    expect(document.querySelector('[data-favorite-folder-panel]')).not.toBeNull()
    expect(backLayerDepth()).toBe(1)

    act(() => {
      expect(closeBackLayer()).toBe(true)
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(returnFocus).toHaveBeenCalledTimes(1)
    expect(backLayerDepth()).toBe(0)
  })
})

describe('#74 App の戻る順序', () => {
  it('ダイアログを閉じてもう一度戻ると履歴が進む', async () => {
    render(<App />)
    await waitForLibrary()
    await openBookmarks()

    pressHelp()
    await waitFor(() => expect(document.querySelector('[data-shortcuts-dialog]')).not.toBeNull(), {
      timeout: 5000,
    })

    // 1 回目: ダイアログだけを閉じ、ブックマークタブは維持する
    pressAltLeft()
    await waitFor(() => expect(document.querySelector('[data-shortcuts-dialog]')).toBeNull(), {
      timeout: 5000,
    })
    expect(document.querySelector('[data-favorites-view]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'ブックマーク' })).toHaveAttribute(
      'aria-current',
      'page',
    )

    // 2 回目: 履歴が 1 つ戻り、ライブラリへ
    pressAltLeft()
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitForLibrary()
    expect(screen.getByRole('button', { name: 'ライブラリ' })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('Esc で閉じたダイアログは履歴を消費しない（次の戻るで履歴が進む）', async () => {
    render(<App />)
    await waitForLibrary()
    await openBookmarks()

    pressHelp()
    await waitFor(() => expect(document.querySelector('[data-shortcuts-dialog]')).not.toBeNull(), {
      timeout: 5000,
    })

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[data-shortcuts-dialog]')).toBeNull(), {
      timeout: 5000,
    })
    expect(backLayerDepth()).toBe(0)

    pressAltLeft()
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitForLibrary()
  })

  it('ダイアログが開いている間の「進む」は何もしない', async () => {
    render(<App />)
    await waitForLibrary()

    // ブックマークへ進んでから戻り、「進む」履歴を作る
    await openBookmarks()
    pressAltLeft()
    await waitFor(() => expect(document.querySelector('[data-favorites-view]')).toBeNull(), {
      timeout: 5000,
    })
    await waitForLibrary()

    pressHelp()
    await waitFor(() => expect(document.querySelector('[data-shortcuts-dialog]')).not.toBeNull(), {
      timeout: 5000,
    })

    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true })
    // ダイアログが開いたまま、画面も変わらない
    expect(document.querySelector('[data-shortcuts-dialog]')).not.toBeNull()
    expect(document.querySelector('[data-work-id]')).not.toBeNull()
    expect(document.querySelector('[data-favorites-view]')).toBeNull()
  })
})
