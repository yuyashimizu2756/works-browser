import { useSyncExternalStore } from 'react'
import { api } from '../api'
import type { PromptScanSummary } from '../api'
import { describeError } from '../lib/format'
import { promptLabClipsFromItems } from './clipModel'
import type { PromptLabClip } from './clipModel'

/**
 * #152: 工房のクリップ一覧の元になる走査結果の共有ストア。
 *
 * 走査（`scanPromptRoots`）は工房タブと設定ダイアログの両方から必要になる。
 * 以前は設定ダイアログのローカル状態にしか無く、工房へ渡っていなかった。
 * ここを唯一の置き場にして、どちらから更新しても一覧が追随するようにする。
 *
 * `favoriteFolders`（#57）と同じ `useSyncExternalStore` の形。
 */

export type PromptScanStatus = 'idle' | 'loading' | 'ready' | 'error'

export type PromptScanState = {
  status: PromptScanStatus
  clips: PromptLabClip[]
  summary: PromptScanSummary | null
  error: string | null
}

const EMPTY: PromptScanState = {
  status: 'idle',
  clips: [],
  summary: null,
  error: null,
}

let state: PromptScanState = EMPTY
let inFlight: Promise<PromptScanState> | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function setState(next: PromptScanState) {
  state = next
  emit()
}

/** 現在の値を同期的に読む。 */
export function promptScanState(): PromptScanState {
  return state
}

/** 画面から購読する。 */
export function usePromptScan(): PromptScanState {
  return useSyncExternalStore(subscribe, promptScanState, promptScanState)
}

/**
 * 走査結果を取り込む（設定ダイアログが自分で走査した結果を共有するとき）。
 * `null` は「ルート未設定 = 一覧は空」。
 */
export function applyPromptScan(summary: PromptScanSummary | null): PromptScanState {
  setState({
    status: 'ready',
    clips: summary ? promptLabClipsFromItems(summary.entries) : [],
    summary,
    error: null,
  })
  return state
}

/** 走査中の表示へ切り替える（走査そのものは呼び出し側）。 */
export function markPromptScanLoading(): void {
  setState({ ...state, status: 'loading', error: null })
}

/** 走査失敗を共有する。取得済みの一覧は消さない（再走査で直せる）。 */
export function failPromptScan(error: unknown): PromptScanState {
  setState({ ...state, status: 'error', error: describeError(error) })
  return state
}

/** 走査をやり直す。同時に呼ばれたら同じ処理を共有する。 */
export function refreshPromptScan(): Promise<PromptScanState> {
  if (inFlight) return inFlight
  markPromptScanLoading()
  inFlight = Promise.resolve()
    .then(() => api.scanPromptRoots())
    .then((summary) => applyPromptScan(summary))
    .catch((cause: unknown) => failPromptScan(cause))
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

/**
 * まだ取得していなければ 1 回だけ走査する（工房タブを開いたとき）。
 * 失敗も「取得済み」として扱い、タブを開くたびに走査し直さない。
 * やり直しは再走査ボタン / 設定画面から行う。
 */
export function ensurePromptScan(): Promise<PromptScanState> {
  if (state.status === 'ready' || state.status === 'error') {
    return Promise.resolve(state)
  }
  return refreshPromptScan()
}

/** テスト用: ストアを初期状態へ戻す。 */
export function resetPromptScanForTests() {
  inFlight = null
  setState(EMPTY)
}
