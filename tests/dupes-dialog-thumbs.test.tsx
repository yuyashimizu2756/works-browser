/**
 * #141: 重複ダイアログもサムネイルを既定で出さず、明示操作でだけ表示する。
 */
import { useState } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DupGroup, DupesStats } from '../src/api'
import { DupesDialog } from '../src/library/DupesDialog'

const { convertFileSrc, dupesGroups, dupesStats } = vi.hoisted(() => ({
  convertFileSrc: vi.fn((path: string, scheme: string) => `${scheme}://${path}`),
  dupesGroups: vi.fn(),
  dupesStats: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc }))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}))

vi.mock('../src/api', () => ({
  api: { dupesGroups, dupesStats },
}))

const STATS: DupesStats = {
  total: 3,
  hashed: 3,
  pending: 0,
  analyzed_images: 3,
  exact_groups: 1,
  exact_wasted_bytes: 300,
}

function file(id: number, kind: 'image' | 'video' = 'image') {
  return {
    id,
    work_id: 1,
    name: `${id}.${kind === 'image' ? 'png' : 'mp4'}`,
    rel_path: `${id}.${kind === 'image' ? 'png' : 'mp4'}`,
    kind,
    bytes: 100 * id,
    width: kind === 'image' ? 1024 : null,
    height: kind === 'image' ? 1024 : null,
    mtime: id,
    keeper: id === 1,
  }
}

const GROUP: DupGroup = {
  key: 'exact:abc',
  files: [file(1), file(2), file(3, 'video')],
  total_bytes: 600,
  wasted_bytes: 300,
}

beforeEach(() => {
  convertFileSrc.mockClear()
  dupesStats.mockResolvedValue(STATS)
  dupesGroups.mockResolvedValue([GROUP])
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    value: {},
  })
})

afterEach(() => {
  // @ts-expect-error テストで足した Tauri の内部フックを片付ける
  delete window.__TAURI_INTERNALS__
})

function Harness() {
  const [visible, setVisible] = useState(false)
  return (
    <DupesDialog
      open
      onOpenChange={() => {}}
      onDelete={() => {}}
      thumbnailsVisible={visible}
      onToggleThumbnails={() => setVisible((value) => !value)}
    />
  )
}

async function settle() {
  await screen.findByText('1.png')
}

describe('#141 重複ダイアログのサムネイル表示', () => {
  it('非表示中は <img> も convertFileSrc も作らない', async () => {
    render(<Harness />)
    await settle()

    expect(document.querySelectorAll('img')).toHaveLength(0)
    expect(document.querySelectorAll('[data-dupes-placeholder]')).toHaveLength(2)
    expect(convertFileSrc).not.toHaveBeenCalled()
  })

  it('目のアイコンで表示すると画像が出て、Ctrl+Shift+H で隠れる', async () => {
    render(<Harness />)
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'サムネイルを表示する' }))
    await waitFor(() => expect(document.querySelectorAll('img')).toHaveLength(2))
    expect(convertFileSrc).toHaveBeenCalledTimes(2)

    fireEvent.keyDown(window, { key: 'h', code: 'KeyH', ctrlKey: true, shiftKey: true })
    await waitFor(() => expect(document.querySelectorAll('img')).toHaveLength(0))
  })
})
