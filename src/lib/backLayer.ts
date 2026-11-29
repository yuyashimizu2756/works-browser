/**
 * #74: 「戻る」で最前面の層（モーダル・ポップオーバー・ライトボックス）を閉じる。
 *
 * ダイアログごとに `App` へ開閉状態を渡すのではなく、開いている層が自分で
 * スタックへ登録する。`App` の戻る処理はスタックの一番上だけを閉じ、
 * 履歴（`useNavStack`）は動かさない。
 *
 * - 登録は開いた順。戻るで最後の 1 つを閉じる（LIFO）
 * - 閉じる関数は ref で最新を保持する（再レンダーで stale にしない）
 * - 同じ層が再レンダーで二重に積まれないよう、登録は `open` の変化だけで行う
 */
import { useEffect, useRef } from 'react'

type BackLayerEntry = { close: () => void }

/** モジュールレベルの層スタック。画面をまたいで 1 本だけ持つ。 */
const layers: BackLayerEntry[] = []

/**
 * 開いている層を登録する。`open` が false になったら（またはアンマウント時に）
 * 自動でスタックから外れる。
 */
export function useBackLayer(open: boolean, close: () => void): void {
  const closeRef = useRef(close)
  // 再レンダーで新しい関数が渡っても、登録し直さずに最新を呼べるようにする。
  closeRef.current = close

  useEffect(() => {
    if (!open) return
    const entry: BackLayerEntry = {
      close: () => closeRef.current(),
    }
    layers.push(entry)
    return () => {
      // 別の層が閉じて詰められた場合に備え、値ではなく実体で探す。
      const index = layers.lastIndexOf(entry)
      if (index >= 0) layers.splice(index, 1)
    }
  }, [open])
}

/** 最前面の層を閉じる。閉じたら true、層が無ければ false。 */
export function closeBackLayer(): boolean {
  const entry = layers.pop()
  if (!entry) return false
  entry.close()
  return true
}

/** 開いている層の数（テスト用）。 */
export function backLayerDepth(): number {
  return layers.length
}
