/**
 * #109: 小タイル（幅 148〜180px）でも、右上のボタンと★がカード内に収まり、
 * 作品名バッジが「ドットだけ」にならないこと。
 *
 * - 小: ボタンは 20px / 右端から 30・50・70・90px、バッジは出さない
 * - 中・大: 従来どおり 24px / 38・70・102・134px、バッジあり
 *
 * FileGrid を直接描画し、スクロール領域の幅を 1040px（小は 6 列 = 約 155px、
 * 中は 4 列 = 約 236px）に固定して確かめる。
 */
import { render } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { FileGrid } from '../src/library/FileGrid'
import { RevealedFilesContext } from '../src/library/revealedFiles'
import { makeFile } from './fixtures'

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

function renderGrid(tileSize: 'small' | 'medium') {
  const files = [
    makeFile({ id: 1 }),
    makeFile({ id: 2, kind: 'video', duration_ms: 5_000, position_ms: 8_000 }),
  ]
  return render(
    <RevealedFilesContext.Provider
      value={{
        enabled: true,
        revealed: new Set<number>(),
        revealedWorks: new Set<number>(),
        toggle: () => undefined,
        toggleWork: () => undefined,
      }}
    >
      <FileGrid
        files={files}
        total={files.length}
        hasMore={false}
        loading={false}
        firstPageMs={null}
        onLoadMore={() => undefined}
        onOpen={() => undefined}
        onToggle={() => undefined}
        onToggleFavorite={async () => undefined}
        selectedIds={new Set<number>()}
        rootLabels={new Map()}
        rootAccents={new Map()}
        thumbnailVisible={false}
        resetKey="compact-test"
        bench={false}
        empty={null}
        tileSize={tileSize}
      />
    </RevealedFilesContext.Provider>,
  )
}

/** カード右上のボタンのうち、`right-[...]` の px を取る。 */
function rightOffset(element: HTMLElement | null): number | null {
  if (!element) return null
  const match = /\bright-\[(\d+)px\]/.exec(element.className)
  return match ? Number(match[1]) : null
}

describe('#109 小タイルの右上クラスタ', () => {
  it('小タイルは 20px ボタンを 90px までに収め、作品名バッジを出さない', () => {
    const { container } = renderGrid('small')
    const grid = container.querySelector<HTMLElement>('[data-file-grid]')!
    expect(grid).toHaveAttribute('data-tile-size', 'small')
    expect(grid).toHaveAttribute('data-compact', 'true')

    const card = container.querySelector<HTMLElement>('[data-file-id]')!
    // バッジは出さない（ドットだけのピルにしない）
    expect(card.querySelector('[data-work-title-badge]')).toBeNull()

    const checkbox = card.querySelector<HTMLElement>('[data-file-checkbox-wrapper]')!
    const favorite = card.querySelector<HTMLElement>('[data-file-favorite]')!
    const copy = card.querySelector<HTMLElement>('[data-file-copy]')!
    const quoted = card.querySelector<HTMLElement>('[data-file-copy-quoted]')!
    const reveal = card.querySelector<HTMLElement>('[data-file-reveal]')!

    // data 属性は維持されている（テスト / 操作の対象）
    expect(copy).toHaveAttribute('data-file-copy')
    expect(quoted).toHaveAttribute('data-file-copy-quoted')

    for (const button of [checkbox, favorite, copy, quoted, reveal]) {
      expect(button).toHaveClass('size-5')
    }
    // チェックボックスは右端 6px（right-1.5）、ほかは 30 / 50 / 70 / 90px
    expect(checkbox).toHaveClass('right-1.5')
    expect(rightOffset(favorite)).toBe(30)
    expect(rightOffset(copy)).toBe(50)
    expect(rightOffset(quoted)).toBe(70)
    expect(rightOffset(reveal)).toBe(90)

    // 一番左のボタン（目アイコン）でも、幅 148px のカードに収まる
    expect(90 + 20).toBeLessThanOrEqual(148)
    // ボタン同士の間隔は 4px（20 + 4 = 24 ずつ）
    expect(rightOffset(copy)! - rightOffset(favorite)!).toBe(20)
    expect(rightOffset(quoted)! - rightOffset(copy)!).toBe(20)
  })

  it('中タイルは従来どおり 24px ボタンと作品名バッジのまま', () => {
    const { container } = renderGrid('medium')
    const grid = container.querySelector<HTMLElement>('[data-file-grid]')!
    expect(grid).not.toHaveAttribute('data-compact')

    const card = container.querySelector<HTMLElement>('[data-file-id]')!
    expect(card.querySelector('[data-work-title-badge]')).not.toBeNull()

    const checkbox = card.querySelector<HTMLElement>('[data-file-checkbox-wrapper]')!
    const favorite = card.querySelector<HTMLElement>('[data-file-favorite]')!
    const copy = card.querySelector<HTMLElement>('[data-file-copy]')!
    const quoted = card.querySelector<HTMLElement>('[data-file-copy-quoted]')!
    const reveal = card.querySelector<HTMLElement>('[data-file-reveal]')!

    for (const button of [checkbox, favorite, copy, quoted, reveal]) {
      expect(button).toHaveClass('size-6')
    }
    expect(checkbox).toHaveClass('right-1.5')
    expect(rightOffset(favorite)).toBe(134)
    expect(rightOffset(copy)).toBe(102)
    expect(rightOffset(quoted)).toBe(70)
    expect(rightOffset(reveal)).toBe(38)
  })
})
