import { expect, test } from 'vitest'
import type { ComfyStatus, GenerationMeta } from '../src/api.ts'
import {
  canQueuePrompt,
  comfyActionFor,
  comfyGenerationBlockedReason,
  comfySettingsPatch,
  comfyStatusLabel,
  comfyStatusReason,
} from '../src/library/comfy.ts'

function meta(overrides: Partial<GenerationMeta> = {}): GenerationMeta {
  return {
    prompt: null,
    negative_prompt: null,
    model: null,
    loras: [],
    steps: null,
    sampler: null,
    cfg: null,
    seed: null,
    size: null,
    raw: null,
    source: 'comfy',
    workflow_json: null,
    api_prompt: null,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// #73: 「ComfyUI へ」の分岐
// ---------------------------------------------------------------------------

test('workflow があれば workflow を保存して開く', () => {
  expect(
    comfyActionFor(
      meta({
        workflow_json: '{"nodes":[]}',
        api_prompt: '{"3":{"class_type":"KSampler","inputs":{}}}',
      }),
    ),
  ).toBe('workflow')
})

test('workflow が無く API 形式だけならコピーする', () => {
  expect(
    comfyActionFor(meta({ api_prompt: '{"3":{"class_type":"KSampler","inputs":{}}}' })),
  ).toBe('api')
})

test('どちらも無ければボタンを出さない', () => {
  expect(comfyActionFor(meta())).toBe('none')
  expect(comfyActionFor(null)).toBe('none')
  // 空白だけの中身は無いものとして扱う
  expect(comfyActionFor(meta({ workflow_json: '   ', api_prompt: '  ' }))).toBe('none')
})

test('「この設定で再実行」は API 形式があるときだけ', () => {
  expect(canQueuePrompt(meta({ api_prompt: '{}' }))).toBe(true)
  expect(canQueuePrompt(meta({ workflow_json: '{"nodes":[]}' }))).toBe(false)
  expect(canQueuePrompt(null)).toBe(false)
})

test('設定の差分は前後の空白だけ落とす', () => {
  expect(comfySettingsPatch('  http://127.0.0.1:8188/  ', '  X:\\work\\workflows  ')).toEqual({
    comfy_url: 'http://127.0.0.1:8188/',
    comfy_workflows_dir: 'X:\\work\\workflows',
  })
})

// ---------------------------------------------------------------------------
// #136: 接続状態の表示
// ---------------------------------------------------------------------------

function status(overrides: Partial<ComfyStatus> = {}): ComfyStatus {
  return {
    ok: false,
    kind: 'error',
    url: 'http://127.0.0.1:8188/system_stats',
    version: null,
    message: '',
    ...overrides,
  }
}

test('接続できていればバージョン付きで「接続OK」', () => {
  const ok = status({ ok: true, kind: 'ok', version: '0.3.40' })
  expect(comfyStatusLabel(ok)).toBe('接続OK (ComfyUI 0.3.40)')
  expect(comfyStatusLabel(status({ ok: true, kind: 'ok' }))).toBe('接続OK')
  expect(comfyStatusLabel(null)).toBe('未確認')
})

test('未接続の見出しは「未起動 / 接続できません」', () => {
  expect(comfyStatusLabel(status({ kind: 'refused' }))).toBe('未起動 / 接続できません')
})

test('失敗理由を区別して表示する', () => {
  expect(comfyStatusReason('refused')).toBe('接続拒否')
  expect(comfyStatusReason('timeout')).toBe('タイムアウト')
  expect(comfyStatusReason('dns')).toBe('名前解決失敗')
  expect(comfyStatusReason('empty_url')).toBe('URL未設定')
  expect(comfyStatusReason('invalid_url')).toBe('URLが不正')
  expect(comfyStatusReason('http')).toBe('HTTPエラー')
  expect(comfyStatusReason('something-else')).toBe('接続エラー')
})

test('未接続なら生成ボタンを理由付きで無効化する', () => {
  expect(comfyGenerationBlockedReason(status({ kind: 'refused' }))).toBe(
    'ComfyUI に接続できません（接続拒否）',
  )
  expect(comfyGenerationBlockedReason(status({ kind: 'empty_url' }))).toBe(
    'ComfyUI に接続できません（URL未設定）',
  )
  // 接続できている / まだ確認していないときは無効化しない
  expect(comfyGenerationBlockedReason(status({ ok: true, kind: 'ok' }))).toBeNull()
  expect(comfyGenerationBlockedReason(null)).toBeNull()
})
