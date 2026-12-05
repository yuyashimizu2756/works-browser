/**
 * #154: 行が画面（またはその近く）に入ったか。
 *
 * サムネイル生成（ffmpeg）や尺の取得は重いので、可視行だけに遅延させる。
 * `IntersectionObserver` が無い環境（jsdom / SSR）では最初から `true` にして、
 * 従来どおり描画時に取得する。
 */
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

/** 先読みする余白（px）。スクロールが止まる前に少し先を用意する。 */
const ROOT_MARGIN = '200px'

export function useRowVisible<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null)
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === 'undefined',
  )

  useEffect(() => {
    if (visible) return
    const node = ref.current
    if (!node) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: ROOT_MARGIN },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible])

  return [ref, visible]
}
