import type { ReactNode } from 'react'
import { cn } from 'cn'
import { ImageOff } from 'lucide-react'

/**
 * 工房のサムネ（#122）。
 *
 * **非表示中は `<img>` を作らない**。`src` を受け取っていても、`visible` が
 * false のときは要素自体を描画しないので、画像リクエストも発生しない。
 * 表示判定は呼び出し側（`usePromptLabThumbnails`）が行う。
 */
export function PromptLabThumb({
  src,
  alt,
  visible,
  className,
  fallback,
}: {
  src: string | null
  alt: string
  visible: boolean
  className?: string
  fallback?: ReactNode
}) {
  return (
    <span
      data-prompt-thumb={visible ? 'visible' : 'hidden'}
      className={cn(
        'relative flex size-12 flex-none items-center justify-center overflow-hidden rounded-md border border-[var(--line)] bg-[var(--surface)]',
        className,
      )}
    >
      {visible && src ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="size-full object-cover"
        />
      ) : (
        <span className="text-[var(--text-tertiary)]" aria-hidden="true">
          {fallback ?? <ImageOff className="size-4" />}
        </span>
      )}
    </span>
  )
}
