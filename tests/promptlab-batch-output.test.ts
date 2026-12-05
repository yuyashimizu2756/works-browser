import { describe, expect, it } from 'vitest'
import {
  isPathInside,
  normalizePathForCompare,
  outputDirWarning,
} from '../src/promptlab/outputRoot'
import { promptCompositionFromText } from '../src/promptlab/composition'

describe('#155 出力フォルダがプロンプトルート配下か', () => {
  it('区切り・大文字小文字・末尾スラッシュの違いを無視して比べる', () => {
    expect(normalizePathForCompare('D:\\Work\\Prompts\\')).toBe('d:/work/prompts')
    expect(isPathInside('D:/work/prompts/lab', 'D:\\work\\prompts')).toBe(true)
    expect(isPathInside('D:\\work\\prompts', 'D:/work/prompts/')).toBe(true)
    expect(isPathInside('D:/work/other', 'D:/work/prompts')).toBe(false)
    // 前方一致するだけの別フォルダは内側ではない
    expect(isPathInside('D:/work/prompts-old', 'D:/work/prompts')).toBe(false)
  })

  it('ルートの外なら警告し、内側・未設定なら警告しない', () => {
    expect(outputDirWarning('D:/work/prompts/lab', ['D:/work/prompts'])).toBeNull()
    expect(outputDirWarning('D:/work/out', ['D:/work/prompts'])).toMatch(
      /工房のクリップ一覧には出ません/,
    )
    expect(outputDirWarning('', ['D:/work/prompts'])).toBeNull()
    expect(outputDirWarning('D:/work/out', [])).toMatch(/プロンプトのフォルダが未設定/)
  })

  it('フラット形式はルートの内外にかかわらず一覧に出ない旨を出す', () => {
    expect(outputDirWarning('D:/work/prompts/lab', ['D:/work/prompts'], 'flat')).toMatch(
      /保存形式が「フラット」/,
    )
    expect(outputDirWarning('', ['D:/work/prompts'], 'flat')).toBeNull()
  })
})

describe('#155 生成時のプロンプトを構成へ戻す', () => {
  it('文ごとにブロックにし、改行・空行は落とす', () => {
    const composition = promptCompositionFromText('a woman walks\n\ncamera pans\n')
    expect(composition.adopted).toEqual([
      { text: 'a woman walks', role: 'action', weight: 1 },
      { text: 'camera pans', role: 'action', weight: 1 },
    ])
    expect(composition.blocks?.map((block) => block.text)).toEqual([
      'a woman walks',
      'camera pans',
    ])
    expect(composition.negative).toEqual([])
    expect(promptCompositionFromText('   ')).toEqual({
      adopted: [],
      negative: [],
      blocks: [],
    })
  })
})
