/** 画面表示用の書式ヘルパー。 */

const DATE_TIME = new Intl.DateTimeFormat('ja-JP', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

const SHORT_DATE = new Intl.DateTimeFormat('ja-JP', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const NUMBER = new Intl.NumberFormat('ja-JP')

/** 1536 → `1.5 KB`。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

/** 走査日時など、秒まで見たいとき。`null` は「未走査」。 */
export function formatDate(ms: number | null): string {
  if (!ms) return '未走査'
  return DATE_TIME.format(new Date(ms))
}

/** カード用の短い日付。 */
export function formatShortDate(ms: number | null): string {
  if (!ms) return '—'
  return SHORT_DATE.format(new Date(ms))
}

/**
 * ファイル一覧向けの日時（#80）。今年なら `11/29 14:30`、それ以外は
 * `2025/11/29 14:30`。24 時間・分まで。`null` は `—`。
 *
 * 同じ日に作ったファイルの前後関係が分かるよう、ファイルの表示だけ
 * 時刻まで出す。作品の表示は従来どおり `formatShortDate` を使う。
 */
export function formatFileDate(ms: number | null): string {
  if (!ms) return '—'
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.getFullYear() === new Date().getFullYear()) {
    return `${date.getMonth() + 1}/${date.getDate()} ${time}`
  }
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`
}

export function formatCount(value: number): string {
  return NUMBER.format(value)
}

/** 動画の長さ。`83000` → `1:23`、`3725000` → `1:02:05`、null → `—`。 */
export function formatDuration(ms: number | null): string {
  if (!ms || ms <= 0) return '—'
  const totalSeconds = Math.round(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

export function describeError(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  return String(error)
}
