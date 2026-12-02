#!/usr/bin/env node
// #106: npm 側 (`@tauri-apps/*`) と Rust 側 (`tauri` / `tauri-plugin-*`) の
// major.minor が一致しているかを検査する。
//
// v0.2.33 のリリースビルドは「npm @tauri-apps/api 2.13.0 / Rust tauri 2.12.7」の
// minor 不一致 (`Found version mismatched Tauri packages`) で落ちたが、CI は
// `tauri build` を回さないため PR 時点では検出できなかった。
// `tauri build` の代わりに、数秒で終わるテキスト比較だけを行う（Issue #106）。
//
// 比較の基準は `src-tauri/Cargo.lock` の **解決済みバージョン**。
// 当時の Cargo.toml は `tauri = "2"` のように minor を書いていなかったため、
// 指定を見るだけでは 2.12.7 が解決されていても検出できない。
// Cargo.lock に該当パッケージが無いときだけ Cargo.toml の指定にフォールバックする。
//
// `npm run check:tauri` で実行する。不一致なら 1 行ずつ理由を出して exit 1。
//
// #110: fail-closed。バージョン指定を解釈できない依存（`latest` / `workspace:*` /
// `npm:` エイリアスなど）や、比較対象が 0 件のときも exit 1 にする。
// 「検査していないのに OK」を出さないため、`ok` は「比較が 1 件以上あり、
// 未解析も不一致も 0 件」のときだけ true。

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const PACKAGE_JSON = 'package.json'
const CARGO_TOML = 'src-tauri/Cargo.toml'
const CARGO_LOCK = 'src-tauri/Cargo.lock'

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
 * @returns {string | null} クォート内のバージョン指定（例: `2.13`, `2`）
 */
export function extractCargoVersion(rawValue) {
  if (typeof rawValue !== 'string') return null
  const value = rawValue.trim()
  if (value.startsWith('{')) {
    const match = /version\s*=\s*"([^"]+)"/.exec(value)
    return match ? match[1] : null
  }
  const match = /^"([^"]+)"/.exec(value)
  return match ? match[1] : null
}

/**
 * Cargo.toml の依存値をバージョン指定に変換する。
 * @param {string} rawValue
 * @returns {{ major: number, minor: number | null } | null}
 */
export function parseCargoVersion(rawValue) {
  const spec = extractCargoVersion(rawValue)
  return spec === null ? null : parseVersionSpec(spec)
}

/** @param {string} header `[target.'cfg(windows)'.dependencies]` など */
function isDependencySection(header) {
  const name = header.trim().replace(/^\[+/, '').replace(/\]+$/, '')
  return /(^|\.)(dev-dependencies|build-dependencies|dependencies)$/.test(name)
}

/**
 * @typedef {{ display: string, parsed: { major: number, minor: number | null }, source: string }} RustVersion
 */

/**
 * package.json から Tauri 関連の npm 依存（dependencies / devDependencies など）を集める。
 * バージョンを解釈できない指定も `parsed: null` として保持する（#110 の fail-closed 用）。
 * 最初に現れた定義だけを採用する。
 * @param {object} packageJson
 * @returns {Map<string, { spec: string, parsed: { major: number, minor: number | null } | null }>}
 */
export function collectNpmTauriVersions(packageJson) {
  const result = new Map()
  const groups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
  for (const group of groups) {
    const deps = packageJson?.[group]
    if (!deps || typeof deps !== 'object') continue
    for (const [name, spec] of Object.entries(deps)) {
      if (name === NPM_API || name === NPM_CLI || name.startsWith(NPM_PLUGIN_PREFIX)) {
        if (result.has(name)) continue
        result.set(name, { spec: String(spec), parsed: parseVersionSpec(spec) })
      }
    }
  }
  return result
}

/**
 * Cargo.toml から `tauri` / `tauri-plugin-*` の**指定**を集める（最初の定義を採用）。
 * Cargo.lock に無いときのフォールバック用。
 * @param {string} cargoToml
 * @returns {Map<string, RustVersion>}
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
    const display = extractCargoVersion(match[2])
    const parsed = display === null ? null : parseVersionSpec(display)
    if (display !== null && parsed) result.set(name, { display, parsed, source: CARGO_TOML })
  }
  return result
}

/**
 * Cargo.lock の `[[package]]` から `tauri` / `tauri-plugin-*` の
 * **解決済みバージョン**を集める（最初の定義を採用）。
 * @param {string} cargoLock
 * @returns {Map<string, RustVersion>}
 */
export function collectRustLockVersions(cargoLock) {
  const result = new Map()
  let name = null
  let version = null

  const flush = () => {
    if (name !== null && version !== null) {
      const parsed = parseVersionSpec(version)
      const wanted = name === RUST_TAURI || name.startsWith(RUST_PLUGIN_PREFIX)
      if (wanted && parsed && !result.has(name)) {
        result.set(name, { display: version, parsed, source: CARGO_LOCK })
      }
    }
    name = null
    version = null
  }

  for (const line of String(cargoLock).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '[[package]]') {
      flush()
      continue
    }
    if (trimmed.startsWith('[')) {
      // `[metadata]` などパッケージ以外のセクションに入ったら打ち切る
      flush()
      continue
    }
    const match = /^(name|version)\s*=\s*"([^"]*)"$/.exec(trimmed)
    if (!match) continue
    if (match[1] === 'name') name = match[2]
    else version = match[2]
  }
  flush()

  return result
}

/**
 * npm 依存と Rust 依存の対応表（比較対象）を作る。
 * @param {Iterable<string>} npmNames
 * @param {Iterable<string>} rustNames
 */
function buildPairs(npmNames, rustNames) {
  const pairs = [
    { npmName: NPM_API, rustName: RUST_TAURI },
    { npmName: NPM_CLI, rustName: RUST_TAURI },
  ]
  const seen = new Set()
  for (const npmName of npmNames) {
    if (!npmName.startsWith(NPM_PLUGIN_PREFIX)) continue
    const plugin = npmName.slice(NPM_PLUGIN_PREFIX.length)
    pairs.push({ npmName, rustName: `${RUST_PLUGIN_PREFIX}${plugin}` })
    seen.add(plugin)
  }
  for (const rustName of rustNames) {
    if (!rustName.startsWith(RUST_PLUGIN_PREFIX)) continue
    const plugin = rustName.slice(RUST_PLUGIN_PREFIX.length)
    if (seen.has(plugin)) continue
    pairs.push({ npmName: `${NPM_PLUGIN_PREFIX}${plugin}`, rustName })
  }
  return pairs
}

/**
 * major.minor が両立するか。片側が minor 未指定（Cargo.toml の `"2"` など）なら major だけ見る。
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
 * @typedef {{
 *   npmVersion: string,
 *   rustVersion: string,
 *   npmParsed: { major: number, minor: number | null },
 *   rustParsed: { major: number, minor: number | null },
 *   rustSource: string,
 * }} Mismatch
 */

/**
 * package.json と Cargo.lock（無ければ Cargo.toml）を突き合わせる純粋関数。
 *
 * `ok` は次のすべてを満たすときだけ true（fail-closed, #110）。
 * - バージョン指定を解釈できない Tauri 依存が無い
 * - 不一致が無い
 * - 比較対象が 1 件以上ある
 * @param {{ packageJson: object, cargoToml?: string, cargoLock?: string }} input
 * @returns {{
 *   ok: boolean,
 *   compared: string[],
 *   skipped: string[],
 *   fallbacks: string[],
 *   mismatches: Mismatch[],
 *   unparsed: Array<{ name: string, spec: string }>,
 * }}
 */
export function compareTauriVersions({ packageJson, cargoToml, cargoLock }) {
  const npmDeps = collectNpmTauriVersions(packageJson)
  const declared = cargoToml ? collectRustTauriVersions(cargoToml) : new Map()
  const locked = cargoLock ? collectRustLockVersions(cargoLock) : new Map()
  const compared = []
  const skipped = []
  const fallbacks = []
  /** @type {Mismatch[]} */
  const mismatches = []
  /** @type {Array<{ name: string, spec: string }>} */
  const unparsed = []

  for (const [name, dep] of npmDeps) {
    if (!dep.parsed) unparsed.push({ name, spec: dep.spec })
  }

  const rustNames = new Set([...locked.keys(), ...declared.keys()])

  for (const { npmName, rustName } of buildPairs(npmDeps.keys(), rustNames)) {
    const left = npmDeps.get(npmName)
    // 解釈できない指定は unparsed で別に報告する。「package.json に無し」と誤診しない。
    if (left && !left.parsed) continue
    // 解決済みバージョン (Cargo.lock) を優先し、無いときだけ Cargo.toml の指定を使う。
    let right = locked.get(rustName)
    if (!right) {
      right = declared.get(rustName)
      if (right) fallbacks.push(`${rustName} ${right.display} (${CARGO_TOML})`)
    }

    // 片側にしか無い依存は比較対象なし（エラーにしない）。
    if (!left || !right) {
      const npmWhere = left ? PACKAGE_JSON : `${PACKAGE_JSON} に無し`
      const rustWhere = right ? right.source : `${CARGO_LOCK}・${CARGO_TOML} に無し`
      skipped.push(`${npmName} (${npmWhere}) / ${rustName} (${rustWhere})`)
      continue
    }

    const npmVersion = formatVersion(left.parsed)
    const line = `${npmName} ${npmVersion} (${PACKAGE_JSON}) / ${rustName} ${right.display} (${right.source})`
    if (isCompatible(left.parsed, right.parsed)) {
      compared.push(line)
    } else {
      mismatches.push({
        npmVersion,
        rustVersion: right.display,
        npmParsed: left.parsed,
        rustParsed: right.parsed,
        rustSource: right.source,
        message: `${npmName} ${npmVersion} (${PACKAGE_JSON}) と ${rustName} ${right.display} (${right.source}) の major.minor がずれています`,
      })
    }
  }

  return {
    ok: unparsed.length === 0 && mismatches.length === 0 && compared.length > 0,
    compared,
    skipped,
    fallbacks,
    mismatches,
    unparsed,
  }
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
  let cargoLock
  try {
    packageJson = JSON.parse(readFileSync(resolve(root, PACKAGE_JSON), 'utf8'))
    cargoToml = readFileSync(resolve(root, CARGO_TOML), 'utf8')
  } catch (error) {
    console.error(`check:tauri: 読み込みに失敗しました: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
    return
  }
  try {
    cargoLock = readFileSync(resolve(root, CARGO_LOCK), 'utf8')
  } catch {
    // Cargo.lock が無いリポジトリ状態でも Cargo.toml の指定で検査を続ける。
    cargoLock = undefined
  }

  const result = compareTauriVersions({ packageJson, cargoToml, cargoLock })

  if (result.unparsed.length > 0) {
    console.error(
      `check:tauri: Tauri 依存のバージョン指定を解釈できませんでした (${result.unparsed.length} 件)`,
    )
    for (const { name, spec } of result.unparsed) {
      console.error(`  NG  ${name} ${JSON.stringify(spec)} は数値のバージョン指定ではありません`)
    }
    console.error('  `latest` / `workspace:*` / `npm:` エイリアスなどは検査できないため失敗します。')
    console.error('  `^2.13.0` のような数値のバージョン指定にしてください。')
  }

  if (result.mismatches.length > 0) {
    console.error('check:tauri: Tauri の npm / Rust バージョンが一致しません (major.minor)')
    for (const mismatch of result.mismatches) {
      console.error(`  NG  ${formatMismatch(mismatch)}`)
    }
    console.error('  npm と src-tauri/Cargo.toml の minor を揃えてください（例: 2.13 系に統一）。')
    console.error('  Cargo.lock は `cargo update -p tauri` などで更新されます。')
  }

  if (result.compared.length === 0) {
    console.error(
      'check:tauri: 比較対象が 0 件です（Tauri の npm / Rust 依存を 1 組も突き合わせていません）',
    )
    console.error('  package.json と src-tauri/Cargo.lock（または Cargo.toml）を確認してください。')
  }

  if (!result.ok) {
    process.exitCode = 1
    return
  }

  console.log(`check:tauri: OK (${result.compared.length} 件の組み合わせが一致)`)
  for (const line of result.compared) {
    console.log(`  OK  ${line}`)
  }
  for (const fallback of result.fallbacks) {
    console.log(`  --  ${CARGO_LOCK} に無いため ${CARGO_TOML} の指定で比較: ${fallback}`)
  }
  if (result.skipped.length > 0) {
    console.log(`  --  ${result.skipped.length} 件は片側にのみ存在するため比較対象外`)
  }
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (import.meta.url === entry) {
  main()
}
