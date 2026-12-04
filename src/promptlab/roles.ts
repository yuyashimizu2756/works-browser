/**
 * #120: プロンプト工房のロール（プロトタイプの ID / CAM / STYLE / LIGHT / SAY / AUD / ACT）。
 *
 * Rust 側（#117）は serde の `rename_all = "lowercase"` でこの名前を返す。
 * 色はプロトタイプの `public/styles.css` と同じ値。
 */
export const PROMPT_ROLES = [
  'identity',
  'camera',
  'style',
  'light',
  'dialogue',
  'audio',
  'action',
] as const

export type PromptRole = (typeof PROMPT_ROLES)[number]

export const ROLE_LABELS: Record<PromptRole, string> = {
  identity: 'ID',
  camera: 'CAM',
  style: 'STYLE',
  light: 'LIGHT',
  dialogue: 'SAY',
  audio: 'AUD',
  action: 'ACT',
}

export const ROLE_COLORS: Record<PromptRole, string> = {
  identity: 'var(--role-identity)',
  camera: 'var(--role-camera)',
  style: 'var(--role-style)',
  light: 'var(--role-light)',
  dialogue: 'var(--role-dialogue)',
  audio: 'var(--role-audio)',
  action: 'var(--role-action)',
}

export function isPromptRole(value: unknown): value is PromptRole {
  return typeof value === 'string' && (PROMPT_ROLES as readonly string[]).includes(value)
}

/** 表示用の短いロール名。未知の値は ACT に倒す（プロトタイプと同じ）。 */
export function roleLabel(role: PromptRole): string {
  return ROLE_LABELS[role] ?? ROLE_LABELS.action
}
