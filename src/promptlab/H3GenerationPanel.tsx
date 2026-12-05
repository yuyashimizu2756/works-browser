import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { cn } from 'cn'
import {
  AlertTriangle,
  ChevronDown,
  Copy,
  Dices,
  Loader2,
  Play,
  Save,
  Trash2,
} from 'lucide-react'

import type {
  AppConfig,
  GenPreset,
  H3HistoryEntry,
  H3Job,
  H3Preview,
  H3Result,
  RefImage,
  TemplateEntry,
  TemplateRefInfo,
} from '../api'
import { api } from '../api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { describeError } from '../lib/format'
import {
  H3_DEFAULT_FRAMES,
  H3_DEFAULT_HEIGHT,
  H3_DEFAULT_STEPS,
  H3_DEFAULT_WIDTH,
  clampInt,
  formatDurationMs,
  formatElapsed,
  isH3Busy,
  randomSeed,
  takeTimestamp,
} from '../lib/h3'
import { useGenStatus } from './useGenStatus'
import type { PromptComposition } from './composition'
import { buildEffectivePrompt } from './effectivePrompt'
import {
  genPresetSummary,
  genRefsSummary,
  readGenSections,
  saveGenSections,
  toggleGenSection,
  type GenSectionId,
  type GenSections,
} from './genLayout'
import { hasLintErrors, type LintFinding } from './lint'
import {
  activePresets,
  duplicatePreset,
  findPreset,
  presetSettingsPatch,
  presetSummary,
  presetTemplateName,
  presetTemplatePath,
  presetToH3Params,
  softDeletePreset,
  upsertPreset,
} from './presets'
import { refreshPromptScan } from './promptScan'
import { buildRefSlots } from './refSlots'
import { RefSlotsCard } from './RefSlotsCard'
import { templateLabelForPath, templatePathEquals } from './templates'
import type { PromptLabThumbnails } from './usePromptLabThumbnails'

/**
 * #203: チップを H3 に渡す 1 本の文章にする（`effectivePrompt.ts` が正）。
 * 単体テストのためにこの名前でも公開する。
 */
export { composeChipsPrompt as composePromptText } from './effectivePrompt'

/**
 * #123: 工房の H3 生成パネル。
 *
 * 中央の構成（採用 / ネガティブ）をそのまま `POST /prompt` へ渡し、進捗・中止・
 * 結果の再読み込みを行う。完了したテイクは `onResults` で親（結果ペイン）へ渡す。
 */
export function H3GenerationPanel({
  composition,
  onResults,
  onFinished,
  templateButton,
  templatePath,
  templateEntries = [],
  onTemplateSelected,
  lintFindings = [],
  thumbnails,
  takeLabel,
  takeRefs = [],
  barHost = null,
}: {
  composition: PromptComposition
  onResults: (results: H3Result[]) => void
  /** #179: 完了したとき（結果ペインの新しいテイクへフォーカスする）。 */
  onFinished?: (results: H3Result[]) => void
  /** #139: 生成ペイン上部に出すテンプレート選択ボタン。 */
  templateButton?: ReactNode
  /** #139: 選択中テンプレート（親のモーダルで更新される）。 */
  templatePath?: string
  /** #167: プリセットのテンプレ名を実パスへ解決するための一覧。 */
  templateEntries?: readonly TemplateEntry[]
  /** #167: プリセットでテンプレを切り替えたとき、親の表示も更新する。 */
  onTemplateSelected?: (entry: TemplateEntry) => void
  /** #164: 生成前の lint。error があるときだけ確認ダイアログを出す。 */
  lintFindings?: readonly LintFinding[]
  /** #168: サムネイルの表示状態（参照スロットも同じ既定＝非表示に従う）。 */
  thumbnails?: PromptLabThumbnails
  /** #168: 選択中テイクの見出し（`index.json` の参照を表示する）。 */
  takeLabel?: string
  /** #168: 選択中テイクが使った参照（`index.json` の記録）。 */
  takeRefs?: readonly string[]
  /**
   * #189: 下部の全幅バーを描く先。指定すると、状態と生成 / 中止ボタンを
   * ここ（中央 + 右ペインの下）へ `createPortal` する。未指定ならパネル内に
   * そのまま置く（#180 の単体利用）。
   */
  barHost?: HTMLElement | null
}) {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [width, setWidth] = useState(String(H3_DEFAULT_WIDTH))
  const [height, setHeight] = useState(String(H3_DEFAULT_HEIGHT))
  const [frames, setFrames] = useState(String(H3_DEFAULT_FRAMES))
  const [steps, setSteps] = useState(String(H3_DEFAULT_STEPS))
  const [seed, setSeed] = useState(() => randomSeed())
  const [demo, setDemo] = useState(true)
  const [job, setJob] = useState<H3Job | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [offline, setOffline] = useState(!isTauri())
  // #164: lint の error があるときの「このまま生成しますか？」。
  const [confirmOpen, setConfirmOpen] = useState(false)
  // #167: 生成プリセット。選択・保存・複製・論理削除。
  const [selectedPreset, setSelectedPreset] = useState('')
  const [presetError, setPresetError] = useState<string | null>(null)
  const [presetNote, setPresetNote] = useState<string | null>(null)
  const [presetBusy, setPresetBusy] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveLora, setSaveLora] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  // #168: 参照スロット（ComfyUI/input の一覧・テンプレートの LoadImage・差し替え）。
  const [refImages, setRefImages] = useState<RefImage[]>([])
  const [refListNote, setRefListNote] = useState<string | null>(null)
  const [templateRefs, setTemplateRefs] = useState<TemplateRefInfo | null>(null)
  const [refError, setRefError] = useState<string | null>(null)
  // #179: 直近 5 件のジョブ状態（#169 の履歴を同じ DB から読む）。
  const [recent, setRecent] = useState<H3HistoryEntry[]>([])
  // #180: 設定アコーディオン（プリセット / 参照・LoRA）。初回は閉じ、開閉は保存する。
  const [sections, setSections] = useState<GenSections>(readGenSections)
  // #190: 生成中のプレビュー（既定は非表示。画像表示トグルに従う）。
  const [preview, setPreview] = useState<H3Preview | null>(null)

  // #203: 生成に使う本文は effectivePrompt の 1 か所で決める。
  const effective = useMemo(() => buildEffectivePrompt(composition), [composition])
  const positive = effective.positive
  const negative = effective.negative
  // #203: 逃げ道の生テキスト。チップには反映せず、「この本文で生成」だけに使う。
  const [rawOpen, setRawOpen] = useState(false)
  const [rawText, setRawText] = useState('')
  const [rawNote, setRawNote] = useState<string | null>(null)
  const busy = starting || isH3Busy(job)
  const status = useGenStatus(job, starting, error)
  const selectedTemplatePath = (templatePath ?? config?.comfy_template_path ?? '').trim()
  const missingRealSettings = useMemo(
    () => !demo && (!config?.comfy_output_dir.trim() || !selectedTemplatePath),
    [config, demo, selectedTemplatePath],
  )
  const presets = useMemo(() => activePresets(config?.gen_presets ?? []), [config])
  const currentPreset = useMemo(
    () => presets.find((preset) => preset.name === selectedPreset) ?? null,
    [presets, selectedPreset],
  )

  /** #180: 設定アコーディオンの開閉（保存もここで行う）。 */
  const toggleSection = useCallback((id: GenSectionId) => {
    setSections((current) => {
      const next = toggleGenSection(current, id)
      saveGenSections(next)
      return next
    })
  }, [])

  /** #180: 折りたたみ中でも今の設定が分かる 1 行の要約。 */
  const presetHeader = useMemo(
    () =>
      genPresetSummary({
        presetName: selectedPreset,
        width: clampInt(width, 64, 4_096, H3_DEFAULT_WIDTH),
        height: clampInt(height, 64, 4_096, H3_DEFAULT_HEIGHT),
        frames: clampInt(frames, 1, 1_000, H3_DEFAULT_FRAMES),
        steps: clampInt(steps, 1, 100, H3_DEFAULT_STEPS),
      }),
    [frames, height, selectedPreset, steps, width],
  )
  const refSlots = useMemo(
    () =>
      buildRefSlots(templateRefs, [
        config?.comfy_ref_image ?? '',
        config?.comfy_ref_image2 ?? '',
      ]),
    [config, templateRefs],
  )
  const refsHeader = useMemo(
    () =>
      genRefsSummary({
        filled: refSlots.filter((slot) => slot.value).length,
        total: refSlots.length,
        lora: currentPreset?.lora,
        template: templateLabelForPath(selectedTemplatePath, templateEntries),
      }),
    [currentPreset, refSlots, selectedTemplatePath, templateEntries],
  )

  /** #167: プリセットの値をフォームへ一括反映する（保存はしない）。 */
  const applyPresetToForm = useCallback((preset: GenPreset) => {
    const params = presetToH3Params(preset)
    setWidth(String(params.width))
    setHeight(String(params.height))
    setFrames(String(params.frames))
    setSteps(String(params.steps))
  }, [])

  const reloadResults = useCallback(async () => {
    try {
      onResults(await api.h3Results())
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [onResults])

  /**
   * #179: 直近 5 件のジョブ状態を読み直す。DB が読めなくても生成は止めない
   * （失敗したら前回の一覧をそのまま残す）。
   */
  const refreshRecent = useCallback(async () => {
    if (!isTauri() || typeof api.h3History !== 'function') return
    try {
      setRecent(await api.h3History(null, null, 5))
    } catch {
      // 履歴が読めないだけなので、ステータス行は出し続ける。
    }
  }, [])

  /** #168: `ComfyUI/input` の一覧を読み直す（メタデータだけ）。 */
  const refreshRefImages = useCallback(async () => {
    if (!isTauri() || typeof api.comfyRefList !== 'function') return
    try {
      const list = await api.comfyRefList()
      setRefImages(list.images)
      setRefListNote(list.warnings[0] ?? null)
    } catch (cause) {
      setRefImages([])
      setRefListNote(describeError(cause))
    }
  }, [])

  /** #168: 選択中テンプレートの `LoadImage`（参照スロット）を読み直す。 */
  const refreshTemplateRefs = useCallback(async () => {
    if (!isTauri() || typeof api.comfyTemplateRefs !== 'function') return
    try {
      setTemplateRefs(await api.comfyTemplateRefs())
    } catch {
      setTemplateRefs(null)
    }
  }, [])

  /** #168: スロットを差し替える（設定へ保存し、次の生成から反映）。 */
  const selectRefImage = useCallback(async (index: number, name: string) => {
    setRefError(null)
    const trimmed = name.trim()
    try {
      const next = await api.updateSettings(
        index === 0 ? { comfy_ref_image: trimmed } : { comfy_ref_image2: trimmed },
      )
      setConfig(next.config)
      setPresetNote(`参照 ${index + 1} を「${trimmed || '未設定'}」にしました`)
    } catch (cause) {
      setRefError(describeError(cause))
    }
  }, [])

  useEffect(() => {
    void refreshRefImages()
  }, [refreshRefImages])

  // テンプレートが変わったら LoadImage の枚数・値を読み直す。
  useEffect(() => {
    void refreshTemplateRefs()
  }, [refreshTemplateRefs, selectedTemplatePath])

  useEffect(() => {
    if (!isTauri()) return
    let disposed = false
    void refreshRecent()
    void Promise.all([api.loadConfig(), api.h3Status(), api.h3Results()])
      .then(([nextConfig, lastJob, takes]) => {
        if (disposed) return
        setConfig(nextConfig)
        setOffline(false)
        setDemo(nextConfig.comfy_demo)
        setJob(lastJob)
        onResults(takes)
        // #167: 最後に使ったプリセットを復元する（名前もパラメータも）。
        const remembered = findPreset(nextConfig.gen_presets, nextConfig.last_gen_preset)
        if (remembered && !remembered.deleted) {
          setSelectedPreset(remembered.name)
          applyPresetToForm(remembered)
        }
      })
      .catch((cause) => {
        if (!disposed) setError(describeError(cause))
      })

    let unlisten: (() => void) | undefined
    let unlistenDone: (() => void) | undefined
    let unlistenPreview: (() => void) | undefined
    void listen<H3Job>('h3://progress', (event) => {
      if (!disposed) setJob(event.payload)
    }).then((stop) => {
      unlisten = stop
    })
    // #190: `b_preview`（生成中のフレーム）。無効なサーバーでは何も来ない。
    void listen<H3Preview>('h3://preview', (event) => {
      if (!disposed) setPreview(event.payload)
    }).then((stop) => {
      unlistenPreview = stop
    })
    void listen<H3Job>('h3://done', (event) => {
      if (disposed) return
      setJob(event.payload)
      setPreview(null)
      if (event.payload.state === 'done') {
        void reloadResults()
        // #179: 結果ペインの新しいテイクへフォーカスする。
        if (event.payload.results.length > 0) onFinished?.(event.payload.results)
        // #155: 保存したバッチを工房のクリップ一覧へすぐ反映する。
        if (event.payload.results.length > 0) void refreshPromptScan()
        void refreshRecent()
      } else if (event.payload.state === 'error' || event.payload.state === 'cancelled') {
        void refreshRecent()
      }
    }).then((stop) => {
      unlistenDone = stop
    })

    return () => {
      disposed = true
      unlisten?.()
      unlistenDone?.()
      unlistenPreview?.()
    }
  }, [applyPresetToForm, onFinished, onResults, refreshRecent, reloadResults])

  const start = useCallback(async (overridePositive?: string) => {
    setError(null)
    // #203: 生テキストの逃げ道。渡された本文をそのまま送り、チップは変えない。
    const bodyText = overridePositive ?? positive
    if (!bodyText.trim()) {
      setError('採用プロンプトが空です。左のクリップから構成を作ってください。')
      return
    }
    setStarting(true)
    try {
      const next = await api.h3Start({
        positive: bodyText,
        negative,
        width: clampInt(width, 64, 4_096, H3_DEFAULT_WIDTH),
        height: clampInt(height, 64, 4_096, H3_DEFAULT_HEIGHT),
        frames: clampInt(frames, 1, 1_000, H3_DEFAULT_FRAMES),
        steps: clampInt(steps, 1, 100, H3_DEFAULT_STEPS),
        seed,
        demo,
      })
      setJob(next)
      setPreview(null)
      if (next.demo) onResults([])
    } catch (cause) {
      // 設定不備（出力フォルダ・テンプレート・URL）はここに来る
      setError(describeError(cause))
    } finally {
      setStarting(false)
    }
  }, [demo, frames, height, negative, onResults, positive, seed, steps, width])

  /** #203: 最終プロンプトをクリップボードへコピーする。 */
  const copyEffectivePrompt = useCallback(async () => {
    setRawNote(null)
    try {
      await navigator.clipboard.writeText(effective.text)
      setRawNote('コピーしました')
    } catch {
      setRawNote('コピーできませんでした（本文を選択してコピーしてください）')
    }
  }, [effective.text])

  /** #203: 生テキストの編集を開く。初回はチップの本文を入れておく。 */
  const toggleRawEditor = useCallback(() => {
    setRawOpen((current) => {
      if (!current) setRawText(positive)
      return !current
    })
  }, [positive])

  /**
   * #203: 生テキストで生成する。ポジティブだけを差し替え、ネガティブ・チップ・
   * 保存済みの構成はそのまま。生成後も構成は変わらない。
   */
  const startWithRaw = useCallback(async () => {
    if (busy || offline) return
    if (!rawText.trim()) {
      setRawNote('本文が空です')
      return
    }
    setRawNote('この本文で生成します（チップは変わりません）')
    await start(rawText)
  }, [busy, offline, rawText, start])

  const cancel = useCallback(async () => {
    setError(null)
    try {
      setJob(await api.h3Cancel())
    } catch (cause) {
      setError(describeError(cause))
    }
  }, [])

  /**
   * #167: プリセットを選ぶ。
   *
   * フォームへ一括反映し、参照画像・テンプレ・最後に使った名前を設定へ保存する。
   * テンプレ名が一覧に無いときは `comfy_template_path` を変えず、注記を出す。
   */
  const selectPreset = useCallback(
    async (name: string) => {
      setPresetError(null)
      setPresetNote(null)
      if (!name) {
        setSelectedPreset('')
        return
      }
      const preset = presets.find((item) => item.name === name)
      if (!preset) {
        setSelectedPreset('')
        return
      }
      applyPresetToForm(preset)
      setSelectedPreset(preset.name)
      if (!config) return
      setPresetBusy(true)
      try {
        const patch = presetSettingsPatch(preset, templateEntries)
        const templatePathForPreset = presetTemplatePath(preset, templateEntries)
        const next = await api.updateSettings(patch)
        setConfig(next.config)
        if (templatePathForPreset) {
          const entry = templateEntries.find((item) =>
            templatePathEquals(item.path, templatePathForPreset),
          )
          if (entry) onTemplateSelected?.(entry)
        }
        if (preset.template.trim() && !templatePathForPreset) {
          setPresetNote(
            `テンプレ「${preset.template}」が一覧にありません（設定 → ComfyUI のテンプレ置き場を確認）`,
          )
        }
      } catch (cause) {
        setPresetError(describeError(cause))
      } finally {
        setPresetBusy(false)
      }
    },
    [applyPresetToForm, config, onTemplateSelected, presets, templateEntries],
  )

  /** #167: 保存ダイアログを、選択中のプリセット（無ければ空）で開く。 */
  const openSavePreset = useCallback(() => {
    setPresetError(null)
    setPresetNote(null)
    setSaveName(currentPreset?.name ?? '')
    setSaveLora(currentPreset?.lora ?? '')
    setSaveOpen(true)
  }, [currentPreset])

  /** #167: 今のフォーム値・テンプレ・参照画像を名前付きで保存する（同名は上書き）。 */
  const savePreset = useCallback(async () => {
    const name = saveName.trim()
    if (!name) {
      setPresetError('プリセット名を入れてください')
      return
    }
    if (!config) return
    const preset: GenPreset = {
      name,
      width: clampInt(width, 64, 4_096, H3_DEFAULT_WIDTH),
      height: clampInt(height, 64, 4_096, H3_DEFAULT_HEIGHT),
      frames: clampInt(frames, 1, 1_000, H3_DEFAULT_FRAMES),
      steps: clampInt(steps, 1, 100, H3_DEFAULT_STEPS),
      lora: saveLora.trim(),
      refs: [config.comfy_ref_image, config.comfy_ref_image2]
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
      template: presetTemplateName(selectedTemplatePath, templateEntries),
      deleted: false,
    }
    setPresetBusy(true)
    setPresetError(null)
    try {
      const next = await api.updateSettings({
        gen_presets: upsertPreset(config.gen_presets, preset),
        last_gen_preset: preset.name,
      })
      setConfig(next.config)
      setSelectedPreset(preset.name)
      setSaveOpen(false)
      setPresetNote(`プリセット「${preset.name}」を保存しました`)
    } catch (cause) {
      setPresetError(describeError(cause))
    } finally {
      setPresetBusy(false)
    }
  }, [
    config,
    frames,
    height,
    saveLora,
    saveName,
    selectedTemplatePath,
    steps,
    templateEntries,
    width,
  ])

  /** #167: 選択中のプリセットを複製し、その複製を選ぶ。 */
  const duplicateCurrentPreset = useCallback(async () => {
    if (!config || !currentPreset) return
    const { presets: nextList, created } = duplicatePreset(config.gen_presets, currentPreset.name)
    if (!created) return
    setPresetBusy(true)
    setPresetError(null)
    setPresetNote(null)
    try {
      const next = await api.updateSettings({
        gen_presets: nextList,
        last_gen_preset: created.name,
      })
      setConfig(next.config)
      setSelectedPreset(created.name)
      applyPresetToForm(created)
      setPresetNote(`「${created.name}」を作りました`)
    } catch (cause) {
      setPresetError(describeError(cause))
    } finally {
      setPresetBusy(false)
    }
  }, [applyPresetToForm, config, currentPreset])

  /** #167: 論理削除。設定には残し、一覧から外す。 */
  const deleteCurrentPreset = useCallback(async () => {
    if (!config || !currentPreset) return
    setPresetBusy(true)
    setPresetError(null)
    setPresetNote(null)
    try {
      const next = await api.updateSettings({
        gen_presets: softDeletePreset(config.gen_presets, currentPreset.name),
        // 空文字は「未選択」に戻す（Rust 側が `None` にする）。
        last_gen_preset: '',
      })
      setConfig(next.config)
      setSelectedPreset('')
      setDeleteOpen(false)
      setPresetNote(`「${currentPreset.name}」を一覧から削除しました（設定には残ります）`)
    } catch (cause) {
      setPresetError(describeError(cause))
    } finally {
      setPresetBusy(false)
    }
  }, [config, currentPreset])

  /** #164: error があるときだけ確認ダイアログを挟む。warn はそのまま生成。 */
  const requestStart = useCallback(() => {
    if (hasLintErrors(lintFindings)) {
      setConfirmOpen(true)
      return
    }
    void start()
  }, [lintFindings, start])

  // #180: Ctrl+Enter でも生成する（ダイアログ表示中は何もしない）。
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Enter' || event.repeat) return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.defaultPrevented) return
      if (typeof document !== 'undefined' && document.querySelector('[role="dialog"]')) return
      if (confirmOpen || saveOpen || deleteOpen) return
      if (busy || offline || !positive.trim()) return
      event.preventDefault()
      requestStart()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    busy,
    confirmOpen,
    deleteOpen,
    offline,
    positive,
    requestStart,
    saveOpen,
  ])

  const lintErrors = lintFindings.filter((finding) => finding.level === 'error')

  const problem = error ?? job?.error ?? status.error ?? null
  // #179: ステップ不明の実行中は不確定バー（待機・完了では空のバー）。
  const indeterminate =
    status.progress === null &&
    (status.phase === 'submitting' ||
      status.phase === 'queued' ||
      status.phase === 'running' ||
      status.phase === 'saving')
  // #190: プレビューは画像表示トグル（Ctrl+Shift+H）が ON のときだけ出す。
  const showPreview =
    Boolean(thumbnails?.allVisible) &&
    preview !== null &&
    job !== null &&
    preview.job_id === job.id &&
    status.phase === 'running'
  // #190: 「前 N 件 / 全体 M 件」（分かる方だけ）。
  const queueText = [
    status.queueAhead === null
      ? null
      : status.queueAhead > 0
        ? `前 ${status.queueAhead} 件`
        : '先頭',
    status.queueTotal === null ? null : `全体 ${status.queueTotal} 件`,
  ]
    .filter((part): part is string => part !== null)
    .join(' / ')

  // #189: #179 のステータスと #180 の生成 / 中止ボタンを 1 本のバーへ統合する。
  // `barHost` があれば中央 + 右ペインの下（全幅）へ、無ければパネル内へ置く。
  const generationBar = (
    <div
      data-h3-actions
      className={cn(
        '@container sticky bottom-0 z-10 border-t border-[var(--line)] bg-background',
        barHost ? 'px-4 py-2' : 'mt-2 px-0 py-2',
      )}
    >
      <div className="flex flex-wrap items-start gap-3">
        <section
          aria-label="生成の状態"
          data-h3-status
          data-phase={status.phase}
          className="flex min-w-0 flex-1 flex-col gap-1.5"
        >
          <div className="flex items-center gap-2">
            <Badge
              variant={
                status.phase === 'error'
                  ? 'destructive'
                  : status.phase === 'running' || status.phase === 'done'
                    ? 'default'
                    : 'secondary'
              }
            >
              {status.label}
            </Badge>
            <span
              aria-live="polite"
              data-h3-status-detail
              className="min-w-0 flex-1 truncate text-xs text-[var(--text-secondary)]"
            >
              {status.detail}
            </span>
            {status.progress !== null && (
              <span className="text-xs tabular-nums text-[var(--text-tertiary)]">
                {status.progress}%
              </span>
            )}
          </div>
          {indeterminate ? (
            <Progress
              value={undefined}
              aria-label="生成の進捗（ステップ不明）"
              className="[&_[data-slot=progress-indicator]]:animate-[scan-bar_1.2s_linear_infinite] [&_[data-slot=progress-indicator]]:bg-[linear-gradient(90deg,transparent,var(--primary),var(--accent-2),transparent)]"
            />
          ) : (
            <Progress value={status.progress ?? 0} aria-label="生成の進捗" />
          )}
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-tertiary)] tabular-nums">
            <span>経過 {formatElapsed(status.elapsedSecs)}</span>
            <span data-h3-eta>
              残り{' '}
              {status.etaSecs === null
                ? '—'
                : `${formatElapsed(status.etaSecs)}${status.etaEstimated ? '（目安）' : ''}`}
            </span>
            {queueText && <span data-h3-queue>キュー {queueText}</span>}
            {status.nodeIndex !== null && status.nodeTotal !== null && (
              <span data-h3-node>
                工程 {status.nodeIndex}/{status.nodeTotal}
              </span>
            )}
            {status.cachedCount > 0 && <span data-h3-cached>再利用 {status.cachedCount}</span>}
            {status.step !== null && status.stepTotal !== null && (
              <span data-h3-step>
                ステップ {status.step}/{status.stepTotal}
              </span>
            )}
            {job && (
              <span>
                {job.width}×{job.height} / {job.frames}f / {job.steps} steps
              </span>
            )}
            {job?.prompt_id && (
              <span className="truncate">id {job.prompt_id.slice(0, 8)}</span>
            )}
          </div>
          {showPreview && preview && (
            <figure
              data-h3-preview
              className="m-0 flex items-center gap-2 rounded-md border border-[var(--line)] bg-black/30 p-1.5"
            >
              <img
                src={preview.data_url}
                alt="生成中のプレビュー"
                className="h-24 w-auto max-w-full rounded object-contain"
              />
              <figcaption className="min-w-0 flex-1 text-[10px] leading-relaxed text-[var(--text-tertiary)]">
                生成中のプレビュー（ComfyUI の b_preview）。画像表示（Ctrl+Shift+H）が ON
                のときだけ出ます。
              </figcaption>
            </figure>
          )}
          {job?.state === 'done' && job.demo && (
            <p className="m-0 text-[11px] text-[var(--text-tertiary)]">
              DEMO のため結果ファイルはありません（進捗の確認用）。
            </p>
          )}
          {problem && (
            <div
              role="alert"
              data-h3-error
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-[11px] leading-relaxed text-destructive"
            >
              <AlertTriangle className="mt-0.5 size-3.5 flex-none" aria-hidden="true" />
              <p className="m-0 break-words whitespace-pre-wrap">{problem}</p>
            </div>
          )}
        </section>
        <div className="flex w-full flex-none flex-col gap-1 sm:w-40">
          <Button
            size="lg"
            variant={busy ? 'destructive' : 'default'}
            className="h-10 w-full text-sm font-semibold"
            onClick={() => {
              if (busy) void cancel()
              else requestStart()
            }}
            disabled={busy ? !isH3Busy(job) || offline : offline || !positive.trim()}
            aria-keyshortcuts="Control+Enter"
            title={busy ? '生成を中止' : '生成（Ctrl+Enter）'}
            aria-label={busy ? '中止' : '生成'}
            data-h3-generate
          >
            {busy ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                <span className="hidden @[26rem]:inline">中止</span>
              </>
            ) : (
              <>
                <Play aria-hidden="true" />
                <span className="hidden @[26rem]:inline">生成</span>
              </>
            )}
          </Button>
          <p className="m-0 text-center text-[10px] text-[var(--text-tertiary)]">
            {offline
              ? 'デスクトップ版で生成できます'
              : busy
                ? '生成中 — 中止するとここで止まります'
                : `${
                    demo ? 'DEMO（ComfyUI を使いません）' : 'REAL（設定の ComfyUI へ）'
                  } · Ctrl+Enter でも生成`}
          </p>
        </div>
      </div>
    </div>
  )

  return (
    <>
      <section
        data-h3-generation
        aria-label="H3 生成"
        className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t border-[var(--line)] px-3 pt-3 pb-0"
      >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-xs font-semibold text-[var(--text-secondary)]">H3 生成</h3>
        <span className="text-[11px] text-[var(--text-tertiary)]">
          採用 {composition.adopted.length} 文 / セリフ{' '}
          {composition.dialogue?.length ?? 0} 件 / ネガ {composition.negative.length} 文
        </span>
        {offline && <Badge variant="outline">デスクトップ版で生成できます</Badge>}
        {templateButton && <div className="ml-auto min-w-0">{templateButton}</div>}
      </div>

      {/*
        #203: 最終プロンプトの生テキスト。読み取り専用プレビューとコピーが基本。
        編集は「この本文で生成」の逃げ道だけで、チップ（構成）には反映しない。
      */}
      <section
        data-h3-raw
        aria-label="最終プロンプト（生テキスト）"
        className="mt-2 rounded-md border border-[var(--line)] bg-black/10"
      >
        <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5">
          <button
            type="button"
            aria-expanded={rawOpen}
            aria-controls={rawOpen ? 'h3-raw-body' : undefined}
            onClick={toggleRawEditor}
            className="flex min-w-0 items-center gap-1.5 rounded-md text-left hover:text-[var(--text-primary)]"
          >
            <ChevronDown
              className={`size-3.5 flex-none text-[var(--text-tertiary)] transition-transform ${
                rawOpen ? '' : '-rotate-90'
              }`}
              aria-hidden="true"
            />
            <span className="flex-none text-[11px] font-semibold text-[var(--text-secondary)]">
              最終プロンプト（生テキスト）
            </span>
          </button>
          <span className="text-[11px] tabular-nums text-[var(--text-tertiary)]">
            {effective.text.length.toLocaleString()} 文字
          </span>
          {rawNote && (
            <span
              role="status"
              data-h3-raw-note
              className="min-w-0 truncate text-[10px] text-[var(--text-tertiary)]"
            >
              {rawNote}
            </span>
          )}
          <Button
            size="xs"
            variant="outline"
            className="ml-auto flex-none"
            onClick={() => void copyEffectivePrompt()}
            title="最終プロンプトをコピー（ネガティブを含む）"
          >
            <Copy data-icon="inline-start" aria-hidden="true" />
            コピー
          </Button>
        </div>
        {!rawOpen && (
          <pre
            data-testid="h3-raw-preview"
            className="m-0 max-h-24 overflow-auto border-t border-[var(--line)] px-2 py-1.5 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--text-secondary)] select-text"
          >
            {effective.text || '（プロンプトが空です）'}
          </pre>
        )}
        {rawOpen && (
          <div id="h3-raw-body" className="border-t border-[var(--line)] p-2">
            <textarea
              aria-label="生テキスト"
              data-testid="h3-raw-editor"
              value={rawText}
              onChange={(event) => setRawText(event.target.value)}
              spellCheck={false}
              rows={8}
              className="block w-full resize-y rounded-md border border-[var(--line)] bg-[var(--surface)] p-2 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-[var(--text-primary)] select-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
            />
            <p className="mt-1 mb-0 text-[10px] leading-relaxed text-[var(--text-tertiary)]">
              この本文は今回の生成だけに使います。チップ（構成）は書き換わりません。
              ネガティブは末尾に <code>Avoid:</code> で付きます。
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setRawText(positive)
                  setRawNote('チップの本文を読み直しました')
                }}
              >
                チップから読み直す
              </Button>
              <Button
                size="xs"
                onClick={() => void startWithRaw()}
                disabled={busy || offline || !rawText.trim()}
                title="チップを変えずに、この本文で生成します"
                data-h3-raw-generate
              >
                <Play data-icon="inline-start" aria-hidden="true" />
                この本文で生成
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* #180: プリセットと生成パラメータは既定で閉じ、ヘッダーに 1 行で要約する。 */}
      <GenerationSection
        id="presets"
        title="プリセット・パラメータ"
        summary={presetHeader}
        open={sections.presets}
        onToggle={() => toggleSection('presets')}
      >
        {/* #167: 生成プリセット（名前付きで解像度〜テンプレを一括反映）。 */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5" data-gen-presets>
          <label className="flex min-w-0 items-center gap-1 text-[11px] text-[var(--text-tertiary)]">
            プリセット
            <select
              className="h-7 max-w-[18ch] min-w-0 rounded-md border border-input bg-black/25 px-1.5 text-xs text-[var(--text-primary)]"
              aria-label="生成プリセット"
              value={selectedPreset}
              disabled={offline || presetBusy}
              onChange={(event) => void selectPreset(event.target.value)}
            >
              <option value="">カスタム</option>
              {presets.map((preset) => (
                <option key={preset.name} value={preset.name}>
                  {preset.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="outline"
            size="sm"
            onClick={openSavePreset}
            disabled={offline || presetBusy}
            title="今の幅・高さ・frames・steps・テンプレ・参照を名前付きで保存"
          >
            <Save data-icon="inline-start" />
            保存
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void duplicateCurrentPreset()}
            disabled={!currentPreset || offline || presetBusy}
          >
            <Copy data-icon="inline-start" />
            複製
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDeleteOpen(true)}
            disabled={!currentPreset || offline || presetBusy}
            title="一覧から外します（設定には残ります）"
          >
            <Trash2 data-icon="inline-start" />
            削除
          </Button>
          {currentPreset && (
            <span
              className="min-w-0 flex-1 truncate text-[11px] text-[var(--text-tertiary)]"
              title={presetSummary(currentPreset)}
            >
              {presetSummary(currentPreset)}
            </span>
          )}
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <NumberField label="幅" value={width} onChange={setWidth} min={64} max={4096} />
          <NumberField label="高さ" value={height} onChange={setHeight} min={64} max={4096} />
          <NumberField label="フレーム数" value={frames} onChange={setFrames} min={1} max={1000} />
          <NumberField label="steps" value={steps} onChange={setSteps} min={1} max={100} />
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[var(--text-tertiary)]">seed</span>
            <div className="flex gap-1">
              <Input
                className="h-7 min-w-0 bg-black/25 text-xs tabular-nums"
                inputMode="numeric"
                value={String(seed)}
                onChange={(event) => setSeed(clampInt(event.target.value, 1, 2_147_483_647, 1))}
              />
              <Button
                variant="outline"
                size="icon-sm"
                title="seed を引き直す"
                aria-label="seed を引き直す"
                onClick={() => setSeed(randomSeed())}
              >
                <Dices />
              </Button>
            </div>
          </label>
          <label className="flex items-end gap-2 pb-1 text-xs text-[var(--text-secondary)]">
            <input
              type="checkbox"
              className="size-3.5 accent-[var(--accent)]"
              checked={demo}
              onChange={(event) => setDemo(event.target.checked)}
            />
            DEMO（進捗だけ）
          </label>
        </div>
      </GenerationSection>

      {/* プリセット・参照の操作結果は閉じていても見えるように外へ出す。 */}
      {presetNote && (
        <p role="status" className="mt-1 mb-0 text-[11px] text-[var(--text-tertiary)]">
          {presetNote}
        </p>
      )}
      {presetError && (
        <p role="alert" className="mt-1 mb-0 text-[11px] text-destructive">
          {presetError}
        </p>
      )}

      {/* #168: 参照スロット（差し替え・LoRA / テンプレ・このテイクの参照）。 */}
      <GenerationSection
        id="refs"
        title="参照・LoRA"
        summary={refsHeader}
        open={sections.refs}
        onToggle={() => toggleSection('refs')}
      >
        <RefSlotsCard
          config={config}
          template={templateRefs}
          templateLabel={templateLabelForPath(selectedTemplatePath, templateEntries)}
          lora={currentPreset?.lora ?? ''}
          presetName={selectedPreset}
          images={refImages}
          listNote={refListNote}
          thumbnails={thumbnails}
          takeLabel={takeLabel}
          takeRefs={takeRefs}
          busy={offline || presetBusy}
          onRefreshImages={() => void refreshRefImages()}
          onSelect={(index, name) => void selectRefImage(index, name)}
        />
        {refError && (
          <p role="alert" className="mt-1 mb-0 text-[11px] text-destructive">
            {refError}
          </p>
        )}
      </GenerationSection>

      {missingRealSettings && (
        <p className="mt-2 mb-0 flex items-start gap-1.5 rounded-md border border-[var(--line)] bg-black/20 px-2 py-1.5 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
          <AlertTriangle className="mt-0.5 size-3 flex-none" aria-hidden="true" />
          REAL 生成には設定 → ComfyUI の「生成結果のフォルダ」と「H3 テンプレート」が必要です。
        </p>
      )}

      {/* #179: #169 の履歴から直近 5 件を小さく並べる。 */}
      <div
        data-h3-recent
        className="mt-2 flex flex-col gap-1 rounded-md border border-[var(--line)] bg-black/20 p-2"
      >
        <span className="text-[10px] text-[var(--text-tertiary)]">直近のジョブ</span>
        {recent.length === 0 ? (
          <span className="text-[10px] text-[var(--text-tertiary)]">
            まだ履歴はありません（完了・失敗・中止で 1 行残ります）
          </span>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {recent.map((entry) => (
              <li
                key={entry.id}
                data-recent-status={entry.status}
                className="flex min-w-0 items-center gap-1.5 text-[10px]"
              >
                <Badge
                  variant={entry.status === 'error' ? 'destructive' : 'outline'}
                  className="h-4 px-1 text-[10px]"
                >
                  {recentStatusLabel(entry.status)}
                </Badge>
                <span className="tabular-nums text-[var(--text-tertiary)]">
                  {takeTimestamp(entry.started_at)}
                </span>
                <span className="tabular-nums text-[var(--text-tertiary)]">
                  {formatDurationMs(entry.duration_ms)}
                </span>
                <span
                  className="min-w-0 flex-1 truncate text-[var(--text-secondary)]"
                  title={entry.error ?? entry.prompt}
                >
                  {entry.status === 'error' && entry.error ? entry.error : entry.prompt}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
    {barHost ? createPortal(generationBar, barHost) : generationBar}
    {/* #164: error があるときだけ、生成前に確認する。 */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>矛盾があります</DialogTitle>
            <DialogDescription>
              このまま生成すると意図しない結果になります。修正するか、確認して生成してください。
            </DialogDescription>
          </DialogHeader>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs leading-relaxed text-destructive">
            {lintErrors.map((finding, index) => (
              <li key={`${index}-${finding.message}`}>・{finding.message}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              戻って直す
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmOpen(false)
                void start()
              }}
            >
              このまま生成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* #167: プリセットの保存（同名は上書き）と論理削除の確認。 */}
      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>プリセットを保存</DialogTitle>
            <DialogDescription>
              今の幅・高さ・frames・steps と、選択中のテンプレ・参照画像を保存します。
              同じ名前は上書きします。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <label className="flex flex-col gap-1 text-[11px] text-[var(--text-tertiary)]">
              名前
              <Input
                className="h-8 bg-black/25 text-xs"
                value={saveName}
                maxLength={60}
                placeholder="例: 標準"
                aria-label="プリセット名"
                autoFocus
                onChange={(event) => setSaveName(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] text-[var(--text-tertiary)]">
              LoRA（テンプレート側の名前・記録用）
              <Input
                className="h-8 bg-black/25 text-xs"
                value={saveLora}
                placeholder="例: detail_x.safetensors"
                aria-label="プリセットの LoRA"
                spellCheck={false}
                onChange={(event) => setSaveLora(event.target.value)}
              />
            </label>
            <p className="m-0 text-[11px] leading-relaxed text-[var(--text-tertiary)]">
              {clampInt(width, 64, 4_096, H3_DEFAULT_WIDTH)}×
              {clampInt(height, 64, 4_096, H3_DEFAULT_HEIGHT)} /{' '}
              {clampInt(frames, 1, 1_000, H3_DEFAULT_FRAMES)}f /{' '}
              {clampInt(steps, 1, 100, H3_DEFAULT_STEPS)} steps · テンプレ{' '}
              {presetTemplateName(selectedTemplatePath, templateEntries) || '未設定'} · 参照{' '}
              {[config?.comfy_ref_image, config?.comfy_ref_image2].filter(
                (value) => (value ?? '').trim().length > 0,
              ).length}{' '}
              枚
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)} disabled={presetBusy}>
              キャンセル
            </Button>
            <Button onClick={() => void savePreset()} disabled={presetBusy}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>プリセットを削除</DialogTitle>
            <DialogDescription>
              「{currentPreset?.name}」を一覧から外します（設定には残るので、あとから復元できます）。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)} disabled={presetBusy}>
              キャンセル
            </Button>
            <Button
              variant="destructive"
              onClick={() => void deleteCurrentPreset()}
              disabled={presetBusy}
            >
              削除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** #180: 設定のアコーディオン。既定は閉で、開いている間だけ中身を描画する。 */
function GenerationSection({
  id,
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  id: GenSectionId
  title: string
  summary: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const bodyId = `gen-section-${id}`
  return (
    <section
      data-gen-section={id}
      data-open={open ? 'true' : 'false'}
      className="mt-2 rounded-md border border-[var(--line)] bg-black/10"
    >
      <h4 className="m-0">
        <button
          type="button"
          id={`${bodyId}-toggle`}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={onToggle}
          className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-[var(--surface)]"
        >
          <ChevronDown
            className={`size-3.5 flex-none text-[var(--text-tertiary)] transition-transform ${
              open ? '' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
          <span className="flex-none text-[11px] font-semibold text-[var(--text-secondary)]">
            {title}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-right text-[11px] text-[var(--text-tertiary)]"
            title={summary}
          >
            {summary}
          </span>
        </button>
      </h4>
      {open && (
        <div
          id={bodyId}
          aria-labelledby={`${bodyId}-toggle`}
          className="border-t border-[var(--line)] p-2"
        >
          {children}
        </div>
      )}
    </section>
  )
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  min: number
  max: number
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-[var(--text-tertiary)]">{label}</span>
      <Input
        className="h-7 bg-black/25 text-xs tabular-nums"
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => onChange(String(clampInt(value, min, max, min)))}
      />
    </label>
  )
}

/** #179: 直近ジョブの状態バッジ（#169 の履歴の status）。 */
function recentStatusLabel(status: H3HistoryEntry['status']): string {
  switch (status) {
    case 'success':
      return '成功'
    case 'error':
      return '失敗'
    case 'canceled':
      return '中止'
  }
}
