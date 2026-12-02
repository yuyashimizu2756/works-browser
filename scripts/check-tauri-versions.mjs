#!/usr/bin/env node
// #106: npm 側 (`@tauri-apps/*`) と Rust 側 (`tauri` / `tauri-plugin-*`) の
// major.minor が一致しているかを検査する。
//
// v0.2.33 のリリースビルドは「npm @tauri-apps/api 2.13.0 / Rust tauri 2.12.7」の
// minor 不一致 (`Found version mismatched Tauri packages`) で落ちたが、CI は
// `tauri build` を回さないため PR 時点では検出できなかった。
// `tauri build` の代わりに、数秒で終わるテキスト比較だけを行う（Issue #106）。
//
// `npm run check:tauri` で実行する。不一致なら 1 行ずつ理由を出して exit 1。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const PACKAGE_JSON = 'package.json'
const CARGO_TOML = 'src-tauri/Cargo.toml'

const NPM_API = '@tauri-apps/api'
const NPM_CLI = '@tauri-apps/cli'
const NPM_PLUGIN_PREFIX = '@tauri-apps/plugin-'
const RUST_TAURI = 'tauri'
const RUST_PLUGIN_PREFIX = 'tauri-plugin-'

/**
 * `^2.13.0` / `~2.13` / `=2.13.0` / `2.13` / `2` のような指定から
 * 先頭の major.minor を取り出す（`^` `~` `=` `>=` などは無視）。
 * minor が書かれていない `"2"` は minor: null（= 任意の 2.x）として返す。
 * @param {unknown} spec
 * @returns {{ major: number, minor: number | null } | null}
 */
export function parseVersionSpec(spec) {
  if (typeof spec !== 'string') return null
  const match = /^[\s~^=<>]*v?(\d+)(?:\.(\d+))?/.exec(spec)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: match[2] === undefined ? null : Number(match[2]),
  }
}

/**
 * Cargo.toml の依存値をバージョン指定に変換する。
 * 文字列（`"2.13"`）とテーブル（`{ version = "2.13", ... }`）の両方を受ける。
 * @param {string} rawValue
 * @returns {{ major: number, minor: number | null } | null}
 */
export function parseCargoVersion(rawValue) {
  if (typeof rawValue !== 'string') return null
  const value = rawValue.trim()
  if (value.startsWith('{')) {
    const match = /version\s*=\s*"([^"]+)"/.exec(value)
    return match ? parseVersionSpec(match[1]) : null
  }
  const match = /^"([^"]+)"/.exec(value)
  return match ? parseVersionSpec(match[1]) : null
}

/** @param {string} header `[target.'cfg(windows)'.dependencies]` など */
function isDependencySection(header) {
  const name = header.trim().replace(/^\[+/, '').replace(/\]+$/, '')
  return /(^|\.)(dev-dependencies|build-dependencies|dependencies)$/.test(name)
}

/**
 * package.json から Tauri 関連の npm 依存（dependencies / devDependencies など）を集める。
 * @param {object} packageJson
 * @returns {Map<string, { spec: string, parsed: { major: number, minor: number | null } }>}
 */
export function collectNpmTauriVersions(packageJson) {
  const result = new Map()
  const groups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
  for (const group of groups) {
    const deps = packageJson?.[group]
    if (!deps || typeof deps !== 'object') continue
    for (const [name, spec] of Object.entries(deps)) {
      if (name === NPM_API || name === NPM_CLI || name.startsWith(NPM_PLUGIN_PREFIX)) {
        const parsed = parseVersionSpec(spec)
        if (parsed && !result.has(name)) result.set(name, { spec: String(spec), parsed })
      }
    }
  }
  return result
}

/**
 * Cargo.toml から `tauri` / `tauri-plugin-*` の依存を集める（最初の定義を採用）。
 * @param {string} cargoToml
 * @returns {Map<string, { spec: string, parsed: { major: number, minor: number | null } }>}
 */
export function collectRustTauriVersions(cargoToml) {
  const result = new Map()
  let inDeps = false
  for (const line of String(cargoToml).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (trimmed.startsWith('[')) {
      inDeps = isDependencySection(trimmed)
      continue
    }
    if (!inDeps) continue
    const match = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(trimmed)
    if (!match) continue
    const name = match[1]
    if (name !== RUST_TAURI && !name.startsWith(RUST_PLUGIN_PREFIX)) continue
    if (result.has(name)) continue
    const parsed = parseCargoVersion(match[2])
    if (parsed) result.set(name, { spec: match[2].trim(), parsed })
  }
  return result
}

/**
 * npm 依存と Rust 依存の対応表（比較対象）を作る。
 * @param {Map<string, unknown>} npmDeps
 * @param {Map<string, unknown>} rustDeps
 */
function buildPairs(npmDeps, rustDeps) {
  const pairs = [
    { npmName: NPM_API, rustName: RUST_TAURI },
    { npmName: NPM_CLI, rustName: RUST_TAURI },
  ]
  const seen = new Set()
  for (const npmName of npmDeps.keys()) {
    if (!npmName.startsWith(NPM_PLUGIN_PREFIX)) continue
    const plugin = npmName.slice(NPM_PLUGIN_PREFIX.length)
    pairs.push({ npmName, rustName: `${RUST_PLUGIN_PREFIX}${plugin}` })
    seen.add(plugin)
  }
  for (const rustName of rustDeps.keys()) {
    if (!rustName.startsWith(RUST_PLUGIN_PREFIX)) continue
    const plugin = rustName.slice(RUST_PLUGIN_PREFIX.length)
    if (seen.has(plugin)) continue
    pairs.push({ npmName: `${NPM_PLUGIN_PREFIX}${plugin}`, rustName })
  }
  return pairs
}

/**
 * major.minor が両立するか。片側が minor 未指定（`"2"` など）なら major だけ見る。
 * @param {{ major: number, minor: number | null }} a
 * @param {{ major: number, minor: number | null }} b
 */
export function isCompatible(a, b) {
  if (a.major !== b.major) return false
  if (a.minor === null || b.minor === null) return true
  return a.minor === b.minor
}

/** @param {{ major: number, minor: number | null }} v */
function formatVersion(v) {
  return v.minor === null ? `${v.major}.x` : `${v.major}.${v.minor}`
}

/**
 * @typedef {{ npmVersion: string, rustVersion: string, npmParsed: { major: number, minor: number | null }, rustParsed: { major: number, minor: number | null } }} Mismatch
 */

/**
 * package.json と Cargo.toml を突き合わせる純粋関数。
 * @param {{ packageJson: object, cargoToml: string }} input
 * @returns {{ ok: boolean, compared: string[], skipped: string[], mismatches: Mismatch[] }}
 */
export function compareTauriVersions({ packageJson, cargoToml }) {
  const npmDeps = collectNpmTauriVersions(packageJson)
  const rustDeps = collectRustTauriVersions(cargoToml)
  const compared = []
  const skipped = []
  /** @type {Mismatch[]} */
  const mismatches = []

  for (const { npmName, rustName } of buildPairs(npmDeps, rustDeps)) {
    const left = npmDeps.get(npmName)
    const right = rustDeps.get(rustName)
    // 片側にしか無い依存は比較対象なし（エラーにしない）。
    if (!left || !right) {
      skipped.push(`${npmName} (${PACKAGE_JSON}) / ${rustName} (${CARGO_TOML})`)
      continue
    }
    const line = `${npmName} ${formatVersion(left.parsed)} (${PACKAGE_JSON}) / ${rustName} ${formatVersion(right.parsed)} (${CARGO_TOML})`
    if (isCompatible(left.parsed, right.parsed)) {
      compared.push(line)
    } else {
      mismatches.push({
        npmVersion: formatVersion(left.parsed),
        rustVersion: formatVersion(right.parsed),
        npmParsed: left.parsed,
        rustParsed: right.parsed,
        message: `${npmName} ${formatVersion(left.parsed)} (${PACKAGE_JSON}) と ${rustName} ${formatVersion(right.parsed)} (${CARGO_TOML}) の major.minor がずれています`,
      })
    }
  }

  return { ok: mismatches.length === 0, compared, skipped, mismatches }
}

/**
 * 不一致を 1 行ずつ説明する文字列にする。
 * @param {Mismatch & { message?: string }} mismatch
 */
export function formatMismatch(mismatch) {
  return (
    mismatch.message ??
    `npm ${mismatch.npmVersion} と Rust ${mismatch.rustVersion} の major.minor がずれています`
  )
}

function main() {
  // `npm run check:tauri` はリポジトリ直下で動く。スクリプト自身の位置を基準にすると
  // vitest 経由で import されたとき import.meta.url が file: でなくなるため、cwd を既定にする。
  const root = process.cwd()
  let packageJson
  let cargoToml
  try {
    packageJson = JSON.parse(readFileSync(resolve(root, PACKAGE_JSON), 'utf8'))
    cargoToml = readFileSync(resolve(root, CARGO_TOML), 'utf8')
  } catch (error) {
    console.error(`check:tauri: 読み込みに失敗しました: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
    return
  }

  const result = compareTauriVersions({ packageJson, cargoToml })

  if (!result.ok) {
    console.error('check:tauri: Tauri の npm / Rust バージョンが一致しません (major.minor)')
    for (const mismatch of result.mismatches) {
      console.error(`  NG  ${formatMismatch(mismatch)}`)
    }
    console.error('  npm と src-tauri/Cargo.toml の minor を揃えてください（例: 2.13 系に統一）。')
    process.exitCode = 1
    return
  }

  console.log(`check:tauri: OK (${result.compared.length} 件の組み合わせが一致)`)
  for (const line of result.compared) {
    console.log(`  OK  ${line}`)
  }
  if (result.skipped.length > 0) {
    console.log(`  --  ${result.skipped.length} 件は片側にのみ存在するため比較対象外`)
  }
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (import.meta.url === entry) {
  main()
}
