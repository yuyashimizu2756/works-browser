import type { TakeStatus } from '../api'
import type { PromptLabClip } from './clipModel'

/**
 * #166: バッチ単位のまとまり。
 *
 * 工房の一覧は複数バッチをまとめて並べるため、採用 / 却下の件数と
 * 「却下をすべてまとめて退避」はバッチごとに出す。並びは走査順
 * （バッチ名 → id）をそのまま使う。
 */
export type PromptBatchGroup = {
  /** React の key。バッチパスが無いクリップは空文字でまとめる。 */
  key: string
  /** バッチ名（表示用）。 */
  batch: string
  /** バッチの絶対パス（退避・状態保存に使う）。 */
  batchPath: string | null
  clips: PromptLabClip[]
  adopted: number
  rejected: number
  neutral: number
}

function statusOf(clip: PromptLabClip): TakeStatus {
  return clip.status ?? 'neutral'
}

/** クリップをバッチごとにまとめる（初出順）。 */
export function groupClipsByBatch(
  clips: readonly PromptLabClip[],
): PromptBatchGroup[] {
  const groups = new Map<string, PromptBatchGroup>()
  for (const clip of clips) {
    const batchPath = clip.batchPath ?? null
    const key = batchPath ?? clip.batch ?? ''
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        batch: clip.batch ?? '',
        batchPath,
        clips: [],
        adopted: 0,
        rejected: 0,
        neutral: 0,
      }
      groups.set(key, group)
    }
    group.clips.push(clip)
    group[statusOf(clip)] += 1
  }
  return [...groups.values()]
}

/** バッチの見出しを出すか（走査結果なら必ずバッチ名がある）。 */
export function hasBatchHeader(group: PromptBatchGroup): boolean {
  return Boolean(group.batch || group.batchPath)
}

/** 採用 / 却下ボタンを押したときの次の状態。 */
export function nextTakeStatus(
  current: TakeStatus | undefined,
  action: 'adopt' | 'reject',
): TakeStatus {
  const status = current ?? 'neutral'
  if (action === 'adopt') {
    return status === 'adopted' ? 'neutral' : 'adopted'
  }
  return status === 'rejected' ? 'neutral' : 'rejected'
}
