/**
 * #102: パスをバッククォート付きでコピーする。
 *
 * 既存の `copyFilePath`（そのままコピー）は挙動を変えず、囲み文字を付けるのは
 * オプション / 別関数だけであることを、クリップボードへ渡る文字列で確認する。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  copyFilePath,
  copyFilePathQuoted,
  quotePath,
} from '../src/lib/pathCopy'

const mocks = vi.hoisted(() => ({ filePath: vi.fn() }))

vi.mock('../src/api', () => ({ api: { filePath: mocks.filePath } }))

const PATH = 'D:\\Works\\root-1\\work-1\\001.png'

beforeEach(() => {
  mocks.filePath.mockReset()
  mocks.filePath.mockResolvedValue(PATH)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  })
})

describe('#102 quotePath', () => {
  it('前後に空白を入れずバッククォートで囲む', () => {
    expect(quotePath(PATH)).toBe(`\`${PATH}\``)
  })
})

describe('#110 quotePath とバッククォート入りパス', () => {
  const ODD = 'D:\\Works\\a`b.png'

  it('パスにバッククォートを含むときは引用せずそのまま返す', () => {
    expect(quotePath(ODD)).toBe(ODD)
  })

  it('copyFilePathQuoted もバッククォート入りパスを引用せずコピーする', async () => {
    mocks.filePath.mockResolvedValue(ODD)

    const result = await copyFilePathQuoted(7)

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(ODD)
    expect(result).toEqual({ ok: true, path: ODD })
  })
})

describe('#102 pathCopy', () => {
  it('既存の copyFilePath は括弧なしでコピーする', async () => {
    const result = await copyFilePath(7)

    expect(mocks.filePath).toHaveBeenCalledWith(7)
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(PATH)
    expect(result).toEqual({ ok: true, path: PATH })
  })

  it('copyFilePathQuoted はバッククォート付きでコピーする', async () => {
    const result = await copyFilePathQuoted(7)

    expect(mocks.filePath).toHaveBeenCalledWith(7)
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`\`${PATH}\``)
    // 呼び出し側が通知に使うパスは括弧なしのまま
    expect(result).toEqual({ ok: true, path: PATH })
  })

  it('オプションでもバッククォートを切り替えられる', async () => {
    const result = await copyFilePath(7, { quote: true })

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`\`${PATH}\``)
    expect(result.ok).toBe(true)
  })

  it('空パスは従来どおり失敗し、コピーしない', async () => {
    mocks.filePath.mockResolvedValue('   ')

    const plain = await copyFilePath(7)
    const quoted = await copyFilePathQuoted(7)

    expect(plain).toEqual({ ok: false, message: 'パスを取得できませんでした' })
    expect(quoted).toEqual({ ok: false, message: 'パスを取得できませんでした' })
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
  })

  it('取得に失敗したら従来どおりエラーを返し、コピーしない', async () => {
    mocks.filePath.mockRejectedValue(new Error('ファイル 7 が見つかりません'))

    const plain = await copyFilePath(7)
    const quoted = await copyFilePathQuoted(7)

    expect(plain.ok).toBe(false)
    expect(quoted.ok).toBe(false)
    if (!plain.ok) expect(plain.message).toContain('パスを取得できませんでした')
    if (!quoted.ok) expect(quoted.message).toContain('パスを取得できませんでした')
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
  })
})
