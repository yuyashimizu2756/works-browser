import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  CheckCircle2,
  Copy,
  Eye,
  Film,
  FlaskConical,
  FolderPlus,
  HardDrive,
  Info,
  LayoutTemplate,
  Play,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wand2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { api } from '../api'
import type {
  AppSettings,
  ComfyDetect,
  ComfyStatus,
  FfmpegProbe,
  MetaIndexSummary,
  MetaProgress,
  MetaReport,
  PromptRootSummary,
  PromptScanSummary,
  SettingsPatch,
  TemplateEntry,
} from '../api'
import { describeError, formatBytes, formatCount, formatDate } from '../lib/format'
import {
  comfyLaunchBlockedReason,
  comfySettingsPatch,
  comfyShouldAutoDetect,
  comfyStatusLabel,
  comfyStatusReason,
  COMFY_RETRY_ATTEMPTS,
  COMFY_STATUS_DEBOUNCE_MS,
  lastComfyStatus,
  recheckComfy,
  rememberComfyStatus,
} from '../library/comfy'
import { pickFolders } from '../library/rootPicker'
import { applyPromptScan, failPromptScan } from '../promptlab/promptScan'
import { outputDirWarning } from '../promptlab/outputRoot'
import { DEFAULT_GEN_PRESETS, presetSummary, restorePreset } from '../promptlab/presets'
import { TemplatePickerDialog } from '../promptlab/TemplatePickerDialog'
import { templateStemFromPath } from '../promptlab/templates'
import {
  cacheUsagePercent,
  DEFAULT_CACHE_LIMIT_MB,
  DEFAULT_EXCLUDE_PATTERNS,
  excludePatternsToText,
  mergePromptRoots,
  normalizeCacheLimitMb,
  normalizeQuality,
  openSettingsFromUrl,
  parseExcludePatterns,
  promptBatchHint,
  QUALITY_MAX,
  QUALITY_MIN,
  removePromptRoot,
} from './model'
import { setRememberVolume as persistRememberVolume } from './playback'

/** 更新（インストーラ差し替え）の配布元。 */
const RELEASES_URL = 'https://github.com/yuyashimizu2756/works-browser/releases'

/** Tauri に接続できない（headless / ブラウザ単体）ときの表示用。 */
const FALLBACK_SETTINGS: AppSettings = {
  config: {
    view_mode: 'works',
    thumbnails_visible: true,
    shield_hotkey: 'Ctrl+Shift+P',
    shield_hold_ms: 1000,
    shield_start_hidden: false,
    shield_appearance: 'files',
    exclude_patterns: DEFAULT_EXCLUDE_PATTERNS,
    ffmpeg_path: '',
    thumb_quality: 75,
    thumb_cache_limit_mb: DEFAULT_CACHE_LIMIT_MB,
    thumb_background: true,
    remember_volume: false,
    show_intermediate_files: false,
    comfy_url: 'http://127.0.0.1:8188',
    comfy_workflows_dir: '',
    comfy_output_dir: '',
    comfy_batch_name: '',
    output_layout: 'batch',
    comfy_template_path: '',
    comfy_template_dir: '',
    comfy_ref_image: '',
    comfy_ref_image2: '',
    comfy_input_dir: '',
    comfy_demo: true,
    comfy_launch_command: '',
    comfy_launch_dir: '',
    last_favorite_folder: null,
    prompt_roots: [],
    gen_presets: [...DEFAULT_GEN_PRESETS],
    last_gen_preset: null,
  },
  config_path: '%APPDATA%\\works-browser\\config.json',
  roots: [],
  thumbs: {
    max_edge: 512,
    quality: 75,
    parallelism: 8,
    cache_dir: '%LOCALAPPDATA%\\works-browser\\thumbs',
    ffmpeg: null,
    ffmpeg_source: 'none',
  },
  cache: {
    path: '%LOCALAPPDATA%\\works-browser\\thumbs',
    bytes: 0,
    files: 0,
    limit_bytes: DEFAULT_CACHE_LIMIT_MB * 1024 * 1024,
  },
  ffmpeg: { path: null, source: 'none', version: null, error: null },
}

const DEPTHS = [
  { value: 1, label: '第 1 階層（作品/ファイル）' },
  { value: 2, label: '第 2 階層（作品/サブ/ファイル）' },
  { value: 0, label: 'フラット（ルート直下）' },
]

const FFMPEG_SOURCE_LABEL: Record<string, string> = {
  setting: '手動指定',
  sidecar: '同梱 sidecar',
  path: 'PATH',
  fallback: '既定の場所',
  none: '見つかりません',
}

type Props = {
  /** URL（`?settings=1`）で開く場合に使う。通常は省略。 */
  defaultOpen?: boolean
  /** #49: 遅延読み込み用。指定時は親（SettingsLauncher）が開閉を管理する。 */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

/**
 * 設定画面（#8）。
 *
 * #49 で「設定」ボタンは `SettingsLauncher` に移し、このコンポーネントは
 * ダイアログ本体だけを持つ（初回クリックまで `React.lazy` で読み込まない）。
 */
export function SettingsDialog({ defaultOpen, open: controlledOpen, onOpenChange }: Props = {}) {
  const [openState, setOpenState] = useState(() => defaultOpen ?? openSettingsFromUrl())
  const open = controlledOpen ?? openState
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next)
      onOpenChange?.(next)
    },
    [onOpenChange],
  )
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)

  // 編集用の下書き（保存を押すまで config.json には書かない）
  const [excludeText, setExcludeText] = useState(
    excludePatternsToText(FALLBACK_SETTINGS.config.exclude_patterns),
  )
  const [ffmpegPath, setFfmpegPath] = useState('')
  const [ffmpegChecked, setFfmpegChecked] = useState<FfmpegProbe | null>(null)
  const [quality, setQuality] = useState(75)
  const [cacheLimit, setCacheLimit] = useState(DEFAULT_CACHE_LIMIT_MB)
  // #45: 表示 OFF のまま裏で生成するか（既定 ON）
  const [backgroundThumbs, setBackgroundThumbs] = useState(true)
  const [startHidden, setStartHidden] = useState(false)
  const [rememberVolume, setRememberVolume] = useState(false)
  // #46: 中間ファイル（`segments/` の素材）も表示するか（既定 OFF）
  const [showIntermediate, setShowIntermediate] = useState(false)
  // #116: プロンプト工房のライブラリ（索引 DB の roots とは独立）
  const [promptRoots, setPromptRoots] = useState<string[]>([])
  const [promptScan, setPromptScan] = useState<PromptScanSummary | null>(null)
  const [promptScanning, setPromptScanning] = useState(false)
  // #73: ComfyUI 連携
  const [comfyUrl, setComfyUrl] = useState('http://127.0.0.1:8188')
  const [comfyWorkflowsDir, setComfyWorkflowsDir] = useState('')
  const [comfyStatus, setComfyStatus] = useState<ComfyStatus | null>(() => lastComfyStatus())
  const [comfyChecking, setComfyChecking] = useState(false)
  /** #136: 遅れて返った古い結果で新しい結果を上書きしないための連番。 */
  const comfyStatusSeq = useRef(0)
  // #123: H3 の生成（結果フォルダ・テンプレート・参照画像・DEMO）
  const [comfyOutputDir, setComfyOutputDir] = useState('')
  // #155: 生成結果を入れるバッチフォルダ（空 = 日付＋連番で自動）
  const [comfyBatchName, setComfyBatchName] = useState('')
  const [outputLayout, setOutputLayout] = useState<'batch' | 'flat'>('batch')
  const [comfyTemplateDir, setComfyTemplateDir] = useState('')
  // #139: テンプレート選択モーダル（工房と共用）。
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false)
  const [comfyRefImage, setComfyRefImage] = useState('')
  const [comfyRefImage2, setComfyRefImage2] = useState('')
  // #168: ComfyUI の input フォルダ（参照スロットの差し替え先）。
  const [comfyInputDir, setComfyInputDir] = useState('')
  const [comfyDemo, setComfyDemo] = useState(true)
  // #181: ComfyUI の起動コマンド・作業フォルダ・起動した PID・自動検出
  const [comfyLaunchCommand, setComfyLaunchCommand] = useState('')
  const [comfyLaunchDir, setComfyLaunchDir] = useState('')
  const [comfyLaunchBusy, setComfyLaunchBusy] = useState(false)
  const [comfyLaunchPid, setComfyLaunchPid] = useState<number | null>(null)
  const [comfyLaunchNote, setComfyLaunchNote] = useState<string | null>(null)
  const [comfyDetect, setComfyDetect] = useState<ComfyDetect | null>(null)
  const [comfyDetecting, setComfyDetecting] = useState(false)
  // #60: 生成情報の索引と付与率
  const [metaReport, setMetaReport] = useState<MetaReport | null>(null)
  const [metaProgress, setMetaProgress] = useState<MetaProgress | null>(null)
  const [metaIndexing, setMetaIndexing] = useState(false)

  // ルート追加
  const [addDepth, setAddDepth] = useState(1)
  // 削除の 2 段階確認（ルート id / キャッシュ）
  const [confirmDeleteRoot, setConfirmDeleteRoot] = useState<number | null>(null)
  const [confirmClearCache, setConfirmClearCache] = useState(false)
  // ルートを変えたら、閉じたときにライブラリを読み直す（App.tsx に依存しない）
  const [rootsDirty, setRootsDirty] = useState(false)
  // #46: 中間ファイルの表示を変えたときも、閉じたときに読み直す
  const [reloadOnClose, setReloadOnClose] = useState(false)

  const close = useCallback(() => {
    setOpen(false)
    if (rootsDirty || reloadOnClose) window.location.reload()
  }, [rootsDirty, reloadOnClose])

  const applySettings = useCallback((next: AppSettings) => {
    setSettings(next)
    setExcludeText(excludePatternsToText(next.config.exclude_patterns))
    setFfmpegPath(next.config.ffmpeg_path)
    setFfmpegChecked(next.ffmpeg)
    setQuality(normalizeQuality(next.config.thumb_quality))
    setCacheLimit(normalizeCacheLimitMb(next.config.thumb_cache_limit_mb))
    setBackgroundThumbs(next.config.thumb_background)
    setStartHidden(next.config.shield_start_hidden)
    setRememberVolume(next.config.remember_volume)
    setShowIntermediate(next.config.show_intermediate_files)
    setComfyUrl(next.config.comfy_url)
    setComfyWorkflowsDir(next.config.comfy_workflows_dir)
    setPromptRoots(next.config.prompt_roots ?? [])
    setComfyOutputDir(next.config.comfy_output_dir)
    setComfyBatchName(next.config.comfy_batch_name)
    setOutputLayout(next.config.output_layout === 'flat' ? 'flat' : 'batch')
    setComfyTemplateDir(next.config.comfy_template_dir)
    setComfyRefImage(next.config.comfy_ref_image)
    setComfyRefImage2(next.config.comfy_ref_image2)
    setComfyInputDir(next.config.comfy_input_dir ?? '')
    setComfyDemo(next.config.comfy_demo)
    setComfyLaunchCommand(next.config.comfy_launch_command ?? '')
    setComfyLaunchDir(next.config.comfy_launch_dir ?? '')
    // 保存済みの音量設定を次回の再生に効かせる
    persistRememberVolume(next.config.remember_volume)
  }, [])

  /**
   * #116: プロンプトルートを走査して件数を更新する。
   *
   * Rust は `config.json` の `prompt_roots` を読むので、設定を保存した後に呼ぶ。
   * 走査はワーカースレッドなので、ここで UI が固まることはない。
   * #152: 結果は工房と共有する（`promptScan` ストアへも渡す）。
   */
  const refreshPromptScan = useCallback(
    async (roots: readonly string[]): Promise<PromptScanSummary | null> => {
      if (roots.length === 0) {
        setPromptScan(null)
        applyPromptScan(null)
        return null
      }
      setPromptScanning(true)
      try {
        const summary = await api.scanPromptRoots()
        setPromptScan(summary)
        applyPromptScan(summary)
        return summary
      } catch (cause) {
        setPromptScan(null)
        failPromptScan(cause)
        if (isTauri()) setError(describeError(cause))
        return null
      } finally {
        setPromptScanning(false)
      }
    },
    [],
  )

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const next = await api.getSettings()
      applySettings(next)
      setOffline(false)
      setError(null)
      // #60: 付与率は失敗しても設定画面全体は止めない
      void api
        .metaReport()
        .then(setMetaReport)
        .catch(() => undefined)
      // #116: 開いた時点の件数を出す（ルート未設定なら走査しない）
      void refreshPromptScan(next.config.prompt_roots ?? [])
      // #181: このアプリから起動した ComfyUI が残っていれば「停止」できる
      void api
        .comfyLaunchPid()
        .then((pid) => setComfyLaunchPid(pid ?? null))
        .catch(() => undefined)
    } catch (cause) {
      // Tauri 未接続（headless / ブラウザ単体）でも画面は表示する。
      // 接続できないこと自体は上の案内文で伝えるので、生のエラーは出さない。
      setOffline(true)
      if (isTauri()) setError(describeError(cause))
    } finally {
      setLoading(false)
    }
  }, [applySettings, refreshPromptScan])

  useEffect(() => {
    if (!open) return
    void reload()
  }, [open, reload])

  const dirty = useMemo(() => {
    const config = settings.config
    return (
      excludePatternsToText(parseExcludePatterns(excludeText)) !==
        excludePatternsToText(config.exclude_patterns) ||
      ffmpegPath.trim() !== config.ffmpeg_path ||
      normalizeQuality(quality) !== normalizeQuality(config.thumb_quality) ||
      normalizeCacheLimitMb(cacheLimit) !==
        normalizeCacheLimitMb(config.thumb_cache_limit_mb) ||
      backgroundThumbs !== config.thumb_background ||
      startHidden !== config.shield_start_hidden ||
      rememberVolume !== config.remember_volume ||
      showIntermediate !== config.show_intermediate_files ||
      comfyUrl.trim() !== config.comfy_url ||
      comfyWorkflowsDir.trim() !== config.comfy_workflows_dir ||
      comfyOutputDir.trim() !== config.comfy_output_dir ||
      comfyBatchName.trim() !== config.comfy_batch_name ||
      outputLayout !== (config.output_layout === 'flat' ? 'flat' : 'batch') ||
      comfyTemplateDir.trim() !== config.comfy_template_dir ||
      comfyRefImage.trim() !== config.comfy_ref_image ||
      comfyRefImage2.trim() !== config.comfy_ref_image2 ||
      comfyInputDir.trim() !== (config.comfy_input_dir ?? '') ||
      comfyDemo !== config.comfy_demo ||
      comfyLaunchCommand.trim() !== (config.comfy_launch_command ?? '') ||
      comfyLaunchDir.trim() !== (config.comfy_launch_dir ?? '')
    )
  }, [
    cacheLimit,
    comfyDemo,
    comfyLaunchCommand,
    comfyLaunchDir,
    comfyOutputDir,
    comfyBatchName,
    outputLayout,
    comfyRefImage,
    comfyRefImage2,
    comfyInputDir,
    comfyTemplateDir,
    comfyUrl,
    comfyWorkflowsDir,
    excludeText,
    ffmpegPath,
    quality,
    rememberVolume,
    settings,
    showIntermediate,
    startHidden,
    backgroundThumbs,
  ])

  const outputWarning = useMemo(
    () => outputDirWarning(comfyOutputDir, promptRoots, outputLayout),
    [comfyOutputDir, promptRoots, outputLayout],
  )

  const save = useCallback(async () => {
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const nextPatterns = parseExcludePatterns(excludeText)
      const patch: SettingsPatch = {
        exclude_patterns: nextPatterns,
        ffmpeg_path: ffmpegPath.trim(),
        thumb_quality: normalizeQuality(quality),
        thumb_cache_limit_mb: normalizeCacheLimitMb(cacheLimit),
        thumb_background: backgroundThumbs,
        shield_start_hidden: startHidden,
        remember_volume: rememberVolume,
        show_intermediate_files: showIntermediate,
        ...comfySettingsPatch(comfyUrl, comfyWorkflowsDir),
        comfy_output_dir: comfyOutputDir.trim(),
        comfy_batch_name: comfyBatchName.trim(),
        output_layout: outputLayout,
        comfy_template_dir: comfyTemplateDir.trim(),
        comfy_ref_image: comfyRefImage.trim(),
        comfy_ref_image2: comfyRefImage2.trim(),
        comfy_input_dir: comfyInputDir.trim(),
        comfy_demo: comfyDemo,
        comfy_launch_command: comfyLaunchCommand.trim(),
        comfy_launch_dir: comfyLaunchDir.trim(),
      }
      const next = await api.updateSettings(patch)
      applySettings(next)
      const rescan =
        excludePatternsToText(nextPatterns) !==
        excludePatternsToText(settings.config.exclude_patterns)
      const intermediateChanged =
        showIntermediate !== settings.config.show_intermediate_files
      if (intermediateChanged) {
        // 一覧の絞り込みは Rust 側（config.json）が正なので、閉じたときに読み直す。
        setReloadOnClose(true)
      }
      setNotice(
        rescan
          ? '保存しました。除外パターンは次回の走査から反映されます'
          : intermediateChanged
            ? '保存しました。閉じると一覧に反映されます'
            : '保存しました',
      )
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }, [
    applySettings,
    backgroundThumbs,
    cacheLimit,
    comfyDemo,
    comfyLaunchCommand,
    comfyLaunchDir,
    comfyOutputDir,
    comfyBatchName,
    outputLayout,
    comfyRefImage,
    comfyRefImage2,
    comfyInputDir,
    comfyTemplateDir,
    comfyUrl,
    comfyWorkflowsDir,
    excludeText,
    ffmpegPath,
    quality,
    rememberVolume,
    settings.config.exclude_patterns,
    settings.config.show_intermediate_files,
    showIntermediate,
    startHidden,
  ])

  // -------------------------------------------------------------------------
  // #139: H3 テンプレートの選択（工房と共用のモーダル）
  // -------------------------------------------------------------------------

  const openTemplatePicker = useCallback(async () => {
    setError(null)
    setNotice(null)
    try {
      // 一覧は config.json を読むので、入力中の置き場を先に保存してから開く。
      const next = await api.updateSettings({ comfy_template_dir: comfyTemplateDir.trim() })
      setSettings((previous) => ({ ...previous, config: next.config }))
      setComfyTemplateDir(next.config.comfy_template_dir)
      setTemplatePickerOpen(true)
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [comfyTemplateDir])

  const handleTemplateSelected = useCallback((entry: TemplateEntry) => {
    setSettings((previous) => ({
      ...previous,
      config: { ...previous.config, comfy_template_path: entry.path },
    }))
    setNotice(`テンプレートを「${entry.label}」に切り替えました（選択は保存済み）`)
  }, [])

  /** #167: 論理削除した生成プリセットを一覧へ戻す。 */
  const restoreGenPreset = useCallback(
    async (name: string) => {
      setError(null)
      setNotice(null)
      try {
        const next = await api.updateSettings({
          gen_presets: restorePreset(settings.config.gen_presets, name),
        })
        setSettings((previous) => ({ ...previous, config: next.config }))
        setNotice(`生成プリセット「${name}」を復元しました`)
      } catch (cause) {
        setError(describeError(cause))
      }
    },
    [settings.config.gen_presets],
  )

  // -------------------------------------------------------------------------
  // ルート（即時反映）
  // -------------------------------------------------------------------------

  const addRoots = useCallback(async () => {
    setError(null)
    setNotice(null)
    setBusy('フォルダを選択しています…')
    try {
      const paths = await pickFolders()
      if (paths.length === 0) return
      const checks = await api.inspectRootPaths(paths)
      const directories = checks.filter((check) => check.kind === 'directory')
      if (directories.length === 0) {
        setError('フォルダを選んでください（ファイルは追加できません）')
        return
      }

      let added = 0
      for (const check of directories) {
        setBusy(`追加しています: ${check.path}`)
        const root = await api.addRoot(check.path, addDepth)
        added += 1
        setBusy(`走査しています: ${check.path}`)
        await api.scanRoot(root.id)
      }
      setNotice(`${formatCount(added)} 件のルートを追加して走査しました`)
      setRootsDirty(true)
      await reload()
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(null)
    }
  }, [addDepth, reload])

  const changeRootEnabled = useCallback(
    async (rootId: number, enabled: boolean) => {
      setError(null)
      setNotice(null)
      try {
        await api.updateRoot(rootId, { enabled })
        setRootsDirty(true)
        setNotice(
          enabled
            ? 'ルートを有効にしました（ライブラリに戻ります）'
            : 'ルートを無効にしました（ライブラリから消えます）',
        )
        await reload()
      } catch (cause) {
        setError(describeError(cause))
      }
    },
    [reload],
  )

  const changeRootDepth = useCallback(
    async (rootId: number, depth: number) => {
      setError(null)
      setNotice(null)
      try {
        await api.updateRoot(rootId, { depth })
        setRootsDirty(true)
        setNotice('深さを変更しました。作品のまとまりは次回の走査から変わります')
        await reload()
      } catch (cause) {
        setError(describeError(cause))
      }
    },
    [reload],
  )

  const deleteRoot = useCallback(
    async (rootId: number) => {
      if (confirmDeleteRoot !== rootId) {
        setConfirmDeleteRoot(rootId)
        return
      }
      setConfirmDeleteRoot(null)
      setError(null)
      setNotice(null)
      try {
        await api.deleteRoot(rootId)
        setRootsDirty(true)
        setNotice('ルートを削除しました。作品とファイルの索引も消えました')
        await reload()
      } catch (cause) {
        setError(describeError(cause))
      }
    },
    [confirmDeleteRoot, reload],
  )

  // -------------------------------------------------------------------------
  // プロンプト工房（#116・索引 DB とは独立）
  // -------------------------------------------------------------------------

  const savePromptRoots = useCallback(
    async (nextRoots: string[], message: string) => {
      const next = await api.updateSettings({ prompt_roots: nextRoots })
      setSettings(next)
      setPromptRoots(next.config.prompt_roots ?? [])
      setNotice(message)
      const summary = await refreshPromptScan(next.config.prompt_roots ?? [])
      if (summary) {
        setNotice(
          `${message}（項目 ${formatCount(summary.totals.items)} 件 / クリップ ${formatCount(
            summary.totals.clips,
          )} 本）`,
        )
      }
    },
    [refreshPromptScan],
  )

  const addPromptRoots = useCallback(async () => {
    setError(null)
    setNotice(null)
    setBusy('フォルダを選択しています…')
    try {
      const paths = await pickFolders()
      if (paths.length === 0) return
      const merged = mergePromptRoots(promptRoots, paths)
      if (merged.length === promptRoots.length) {
        setNotice('選択したフォルダは既に追加されています')
        return
      }
      setBusy('プロンプトルートを保存しています…')
      await savePromptRoots(merged, 'プロンプトルートを追加しました')
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(null)
    }
  }, [promptRoots, savePromptRoots])

  const removePromptRootEntry = useCallback(
    async (path: string) => {
      setError(null)
      setNotice(null)
      setBusy('プロンプトルートを更新しています…')
      try {
        await savePromptRoots(
          removePromptRoot(promptRoots, path),
          'プロンプトルートを削除しました',
        )
      } catch (cause) {
        setError(describeError(cause))
      } finally {
        setBusy(null)
      }
    },
    [promptRoots, savePromptRoots],
  )

  const rescanPromptRoots = useCallback(async () => {
    setError(null)
    setNotice(null)
    try {
      const summary = await refreshPromptScan(promptRoots)
      if (summary) {
        setNotice(
          `プロンプトを走査しました（項目 ${formatCount(summary.totals.items)} 件 / クリップ ${formatCount(
            summary.totals.clips,
          )} 本）`,
        )
      }
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [promptRoots, refreshPromptScan])

  // -------------------------------------------------------------------------
  // ffmpeg・キャッシュ
  // -------------------------------------------------------------------------

  const checkFfmpeg = useCallback(async () => {
    setError(null)
    setBusy('ffmpeg を確認しています…')
    try {
      const probe = await api.ffmpegProbe(ffmpegPath.trim() || null)
      setFfmpegChecked(probe)
      if (probe.error) setError(probe.error)
      else setNotice(`ffmpeg を確認しました: ${probe.path ?? ''}`)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(null)
    }
  }, [ffmpegPath])

  // #181: `127.0.0.1:8188`〜`8199` を調べて、見つかったポートを提示する。
  // 設定は書き換えない（クリックされたときだけ `applyDetectedPort` で反映する）。
  const detectComfy = useCallback(async (seq = comfyStatusSeq.current) => {
    setComfyDetecting(true)
    try {
      const result = await api.comfyDetect()
      if (seq === comfyStatusSeq.current) setComfyDetect(result)
    } catch (cause) {
      if (seq === comfyStatusSeq.current) setError(describeError(cause))
    } finally {
      setComfyDetecting(false)
    }
  }, [])

  // #136 / #181: ComfyUI の接続確認。入力中の URL を渡して確認だけ行う（保存はしない）。
  // 失敗したときだけ 5 秒間隔で数回まで自動再確認し、それでも駄目なら自動検出する
  // （無限ポーリングはしない）。手動の「再接続」も同じ経路を通る。
  const checkComfy = useCallback(
    async (retry = false) => {
      const seq = ++comfyStatusSeq.current
      const url = comfyUrl.trim()
      setComfyChecking(true)
      setComfyDetect(null)
      let final: ComfyStatus | null = null
      try {
        final = await recheckComfy(() => api.comfyStatus(url), {
          attempts: retry ? COMFY_RETRY_ATTEMPTS : 1,
          isCancelled: () => seq !== comfyStatusSeq.current,
          onStatus: (status) => {
            rememberComfyStatus(status)
            if (seq === comfyStatusSeq.current) setComfyStatus(status)
          },
        })
      } catch (cause) {
        if (seq === comfyStatusSeq.current) {
          final = {
            ok: false,
            kind: 'error',
            url,
            version: null,
            message: describeError(cause),
          }
          setComfyStatus(final)
        }
      } finally {
        if (seq === comfyStatusSeq.current) setComfyChecking(false)
      }
      if (seq === comfyStatusSeq.current && comfyShouldAutoDetect(final)) {
        void detectComfy(seq)
      }
    },
    [comfyUrl, detectComfy],
  )

  // #181: 見つかったポートを設定に反映する（クリックしたときだけ。勝手に書き換えない）。
  const applyDetectedPort = useCallback(async (url: string) => {
    setError(null)
    setNotice(null)
    setComfyDetect(null)
    setComfyStatus(null)
    try {
      const next = await api.updateSettings({ comfy_url: url })
      setSettings((previous) => ({ ...previous, config: next.config }))
      setComfyUrl(next.config.comfy_url)
      setNotice(`ComfyUI の URL を ${next.config.comfy_url} に設定しました`)
      const seq = ++comfyStatusSeq.current
      setComfyChecking(true)
      try {
        const status = await api.comfyStatus(next.config.comfy_url)
        rememberComfyStatus(status)
        if (seq === comfyStatusSeq.current) setComfyStatus(status)
      } finally {
        if (seq === comfyStatusSeq.current) setComfyChecking(false)
      }
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [])

  // #181: 起動コマンドで ComfyUI をバックグラウンド起動する（最大 60 秒接続確認）。
  // 入力中のコマンド・作業フォルダ・URL を保存してから起動する。
  const launchComfy = useCallback(async () => {
    setError(null)
    setNotice(null)
    setComfyDetect(null)
    setComfyLaunchBusy(true)
    setComfyLaunchNote('起動中…（最大 60 秒接続を確認します）')
    const seq = ++comfyStatusSeq.current
    try {
      const next = await api.updateSettings({
        comfy_url: comfyUrl.trim(),
        comfy_launch_command: comfyLaunchCommand.trim(),
        comfy_launch_dir: comfyLaunchDir.trim(),
      })
      setSettings((previous) => ({ ...previous, config: next.config }))
      setComfyLaunchCommand(next.config.comfy_launch_command ?? '')
      setComfyLaunchDir(next.config.comfy_launch_dir ?? '')
      setComfyUrl(next.config.comfy_url)

      if (comfyLaunchBlockedReason(next.config.comfy_launch_command)) {
        setComfyLaunchNote(
          '起動コマンドが未設定です（「起動コマンド」に python main.py --port 8188 などを入力してください）',
        )
        return
      }

      const result = await api.comfyLaunch()
      if (seq === comfyStatusSeq.current) {
        setComfyLaunchNote(result.message)
        setComfyLaunchPid(result.pid)
        rememberComfyStatus(result.status)
        setComfyStatus(result.status)
      }
      if (result.kind === 'timeout' || result.kind === 'spawn_failed') {
        // 別ポートで起動しているかもしれないので自動検出を試す。
        void detectComfy(seq)
      }
    } catch (cause) {
      if (seq === comfyStatusSeq.current) setComfyLaunchNote(describeError(cause))
    } finally {
      setComfyLaunchBusy(false)
    }
  }, [comfyLaunchCommand, comfyLaunchDir, comfyUrl, detectComfy])

  // #181: このアプリから起動した ComfyUI を止める（アプリ終了時には止めない）。
  const stopComfy = useCallback(async () => {
    setError(null)
    setNotice(null)
    setComfyLaunchBusy(true)
    try {
      const result = await api.comfyStop()
      setComfyLaunchPid(null)
      setComfyLaunchNote(result.message)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setComfyLaunchBusy(false)
    }
  }, [])

  // 設定画面を開いたとき / URL を変えたときは、デバウンスして確認する。
  // 失敗したときは 5 秒間隔で数回だけ自動再確認する（無限には叩かない）。
  useEffect(() => {
    if (!open || loading || offline) return
    const timer = window.setTimeout(() => {
      void checkComfy(true)
    }, COMFY_STATUS_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [open, loading, offline, comfyUrl, checkComfy])

  const clearCache = useCallback(async () => {
    if (!confirmClearCache) {
      setConfirmClearCache(true)
      return
    }
    setConfirmClearCache(false)
    setError(null)
    setNotice(null)
    setBusy('キャッシュを削除しています…')
    try {
      const result = await api.clearThumbCache()
      setSettings((current) => ({ ...current, cache: result.cache }))
      setNotice(
        `キャッシュを削除しました: ${formatCount(result.removed)} ファイル / ${formatBytes(result.freed_bytes)}`,
      )
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setBusy(null)
    }
  }, [confirmClearCache])

  const usagePercent = cacheUsagePercent(settings.cache.bytes, settings.cache.limit_bytes)

  // #116: ルートのパス → 走査結果（欠損表示に使う）
  const promptScanByPath = useMemo(() => {
    const map = new Map<string, PromptRootSummary>()
    for (const root of promptScan?.roots ?? []) {
      map.set(root.path.toLowerCase(), root)
    }
    return map
  }, [promptScan])

  // -------------------------------------------------------------------------
  // 生成情報の索引（#60）
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (!open || !isTauri()) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<MetaProgress>('meta://progress', (event) => {
      setMetaProgress(event.payload)
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [open])

  const indexMeta = useCallback(async () => {
    if (metaIndexing) return
    setMetaIndexing(true)
    setError(null)
    setNotice(null)
    setMetaProgress(null)
    let found = 0
    try {
      // 1 回 500 件ずつ、残りが無くなるまで続ける（暴走防止に上限つき）
      for (let guard = 0; guard < 200; guard += 1) {
        const summary: MetaIndexSummary = await api.indexMeta(500)
        found += summary.with_meta
        if (summary.total === 0 || summary.remaining === 0) break
      }
      const report = await api.metaReport()
      setMetaReport(report)
      setNotice(`生成情報を索引しました（${formatCount(found)} 件で見つかりました）`)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setMetaIndexing(false)
      setMetaProgress(null)
    }
  }, [metaIndexing])

  const metaPercent =
    metaReport && metaReport.total > 0
      ? Math.round((metaReport.with_meta / metaReport.total) * 100)
      : 0

  // バージョン表示（更新は Releases のインストーラを実行して上書きする運用）
  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!isTauri()) return
    void getVersion()
      .then((value) => setAppVersion(value))
      .catch(() => undefined)
  }, [])
  const copyReleasesUrl = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(RELEASES_URL)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // クリップボードが使えない環境では何もしない（URL は表示されている）
    }
  }, [])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-3xl"
          data-testid="settings-dialog"
          aria-label="設定"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Settings2 className="size-4 text-muted-foreground" aria-hidden="true" />
              設定
            </DialogTitle>
            <DialogDescription className="text-xs">
              ルート・除外パターン・ffmpeg・サムネイル・動作をまとめて変更します。設定は{' '}
              <code className="text-xs">{settings.config_path}</code> に保存されます。
            </DialogDescription>
          </DialogHeader>

          {offline && (
            <p className="m-0 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
              Tauri に接続できないため既定値を表示しています（表示確認用）。変更の保存には
              デスクトップアプリで開いてください。
            </p>
          )}
          {error && (
            <p
              className="m-0 rounded-lg border border-destructive/45 bg-destructive/10 px-3 py-2 text-xs whitespace-pre-line text-destructive"
              role="alert"
            >
              {error}
            </p>
          )}
          {notice && (
            <p
              className="m-0 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs text-foreground"
              role="status"
            >
              {notice}
            </p>
          )}
          {busy && (
            <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
              {busy}
            </p>
          )}

          {/* ルート */}
          <section className="flex flex-col gap-2.5" aria-label="走査ルート">
            <SectionTitle icon={<HardDrive className="size-3.5" />} title="走査ルート" />
            <p className="m-0 text-xs text-muted-foreground">
              追加するとそのまま走査します。有効 / 無効は即時、深さは次回の走査から反映されます。
            </p>

            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span>作品の単位（追加時）</span>
                <select
                  className="h-8 rounded-lg border border-input bg-black/25 px-2 text-xs text-foreground"
                  value={addDepth}
                  aria-label="追加するルートの深さ"
                  onChange={(event) => setAddDepth(Number(event.target.value))}
                >
                  {DEPTHS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <Button size="sm" onClick={() => void addRoots()} disabled={busy !== null}>
                <FolderPlus data-icon="inline-start" />
                フォルダを選んで追加
              </Button>
            </div>

            {settings.roots.length === 0 ? (
              <p className="m-0 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                登録されたルートはありません。
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {settings.roots.map(({ root, works, files, total_bytes, last_scan_at }) => (
                  <li
                    key={root.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-2.5 py-2"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <p className="m-0 flex flex-wrap items-center gap-1.5 text-[13px] font-semibold">
                        {root.label}
                        <Badge
                          variant="outline"
                          className="h-[1.15rem] px-1.5 text-xs text-muted-foreground"
                        >
                          深さ {root.depth}
                        </Badge>
                        {!root.enabled && (
                          <Badge
                            variant="outline"
                            className="h-[1.15rem] border-warning/55 px-1.5 text-xs text-warning"
                          >
                            無効
                          </Badge>
                        )}
                        {root.duplicate_of !== null && (
                          <Badge
                            variant="outline"
                            className="h-[1.15rem] border-warning/55 px-1.5 text-xs text-warning"
                          >
                            重複 #{root.duplicate_of}
                          </Badge>
                        )}
                      </p>
                      <code className="text-xs break-all text-muted-foreground">{root.path}</code>
                      <p className="m-0 text-xs text-muted-foreground">
                        作品 {formatCount(works)} / ファイル {formatCount(files)} /{' '}
                        {formatBytes(total_bytes)} / 最終走査 {formatDate(last_scan_at)}
                      </p>
                    </div>
                    <div className="flex flex-none flex-wrap items-center gap-2">
                      <label className="flex items-center gap-1.5 text-xs">
                        <Checkbox
                          checked={root.enabled}
                          aria-label={`${root.label} を有効にする`}
                          onCheckedChange={(value) =>
                            void changeRootEnabled(root.id, value === true)
                          }
                        />
                        有効
                      </label>
                      <select
                        className="h-8 rounded-lg border border-input bg-black/25 px-2 text-xs text-foreground"
                        value={root.depth}
                        aria-label={`${root.label} の深さ`}
                        onChange={(event) =>
                          void changeRootDepth(root.id, Number(event.target.value))
                        }
                      >
                        {DEPTHS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <Button
                        variant={confirmDeleteRoot === root.id ? 'destructive' : 'ghost'}
                        size="xs"
                        onClick={() => void deleteRoot(root.id)}
                        title={
                          confirmDeleteRoot === root.id
                            ? 'もう一度押すと索引ごと削除します'
                            : 'ルートを削除'
                        }
                      >
                        <Trash2 data-icon="inline-start" />
                        {confirmDeleteRoot === root.id ? '本当に削除' : '削除'}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {confirmDeleteRoot !== null && (
              <p
                className="m-0 rounded-lg border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-foreground"
                role="alert"
              >
                お気に入りはパス基準で保持されます（同じパスのルートを追加し直すと自動で復元されます）。もう一度「本当に削除」を押すと索引を削除します。
              </p>
            )}
          </section>

          <Separator />

          {/* プロンプト工房（#116: 索引 DB の roots とは独立） */}
          <section className="flex flex-col gap-2.5" aria-label="プロンプトルート">
            <SectionTitle icon={<FlaskConical className="size-3.5" />} title="プロンプト工房" />
            <p className="m-0 text-xs text-muted-foreground">
              H3 のバッチフォルダ（<code>prompts/&lt;id&gt;.txt</code> +{' '}
              <code>clips/&lt;id&gt;_*.mp4</code> + <code>index.json</code>
              ）を読みます。ルート自身・直下・直下の子の直下（2 階層）まで探すので、
              <code>ai\mio</code> のようなグループフォルダを指定できます。隠しフォルダと{' '}
              <code>target</code> / <code>node_modules</code> は除きます。ライブラリの索引（上の走査ルート）とは別で、作品・ファイルの一覧は増えません。
            </p>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" onClick={() => void addPromptRoots()} disabled={busy !== null}>
                <FolderPlus data-icon="inline-start" />
                フォルダを選んで追加
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void rescanPromptRoots()}
                disabled={busy !== null || promptScanning || promptRoots.length === 0}
              >
                <RefreshCw
                  data-icon="inline-start"
                  className={promptScanning ? 'animate-spin' : undefined}
                />
                再走査
              </Button>
            </div>

            {promptRoots.length === 0 ? (
              <p className="m-0 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs text-muted-foreground">
                プロンプトルートは未設定です。
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {promptRoots.map((path) => {
                  const result = promptScanByPath.get(path.toLowerCase())
                  return (
                    <li
                      key={path}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-2.5 py-2"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <code className="text-xs break-all text-foreground">{path}</code>
                        {result ? (
                          result.exists ? (
                            <>
                              <p className="m-0 text-xs text-muted-foreground">
                                バッチ {formatCount(result.counts.batches)} / 項目{' '}
                                {formatCount(result.counts.items)} / プロンプト{' '}
                                {formatCount(result.counts.prompts)} / クリップ{' '}
                                {formatCount(result.counts.clips)}
                              </p>
                              {result.batches.length > 0 && (
                                <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
                                  <span>
                                    見つかったバッチ（先頭 {result.batches.length} 件
                                    {result.counts.batches > result.batches.length
                                      ? ` / 全 ${formatCount(result.counts.batches)} 件`
                                      : ''}
                                    ）
                                  </span>
                                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                                    {result.batches.map((batch) => (
                                      <li key={batch}>
                                        <code className="break-all">{batch}</code>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {result.counts.batches === 0 && (
                                <p className="m-0 text-xs text-warning">
                                  {promptBatchHint(result.counts)}
                                </p>
                              )}
                            </>
                          ) : (
                            <p className="m-0 text-xs text-warning">
                              {result.error ?? 'フォルダが見つかりません'}
                            </p>
                          )
                        ) : (
                          <p className="m-0 text-xs text-muted-foreground">
                            {promptScanning ? '走査しています…' : 'まだ走査していません'}
                          </p>
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => void removePromptRootEntry(path)}
                        title="プロンプトルートから削除"
                        disabled={busy !== null}
                      >
                        <Trash2 data-icon="inline-start" />
                        削除
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}

            {promptScan && (
              <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-2 text-xs">
                <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                  <span>
                    バッチ <strong>{formatCount(promptScan.totals.batches)}</strong>
                  </span>
                  <span>
                    項目 <strong>{formatCount(promptScan.totals.items)}</strong>
                  </span>
                  <span>
                    プロンプト <strong>{formatCount(promptScan.totals.prompts)}</strong>
                  </span>
                  <span>
                    クリップ <strong>{formatCount(promptScan.totals.clips)}</strong>
                  </span>
                  <span>
                    ref <strong>{formatCount(promptScan.totals.with_ref)}</strong>
                  </span>
                  <span>
                    face_sim <strong>{formatCount(promptScan.totals.with_face_sim)}</strong>
                  </span>
                </p>
                <p className="m-0 mt-1 text-muted-foreground">
                  欠損: プロンプト {formatCount(promptScan.totals.missing_prompts)} / クリップ{' '}
                  {formatCount(promptScan.totals.missing_clips)} / 空プロンプト{' '}
                  {formatCount(promptScan.totals.empty_prompts)} / 欠損ルート{' '}
                  {formatCount(promptScan.missing_roots)}（{formatCount(promptScan.duration_ms)} ms）
                </p>
                {promptScan.errors.length > 0 && (
                  <p className="m-0 mt-1 break-all text-warning">{promptScan.errors[0]}</p>
                )}
              </div>
            )}
          </section>

          <Separator />

          {/* 除外パターン */}
          <section className="flex flex-col gap-2" aria-label="除外パターン">
            <SectionTitle icon={<ShieldCheck className="size-3.5" />} title="除外パターン" />
            <p className="m-0 text-xs text-muted-foreground">
              1 行 1 パターンの glob（<code>*</code> は任意の文字、<code>?</code> は 1
              文字）。ファイル名とルートからの相対パスの両方に当たります。変更は
              <strong className="text-foreground">次回の走査</strong>から反映されます。
            </p>
            <textarea
              className="min-h-24 rounded-lg border border-input bg-black/25 px-2.5 py-2 font-mono text-xs text-foreground"
              value={excludeText}
              aria-label="除外パターン（1 行 1 件）"
              spellCheck={false}
              onChange={(event) => setExcludeText(event.target.value)}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="outline"
                size="xs"
                onClick={() => setExcludeText(excludePatternsToText(DEFAULT_EXCLUDE_PATTERNS))}
              >
                既定値に戻す
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setExcludeText('')}
                title="何も除外しません（ドット始まりのフォルダも走査します）"
              >
                すべてクリア
              </Button>
            </div>
          </section>

          <Separator />

          {/* ffmpeg */}
          <section className="flex flex-col gap-2" aria-label="ffmpeg">
            <SectionTitle icon={<Film className="size-3.5" />} title="ffmpeg（動画サムネイル）" />
            <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-2 text-xs">
              <p className="m-0 flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">自動検出:</span>
                <code className="break-all text-foreground">
                  {ffmpegChecked?.path ?? '見つかりません'}
                </code>
                {ffmpegChecked && (
                  <Badge variant="outline" className="h-[1.1rem] px-1.5 text-xs">
                    {FFMPEG_SOURCE_LABEL[ffmpegChecked.source] ?? ffmpegChecked.source}
                  </Badge>
                )}
              </p>
              {ffmpegChecked?.version && (
                <p className="mt-1 mb-0 truncate text-xs text-muted-foreground">
                  {ffmpegChecked.version}
                </p>
              )}
              {ffmpegChecked?.error && (
                <p className="mt-1 mb-0 text-xs text-warning">{ffmpegChecked.error}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Input
                className="min-w-0 flex-1 bg-black/25"
                value={ffmpegPath}
                placeholder="空欄なら自動検出（例: C:\tools\ffmpeg.exe）"
                aria-label="ffmpeg のパス"
                spellCheck={false}
                onChange={(event) => setFfmpegPath(event.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => void checkFfmpeg()}
                disabled={busy !== null}
              >
                存在チェック
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setFfmpegPath('')
                  setFfmpegChecked(null)
                }}
              >
                自動検出に戻す
              </Button>
            </div>
          </section>

          <Separator />

          {/* サムネイル */}
          <section className="flex flex-col gap-2" aria-label="サムネイル">
            <SectionTitle icon={<CheckCircle2 className="size-3.5" />} title="サムネイル" />
            <label className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-20 text-muted-foreground">品質</span>
              <input
                type="range"
                min={QUALITY_MIN}
                max={QUALITY_MAX}
                step={1}
                value={quality}
                aria-label="サムネイルの品質"
                className="h-1.5 min-w-40 flex-1 accent-[var(--accent-cyan)]"
                onChange={(event) => setQuality(Number(event.target.value))}
              />
              <span className="w-10 text-right tabular-nums">{quality}</span>
            </label>
            <label className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-20 text-muted-foreground">キャッシュ上限</span>
              <Input
                type="number"
                min={0}
                max={102400}
                value={cacheLimit}
                aria-label="キャッシュ上限（MB）"
                className="h-8 w-24 bg-black/25 tabular-nums"
                onChange={(event) => setCacheLimit(Number(event.target.value))}
              />
              <span className="text-muted-foreground">MB（0 = 無制限）</span>
            </label>

            {/* #45: 表示 OFF のまま裏で生成する */}
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={backgroundThumbs}
                aria-label="表示OFFのまま裏で生成する"
                onCheckedChange={(value) => setBackgroundThumbs(value === true)}
              />
              <span>
                表示 OFF のまま裏で生成する（#45）
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  画面にサムネイルは出しません。起動後・走査完了後・監視の新規検知後に、空き時間で少しずつ生成します。
                </span>
              </span>
            </label>

            <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-2 text-xs">
              <p className="m-0 flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">使用量</span>
                <span className="tabular-nums">
                  {formatBytes(settings.cache.bytes)} /{' '}
                  {settings.cache.limit_bytes > 0
                    ? formatBytes(settings.cache.limit_bytes)
                    : '無制限'}{' '}
                  （{formatCount(settings.cache.files)} ファイル）
                  {settings.cache.limit_bytes > 0 && ` / ${usagePercent}%`}
                </span>
              </p>
              <code className="mt-1 block break-all text-xs text-muted-foreground">
                {settings.cache.path}
              </code>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant={confirmClearCache ? 'destructive' : 'outline'}
                size="sm"
                onClick={() => void clearCache()}
                disabled={busy !== null}
                title="次回必要になったサムネイルは再生成されます"
              >
                <Trash2 data-icon="inline-start" />
                {confirmClearCache ? 'もう一度押すと削除' : 'キャッシュを削除'}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void reload()}
                disabled={loading || busy !== null}
              >
                <RefreshCw data-icon="inline-start" />
                再読み込み
              </Button>
            </div>
          </section>

          <Separator />

          {/* 生成情報（#60） */}
          <section className="flex flex-col gap-2" aria-label="生成情報">
            <SectionTitle icon={<Sparkles className="size-3.5" />} title="生成情報（メタデータ）" />
            <p className="m-0 text-xs text-muted-foreground">
              画像・動画に埋め込まれたプロンプト・モデル・シード等を索引すると、検索欄の
              「生成情報も検索」で作品を絞り込めます。重いので必要なときだけ実行してください。
            </p>

            <div className="rounded-lg border border-border bg-muted/25 px-2.5 py-2 text-xs">
              {metaReport ? (
                <>
                  <p className="m-0 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted-foreground">メタデータ付与率</span>
                    <span className="tabular-nums">
                      {metaPercent}%（{formatCount(metaReport.with_meta)} /{' '}
                      {formatCount(metaReport.total)} ファイル）
                    </span>
                  </p>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-black/30">
                    <div
                      className="h-full rounded-full bg-[var(--accent-cyan)]"
                      style={{ width: `${metaPercent}%` }}
                    />
                  </div>
                  {metaReport.by_root.length > 0 && (
                    <ul className="mt-1.5 m-0 list-none space-y-0.5 p-0 text-xs text-muted-foreground">
                      {metaReport.by_root.map((entry) => (
                        <li key={entry.root_id} className="flex justify-between gap-2">
                          <span className="truncate">{entry.label}</span>
                          <span className="shrink-0 tabular-nums">
                            {formatCount(entry.with_meta)} / {formatCount(entry.total)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <p className="m-0 text-muted-foreground">付与率を取得できませんでした。</p>
              )}
            </div>

            {metaProgress && metaProgress.total > 0 && (
              <p className="m-0 text-xs text-muted-foreground tabular-nums" role="status">
                索引中… {formatCount(metaProgress.done)} / {formatCount(metaProgress.total)}
                （見つかった: {formatCount(metaProgress.with_meta)}）
              </p>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void indexMeta()}
                disabled={metaIndexing || offline || busy !== null}
                title="未索引のファイルだけを読みます（何度でも実行できます）"
              >
                <Sparkles data-icon="inline-start" />
                {metaIndexing ? '索引しています…' : '生成情報を索引する'}
              </Button>
              {metaIndexing && (
                <RefreshCw className="size-3.5 animate-spin text-primary" aria-hidden="true" />
              )}
            </div>
          </section>

          <Separator />

          {/* ComfyUI（#73） */}
          <section className="flex flex-col gap-2" aria-label="ComfyUI">
            <SectionTitle icon={<Wand2 className="size-3.5" />} title="ComfyUI 連携" />
            <p className="m-0 text-xs text-muted-foreground">
              生成情報パネルの「ComfyUI へ」で workflow を開き、「この設定で再実行」で API 形式の
              プロンプトを ComfyUI のキューへ送ります。ローカルの ComfyUI（http）を想定しています。
            </p>
            <label className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-24 text-muted-foreground">URL</span>
              <Input
                className="min-w-0 flex-1 bg-black/25"
                value={comfyUrl}
                placeholder="http://127.0.0.1:8188"
                aria-label="ComfyUI の URL"
                spellCheck={false}
                onChange={(event) => {
                  setComfyUrl(event.target.value)
                  setComfyStatus(null)
                }}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-24 flex-none text-muted-foreground">workflows</span>
              <Input
                className="min-w-0 flex-1 bg-black/25"
                value={comfyWorkflowsDir}
                placeholder="例: D:\ComfyUI\user\default\workflows"
                aria-label="ComfyUI の workflows フォルダ"
                spellCheck={false}
                onChange={(event) => {
                  setComfyWorkflowsDir(event.target.value)
                }}
              />
            </label>
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              workflows フォルダは「ComfyUI へ」で workflow を{' '}
              <code className="rounded bg-muted px-1">&lt;name&gt;.json</code> として保存する場所です
              （ComfyUI の <code className="rounded bg-muted px-1">user/default/workflows</code>）。
              空欄なら保存せず、API 形式のコピーだけを使えます。
            </p>
            {/* #136: 接続状態（開いたとき / URL 変更時に自動で 1 回確認） */}
            <div
              className="rounded-lg border border-border bg-muted/25 px-2.5 py-2 text-xs"
              aria-live="polite"
            >
              <p className="m-0 flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">接続状態:</span>
                {!comfyStatus && comfyChecking ? (
                  <span className="flex items-center gap-1 text-muted-foreground">
                    <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                    確認しています…
                  </span>
                ) : (
                  <>
                    <Badge
                      variant={comfyStatus?.ok ? 'default' : comfyStatus ? 'destructive' : 'outline'}
                    >
                      {comfyStatusLabel(comfyStatus)}
                    </Badge>
                    {comfyStatus && !comfyStatus.ok && (
                      <span className="text-[var(--destructive)]">
                        {comfyStatusReason(comfyStatus.kind)}
                      </span>
                    )}
                    {comfyChecking && comfyStatus && (
                      <RefreshCw
                        className="size-3 animate-spin text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                  </>
                )}
              </p>
              {comfyStatus ? (
                <p
                  className={`mt-1 mb-0 text-xs ${
                    comfyStatus.ok ? 'text-[var(--success)]' : 'text-muted-foreground'
                  }`}
                  role="status"
                >
                  {comfyStatus.message}
                </p>
              ) : (
                !comfyChecking && (
                  <p className="mt-1 mb-0 text-xs text-muted-foreground">
                    まだ確認していません（URL を入れると自動で確認します）。
                  </p>
                )
              )}
            </div>
            {/* #181: 接続失敗時に自動検出した結果（クリックで URL に反映） */}
            {(comfyDetecting || comfyDetect) && (
              <div
                className="rounded-md border border-border/60 bg-muted/25 px-2.5 py-2 text-xs"
                aria-live="polite"
              >
                {comfyDetecting && !comfyDetect ? (
                  <p className="m-0 flex items-center gap-1 text-muted-foreground">
                    <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
                    127.0.0.1:8188〜8199 を自動検出しています…
                  </p>
                ) : (
                  comfyDetect && (
                    <>
                      <p
                        className={`m-0 ${
                          comfyDetect.ports.length > 0
                            ? 'text-[var(--success)]'
                            : 'text-muted-foreground'
                        }`}
                      >
                        {comfyDetect.message}
                      </p>
                      {comfyDetect.ports.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {comfyDetect.ports.map((item) => (
                            <Button
                              key={item.port}
                              variant="outline"
                              size="sm"
                              className="h-6 px-2 text-xs tabular-nums"
                              title={`${item.url} を設定に反映します`}
                              onClick={() => void applyDetectedPort(item.url)}
                              disabled={offline}
                            >
                              {item.port}
                              {item.version ? ` (${item.version})` : ''}
                            </Button>
                          ))}
                        </div>
                      )}
                    </>
                  )
                )}
              </div>
            )}
            {/* #136 / #181: 接続状態と操作（再接続・自動検出・起動・停止）を 1 か所にまとめる */}
            <div className="mt-1 flex flex-col gap-1.5 rounded-md border border-border/60 p-2">
              <p className="m-0 text-xs font-medium text-foreground">接続と起動</p>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 flex-none text-muted-foreground">起動コマンド</span>
                <Input
                  className="min-w-0 flex-1 bg-black/25"
                  value={comfyLaunchCommand}
                  placeholder="例: python main.py --port 8188"
                  aria-label="ComfyUI の起動コマンド"
                  spellCheck={false}
                  onChange={(event) => setComfyLaunchCommand(event.target.value)}
                />
              </label>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 flex-none text-muted-foreground">作業フォルダ</span>
                <Input
                  className="min-w-0 flex-1 bg-black/25"
                  value={comfyLaunchDir}
                  placeholder="例: ComfyUI を入れたフォルダ（空ならカレント）"
                  aria-label="ComfyUI の起動コマンドの作業フォルダ"
                  spellCheck={false}
                  onChange={(event) => setComfyLaunchDir(event.target.value)}
                />
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void checkComfy(true)}
                  disabled={comfyChecking || offline}
                  title="入力中の URL に GET /system_stats で再接続します（失敗時は 5 秒間隔で数回まで自動で再確認します）"
                >
                  <RefreshCw data-icon="inline-start" />
                  {comfyChecking ? '確認しています…' : '再接続'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void detectComfy()}
                  disabled={comfyDetecting || offline}
                  title="127.0.0.1:8188〜8199 を 300ms で調べ、見つかったポートを提示します（設定は書き換えません）"
                >
                  <Search data-icon="inline-start" />
                  {comfyDetecting ? '検出しています…' : '自動検出'}
                </Button>
                <Button
                  size="sm"
                  onClick={() => void launchComfy()}
                  disabled={comfyLaunchBusy || offline}
                  title={
                    comfyLaunchBlockedReason(comfyLaunchCommand) ??
                    '起動コマンドを実行し、最大 60 秒接続を確認します'
                  }
                >
                  <Play data-icon="inline-start" />
                  {comfyLaunchBusy ? '起動しています…' : '起動'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void stopComfy()}
                  disabled={comfyLaunchBusy || offline}
                  title="このアプリから起動した ComfyUI を停止します"
                >
                  <Square data-icon="inline-start" />
                  停止
                </Button>
                {comfyLaunchPid !== null && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    PID {comfyLaunchPid}
                  </span>
                )}
              </div>
              {comfyLaunchNote && (
                <p className="m-0 text-xs text-muted-foreground" role="status">
                  {comfyLaunchNote}
                </p>
              )}
              <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                アプリを閉じても ComfyUI は止まりません（止めるときは「停止」）。既に起動していれば
                二重起動せず、検出に任せます。起動コマンドはユーザー設定です（公開リポジトリのため
                ローカルパスは既定値に入れていません）。
              </p>
            </div>
            <div className="mt-1 flex flex-col gap-1.5 rounded-md border border-border/60 p-2">
              <p className="m-0 text-xs font-medium text-foreground">H3 生成（プロンプト工房）</p>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 flex-none text-muted-foreground">出力フォルダ</span>
                <Input
                  className="min-w-0 flex-1 bg-black/25"
                  value={comfyOutputDir}
                  placeholder="例: output\lab"
                  aria-label="生成結果の保存先フォルダ"
                  spellCheck={false}
                  onChange={(event) => setComfyOutputDir(event.target.value)}
                />
              </label>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 flex-none text-muted-foreground">バッチ名</span>
                <Input
                  className="min-w-0 flex-1 bg-black/25"
                  value={comfyBatchName}
                  placeholder="空なら日付＋連番（例: 20261205_a）"
                  aria-label="生成結果を入れるバッチフォルダ名"
                  spellCheck={false}
                  onChange={(event) => setComfyBatchName(event.target.value)}
                />
              </label>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 flex-none text-muted-foreground">保存形式</span>
                <select
                  className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-black/25 px-2 text-xs text-foreground"
                  value={outputLayout}
                  aria-label="生成結果の保存形式"
                  onChange={(event) =>
                    setOutputLayout(event.target.value === 'flat' ? 'flat' : 'batch')
                  }
                >
                  <option value="batch">バッチ（工房のクリップ一覧に出る）</option>
                  <option value="flat">フラット（従来のジョブフォルダ）</option>
                </select>
              </label>
              {outputWarning && (
                <p
                  role="status"
                  className="m-0 flex items-start gap-1.5 rounded-md border border-[var(--line)] bg-black/20 px-2 py-1.5 text-[11px] leading-relaxed text-warning"
                >
                  <Info className="mt-0.5 size-3 flex-none" aria-hidden="true" />
                  {outputWarning}
                </p>
              )}
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 flex-none text-muted-foreground">置き場</span>
                <Input
                  className="min-w-0 flex-1 bg-black/25"
                  value={comfyTemplateDir}
                  placeholder="例: templates\h3"
                  aria-label="H3 テンプレートの置き場"
                  spellCheck={false}
                  onChange={(event) => setComfyTemplateDir(event.target.value)}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void openTemplatePicker()}
                  disabled={offline}
                  title="置き場を保存してから、工房と同じテンプレート選択モーダルを開きます"
                  aria-label="テンプレートを選ぶ"
                >
                  <LayoutTemplate data-icon="inline-start" />
                  テンプレートを選ぶ…
                </Button>
                <span className="text-muted-foreground">
                  選択中:{' '}
                  {settings.config.comfy_template_path
                    ? templateStemFromPath(settings.config.comfy_template_path)
                    : '未設定'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-xs">
                  <span className="w-24 flex-none text-muted-foreground">参照 1</span>
                  <Input
                    className="min-w-0 flex-1 bg-black/25"
                    value={comfyRefImage}
                    placeholder="ref_image_1.png"
                    aria-label="H3 の 1 枚目の参照画像"
                    spellCheck={false}
                    onChange={(event) => setComfyRefImage(event.target.value)}
                  />
                </label>
                <label className="flex min-w-0 flex-1 items-center gap-2 text-xs">
                  <span className="w-16 flex-none text-muted-foreground">参照 2</span>
                  <Input
                    className="min-w-0 flex-1 bg-black/25"
                    value={comfyRefImage2}
                    placeholder="任意"
                    aria-label="H3 の 2 枚目の参照画像"
                    spellCheck={false}
                    onChange={(event) => setComfyRefImage2(event.target.value)}
                  />
                </label>
              </div>
              <label className="flex flex-wrap items-center gap-2 text-xs">
                <span className="w-24 flex-none text-muted-foreground">input フォルダ</span>
                <Input
                  className="min-w-0 flex-1 bg-black/25"
                  value={comfyInputDir}
                  placeholder="例: ComfyUI\input（空なら workflows から推定）"
                  aria-label="ComfyUI の input フォルダ"
                  spellCheck={false}
                  onChange={(event) => setComfyInputDir(event.target.value)}
                />
              </label>
              <label className="flex items-start gap-2 text-xs">
                <Checkbox
                  checked={comfyDemo}
                  aria-label="DEMO 生成を使う"
                  onCheckedChange={(value) => setComfyDemo(value === true)}
                />
                <span>
                  DEMO 生成を使う（GPU が無い環境向け。進捗だけ動き、結果ファイルは作りません）
                </span>
              </label>
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                置き場の直下と <code className="rounded bg-muted px-1">advanced/</code> の{' '}
                <code className="rounded bg-muted px-1">*.json</code> を一覧します。工房と同じ
                モーダルで、検索・傾向（label / tags / note）・サンプル（既定は非表示）を確認して
                選べます。選ぶとテンプレートのパスを保存し、次回起動でも同じ選択が残ります。
                meta が無い・壊れている場合も一覧は表示されます。
              </p>
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                テンプレートは H3（ref2v）の API 形式 JSON です。プロンプト・サイズ・フレーム数・
                steps・seed を差し替え、出力は「出力フォルダ/&lt;job id&gt;/」へ保存します。参照画像は
                ComfyUI の <code className="rounded bg-muted px-1">input</code> 内の名前を指定します
                （空ならテンプレートの値のまま）。工房の生成パネルでは、この input
                フォルダの画像から参照スロットを差し替えられます。3 枚目以降はテンプレート側の
                固定です。
              </p>
              {/* #167: 生成プリセットの一覧と、論理削除したものの復元。 */}
              <div
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-black/15 p-2"
                aria-label="生成プリセット"
              >
                <span className="text-xs font-medium text-muted-foreground">生成プリセット</span>
                {settings.config.gen_presets.length === 0 ? (
                  <p className="m-0 text-[11px] text-muted-foreground">
                    プリセットはありません（工房の生成パネルから保存できます）。
                  </p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-1 p-0">
                    {settings.config.gen_presets.map((preset) => (
                      <li key={preset.name} className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={
                            preset.deleted
                              ? 'text-muted-foreground line-through'
                              : 'text-foreground'
                          }
                        >
                          {preset.name}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                          {presetSummary(preset)}
                        </span>
                        {preset.deleted && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void restoreGenPreset(preset.name)}
                            disabled={offline}
                          >
                            復元
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                  工房の生成パネルで選択・保存・複製・削除できます。削除は一覧から外すだけなので、
                  ここから復元できます。
                </p>
              </div>
            </div>
          </section>

          <Separator />

          {/* 表示（#46） */}
          <section className="flex flex-col gap-2" aria-label="表示">
            <SectionTitle icon={<Eye className="size-3.5" />} title="表示" />
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={showIntermediate}
                aria-label="中間ファイルも表示する"
                onCheckedChange={(value) => setShowIntermediate(value === true)}
              />
              <span>
                中間ファイルも表示する（#46）
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  <code>segments/</code>{' '}
                  配下の素材（レンダリング途中のファイル）も一覧・ライトボックス・検索に出します。
                  既定はオフ（完成品の <code>final_long.mp4</code> などだけを表示）。
                </span>
              </span>
            </label>
          </section>

          <Separator />

          {/* 動作 */}
          <section className="flex flex-col gap-2" aria-label="動作">
            <SectionTitle icon={<ShieldCheck className="size-3.5" />} title="動作" />
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={startHidden}
                aria-label="起動時に隠す"
                onCheckedChange={(value) => setStartHidden(value === true)}
              />
              <span>
                起動直後から隠した状態で開始する（#22）
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  次回起動時から有効になります。
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={rememberVolume}
                aria-label="音量を保存する"
                onCheckedChange={(value) => setRememberVolume(value === true)}
              />
              <span>
                動画の音量を保存する
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  既定はオフ（毎回ミュート）。オフのままなら次回も音は出ません。
                </span>
              </span>
            </label>
          </section>

          <Separator />

          {/* バージョン / 更新 */}
          <section className="flex flex-col gap-1.5" aria-label="バージョン">
            <SectionTitle icon={<Info className="size-3.5" />} title="バージョン / 更新" />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="tabular-nums">v{appVersion ?? '—'}</span>
              <Button variant="ghost" size="sm" onClick={() => void copyReleasesUrl()}>
                <Copy data-icon="inline-start" />
                {copied ? 'コピーしました' : '更新用URLをコピー'}
              </Button>
            </div>
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">
              更新は <strong className="text-foreground">setup の上書きで OK</strong>{' '}
              （アンインストール不要）。<code className="rounded bg-muted px-1">{RELEASES_URL}</code>{' '}
              から新しい NSIS インストーラを取得して実行すれば、そのまま上書きされ、設定・索引・タグは
              保持されます。ポータブル版は同じ場所の exe を置き換えてください。
            </p>
          </section>

          <DialogFooter className="gap-2">
            <span className="mr-auto text-xs text-muted-foreground">
              {settings.thumbs.max_edge}px / 並列 {settings.thumbs.parallelism} / 長辺は #3
              の既定値
            </span>
            <Button variant="outline" onClick={close}>
              閉じる
            </Button>
            <Button onClick={() => void save()} disabled={saving || offline || !dirty}>
              {saving ? '保存しています…' : dirty ? '保存' : '保存済み'}
            </Button>
          </DialogFooter>
        </DialogContent>

        {/* #139: 工房と同じテンプレート選択モーダル（重複実装しない）。 */}
        <TemplatePickerDialog
          open={templatePickerOpen}
          onOpenChange={setTemplatePickerOpen}
          selectedPath={settings.config.comfy_template_path}
          onSelected={handleTemplateSelected}
        />
      </Dialog>
  )
}

function SectionTitle({ icon, title }: { icon: ReactNode; title: string }) {
  return (
    <h3 className="m-0 flex items-center gap-1.5 text-[13px] font-semibold tracking-wide">
      <span className="text-muted-foreground" aria-hidden="true">
        {icon}
      </span>
      {title}
    </h3>
  )
}
