/**
 * #120: プロンプト工房のロール表示（プロトタイプの ID / CAM / STYLE / LIGHT / SAY / AUD / ACT）。
 *
 * ロールの語彙・検証は #117 / #122 の `composition.ts` を正とし、ここでは
 * 画面表示に使う短い名前と色だけを持つ。色はプロトタイプの styles.css と同じ。
 */
import type { PromptRole } from './composition'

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

/** 表示用の短いロール名。未知の値は ACT に倒す（プロトタイプと同じ）。 */
export function roleLabel(role: PromptRole): string {
  return ROLE_LABELS[role] ?? ROLE_LABELS.action
}
