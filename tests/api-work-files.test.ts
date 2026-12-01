/**
 * #93: 作品詳細のファイル一覧の昇順 / 降順。
 *
 * `WorkDetail` → `useFileFeed` は `dir` を渡しているのに、`api.getWorkFiles` が
 * `invoke('get_work_files', …)` へ送っていなかった。ここでは最後の 1 ホップ
 * （`api` → Tauri の `invoke`）だけを確認する。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({ invoke }))

import { api } from '../src/api'

beforeEach(() => {
  invoke.mockReset()
  invoke.mockResolvedValue({ files: [], total: 0 })
})

describe('#93 api.getWorkFiles の dir', () => {
  it('昇順 / 降順を invoke にそのまま渡す', async () => {
    await api.getWorkFiles({
      workId: 3,
      limit: 300,
      offset: 0,
      sort: 'mtime',
      dir: 'asc',
    })
    expect(invoke).toHaveBeenCalledWith(
      'get_work_files',
      expect.objectContaining({ workId: 3, sort: 'mtime', dir: 'asc' }),
    )

    await api.getWorkFiles({
      workId: 3,
      limit: 300,
      offset: 0,
      sort: 'mtime',
      dir: 'desc',
    })
    expect(invoke).toHaveBeenLastCalledWith(
      'get_work_files',
      expect.objectContaining({ dir: 'desc' }),
    )
  })

  it('dir 未指定なら null を渡す（既定は Rust 側のキーごとの向き）', async () => {
    await api.getWorkFiles({ workId: 3, limit: 300, offset: 0, sort: 'name' })
    expect(invoke).toHaveBeenCalledWith(
      'get_work_files',
      expect.objectContaining({ sort: 'name', dir: null }),
    )
  })
})
