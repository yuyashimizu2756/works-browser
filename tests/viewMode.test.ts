import { describe, expect, it } from 'vitest'
import {
  fileKindForSort,
  initialFileTileSizeFromUrl,
  initialShieldFromUrl,
  initialTabFromUrl,
  initialThumbnailsFromUrl,
  initialViewModeFromUrl,
  nextViewMode,
  VIEW_MODE_LABEL,
  VIEW_MODE_SHORTCUT,
} from '../src/lib/viewMode'

describe('nextViewMode', () => {
  it('works → files → timeline → works の順に切り替える', () => {
    expect(nextViewMode('works')).toBe('files')
    expect(nextViewMode('files')).toBe('timeline')
    expect(nextViewMode('timeline')).toBe('works')
    expect(nextViewMode(nextViewMode(nextViewMode('works')))).toBe('works')
  })
})

describe('URL からの初期値（ベンチ / headless 用）', () => {
  it('?mode= は works / files / timeline を受け付ける', () => {
    expect(initialViewModeFromUrl('?mode=files')).toBe('files')
    expect(initialViewModeFromUrl('?mode=works')).toBe('works')
    expect(initialViewModeFromUrl('?mode=timeline')).toBe('timeline')
    // #62: 旧 favorites はブックマークタブへ移った
    expect(initialViewModeFromUrl('?mode=favorites')).toBeNull()
    expect(initialViewModeFromUrl('?mode=other')).toBeNull()
    expect(initialViewModeFromUrl('')).toBeNull()
  })

  it('#62 ?tab= で開始タブを選べる（既定はライブラリ）', () => {
    expect(initialTabFromUrl('')).toBe('library')
    expect(initialTabFromUrl('?tab=library')).toBe('library')
    expect(initialTabFromUrl('?tab=bookmarks')).toBe('bookmarks')
    // #115: プロンプト工房タブ
    expect(initialTabFromUrl('?tab=prompt')).toBe('prompt')
    // 旧スクショ URL との互換
    expect(initialTabFromUrl('?mode=favorites')).toBe('bookmarks')
    expect(initialTabFromUrl('?mode=files')).toBe('library')
  })

  it('?thumbs= は hidden / shown / visible の別名も受ける', () => {
    expect(initialThumbnailsFromUrl('?thumbs=hidden')).toBe(false)
    expect(initialThumbnailsFromUrl('?thumbs=0')).toBe(false)
    expect(initialThumbnailsFromUrl('?thumbs=shown')).toBe(true)
    expect(initialThumbnailsFromUrl('?thumbs=visible')).toBe(true)
    expect(initialThumbnailsFromUrl('?thumbs=1')).toBe(true)
    expect(initialThumbnailsFromUrl('')).toBeNull()
  })

  it('?shield= は見た目の上書きも返す', () => {
    expect(initialShieldFromUrl('?shield=1')).toEqual({ active: true, appearance: null })
    expect(initialShieldFromUrl('?shield=plain')).toEqual({ active: true, appearance: 'plain' })
    expect(initialShieldFromUrl('?shield=files')).toEqual({ active: true, appearance: 'files' })
    expect(initialShieldFromUrl('')).toEqual({ active: false, appearance: null })
  })

  it('#109 ?tile= で作品詳細のタイルサイズを指定できる', () => {
    expect(initialFileTileSizeFromUrl('?tile=small')).toBe('small')
    expect(initialFileTileSizeFromUrl('?tile=medium')).toBe('medium')
    expect(initialFileTileSizeFromUrl('?tile=large')).toBe('large')
    expect(initialFileTileSizeFromUrl('?tile=huge')).toBeNull()
    expect(initialFileTileSizeFromUrl('')).toBeNull()
  })
})

describe('表示ラベル', () => {
  it('全モードにラベルとショートカットがある', () => {
    expect(VIEW_MODE_LABEL.works).toBe('作品')
    expect(VIEW_MODE_LABEL.files).toBe('ファイル')
    expect(VIEW_MODE_LABEL.timeline).toBe('タイムライン')
    expect(VIEW_MODE_SHORTCUT.works).toBe('Alt+1')
    expect(VIEW_MODE_SHORTCUT.files).toBe('Alt+2')
    expect(VIEW_MODE_SHORTCUT.timeline).toBe('Alt+3')
  })
})

describe('#95 長さで並べるときの種類', () => {
  it('「長さ」を選ぶと種類は動画のみになる', () => {
    expect(fileKindForSort('duration', 'all')).toBe('video')
    expect(fileKindForSort('duration', 'image')).toBe('video')
    expect(fileKindForSort('duration', 'video')).toBe('video')
  })

  it('ほかの並び順では種類を勝手に変えない', () => {
    for (const sort of ['mtime', 'name', 'size'] as const) {
      expect(fileKindForSort(sort, 'all')).toBe('all')
      expect(fileKindForSort(sort, 'image')).toBe('image')
    }
  })
})
