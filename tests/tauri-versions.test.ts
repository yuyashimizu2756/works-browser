// #106: `scripts/check-tauri-versions.mjs` の解析・比較ロジック。
// CI では `tauri build` を回さないため、npm と Rust の Tauri バージョン
// (major.minor) のずれをここで担保する。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  compareTauriVersions,
  formatMismatch,
  parseCargoVersion,
  parseVersionSpec,
} from '../scripts/check-tauri-versions.mjs'

const packageJson = (deps: Record<string, string>) => ({ dependencies: deps })

describe('parseVersionSpec', () => {
  it('範囲指定から major.minor を取り出す', () => {
    expect(parseVersionSpec('^2.13.0')).toEqual({ major: 2, minor: 13 })
    expect(parseVersionSpec('~2.13')).toEqual({ major: 2, minor: 13 })
    expect(parseVersionSpec('=2.13.0')).toEqual({ major: 2, minor: 13 })
    expect(parseVersionSpec('2.13')).toEqual({ major: 2, minor: 13 })
    expect(parseVersionSpec('>=2.13.0')).toEqual({ major: 2, minor: 13 })
  })

  it('minor が無い指定は major のみ（minor: null）', () => {
    expect(parseVersionSpec('2')).toEqual({ major: 2, minor: null })
  })

  it('解析できない値は null', () => {
    expect(parseVersionSpec('latest')).toBeNull()
    expect(parseVersionSpec('')).toBeNull()
    expect(parseVersionSpec(undefined)).toBeNull()
  })
})

describe('parseCargoVersion', () => {
  it('文字列とテーブルの両方を読める', () => {
    expect(parseCargoVersion('"2"')).toEqual({ major: 2, minor: null })
    expect(parseCargoVersion('"2.13"')).toEqual({ major: 2, minor: 13 })
    expect(parseCargoVersion('{ version = "2.13", features = ["protocol-asset"] }')).toEqual({
      major: 2,
      minor: 13,
    })
  })
})

describe('compareTauriVersions', () => {
  it('一致していれば ok（api / cli / plugin）', () => {
    const result = compareTauriVersions({
      packageJson: packageJson({
        '@tauri-apps/api': '^2.13.0',
        '@tauri-apps/plugin-dialog': '^2.9.0',
      }),
      cargoToml: `
[dependencies]
tauri = { version = "2.13", features = ["protocol-asset"] }
tauri-plugin-dialog = "2.9"
`,
    })

    expect(result.ok).toBe(true)
    expect(result.mismatches).toEqual([])
    // @tauri-apps/cli は package.json に無いので比較対象外
    expect(result.compared).toHaveLength(2)
    expect(result.skipped).toHaveLength(1)
  })

  it('minor がずれていれば ok ではなく、ずれを説明する', () => {
    const result = compareTauriVersions({
      packageJson: packageJson({ '@tauri-apps/api': '^2.13.0' }),
      cargoToml: `
[dependencies]
tauri = { version = "2.12", features = ["protocol-asset"] }
`,
    })

    expect(result.ok).toBe(false)
    expect(result.mismatches).toHaveLength(1)
    const message = formatMismatch(result.mismatches[0])
    expect(message).toContain('@tauri-apps/api 2.13')
    expect(message).toContain('tauri 2.12')
    expect(message).toContain('ずれています')
  })

  it('CLI のずれも検出する', () => {
    const result = compareTauriVersions({
      packageJson: { devDependencies: { '@tauri-apps/cli': '^2.14.0' } },
      cargoToml: `
[dependencies]
tauri = "2.13"
`,
    })

    expect(result.ok).toBe(false)
    expect(formatMismatch(result.mismatches[0])).toContain('@tauri-apps/cli 2.14')
  })

  it('plugin のずれを検出する', () => {
    const result = compareTauriVersions({
      packageJson: packageJson({ '@tauri-apps/plugin-dialog': '^2.9.0' }),
      cargoToml: `
[dependencies]
tauri-plugin-dialog = "2.8"
`,
    })

    expect(result.ok).toBe(false)
    expect(result.mismatches[0].npmVersion).toBe('2.9')
    expect(result.mismatches[0].rustVersion).toBe('2.8')
  })

  it('major が違えば不一致', () => {
    const result = compareTauriVersions({
      packageJson: packageJson({ '@tauri-apps/api': '^3.0.0' }),
      cargoToml: `
[dependencies]
tauri = "2.13"
`,
    })

    expect(result.ok).toBe(false)
  })

  it('片側にしか無い依存は無視する', () => {
    const result = compareTauriVersions({
      packageJson: packageJson({
        '@tauri-apps/api': '^2.13.0',
        '@tauri-apps/plugin-fs': '^2.4.0',
      }),
      cargoToml: `
[dependencies]
tauri = "2.13"
tauri-plugin-global-shortcut = "2"
`,
    })

    expect(result.ok).toBe(true)
    expect(result.mismatches).toEqual([])
    // cli ↔ tauri / plugin-fs / plugin-global-shortcut の 3 件
    expect(result.skipped).toHaveLength(3)
  })

  it('Cargo 側が major のみ ("2") なら任意の 2.x とみなす', () => {
    const result = compareTauriVersions({
      packageJson: packageJson({ '@tauri-apps/plugin-dialog': '^2.9.0' }),
      cargoToml: `
[dependencies]
tauri-plugin-dialog = "2"
`,
    })

    expect(result.ok).toBe(true)
  })

  it('dev-dependencies / target セクションも読む', () => {
    const result = compareTauriVersions({
      packageJson: packageJson({ '@tauri-apps/plugin-dialog': '^2.9.0' }),
      cargoToml: `
[build-dependencies]
tauri-build = { version = "2.8", features = [] }

[target.'cfg(windows)'.dependencies]
tauri-plugin-dialog = "2.9"
`,
    })

    expect(result.ok).toBe(true)
    expect(result.compared).toHaveLength(1)
  })
})

describe('現行リポジトリ', () => {
  it('npm run check:tauri 相当が成功する', () => {
    const root = process.cwd()
    const result = compareTauriVersions({
      packageJson: JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')),
      cargoToml: readFileSync(resolve(root, 'src-tauri/Cargo.toml'), 'utf8'),
    })

    expect(result.mismatches.map(formatMismatch)).toEqual([])
    expect(result.ok).toBe(true)
  })
})
