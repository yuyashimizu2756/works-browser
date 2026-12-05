/**
 * #165: 比較ビューの再生同期フック。
 *
 * 1 本を master に決め、master の `timeupdate` / `seeking` / `seeked` で
 * 他の `<video>` を同じ位置へ合わせる。ずれが 0.15 秒以内なら触らない
 * （毎フレーム `currentTime` を書き換えると再生がガタつくため）。
 *
 * - 音声は master だけ。ほかは必ずミュートする。
 * - `←/→` でコマ送り、`Space` で再生 / 一時停止、`A` で A/B フリップ。
 * - ループは master の `ended` で全員を先頭へ戻して再開する。
 *
 * DOM の `HTMLMediaElement` はテストでモックできるよう、標準の
 * プロパティ / メソッドだけを使う。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isEditableTarget } from '../lib/shortcuts'
import { FRAME_STEP_SECONDS, nextAbKey, needsSync, stepTime } from './takeCompare'

type CompareKey = { key: string }

export type TakeCompareController = {
  masterKey: string | null
  /** master を選ぶ（A/B フリップは解除する）。 */
  chooseMaster: (key: string) => void
  focusedKey: string | null
  playing: boolean
  loop: boolean
  abMode: boolean
  /** 表示用の現在位置（秒）。 */
  currentTime: number
  /** 直前の timeupdate で観測した最大のずれ（秒）。 */
  drift: number
  registerVideo: (key: string, element: HTMLVideoElement | null) => void
  togglePlay: () => void
  toggleLoop: () => void
  toggleAb: () => void
  flipAb: () => void
  stepFrames: (direction: number) => void
}

function safePlay(video: HTMLVideoElement): void {
  try {
    const result = video.play()
    if (result && typeof result.catch === 'function') result.catch(() => undefined)
  } catch {
    // 自動再生が拒否されても比較画面は止めない。
  }
}

function clampTime(video: HTMLVideoElement, seconds: number): number {
  const target = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
  const duration = video.duration
  if (Number.isFinite(duration) && duration > 0) return Math.min(target, duration)
  return target
}

export function useTakeCompare({
  takes,
  open,
}: {
  takes: readonly CompareKey[]
  open: boolean
}): TakeCompareController {
  const keys = useMemo(() => takes.map((take) => take.key), [takes])
  const [masterKey, setMasterKey] = useState<string | null>(() => keys[0] ?? null)
  const [focusedKey, setFocusedKey] = useState<string | null>(() => keys[0] ?? null)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [abMode, setAbMode] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [drift, setDrift] = useState(0)

  const videosRef = useRef(new Map<string, HTMLVideoElement>())
  const keysRef = useRef(keys)
  const masterKeyRef = useRef(masterKey)
  const focusedKeyRef = useRef(focusedKey)
  const loopRef = useRef(loop)
  keysRef.current = keys
  masterKeyRef.current = masterKey
  focusedKeyRef.current = focusedKey
  loopRef.current = loop

  // 一覧が減った・入れ替わったら master とフォーカスを先頭へ戻す。
  useEffect(() => {
    if (keys.length === 0) {
      setMasterKey(null)
      setFocusedKey(null)
      return
    }
    if (!masterKey || !keys.includes(masterKey)) setMasterKey(keys[0])
    if (!focusedKey || !keys.includes(focusedKey)) setFocusedKey(keys[0])
  }, [focusedKey, keys, masterKey])

  const registerVideo = useCallback((key: string, element: HTMLVideoElement | null) => {
    if (element) videosRef.current.set(key, element)
    else videosRef.current.delete(key)
  }, [])

  const applyTime = useCallback((video: HTMLVideoElement, seconds: number) => {
    const target = clampTime(video, seconds)
    if (Math.abs(video.currentTime - target) < 0.001) return
    try {
      video.currentTime = target
    } catch {
      // メタデータ未読込などで失敗しても全体は続ける。
    }
  }, [])

  const allVideos = useCallback((): Array<[string, HTMLVideoElement]> => {
    return [...videosRef.current.entries()]
  }, [])

  const playAll = useCallback(() => {
    const master = masterKeyRef.current
    for (const [key, video] of allVideos()) {
      if (key === master) {
        video.muted = false
      } else {
        video.muted = true
      }
      safePlay(video)
    }
    setPlaying(true)
  }, [allVideos])

  const pauseAll = useCallback(() => {
    for (const [, video] of allVideos()) {
      try {
        video.pause()
      } catch {
        // 未対応環境では何もしない。
      }
    }
    setPlaying(false)
  }, [allVideos])

  const seekAll = useCallback(
    (seconds: number) => {
      for (const [, video] of allVideos()) applyTime(video, seconds)
      setCurrentTime(seconds)
    },
    [allVideos, applyTime],
  )

  /** master の位置に他の動画を合わせる（0.15 秒を超えたときだけ）。 */
  const syncFromMaster = useCallback(
    (time: number) => {
      const master = masterKeyRef.current
      let maxDrift = 0
      for (const [key, video] of allVideos()) {
        if (key === master) continue
        const distance = Math.abs(time - video.currentTime)
        if (Number.isFinite(distance)) maxDrift = Math.max(maxDrift, distance)
        if (needsSync(time, video.currentTime)) applyTime(video, time)
      }
      setDrift(Number.isFinite(maxDrift) ? maxDrift : 0)
    },
    [allVideos, applyTime],
  )

  // master のイベントで他を追従させる。master が変わったら貼り直す。
  useEffect(() => {
    if (!open || !masterKey) return
    const master = videosRef.current.get(masterKey)
    if (!master) return

    const handleTime = () => {
      setCurrentTime(master.currentTime)
      syncFromMaster(master.currentTime)
    }
    const handleSeek = () => {
      setCurrentTime(master.currentTime)
      syncFromMaster(master.currentTime)
    }
    const handlePlay = () => {
      setPlaying(true)
      // 音声は master だけ。他のテイクはミュートのまま再生を合わせる。
      for (const [key, video] of allVideos()) {
        if (key !== masterKey) {
          video.muted = true
          safePlay(video)
        }
      }
    }
    const handlePause = () => {
      setPlaying(false)
      for (const [key, video] of allVideos()) {
        if (key === masterKey) continue
        try {
          video.pause()
        } catch {
          // 未対応環境では何もしない。
        }
      }
    }
    const handleEnded = () => {
      if (loopRef.current) {
        seekAll(0)
        playAll()
        return
      }
      setPlaying(false)
      pauseAll()
    }

    master.addEventListener('timeupdate', handleTime)
    master.addEventListener('seeking', handleSeek)
    master.addEventListener('seeked', handleSeek)
    master.addEventListener('play', handlePlay)
    master.addEventListener('pause', handlePause)
    master.addEventListener('ended', handleEnded)

    setCurrentTime(Number.isFinite(master.currentTime) ? master.currentTime : 0)

    return () => {
      master.removeEventListener('timeupdate', handleTime)
      master.removeEventListener('seeking', handleSeek)
      master.removeEventListener('seeked', handleSeek)
      master.removeEventListener('play', handlePlay)
      master.removeEventListener('pause', handlePause)
      master.removeEventListener('ended', handleEnded)
    }
  }, [allVideos, masterKey, open, pauseAll, playAll, seekAll, syncFromMaster])

  const chooseMaster = useCallback((key: string) => {
    setMasterKey(key)
    setFocusedKey(key)
    setAbMode(false)
  }, [])

  const togglePlay = useCallback(() => {
    const master = masterKeyRef.current
      ? videosRef.current.get(masterKeyRef.current)
      : undefined
    if (!master) return
    if (master.paused) playAll()
    else pauseAll()
  }, [pauseAll, playAll])

  const toggleLoop = useCallback(() => setLoop((value) => !value), [])

  const toggleAb = useCallback(() => {
    setAbMode((value) => {
      if (!value) setFocusedKey(masterKeyRef.current ?? keysRef.current[0] ?? null)
      return !value
    })
  }, [])

  const flipAb = useCallback(() => {
    const next = nextAbKey(keysRef.current, focusedKeyRef.current)
    if (!next) return
    setAbMode(true)
    setFocusedKey(next)
    setMasterKey(next)
  }, [])

  const stepFrames = useCallback(
    (direction: number) => {
      const master = masterKeyRef.current
        ? videosRef.current.get(masterKeyRef.current)
        : undefined
      if (!master) return
      pauseAll()
      const target = stepTime(master.currentTime, direction, master.duration, FRAME_STEP_SECONDS)
      seekAll(target)
    },
    [pauseAll, seekAll],
  )

  // キーボード操作（比較ビューが開いているときだけ）。
  useEffect(() => {
    if (!open) return
    const handler = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        stepFrames(event.key === 'ArrowLeft' ? -1 : 1)
        return
      }
      if (event.key === ' ') {
        event.preventDefault()
        togglePlay()
        return
      }
      if (event.key.toLowerCase() === 'a' && !event.metaKey && !event.ctrlKey) {
        event.preventDefault()
        flipAb()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [flipAb, open, stepFrames, togglePlay])

  // 閉じたら再生を止める（次に開いたとき勝手に鳴らさない）。
  useEffect(() => {
    if (open) return
    for (const [, video] of videosRef.current) {
      try {
        video.pause()
      } catch {
        // 未対応環境では何もしない。
      }
    }
  }, [open])

  return {
    masterKey,
    chooseMaster,
    focusedKey,
    playing,
    loop,
    abMode,
    currentTime,
    drift,
    registerVideo,
    togglePlay,
    toggleLoop,
    toggleAb,
    flipAb,
    stepFrames,
  }
}
