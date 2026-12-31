/**
 * VideoStudioView — a full-featured video workstation.
 *
 * Capabilities:
 *   • Camera: enumerate / select any webcam, choose resolution & frame-rate,
 *     mirror, live hardware parameter controls (brightness / contrast / zoom …
 *     where supported) and video recording.
 *   • Screen / Window / Browser capture: list every display and application
 *     window (via Electron desktopCapturer) and stream it live, with recording.
 *   • Player: load and play mainstream video formats (mp4 / webm / mkv / mov …)
 *     with speed, loop, trim/clip and subtitle controls.
 *
 * R333: the image pipeline (photo / region snip / annotator / filmstrip /
 * window-handle shots) moved to ImageStudioView — this view is video-only.
 *
 * All preview surfaces are large and the layout is column-based so the live
 * image always gets the dominant share of the viewport.
 */

import {
  AppWindow, Camera, CameraOff, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight,
  Circle, Download, FileText,
  Film, FlipHorizontal, Folder, FolderOpen, Link as LinkIcon, ListVideo, Maximize2,
  Minimize2, Monitor, MonitorPlay, Pause, Play, Plus, RefreshCw, Scissors, SkipBack,
  SkipForward, SlidersHorizontal, Sparkles, Square, Trash2, Video, Volume2, VolumeX,
} from 'lucide-react'
import Hls from 'hls.js'
import { useCallback, useEffect, useMemo, useRef, useState, type JSX, type RefObject } from 'react'
import { useI18n } from '../i18n'
import { showAlert } from '../domain/appDialog'
import type { CaptureSource, RgbFrame } from '../../../shared/types'
import { REC_BITRATE_TIERS, captureConstraintsWithAudio, type RecBitrateTier } from '../domain/recorderOptions'
import { rgbFrameFromImageData } from '../domain/videoAmbient'
import { useRecorderDomain } from '../hooks/video/useRecorderDomain'
import { formatMediaTime } from '../../../shared/timeFormat'
import { usePreviewZoom } from './video/usePreviewZoom'
import { PreviewZoomBar } from './video/PreviewZoomBar'
import { buildPathEntries, ingestRestoredProgress, shouldOfferResume, type ProgressEntry } from './video/playlistProgress'
import { buildPlaylistTree, countTreeItems, flattenTreeOrder, stepPlayableIndex, type PlaylistTreeNode } from './video/playlistSequence'
import { buildPlayRecords, formatRelativeTime, type PlayRecord } from './video/playlistHistory'
import { mergeRescannedFolder, resolveNodeDirectory } from './video/playlistRefresh'
import { usePersistedFlag } from '../hooks/usePersistedState'
import { describeMediaError, formatMediaFailure } from '../domain/mediaError'
import { MiniPlayerCard } from './video/MiniPlayerCard'
import { ENHANCE_PRESETS, type EnhancePresetId } from './video/audioEnhance'
import { useVideoAudioEnhance } from './video/useVideoAudioEnhance'
import { useSuperres } from './video/useSuperres'
import { backendLabel } from './video/superres'

type Mode = 'camera' | 'screen' | 'player'

interface DeviceOption {
  deviceId: string
  label: string
}

interface FilterState {
  brightness: number
  contrast: number
  saturate: number
  hue: number
  blur: number
  grayscale: number
  sepia: number
  invert: number
}

interface VideoItem {
  id: string
  name: string
  url?: string
  group: string
  /** R317d(REVIEW_2026-10-24 R-2): 主进程 stat 预检不存在（跨机死路径）——
   *  条目保留在列表，但自动恢复跳过（手动点击仍给可读错误，R168 空态）。 */
  missing?: boolean
  /** R339: 上次起播时间（epoch ms）——播放记录按文件夹取最新一条；旧数据无字段。 */
  lastPlayedAt?: number
}

interface VideoGroup {
  name: string
  collapsed: boolean
}

const VIDEO_CACHE_KEY = 'rgbbox-video-playlist-config'

interface VideoPlaylistCache {
  playlist: Array<{ id: string; name: string; group: string }>
  groups: VideoGroup[]
  playlistVisible: boolean
  // R170 filmstripVisible 字段随 R333 迁往图片工作站（rgbbox:imagesCache）后删除。
}

function loadVideoCache(): Partial<VideoPlaylistCache> {
  try {
    const raw = localStorage.getItem(VIDEO_CACHE_KEY)
    if (raw) return JSON.parse(raw)
  } catch { /* ignore */ }
  return {}
}

function saveVideoCache(cache: VideoPlaylistCache): void {
  try {
    localStorage.setItem(VIDEO_CACHE_KEY, JSON.stringify(cache))
  } catch { /* ignore */ }
}

const DEFAULT_FILTERS: FilterState = {
  brightness: 100, contrast: 100, saturate: 100, hue: 0,
  blur: 0, grayscale: 0, sepia: 0, invert: 0,
}

const RESOLUTIONS: Array<{ label: string; w: number; h: number }> = [
  { label: '640×480 (VGA)', w: 640, h: 480 },
  { label: '1280×720 (HD)', w: 1280, h: 720 },
  { label: '1920×1080 (FHD)', w: 1920, h: 1080 },
  { label: '2560×1440 (QHD)', w: 2560, h: 1440 },
  { label: '3840×2160 (4K)', w: 3840, h: 2160 },
]

const FRAME_RATES = [15, 24, 30, 60]

/** Hardware track capabilities we expose sliders for, when the camera supports them. */
const TRACK_CONTROLS = ['brightness', 'contrast', 'saturation', 'sharpness', 'zoom'] as const
type TrackControl = (typeof TRACK_CONTROLS)[number]

function filterCss(f: FilterState): string {
  return [
    `brightness(${f.brightness}%)`,
    `contrast(${f.contrast}%)`,
    `saturate(${f.saturate}%)`,
    `hue-rotate(${f.hue}deg)`,
    `blur(${f.blur}px)`,
    `grayscale(${f.grayscale}%)`,
    `sepia(${f.sepia}%)`,
    `invert(${f.invert}%)`,
  ].join(' ')
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${pad(m)}:${pad(s)}`
}


// ── Subtitle Types & Parsers ───────────────────────────────────────────────

interface SubCue {
  start: number  // seconds
  end: number    // seconds
  text: string
}

/** Strip any HTML/XML tags from subtitle lines using DOMParser for safety. */
function stripTags(input: string): string {
  try {
    const doc = new DOMParser().parseFromString(input, 'text/html')
    return doc.body.textContent ?? ''
  } catch {
    let s = input
    let prev: string
    do { prev = s; s = s.replace(/<[^>]*>/g, '') } while (s !== prev)
    return s
  }
}

/** Parse WebVTT (.vtt) subtitle text into cues. */
function parseVtt(text: string): SubCue[] {
  const cues: SubCue[] = []
  // Split on double-newline blocks
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/)
  const timeRe = /(\d+):(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d+):(\d{2}):(\d{2})[.,](\d{3})/
  for (const block of blocks) {
    const lines = block.trim().split('\n')
    const timeLine = lines.find(l => timeRe.test(l))
    if (!timeLine) continue
    const m = timeRe.exec(timeLine)
    if (!m) continue
    const toSec = (h: string, mn: string, s: string, ms: string) =>
      parseInt(h) * 3600 + parseInt(mn) * 60 + parseInt(s) + parseInt(ms) / 1000
    const start = toSec(m[1], m[2], m[3], m[4])
    const end = toSec(m[5], m[6], m[7], m[8])
    const textLines = lines.slice(lines.indexOf(timeLine) + 1)
      .filter(l => l.trim() && !/^NOTE/.test(l.trim()))
      .map(l => stripTags(l))
    const text = textLines.join('\n').trim()
    if (text) cues.push({ start, end, text })
  }
  return cues
}

/** Parse SRT subtitle text into cues. */
function parseSrt(text: string): SubCue[] {
  const cues: SubCue[] = []
  const blocks = text.replace(/\r\n/g, '\n').split(/\n{2,}/)
  const timeRe = /(\d+):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d+):(\d{2}):(\d{2})[,.](\d{3})/
  for (const block of blocks) {
    const lines = block.trim().split('\n')
    const timeLine = lines.find(l => timeRe.test(l))
    if (!timeLine) continue
    const m = timeRe.exec(timeLine)
    if (!m) continue
    const toSec = (h: string, mn: string, s: string, ms: string) =>
      parseInt(h) * 3600 + parseInt(mn) * 60 + parseInt(s) + parseInt(ms) / 1000
    const start = toSec(m[1], m[2], m[3], m[4])
    const end = toSec(m[5], m[6], m[7], m[8])
    const textLines = lines.slice(lines.indexOf(timeLine) + 1)
      .filter(l => l.trim() && !/^\d+$/.test(l.trim()))
      .map(l => stripTags(l))
    const text = textLines.join('\n').trim()
    if (text) cues.push({ start, end, text })
  }
  return cues
}

function parseSubtitle(text: string, filename: string): SubCue[] {
  if (/\.vtt$/i.test(filename)) return parseVtt(text)
  return parseSrt(text)  // default: SRT
}

// R71.8: player timestamps use the shared formatMediaTime (this local copy
// was the video-side twin of the audio view's hour-less formatter).

export function VideoStudioView({ visible = true, onReturnToVideo, ambientFrameRef, ambientGrid }: {
  /** R91.2: false while the keep-alive wrapper hides this view — capture and
   * hotkeys pause, playback continues, MiniPlayerCard takes over. */
  visible?: boolean
  onReturnToVideo?: () => void
  /** R299 video-ambient:采样帧写入处(useEngineLoop 优先消费喂给灯墙)。 */
  ambientFrameRef?: RefObject<RgbFrame | null>
  /** R299: 灯墙网格尺寸(engine 消费端校验相等才吃帧)。 */
  ambientGrid?: { columns: number; rows: number }
}): JSX.Element {
  const { t, lang } = useI18n()

  // R91.1: remember the last mode tab (camera/screen/player) across launches —
  // same pattern as rgbbox:view etc. Invalid values fall back to camera.
  const [mode, setModeState] = useState<Mode>(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('rgbbox:videoMode') : null
    return saved === 'camera' || saved === 'screen' || saved === 'player' ? saved : 'camera'
  })
  const setMode = useCallback((m: Mode) => {
    setModeState(m)
    try { localStorage.setItem('rgbbox:videoMode', m) } catch { /* storage unavailable — session-only */ }
  }, [])

  // ── Live preview ─────────────────────────────────────────────────────────
  const videoRef = useRef<HTMLVideoElement | null>(null)
  // R75.1: live preview zoom (camera / screen modes)
  const liveWrapRef = useRef<HTMLDivElement | null>(null)
  const liveZoom = usePreviewZoom(liveWrapRef)
  const streamRef = useRef<MediaStream | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [streamError, setStreamError] = useState<string | null>(null)
  const [streamInfo, setStreamInfo] = useState<string>('')

  // ── Camera ───────────────────────────────────────────────────────────────
  const [devices, setDevices] = useState<DeviceOption[]>([])
  const [deviceId, setDeviceId] = useState<string>('')
  const [resIndex, setResIndex] = useState<number>(1)
  const [fps, setFps] = useState<number>(30)
  const [mirror, setMirror] = useState<boolean>(true)
  const [trackCaps, setTrackCaps] = useState<Partial<Record<TrackControl, MediaSettingsRange>>>({})
  const [trackVals, setTrackVals] = useState<Partial<Record<TrackControl, number>>>({})

  // ── Screen capture ─────────────────────────────────────────────────────────
  const [sources, setSources] = useState<CaptureSource[]>([])
  const [sourceFilter, setSourceFilter] = useState<'all' | 'screen' | 'window'>('all')
  const [loadingSources, setLoadingSources] = useState(false)
  const [activeSourceId, setActiveSourceId] = useState<string>('')

  // ── Player ───────────────────────────────────────────────────────────────
  const playerRef = useRef<HTMLVideoElement | null>(null)
  const [playerUrl, setPlayerUrl] = useState<string>('')
  const [playerName, setPlayerName] = useState<string>('')
  const [playerRate, setPlayerRate] = useState<number>(1)
  const [playerLoop, setPlayerLoop] = useState<boolean>(false)
  // R334: 自动连播开关（ended → 播放序列下一集，跨文件夹接续）。默认开，
  // 持久化 'rgbbox:videoAutoNext'（'off' = 关，其余/无值 = 开）。
  const [autoNext, setAutoNext] = useState<boolean>(() => {
    try { return localStorage.getItem('rgbbox:videoAutoNext') !== 'off' } catch { return true }
  })
  const toggleAutoNext = useCallback(() => {
    setAutoNext((v) => {
      const next = !v
      try { localStorage.setItem('rgbbox:videoAutoNext', next ? 'on' : 'off') } catch { /* storage unavailable */ }
      return next
    })
  }, [])
  // R334: 换片后自动起播标记——选中即播 / 连播推进在此置位，新 src 落到
  // <video> 后由起播 effect 消费（见 playerUrl/usingHls 依赖的 effect）。
  const autoPlayRef = useRef(false)
  const [streamUrl, setStreamUrl] = useState<string>('')
  const [usingHls, setUsingHls] = useState<boolean>(false)
  const hlsRef = useRef<Hls | null>(null)
  const playerFileInputRef = useRef<HTMLInputElement | null>(null)
  const mediaLoaded = playerUrl !== '' || usingHls
  // R92: media:// plays cross-origin — without crossOrigin its frames taint the
  // canvas and photo/snip export dies with a SecurityError. 'anonymous' is safe:
  // the media:// handler sends Access-Control-Allow-Origin:* on every 200/206,
  // and same-origin blob: ignores it. Remote http(s) URLs keep No-CORS — forcing
  // anonymous would break playback on CORS-less stream servers (and remote
  // content stays uncapturable either way). The JSX key remount below guarantees
  // crossOrigin is set on a fresh element before its src.
  const playerCrossOrigin = playerUrl.startsWith('media://') || playerUrl.startsWith('blob:')
    ? ('anonymous' as const)
    : undefined

  // ── Player custom controls ─────────────────────────────────────────────────
  const [playerPlaying, setPlayerPlaying] = useState(false)
  const [playerCurrentTime, setPlayerCurrentTime] = useState(0)
  const [playerDuration, setPlayerDuration] = useState(0)
  const [playerVolume, setPlayerVolume] = useState(1)
  const [playerMuted, setPlayerMuted] = useState(false)
  const [playerControlsVisible, setPlayerControlsVisible] = useState(true)
  // R71.5: true while the source reports a live (non-finite) duration — the
  // seek slider is disabled and the duration label shows LIVE instead of a
  // bogus "0:00" (an Infinity max would fall back to the slider default).
  const [playerLive, setPlayerLive] = useState(false)
  const controlsHideTimerRef = useRef<number | null>(null)
  // R334: 全屏鼠标活动 → 顶部显示正在播放文件名，5s 无活动自动隐藏。
  const [playerTitleVisible, setPlayerTitleVisible] = useState(false)
  const titleTimerRef = useRef<number | null>(null)
  // R336: 换集大字横幅——自动连播/上下集切集瞬间显示将要播放的文件名
  //（上半个屏居中巨字），4s 自动消失；连续换集重置计时并更新文案。
  const [episodeBanner, setEpisodeBanner] = useState('')
  const episodeBannerTimerRef = useRef<number | null>(null)
  const revealEpisodeBanner = useCallback((name: string) => {
    setEpisodeBanner(name)
    if (episodeBannerTimerRef.current) window.clearTimeout(episodeBannerTimerRef.current)
    episodeBannerTimerRef.current = window.setTimeout(() => setEpisodeBanner(''), 4000)
  }, [])
  // R71.6: suspends timeupdate write-back while the user drags the seek slider.
  const seekDraggingRef = useRef(false)
  const playerWrapRef = useRef<HTMLDivElement | null>(null)
  // R75.1: player preview zoom
  const playerZoom = usePreviewZoom(playerWrapRef)
  const subFileInputRef = useRef<HTMLInputElement | null>(null)
  // R91.3: 电影 EQ 链（懒建图；关闭=bypass）+ 面板开关
  const audioFx = useVideoAudioEnhance(playerRef)
  const [audioPanelOpen, setAudioPanelOpen] = useState(false)
  // R93: AI 画质增强（RealESRGAN 动画超分档位①）。active 门控：非 player 模式或
  // keep-alive 隐藏时帧泵停转（hidden 态不出画面也不烧 GPU）。
  const superres = useSuperres(playerRef, { active: mode === 'player' && visible })
  const [superresPanelOpen, setSuperresPanelOpen] = useState(false)

  // ── Subtitles ─────────────────────────────────────────────────────────────
  const [subCues, setSubCues] = useState<SubCue[]>([])
  const [subFilename, setSubFilename] = useState('')
  const [currentSubText, setCurrentSubText] = useState('')

  // ── Filters / view ─────────────────────────────────────────────────────────
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS)
  const [fullscreen, setFullscreen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const studioRef = useRef<HTMLDivElement | null>(null)

  // ── Recording(R300 第一阶段:域整体迁 hooks/video/useRecorderDomain) ──────
  /** R296(M-1): 流代际令牌——stopStream 递增,异步落地流比对后决定 attach 或丢弃。 */
  const streamGenRef = useRef(0)
  // ── R299 video-ambient:预览/播放器画面 → 灯墙同步 ────────────────────────
  // 10Hz 从当前视频元素(直播 videoRef / 播放器 playerRef)drawImage 到
  // 灯墙网格尺寸的离屏 canvas(一次 drawImage 即降采样),转 RGB 写
  // ambientFrameRef——useEngineLoop 在「屏幕氛围」效果激活时优先消费,
  // 免整屏捕获。开关会话级(不持久化——离开视图应自然停)。
  const [ambientSync, setAmbientSync] = useState(false)
  useEffect(() => {
    if (!ambientSync || !visible || !ambientFrameRef || !ambientGrid) return
    const canvas = document.createElement('canvas')
    canvas.width = ambientGrid.columns
    canvas.height = ambientGrid.rows
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const timer = window.setInterval(() => {
      const el = mode === 'player' ? playerRef.current : videoRef.current
      if (!el || !el.videoWidth) return
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height)
      const frame = rgbFrameFromImageData(ctx.getImageData(0, 0, canvas.width, canvas.height), Date.now())
      if (frame) ambientFrameRef.current = frame
    }, 100)
    return () => window.clearInterval(timer)
  }, [ambientSync, visible, mode, ambientGrid, ambientFrameRef, playerRef, videoRef])

  // ── Video Playlist ──────────────────────────────────────────────────────────
  const videoCache = useMemo(() => loadVideoCache(), [])
  const [videoPlaylist, setVideoPlaylist] = useState<VideoItem[]>([])
  const [videoGroups, setVideoGroups] = useState<VideoGroup[]>(videoCache.groups || [])
  const [playlistVisible, setPlaylistVisible] = useState(videoCache.playlistVisible ?? true)
  const [currentVideoIndex, setCurrentVideoIndex] = useState(-1)
  const [videoIsRestored, setVideoIsRestored] = useState(false)
  const videoFileInputRef = useRef<HTMLInputElement | null>(null)
  const videoFolderInputRef = useRef<HTMLInputElement | null>(null)
  // R339: 播放记录区折叠态 / URL·字幕面板折叠态（持久化；URL 面板默认展开=现状）
  const [historyCollapsed, setHistoryCollapsed] = usePersistedFlag('rgbbox:videoHistoryCollapsed', false)
  const [urlPanelOpen, setUrlPanelOpen] = usePersistedFlag('rgbbox:videoUrlPanelOpen', true)
  /** R339: 正在重扫描的文件夹节点路径（刷新按钮转圈 + 禁用）。 */
  const [refreshingNodes, setRefreshingNodes] = useState<string[]>([])

  // ── R91.1: per-item playback progress (断点续播) ──────────────────────────
  // 1Hz writes go to a ref (no re-render); disk persistence rides the same
  // videoSavePaths snapshot as structural saves, throttled to 10s + flushed on
  // pause / item switch / unmount. Finished items (<5s from the end) drop out.
  const progressRef = useRef<Record<string, ProgressEntry>>({})
  const activeItemIdRef = useRef<string | null>(null)
  const pendingSeekRef = useRef<number | null>(null)
  const lastNoteRef = useRef(0)
  const lastPersistRef = useRef(0)
  const playlistRef = useRef<VideoItem[]>([])
  useEffect(() => { playlistRef.current = videoPlaylist }, [videoPlaylist])
  const [resumePrompt, setResumePrompt] = useState<{ id: string; at: number } | null>(null)

  const persistProgress = useCallback(() => {
    window.rgbbox.videoSavePaths(buildPathEntries(playlistRef.current, progressRef.current)).catch(() => { /* best-effort */ })
  }, [])

  const noteProgress = useCallback(() => {
    const el = playerRef.current
    const id = activeItemIdRef.current
    if (!el || !id) return
    const now = Date.now()
    if (now - lastNoteRef.current < 1000) return
    lastNoteRef.current = now
    if (!isFinite(el.duration) || el.duration <= 0) return
    // watched to (almost) the end — remember nothing so the next open starts fresh
    if (el.duration - el.currentTime <= 5) {
      if (progressRef.current[id]) { delete progressRef.current[id]; persistProgress() }
      return
    }
    progressRef.current[id] = { t: el.currentTime, d: el.duration, u: now }
    if (now - lastPersistRef.current > 10000) {
      lastPersistRef.current = now
      persistProgress()
    }
  }, [persistProgress])

  // Flush on teardown / app close — natural "walked away" moments.
  useEffect(() => {
    const onBeforeUnload = () => persistProgress()
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      persistProgress()
    }
  }, [persistProgress])

  // ── Video Trim / Clip ──────────────────────────────────────────────────────
  const [trimMode, setTrimMode] = useState(false)
  const [trimStart, setTrimStart] = useState(0)
  const [trimEnd, setTrimEnd] = useState(0)
  const [trimExporting, setTrimExporting] = useState(false)
  const [trimQuality, setTrimQuality] = useState<'lossless' | 'high' | 'balanced'>('high')

  const filterStyle = useMemo(() => filterCss(filters), [filters])

  // R333: 拍照/框选/标注/胶片栏编排整体迁往 ImageStudioView；editorToast 留下
  // （录制域 notify 等仍用）。
  const [editorToastMsg, setEditorToastMsg] = useState('')
  const editorToastTimerRef = useRef<number | null>(null)
  const editorToast = useCallback((msg: string) => {
    setEditorToastMsg(msg)
    if (editorToastTimerRef.current) window.clearTimeout(editorToastTimerRef.current)
    editorToastTimerRef.current = window.setTimeout(() => setEditorToastMsg(''), 2600)
  }, [])

  const rec = useRecorderDomain({
    streamRef,
    notify: editorToast,
    labels: useMemo(() => ({ saved: t('video.recSaved'), fail: t('video.recFail') }), [t]),
  })

  // ── Helpers ─────────────────────────────────────────────────────────────
  const stopStream = useCallback(() => {
    // R296(M-1): 流代际令牌——在途的 getUserMedia/getDisplayMedia 慢返回时,
    // 若期间已 stopStream/切走视图,落地流按过期代际直接停轨丢弃(否则摄像头
    // 灯常亮/捕获线程常驻——R91.2 隐私目标被异步时序击穿)。
    streamGenRef.current += 1
    if (rec.recorderRef.current && rec.recorderRef.current.state !== 'inactive') {
      try { rec.recorderRef.current.stop() } catch { /* noop */ }
    }
    streamRef.current?.getTracks().forEach((tr) => tr.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setStreaming(false)
    setStreamInfo('')
    setTrackCaps({})
    setTrackVals({})
  }, [])

  const attachStream = useCallback((stream: MediaStream, gen: number) => {
    // R296(M-1): 过期代际的流直接停轨丢弃,不 attach 不点亮 UI
    if (gen !== streamGenRef.current) {
      stream.getTracks().forEach((tr) => tr.stop())
      return
    }
    streamRef.current?.getTracks().forEach((tr) => tr.stop()) // R296(R-3): 覆盖前先停旧轨
    streamRef.current = stream
    if (videoRef.current) {
      videoRef.current.srcObject = stream
      void videoRef.current.play().catch(() => { /* autoplay may defer */ })
    }
    setStreaming(true)
    setStreamError(null)

    const track = stream.getVideoTracks()[0]
    if (track) {
      const settings = track.getSettings()
      setStreamInfo(`${settings.width ?? '?'}×${settings.height ?? '?'} · ${Math.round(settings.frameRate ?? 0)}fps`)
      // Discover adjustable hardware capabilities (Chromium-specific extensions).
      const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>
      const settingsAny = settings as unknown as Record<string, number>
      const foundCaps: Partial<Record<TrackControl, MediaSettingsRange>> = {}
      const foundVals: Partial<Record<TrackControl, number>> = {}
      for (const key of TRACK_CONTROLS) {
        const cap = caps[key] as MediaSettingsRange | undefined
        if (cap && typeof cap.min === 'number' && typeof cap.max === 'number' && cap.max > cap.min) {
          foundCaps[key] = cap
          foundVals[key] = settingsAny[key] ?? (cap.min + cap.max) / 2
        }
      }
      setTrackCaps(foundCaps)
      setTrackVals(foundVals)
    }
  }, [])

  // ── Enumerate cameras ──────────────────────────────────────────────────────
  const refreshDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices()
      const cams = all
        .filter((d) => d.kind === 'videoinput')
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }))
      setDevices(cams)
      setDeviceId((prev) => prev || cams[0]?.deviceId || '')
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  // ── Start camera ──────────────────────────────────────────────────────────
  const startCamera = useCallback(async () => {
    stopStream()
    const camGen = streamGenRef.current // R296(M-1): 捕获代际,慢返回时比对
    const res = RESOLUTIONS[resIndex]
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          width: { ideal: res.w },
          height: { ideal: res.h },
          frameRate: { ideal: fps },
        },
      })
      attachStream(stream, camGen)
      // Labels become available only after permission is granted.
      void refreshDevices()
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err))
      setStreaming(false)
    }
  }, [stopStream, resIndex, deviceId, fps, attachStream, refreshDevices])

  // Re-apply camera constraints live: when the user changes device / resolution /
  // frame-rate while the camera is already streaming, restart with the new values
  // so the selection takes effect immediately (constraints are otherwise only read
  // on the initial Start).
  const startCameraRef = useRef(startCamera)
  useEffect(() => { startCameraRef.current = startCamera }, [startCamera])
  const streamingRef = useRef(streaming)
  useEffect(() => { streamingRef.current = streaming }, [streaming])
  useEffect(() => {
    if (mode !== 'camera' || !streamingRef.current) return
    void startCameraRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resIndex, fps, deviceId])

  // ── Screen / window sources ─────────────────────────────────────────────────
  const refreshSources = useCallback(async () => {
    setLoadingSources(true)
    try {
      const list = await window.rgbbox.getCaptureSources()
      setSources(list)
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingSources(false)
    }
  }, [])

  // R290.2 snipWindowShot（按窗口句柄截图）随 R333 迁往 ImageStudioView。

  const startScreenCapture = useCallback(async (sourceId: string) => {
    stopStream()
    const capGen = streamGenRef.current // R296(M-1): 捕获代际,慢返回时比对
    setActiveSourceId(sourceId)
    setStreamError(null)
    // Preferred (modern) path: pre-select the source in the main process, then use
    // getDisplayMedia. Chromium's capturer correctly streams GPU-accelerated windows
    // (browsers, etc.) that the legacy chromeMediaSource constraint often dropped.
    try {
      await window.rgbbox.selectCaptureSource(sourceId)
      // R297: 系统声按开关请求(Windows loopback);不支持的环境整个调用会拒,
      // 由外层 catch 的 legacy 路径兜底继续(legacy 同样带开关,失败再降级)。
      const stream = await navigator.mediaDevices.getDisplayMedia(
        captureConstraintsWithAudio({ frameRate: { ideal: 60 } }, rec.recSystemAudio))
      attachStream(stream, capGen)
      return
    } catch (modernErr) {
      // R297 降级:请求系统声被拒时去掉 audio 重试一次(不等 5s legacy 超时)
      if (rec.recSystemAudio) {
        try {
          const retry = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60 } }, audio: false })
          attachStream(retry, capGen)
          editorToast(t('video.recSysAudioUnavailable'))
          return
        } catch { /* 落到 legacy 路径 */ }
      }
      // Fall back to the legacy desktop constraint if getDisplayMedia is unavailable.
      try {
        const constraints = {
          audio: rec.recSystemAudio, // R297: 系统声开关(legacy 路径同样可配)
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: sourceId,
              maxFrameRate: 60,
            },
          },
        } as unknown as MediaStreamConstraints
        const stream = await navigator.mediaDevices.getUserMedia(constraints)
        attachStream(stream, capGen)
      } catch (legacyErr) {
        const err = legacyErr ?? modernErr
        setStreamError(err instanceof Error ? err.message : String(err))
        setStreaming(false)
      }
    }
  }, [stopStream, attachStream, rec.recSystemAudio, editorToast, t])

  // ── Apply a hardware track constraint ───────────────────────────────────────
  const applyTrackControl = useCallback((key: TrackControl, value: number) => {
    setTrackVals((v) => ({ ...v, [key]: value }))
    const track = streamRef.current?.getVideoTracks()[0]
    if (!track) return
    track.applyConstraints({ advanced: [{ [key]: value }] } as unknown as MediaTrackConstraints)
      .catch(() => { /* unsupported value — ignore */ })
  }, [])

  // ── Photo capture / region snip（R75/R76 编排）随 R333 整体迁往
  //    ImageStudioView；此处只留视频域（预览/录制/播放/裁剪）。 ─────────────

  // ── Recording 域已迁 hooks/video/useRecorderDomain (R300 第一阶段) ────────

  // ── Player sources (local file + network stream) ────────────────────────────
  /** Tear down any active player source (blob URL or hls.js instance). */
  const clearPlayerSource = useCallback(() => {
    if (hlsRef.current) { hlsRef.current.destroy(); hlsRef.current = null }
    setUsingHls(false)
    // R296(R-2): 换片复位导出态——trim 的 seeked 等待若挂在旧元素上永不
    // 触发,不复位则播放/进度被 trimExporting 永久锁死(keep-alive 下仅重启可解)
    setTrimExporting(false)
    // R91.1: the outgoing item's progress was already noted 1Hz; detach tracking
    // and drop any unanswered resume prompt before the next source settles.
    activeItemIdRef.current = null
    pendingSeekRef.current = null
    setResumePrompt(null)
    setPlayerUrl((prev) => { if (prev.startsWith('blob:')) URL.revokeObjectURL(prev); return '' })
    // R71.4: everything keyed to the PREVIOUS source resets here, so opening
    // a new video never shows its time/duration, never overlays the previous
    // video's subtitles, and never keeps trim points from a longer video
    // (which corrupted exports once R70.6's watchdog capped the run).
    setPlayerPlaying(false)
    setPlayerCurrentTime(0)
    setPlayerDuration(0)
    setPlayerLive(false)
    setSubCues([])
    setSubFilename('')
    setCurrentSubText('')
    setTrimMode(false)
    setTrimStart(0)
    setTrimEnd(0)
  }, [])

  const onPlayerFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    clearPlayerSource()
    setStreamError(null)
    setCurrentVideoIndex(-1)
    autoPlayRef.current = true // R334: 选中文件即播
    setPlayerUrl(URL.createObjectURL(file))
    setPlayerName(file.name)
  }, [clearPlayerSource])

  /**
   * Load a network video stream. Direct progressive formats (mp4 / webm / ogg)
   * are bound straight to the <video> element; HLS playlists (.m3u8) are played
   * through hls.js via Media Source Extensions, which Chromium does not handle
   * natively. This covers the mainstream live / VOD streaming formats.
   */
  const loadStreamUrl = useCallback((rawUrl: string) => {
    const url = rawUrl.trim()
    if (!url) return
    clearPlayerSource()
    setStreamError(null)
    setCurrentVideoIndex(-1)
    setPlayerName(url)
    const el = playerRef.current
    const isHls = /\.m3u8(\?|#|$)/i.test(url)
    if (isHls && Hls.isSupported() && el) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: true })
      hlsRef.current = hls
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        // R296(M-3/X-4): fatal 必须翻 usingHls——否则 mediaLoaded 恒真,
        // streamError 只在空态浮层渲染=黑屏静默;实例同步 destroy 防泄漏。
        if (data.fatal) {
          setStreamError(`HLS: ${data.details}`)
          setUsingHls(false)
          hls.destroy()
          if (hlsRef.current === hls) hlsRef.current = null
        }
      })
      hls.loadSource(url)
      hls.attachMedia(el)
      void el.play().catch(() => { /* autoplay may defer */ })
      setUsingHls(true)
    } else {
      // Direct URL (mp4/webm/ogg…) or platforms with native HLS support.
      autoPlayRef.current = true // R334: 选中即播（HLS 分支本就 el.play()）
      setPlayerUrl(url)
    }
  }, [clearPlayerSource])

  // ── Mode switch: (re)load source lists ──────────────────────────────────────
  useEffect(() => {
    if (mode === 'camera') void refreshDevices()
    if (mode === 'screen') void refreshSources()
  }, [mode, refreshDevices, refreshSources])

  // R75.1: feed live video native size into the zoom hook (loadedmetadata for
  // first frame, resize for resolution changes while streaming).
  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    const onMeta = () => { if (el.videoWidth) liveZoom.setNativeSize({ w: el.videoWidth, h: el.videoHeight }) }
    el.addEventListener('loadedmetadata', onMeta)
    el.addEventListener('resize', onMeta)
    return () => {
      el.removeEventListener('loadedmetadata', onMeta)
      el.removeEventListener('resize', onMeta)
    }
  }, [mode, streaming, liveZoom.setNativeSize])

  // Stop live capture whenever we switch away from a live mode.
  const prevModeRef = useRef<Mode>('camera')
  useEffect(() => {
    if (prevModeRef.current !== mode) {
      stopStream()
      prevModeRef.current = mode
    }
  }, [mode, stopStream])

  // R91.2: keep-alive hidden — stop live capture (privacy + CPU); the player
  // keeps playing and MiniPlayerCard surfaces.
  const [miniDismissed, setMiniDismissed] = useState(false)
  useEffect(() => {
    if (visible) return
    stopStream()
  }, [visible, stopStream])
  // Dismissal is per playback session: returning to the view or a fresh play
  // re-arms the card for the next switch-away.
  useEffect(() => {
    if (visible || playerPlaying) setMiniDismissed(false)
  }, [visible, playerPlaying])

  // Player playback rate / loop
  useEffect(() => { if (playerRef.current) playerRef.current.playbackRate = playerRate }, [playerRate, playerUrl])

  // R75.1: feed player video native size into the zoom hook (per source).
  useEffect(() => {
    const el = playerRef.current
    if (!el) return
    const onMeta = () => {
      if (el.videoWidth) playerZoom.setNativeSize({ w: el.videoWidth, h: el.videoHeight })
      // R91.1: apply a pending resume position once the media is seekable
      const ps = pendingSeekRef.current
      if (ps != null) { el.currentTime = ps; pendingSeekRef.current = null }
    }
    el.addEventListener('loadedmetadata', onMeta)
    el.addEventListener('resize', onMeta)
    return () => {
      el.removeEventListener('loadedmetadata', onMeta)
      el.removeEventListener('resize', onMeta)
    }
  }, [playerUrl, usingHls, playerZoom.setNativeSize])

  // Player volume/mute sync
  useEffect(() => {
    const el = playerRef.current
    if (!el) return
    el.volume = playerVolume
    el.muted = playerMuted
  }, [playerVolume, playerMuted])

  // Player event listeners for custom controls
  useEffect(() => {
    const el = playerRef.current
    if (!el) return
    const onPlay = () => setPlayerPlaying(true)
    const onPause = () => { setPlayerPlaying(false); persistProgress() }
    const onEnded = () => {
      setPlayerPlaying(false)
      // R91.1: finished — drop this item's resume point so the next open starts fresh
      const id = activeItemIdRef.current
      if (id && progressRef.current[id]) { delete progressRef.current[id]; persistProgress() }
      // R334: 自动连播——沿播放序列推进下一可播条目（分组显示序拉平，
      // 文件夹播完自然接续下一个文件夹；开关关闭时停在片尾）。
      if (autoNext) goToAdjacentRef.current(1, { autoAdvance: true })
    }
    const onTimeUpdate = () => {
      // R71.6: while the user is dragging the seek slider, its own onChange
      // drives the position — writing el.currentTime back here made the
      // thumb snap backwards between input events.
      if (!seekDraggingRef.current) setPlayerCurrentTime(el.currentTime)
      noteProgress()
      // R71.5: a live stream reports Infinity — never let it reach the range
      // input's max (an invalid max="Infinity" falls back to 100 and pins
      // the thumb once the stream runs past that).
      setPlayerDuration(isFinite(el.duration) ? el.duration : 0)
      setPlayerLive(!isFinite(el.duration))
    }
    const onDurationChange = () => {
      setPlayerDuration(isFinite(el.duration) ? el.duration : 0)
      setPlayerLive(!isFinite(el.duration))
    }
    const onVolumeChange = () => {
      setPlayerVolume(el.volume)
      setPlayerMuted(el.muted)
    }
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    el.addEventListener('ended', onEnded)
    el.addEventListener('timeupdate', onTimeUpdate)
    el.addEventListener('durationchange', onDurationChange)
    el.addEventListener('volumechange', onVolumeChange)
    return () => {
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('ended', onEnded)
      el.removeEventListener('timeupdate', onTimeUpdate)
      el.removeEventListener('durationchange', onDurationChange)
      el.removeEventListener('volumechange', onVolumeChange)
    }
    // Re-attach when the video source changes so the element ref is fresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerUrl, usingHls, autoNext, persistProgress, noteProgress])

  // R334: 选中即播 / 连播换片——新源落到 <video> 后自动起播（autoPlayRef 在
  // playVideoItem / onPlayerFile / loadStreamUrl 置位，此处消费后即清）。
  useEffect(() => {
    if (!autoPlayRef.current) return
    if (!playerUrl && !usingHls) return
    autoPlayRef.current = false
    playerRef.current?.play().catch(() => { /* autoplay may defer */ })
  }, [playerUrl, usingHls])

  // Auto-hide player controls overlay after inactivity
  const resetControlsTimer = useCallback(() => {
    setPlayerControlsVisible(true)
    if (controlsHideTimerRef.current) window.clearTimeout(controlsHideTimerRef.current)
    if (playerPlaying) {
      controlsHideTimerRef.current = window.setTimeout(() => setPlayerControlsVisible(false), 3000)
    }
  }, [playerPlaying])

  // Show controls when paused; ARM the auto-hide when playback starts (R94:
  // starting playback via click/space armed no timer — resetControlsTimer only
  // runs on wrap mouse events, so controls + zoom bar stayed pinned forever
  // until the next mouse move).
  useEffect(() => {
    if (!playerPlaying) {
      setPlayerControlsVisible(true)
      if (controlsHideTimerRef.current) window.clearTimeout(controlsHideTimerRef.current)
    } else {
      resetControlsTimer()
    }
  }, [playerPlaying, resetControlsTimer])

  // R334: 全屏鼠标活动 → 显示正在播放文件名，5s 无活动自动隐藏；离开全屏
  // 即隐藏。`fullscreen` 状态由 fullscreenchange 驱动（播放器 wrap 或整视图
  // 原生全屏都会置真；CSS 兜底全屏同享）。
  const revealPlayerTitle = useCallback(() => {
    if (!document.fullscreenElement && !fullscreen) return
    setPlayerTitleVisible(true)
    if (titleTimerRef.current) window.clearTimeout(titleTimerRef.current)
    titleTimerRef.current = window.setTimeout(() => setPlayerTitleVisible(false), 5000)
  }, [fullscreen])
  useEffect(() => {
    if (!fullscreen) setPlayerTitleVisible(false)
  }, [fullscreen])

  // Subtitle cue activation
  useEffect(() => {
    if (subCues.length === 0) {
      setCurrentSubText('')
      return
    }
    const active = subCues.find(c => playerCurrentTime >= c.start && playerCurrentTime < c.end)
    setCurrentSubText(active?.text ?? '')
  }, [playerCurrentTime, subCues])

  // Subtitle file loading
  const handleSubFile = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setSubFilename(file.name)
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target?.result as string
      if (text) setSubCues(parseSubtitle(text, file.name))
    }
    reader.readAsText(file, 'utf-8')
    e.target.value = ''
  }, [])

  // Player seek
  const playerSeek = useCallback((time: number) => {
    const el = playerRef.current
    if (!el) return
    // R71.7: covers the three seek paths R70.6 left open (arrow keys, the
    // slider, ±10s buttons) — seeking mid-export pollutes the recording.
    if (trimExporting) return
    el.currentTime = time
    setPlayerCurrentTime(time)
  }, [trimExporting])

  // Player toggle play/pause
  const togglePlayerPlay = useCallback(() => {
    const el = playerRef.current
    if (!el) return
    // R70.6: pausing mid-trim-export would strand the export loop forever
    // (currentTime never reaches trimEnd — see exportTrimmedClip).
    if (trimExporting) return
    if (el.paused) void el.play()
    else el.pause()
  }, [trimExporting])

  // R91.1: resume-prompt actions — Continue jumps to the stored spot (already
  // pre-seeked at loadedmetadata; this covers the not-yet-loaded race), From
  // start wipes the stored progress for this item.
  const resumeContinue = useCallback(() => {
    const el = playerRef.current
    if (el && resumePrompt) el.currentTime = resumePrompt.at
    setResumePrompt(null)
    void el?.play().catch(() => { /* autoplay may defer */ })
  }, [resumePrompt])
  const resumeRestart = useCallback(() => {
    const el = playerRef.current
    if (resumePrompt && progressRef.current[resumePrompt.id]) {
      delete progressRef.current[resumePrompt.id]
      persistProgress()
    }
    if (el) el.currentTime = 0
    setResumePrompt(null)
    // R334: 选中即播语义——二选一之后无论继续还是从头都直接起播。
    el?.play().catch(() => { /* autoplay may defer */ })
  }, [resumePrompt, persistProgress])

  // Player fullscreen (just the video wrapper)
  const togglePlayerFullscreen = useCallback(() => {
    const wrap = playerWrapRef.current
    if (!wrap) return
    if (document.fullscreenElement === wrap) {
      void document.exitFullscreen().catch(() => { /* noop */ })
    } else {
      // R169: a stale free-zoom (e.g. 46% from an accidental wheel scroll)
      // used to ride into fullscreen, leaving the picture as a small rect in
      // the middle of the screen. Fullscreen means "refit to the new window" —
      // reset to fit mode; containRect then fills the screen edge-to-edge.
      playerZoom.reset()
      void wrap.requestFullscreen().catch(() => { /* noop */ })
    }
  }, [playerZoom.reset])

  // ── Player keyboard shortcuts ───────────────────────────────────────────────
  useEffect(() => {
    // R91.2: keep-alive — a hidden studio must not hijack space/arrows from
    // whatever view is on screen.
    if (mode !== 'player' || !visible) return
    const onKey = (e: KeyboardEvent) => {
      const el = playerRef.current
      if (!el) return
      // Don't steal from input elements
      // R296(R-1): 豁免补 TEXTAREA+contenteditable——标注器打字时空格被劫持
      // 触发播放暂停/箭头键乱跳(评审 R-1/X 交叉实锤)
      const tgt = e.target as HTMLElement
      if (tgt.tagName === 'INPUT' || tgt.tagName === 'SELECT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable) return
      switch (e.key) {
        case ' ': e.preventDefault(); togglePlayerPlay(); break
        case 'ArrowLeft': e.preventDefault(); playerSeek(Math.max(0, el.currentTime - 10)); break
        case 'ArrowRight': e.preventDefault(); playerSeek(Math.min(el.duration || 0, el.currentTime + 10)); break
        case 'ArrowUp': e.preventDefault(); setPlayerVolume(v => Math.min(1, v + 0.1)); break
        case 'ArrowDown': e.preventDefault(); setPlayerVolume(v => Math.max(0, v - 0.1)); break
        case 'm': case 'M': setPlayerMuted(v => !v); break
        case 'f': case 'F': togglePlayerFullscreen(); break
        // R75.3 S 截图快捷键随 R333 迁往 ImageStudioView（其舞台持有取帧源）。
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, visible, togglePlayerPlay, playerSeek, togglePlayerFullscreen])

  // R70.5: mirror the player URL so the unmount cleanup below can revoke the
  // blob: URL — the functional-setState revoke inside clearPlayerSource never
  // runs once the component is gone.
  const playerUrlRef = useRef('')
  useEffect(() => { playerUrlRef.current = playerUrl }, [playerUrl])

  // Full cleanup on unmount
  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop())
    if (hlsRef.current) hlsRef.current.destroy()
    // R70.5: App.tsx unmounts this view on every tab switch — a detached,
    // still-playing <video> keeps sounding until non-deterministic GC, and
    // the un-revoked blob: URL pins the whole video File in the URL store.
    playerRef.current?.pause()
    if (playerUrlRef.current.startsWith('blob:')) URL.revokeObjectURL(playerUrlRef.current)

    if (controlsHideTimerRef.current) window.clearTimeout(controlsHideTimerRef.current)
    if (editorToastTimerRef.current) window.clearTimeout(editorToastTimerRef.current)
    // R334: 全屏文件名 chip 的隐藏定时器
    if (titleTimerRef.current) window.clearTimeout(titleTimerRef.current)
    // R336: 换集大字横幅的隐藏定时器
    if (episodeBannerTimerRef.current) window.clearTimeout(episodeBannerTimerRef.current)
  }, [])

  // Built-in fullscreen via the native Fullscreen API on the studio container.
  // (A CSS-overlay fallback is used if requestFullscreen is unavailable/rejected.)
  const toggleFullscreen = useCallback(() => {
    const el = studioRef.current
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => { /* noop */ })
      return
    }
    if (el?.requestFullscreen) {
      el.requestFullscreen().catch(() => setFullscreen((v) => !v))
    } else {
      // No native fullscreen support — fall back to the CSS overlay.
      setFullscreen((v) => !v)
    }
  }, [])

  // ── Playlist management ────────────────────────────────────────────────────
  const addVideoFromPaths = useCallback((entries: Array<{ path: string; name: string; folder?: string }>, defaultGroup?: string) => {
    const groupName = defaultGroup || 'Default'
    const newItems: VideoItem[] = entries.map((e, i) => ({
      id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
      name: e.name,
      url: `media://local?p=${encodeURIComponent(e.path)}`,
      group: e.folder || groupName,
    }))
    if (newItems.length === 0) return
    const newGroupNames = [...new Set(newItems.map(v => v.group))]
    setVideoGroups(prev => {
      const existing = new Set(prev.map(g => g.name))
      return [...prev, ...newGroupNames.filter(n => !existing.has(n)).map(n => ({ name: n, collapsed: false }))]
    })
    setVideoPlaylist(prev => [...prev, ...newItems])
  }, [])

  const handleAddVideoFiles = useCallback(() => {
    window.rgbbox.videoOpenFiles().then(result => {
      if (result.length > 0) addVideoFromPaths(result)
    }).catch(() => {})
  }, [addVideoFromPaths])

  const handleAddVideoFolder = useCallback(() => {
    window.rgbbox.videoOpenFolder().then(result => {
      if (result.length > 0) addVideoFromPaths(result, result[0]?.folder)
    }).catch(() => {})
  }, [addVideoFromPaths])

  /** R334: opts.autoAdvance = 连播推进（静默续播不弹提示条 + 自动起播）；
   * opts.autoplay = false 显式保持暂停（R94 启动恢复专用——恢复 ≠ 选中）。
   * 默认（手动选中）：选中即播；唯一例外是带续播进度的条目——等用户在
   * 提示条上二选一后再起播。 */
  const playVideoItem = useCallback((index: number, opts?: { autoAdvance?: boolean; autoplay?: boolean }) => {
    const item = videoPlaylist[index]
    if (!item?.url) return
    clearPlayerSource()
    // R91.1: offer to resume when the stored position clears the thresholds
    activeItemIdRef.current = item.id
    const prog = progressRef.current[item.id]
    const resumable = shouldOfferResume(prog) && !!prog
    if (resumable) pendingSeekRef.current = prog!.t
    if (resumable && opts?.autoAdvance !== true) {
      setResumePrompt({ id: item.id, at: prog!.t })
    }
    // R334: 起播判定——连播推进或无续播悬念的选中即播；带提示条的选中与
    // 显式 autoplay:false（R94 恢复）保持暂停。
    autoPlayRef.current = opts?.autoplay !== false && !(resumable && opts?.autoAdvance !== true)
    setPlayerUrl(item.url)
    setPlayerName(item.name)
    setCurrentVideoIndex(index)
    // R94: remember the last playlist item played — the player restores it on
    // the next launch (paused, with the R91.1 resume prompt).
    try { localStorage.setItem('rgbbox:videoLastItem', item.id) } catch { /* storage unavailable */ }
    // R339: 起播即盖戳「上次播放」（播放记录）；R94 启动恢复（autoplay:false，
    // 恢复 ≠ 选中）不算播放。
    if (opts?.autoplay !== false) {
      setVideoPlaylist(prev => prev.map(v => (v.id === item.id ? { ...v, lastPlayedAt: Date.now() } : v)))
    }
  }, [videoPlaylist, clearPlayerSource])

  const removeVideoItem = useCallback((index: number) => {
    setVideoPlaylist(prev => {
      const next = [...prev]
      next.splice(index, 1)
      return next
    })
    if (index === currentVideoIndex) {
      clearPlayerSource()
      setCurrentVideoIndex(-1)
    } else if (index < currentVideoIndex) {
      setCurrentVideoIndex(prev => prev - 1)
    }
  }, [currentVideoIndex, clearPlayerSource])

  // R334: 删除分组级联子孙（树路径前缀 'A' 覆盖 'A/B'、'A/B/C'）。
  const removeVideoGroup = useCallback((groupName: string) => {
    const inSubtree = (g: string) => g === groupName || g.startsWith(`${groupName}/`)
    const playingItem = currentVideoIndex >= 0 ? videoPlaylist[currentVideoIndex] : null
    const playingInGroup = !!playingItem && inSubtree(playingItem.group)
    // R70.3: shift the playing index down by however many removed items sat
    // before it; playback only stops when the playing item itself is removed.
    // (The old version left a stale index that could point past the end of
    // the shrunken list, silently breaking the highlight and removeVideoItem.)
    const removedBefore = playingItem && !playingInGroup
      ? videoPlaylist.slice(0, currentVideoIndex).filter(v => inSubtree(v.group)).length
      : 0
    setVideoPlaylist(prev => prev.filter(v => !inSubtree(v.group)))
    setVideoGroups(prev => prev.filter(g => !inSubtree(g.name)))
    if (playingInGroup) {
      clearPlayerSource()
      setCurrentVideoIndex(-1)
    } else if (removedBefore > 0) {
      setCurrentVideoIndex(prev => prev - removedBefore)
    }
  }, [currentVideoIndex, videoPlaylist, clearPlayerSource])

  // R334: upsert——恢复路径在缓存非空时不补齐分组表（既有语义），树节点
  // 的折叠态查询可能落空；此处对缺失分组直接补「折叠」条目，保证任何
  // 渲染出来的节点都可折叠。
  const toggleVideoGroupCollapse = useCallback((groupName: string) => {
    setVideoGroups(prev => {
      if (!prev.some(g => g.name === groupName)) return [...prev, { name: groupName, collapsed: true }]
      return prev.map(g => g.name === groupName ? { ...g, collapsed: !g.collapsed } : g)
    })
  }, [])

  // ── R339: 刷新文件夹 / 播放记录 ─────────────────────────────────────────────
  /** 展开条目所在分组及其全部祖先（缺失的分组条目补「展开」，R334 upsert 语义）。 */
  const expandGroupChain = useCallback((group: string) => {
    const segs = group.split('/')
    const chain = segs.map((_, i) => segs.slice(0, i + 1).join('/'))
    setVideoGroups(prev => {
      const next = [...prev]
      for (const p of chain) {
        const at = next.findIndex(g => g.name === p)
        if (at === -1) next.push({ name: p, collapsed: false })
        else if (next[at].collapsed) next[at] = { ...next[at], collapsed: false }
      }
      return next
    })
  }, [])

  // 刷新 = 主进程按节点目录重扫描 → 按绝对路径合并（新文件追加、消失的标失效、
  // 回来的恢复）→ 节点内序由树构建器排序，连播序列随之跟上。
  const refreshVideoFolder = useCallback(async (node: PlaylistTreeNode) => {
    const dir = resolveNodeDirectory(playlistRef.current, node)
    if (!dir) { editorToast(t('video.playlist.refreshUnavailable')); return }
    setRefreshingNodes(prev => (prev.includes(node.path) ? prev : [...prev, node.path]))
    try {
      const scanned = await window.rgbbox.videoRescanFolder(dir)
      if (scanned === null) { editorToast(t('video.playlist.refreshUnavailable')); return }
      const result = mergeRescannedFolder(
        playlistRef.current, node.path, scanned,
        i => `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
      )
      if (result.newGroups.length > 0) {
        setVideoGroups(prev => [
          ...prev,
          ...result.newGroups.filter(n => !prev.some(g => g.name === n)).map(n => ({ name: n, collapsed: false })),
        ])
      }
      setVideoPlaylist(result.items)
      editorToast(result.added > 0
        ? t('video.playlist.refreshAdded').replace('{count}', String(result.added))
        : t('video.playlist.refreshUpToDate'))
    } catch {
      editorToast(t('video.playlist.refreshUnavailable'))
    } finally {
      setRefreshingNodes(prev => prev.filter(p => p !== node.path))
    }
  }, [editorToast, t])

  /** 播放记录回播：展开祖先 + 列表可见 + 手动点击语义起播 + 定位（R334 双 rAF）。 */
  const jumpToRecord = useCallback((r: PlayRecord) => {
    const item = playlistRef.current[r.index]
    if (!item || item.id !== r.itemId) return
    expandGroupChain(item.group)
    setPlaylistVisible(true)
    playVideoItem(r.index)
    setMode('player')
    requestAnimationFrame(() => requestAnimationFrame(() => {
      playlistScrollRef.current
        ?.querySelector('.audio-track-item.active')
        ?.scrollIntoView({ block: 'center' })
    }))
  }, [expandGroupChain, playVideoItem, setMode])

  // ── R334: 播放列表树 + 播放序列导航（树形展示 / 自动连播 / 上下集共用） ──
  // 树 = 条目 group 按 '/' 切层（主进程递归扫描产出 '根/子夹' 路径）；序列 =
  // 树先序拉平（节点直接条目 → 子节点），文件夹节点播完自然接续下一个
  // 文件夹的第一个条目；missing / 无 url 条目被跳过（R317d 不阻断链）。
  const playlistTree = useMemo(() => buildPlaylistTree(videoPlaylist), [videoPlaylist])
  const playbackOrder = useMemo(() => flattenTreeOrder(playlistTree), [playlistTree])
  // R339: 每个文件夹一条「上次播放」记录（时间倒序）
  const playRecords = useMemo(() => buildPlayRecords(videoPlaylist), [videoPlaylist])
  const isPlayableIndex = useCallback(
    (i: number) => !!videoPlaylist[i]?.url && !videoPlaylist[i].missing,
    [videoPlaylist],
  )
  const nextPlayableIndex = stepPlayableIndex(playbackOrder, currentVideoIndex, 1, isPlayableIndex)
  const prevPlayableIndex = stepPlayableIndex(playbackOrder, currentVideoIndex, -1, isPlayableIndex)
  const goToAdjacent = useCallback((dir: 1 | -1, opts?: { autoAdvance?: boolean }) => {
    const idx = stepPlayableIndex(playbackOrder, currentVideoIndex, dir, isPlayableIndex)
    if (idx >= 0) {
      // R336: 换集瞬间先弹「将要播放」的大字横幅（手动点列表不弹——点击对象
      // 即所见名称，且带续播进度的条目另有 R91.1 提示条）。
      revealEpisodeBanner(videoPlaylist[idx].name)
      playVideoItem(idx, opts)
    }
  }, [playbackOrder, currentVideoIndex, isPlayableIndex, playVideoItem, revealEpisodeBanner])
  // onEnded 的监听 effect 按源绑定（不随序列/索引重绑），经 ref 取最新导航。
  const goToAdjacentRef = useRef(goToAdjacent)
  useEffect(() => { goToAdjacentRef.current = goToAdjacent }, [goToAdjacent])

  // ── R334: 打开播放列表自动定位正在播放条目 ─────────────────────────────────
  // 闭合→展开瞬间：展开其所在分组并滚动到可见（居中）。仅打开瞬间定位，
  // 列表开着时切集不抢用户的滚动位。
  const playlistScrollRef = useRef<HTMLDivElement | null>(null)
  const prevPlaylistVisibleRef = useRef(playlistVisible)
  useEffect(() => {
    const wasVisible = prevPlaylistVisibleRef.current
    prevPlaylistVisibleRef.current = playlistVisible
    if (!playlistVisible || wasVisible || currentVideoIndex < 0) return
    const item = playlistRef.current[currentVideoIndex]
    if (!item) return
    // 展开条目所在分组及其全部祖先（树路径前缀），条目才可见
    setVideoGroups(prev => prev.map(g => (
      g.collapsed && (item.group === g.name || item.group.startsWith(`${g.name}/`))
        ? { ...g, collapsed: false }
        : g
    )))
    const locate = () => {
      playlistScrollRef.current
        ?.querySelector('.audio-track-item.active')
        ?.scrollIntoView({ block: 'center' })
    }
    // setState 更新器在 effect 体之后才执行（React 批处理）——统一等两帧
    // 再定位：展开提交与「本就展开」两种情形都被覆盖。
    requestAnimationFrame(() => requestAnimationFrame(locate))
  }, [playlistVisible, currentVideoIndex])

  // ── Trim / Clip ────────────────────────────────────────────────────────────
  const setTrimPoint = useCallback((which: 'start' | 'end') => {
    const el = playerRef.current
    if (!el) return
    if (which === 'start') setTrimStart(el.currentTime)
    else setTrimEnd(el.currentTime)
    if (!trimMode) setTrimMode(true)
  }, [trimMode])

  const exportTrimmedClip = useCallback(async () => {
    const el = playerRef.current
    if (!el || !mediaLoaded) return
    const start = Math.min(trimStart, trimEnd)
    const end = Math.max(trimStart, trimEnd)
    // R302: 应用内对话框（原 alert 英文硬编码，一并 i18n 化）
    if (end - start < 0.5) { void showAlert({ message: t('video.trimMinDuration') }); return }

    setTrimExporting(true)
    // R70.6: stop the canvas-capture tracks even if the export path throws —
    // a leaked live stream keeps the canvas "captured" forever.
    let canvasStream: MediaStream | null = null
    let watchdog = 0
    try {
      const mimeType = trimQuality === 'lossless'
        ? (MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus') ? 'video/webm;codecs=vp9,opus' : 'video/webm')
        : trimQuality === 'high'
        ? (MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' : 'video/webm')
        : 'video/webm'

      el.currentTime = start
      // R296(R-2): seeked 等待加超时+换片守卫——旧版无超时无 catch,导出中
      // 换片(clearPlayerSource)则 seeked 永不触发,trimExporting 卡死整播放器。
      await new Promise<void>((resolve, reject) => {
        const onSeeked = () => { cleanup(); resolve() }
        const onErr = () => { cleanup(); reject(new Error('seek failed')) }
        const timeout = window.setTimeout(() => { cleanup(); reject(new Error('seek timeout')) }, 5000)
        const cleanup = () => {
          window.clearTimeout(timeout)
          el.removeEventListener('seeked', onSeeked)
          el.removeEventListener('error', onErr)
        }
        el.addEventListener('seeked', onSeeked)
        el.addEventListener('error', onErr)
      }).catch(() => { throw new Error('seek aborted') })
      // Capture the video element's stream for recording
      const canvas = document.createElement('canvas')
      canvas.width = el.videoWidth || 1280
      canvas.height = el.videoHeight || 720
      const canvasCtx = canvas.getContext('2d')!
      canvasStream = canvas.captureStream(30)
      const chunks: Blob[] = []
      const recorder = new MediaRecorder(canvasStream, { mimeType })
      recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data) }
      recorder.start(100)
      await el.play()
      // Draw frames until we reach trimEnd
      let stopped = false
      // R70.6: single finish path — natural end, watchdog timeout, or any
      // future abort route all funnel through here so recorder.stop() always runs.
      const finish = (): void => {
        if (stopped) return
        stopped = true
        el.pause()
        if (recorder.state !== 'inactive') {
          try { recorder.stop() } catch { /* already inactive */ }
        }
      }
      const drawFrame = () => {
        if (stopped) return
        if (el.currentTime >= end) {
          finish()
          return
        }
        canvasCtx.drawImage(el, 0, 0, canvas.width, canvas.height)
        requestAnimationFrame(drawFrame)
      }
      // R70.6: watchdog — if playback stalls (or currentTime never reaches
      // `end` for any other reason), flush the recorder instead of wedging
      // the export button forever.
      const expectedMs = ((end - start) / Math.max(el.playbackRate, 0.25) + 5) * 1000
      watchdog = window.setTimeout(finish, expectedMs)
      drawFrame()
      await new Promise<void>(resolve => { recorder.onstop = () => resolve() })
      window.clearTimeout(watchdog)
      watchdog = 0
      const blob = new Blob(chunks, { type: mimeType || 'video/webm' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `rgbbox-clip-${Date.now()}.webm`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } finally {
      if (watchdog) window.clearTimeout(watchdog)
      canvasStream?.getTracks().forEach(tr => tr.stop())
      setTrimExporting(false)
    }
  }, [trimStart, trimEnd, trimQuality, mediaLoaded])

  // Keep local state in sync with the actual fullscreen element.
  useEffect(() => {
    const onFsChange = (): void => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  // ESC exits the CSS-overlay fullscreen fallback (native fullscreen handles ESC itself).
  useEffect(() => {
    if (!fullscreen || document.fullscreenElement) return
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setFullscreen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullscreen])

  // Persist video playlist when it changes (after restore)
  useEffect(() => {
    if (!videoIsRestored) return
    saveVideoCache({
      playlist: videoPlaylist.map(v => ({ id: v.id, name: v.name, group: v.group })),
      groups: videoGroups,
      playlistVisible,
    })
    // R91.1: media:// entries only (blob:/remote have no path), progress merged
    const pathEntries = buildPathEntries(videoPlaylist, progressRef.current)
    // R70.4: save unconditionally — skipping the empty list meant deleting
    // every video never reached disk, and the stale file resurrected them on
    // the next launch. The main-process handler overwrites unconditionally.
    window.rgbbox.videoSavePaths(pathEntries).catch(() => { /* persistence is best-effort */ })
  }, [videoIsRestored, videoPlaylist, videoGroups, playlistVisible])

  // R94: on entering the player with no active source, auto-load the last
  // played playlist item (once per app session) — the player no longer opens
  // empty after a restart. Loads paused; the R91.1 resume prompt takes it from
  // there.
  const autoRestoreAttemptedRef = useRef(false)
  useEffect(() => {
    if (mode !== 'player' || !videoIsRestored || autoRestoreAttemptedRef.current) return
    if (playerUrl || usingHls) { autoRestoreAttemptedRef.current = true; return }
    autoRestoreAttemptedRef.current = true
    let saved: string | null = null
    try { saved = localStorage.getItem('rgbbox:videoLastItem') } catch { /* ignore */ }
    if (!saved) return
    const idx = videoPlaylist.findIndex((v) => v.id === saved)
    // R317d(REVIEW_2026-10-24 R-2): 失效条目（另一台机器路径不可达）跳过自动
    // 恢复——旧行为挂载即加载死链 =「打开视频工作站即报错」；数据保留在列表。
    if (idx >= 0 && !videoPlaylist[idx].missing) playVideoItem(idx, { autoplay: false })
  }, [mode, videoIsRestored, playerUrl, usingHls, videoPlaylist, playVideoItem])

  // Restore video playlist from main process on mount
  useEffect(() => {
    let cancelled = false
    window.rgbbox.videoGetSavedPaths().then(saved => {
      if (cancelled) return
      // R91.1: fold persisted progress back in before anything can play
      progressRef.current = ingestRestoredProgress(saved)
      if (saved.length > 0) {
        const tracks: VideoItem[] = saved.map(e => ({
          id: e.id, name: e.name, group: e.group,
          url: `media://local?p=${encodeURIComponent(e.path)}`,
          missing: e.exists === false, // R317d: 跨机不可达路径标记
          ...(e.lastPlayedAt ? { lastPlayedAt: e.lastPlayedAt } : {}), // R339: 播放记录
        }))
        const groupNames = [...new Set(tracks.map(t => t.group))]
        setVideoPlaylist(prev => prev.length > 0 ? prev : tracks)
        setVideoGroups(prev => prev.length > 0 ? prev : groupNames.map(n => ({ name: n, collapsed: false })))
      }
      setVideoIsRestored(true)
    }).catch(() => setVideoIsRestored(true))
    return () => { cancelled = true }
  }, [])

  // R334: groupedVideoPlaylist（平铺分组 Map）被 playlistTree 取代（树形渲染）。

  const filteredSources = sources.filter((s) => sourceFilter === 'all' || s.type === sourceFilter)

  // R334: 树形播放列表渲染（递归；折叠态按节点完整路径存于 videoGroups）。
  // 构建器保证每个节点子树至少一个条目，无空节点分支。
  // R339: 层次改由 DOM 嵌套表达——子级包在 .video-playlist-children 容器里
  // （容器 margin + 左引导线），不再给行内联 paddingLeft（旧实现文件夹头与
  // 文件行共用 depth*12，真机呈「同级」）。含正在播放条目的文件夹标 playing
  // （刷新按钮常显 + 左侧高亮条）。
  const renderTreeNode = (node: PlaylistTreeNode, depth: number): JSX.Element => {
    const collapsed = videoGroups.find(g => g.name === node.path)?.collapsed ?? false
    const refreshing = refreshingNodes.includes(node.path)
    const playing = videoPlaylist[currentVideoIndex]
    const containsCurrent = !!playing && (playing.group === node.path || playing.group.startsWith(`${node.path}/`))
    return (
      <div
        key={node.path}
        className={`video-playlist-node${depth > 0 ? ' nested' : ''}${containsCurrent ? ' playing' : ''}`}
      >
        <div className="audio-group-header" onClick={() => toggleVideoGroupCollapse(node.path)}>
          {collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
          <Folder size={11} />
          <span className="audio-group-name">{node.name}</span>
          <span className="audio-group-count">{countTreeItems(node)}</span>
          <button
            type="button"
            className="audio-btn-icon video-playlist-refresh"
            disabled={refreshing}
            onClick={(e) => { e.stopPropagation(); void refreshVideoFolder(node) }}
            title={t('video.playlist.refresh')}
            aria-label={t('video.playlist.refresh')}
          >
            <RefreshCw size={11} className={refreshing ? 'video-spin' : undefined} />
          </button>
          <button type="button" className="audio-btn-icon" onClick={(e) => { e.stopPropagation(); removeVideoGroup(node.path) }} title={t('video.playlist.removeGroup')}>
            <Trash2 size={11} />
          </button>
        </div>
        {!collapsed && (
          <div className="video-playlist-children">
            {node.indices.map(idx => {
              const item = videoPlaylist[idx]
              return (
                <div
                  key={item.id}
                  className={`audio-track-item ${idx === currentVideoIndex ? 'active' : ''} ${item.missing ? 'missing' : ''}`}
                  onClick={() => { playVideoItem(idx); setMode('player') }}
                >
                  <span className="audio-track-name">{item.name}</span>
                  <button type="button" className="audio-btn-icon" onClick={(e) => { e.stopPropagation(); removeVideoItem(idx) }}><Trash2 size={11} /></button>
                </div>
              )
            })}
            {node.children.map(c => renderTreeNode(c, depth + 1))}
          </div>
        )}
      </div>
    )
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div ref={studioRef} className={`video-studio${fullscreen ? ' video-studio-fullscreen' : ''}`}>
      <header className="workspace-header">
        {/* R189 Q-5: topbar already shows '视频工作站' — in-view H1 dedup. */}
        <div>
          <p className="eyebrow">{t('video.eyebrow')}</p>
        </div>
        <div className="video-mode-bar">
          <button type="button" className={`video-mode-btn ${mode === 'camera' ? 'active' : ''}`} onClick={() => setMode('camera')}>
            <Camera size={15} /> {t('video.mode.camera')}
          </button>
          <button type="button" className={`video-mode-btn ${mode === 'screen' ? 'active' : ''}`} onClick={() => setMode('screen')}>
            <MonitorPlay size={15} /> {t('video.mode.screen')}
          </button>
          <button type="button" className={`video-mode-btn ${mode === 'player' ? 'active' : ''}`} onClick={() => setMode('player')}>
            <Film size={15} /> {t('video.mode.player')}
          </button>
        </div>
      </header>

      <div className="video-layout">
        {/* ── Stage ─────────────────────────────────────────────────────── */}
        <div className="video-stage">
          {mode === 'player' ? (
            /* ── Custom Player Wrapper ─────────────────────────────────── */
            <div
              ref={playerWrapRef}
              className="video-player-wrap"
              onMouseMove={() => { resetControlsTimer(); revealPlayerTitle() }}
              onMouseEnter={() => { resetControlsTimer(); revealPlayerTitle() }}
              onClick={togglePlayerPlay}
            >
              <div className="video-zoom-layer" style={playerZoom.layerStyle} onDoubleClick={playerZoom.reset}>
                <video
                  key={playerCrossOrigin ? 'cors' : 'nocors'}
                  ref={playerRef}
                  crossOrigin={playerCrossOrigin}
                  className="video-preview video-preview-rect"
                  style={{
                    filter: filterStyle,
                    left: playerZoom.contentRect.w > 0 ? playerZoom.contentRect.x : undefined,
                    top: playerZoom.contentRect.w > 0 ? playerZoom.contentRect.y : undefined,
                    width: playerZoom.contentRect.w > 0 ? playerZoom.contentRect.w : '100%',
                    height: playerZoom.contentRect.h > 0 ? playerZoom.contentRect.h : '100%',
                  }}
                  src={playerUrl || undefined}
                  loop={playerLoop}
                  playsInline
                  onError={() => {
                    // R168: a corrupt/unsupported file (media:// answers fine;
                    // the demuxer is what fails) used to die as a silent black
                    // screen — surface the MediaError through the empty-state
                    // overlay and drop the dead source.
                    const failure = describeMediaError(playerRef.current?.error ?? null)
                    if (!failure) return
                    setStreamError(formatMediaFailure(failure, t))
                    clearPlayerSource()
                  }}
                />
                {/* R93: 超分输出层——覆盖原 video 画面显示增强帧；播放/音频/灯效
                    采样仍走下面的原 video 元素（采样链路不动）。 */}
                {superres.status === 'on' && (
                  <canvas
                    ref={superres.outputCanvasRef}
                    className="video-preview-rect video-superres-canvas"
                    style={{
                      left: playerZoom.contentRect.w > 0 ? playerZoom.contentRect.x : undefined,
                      top: playerZoom.contentRect.w > 0 ? playerZoom.contentRect.y : undefined,
                      width: playerZoom.contentRect.w > 0 ? playerZoom.contentRect.w : '100%',
                      height: playerZoom.contentRect.h > 0 ? playerZoom.contentRect.h : '100%',
                    }}
                  />
                )}
              </div>

              {/* R91.3: 音频处理面板（影院/对白/夜间 + 增益）。点击不得冒泡到
                  播放器 wrap 的 togglePlayerPlay（进度条同款先例）。 */}
              {mode === 'player' && audioPanelOpen && mediaLoaded && (
                <div className="video-audio-panel" onClick={(e) => e.stopPropagation()}>
                  <div className="video-audio-presets">
                    {(Object.keys(ENHANCE_PRESETS) as EnhancePresetId[]).map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={`video-btn ${audioFx.presetId === id ? 'active' : ''}`}
                        onClick={() => audioFx.setPreset(id)}
                      >{t(`video.audio.${id}` as never)}</button>
                    ))}
                  </div>
                  <div className="video-audio-gain">
                    <span className="video-label">{t('video.audio.gain')}</span>
                    <input
                      type="range" min={-12} max={12} step={0.5}
                      value={audioFx.gainDb}
                      aria-label={t('video.audio.gain')}
                      aria-valuetext={`${audioFx.gainDb > 0 ? '+' : ''}${audioFx.gainDb.toFixed(1)}dB`}
                      onChange={(e) => audioFx.setGain(Number(e.target.value))}
                    />
                    <span className="video-audio-gain-val">{audioFx.gainDb > 0 ? '+' : ''}{audioFx.gainDb.toFixed(1)}dB</span>
                  </div>
                  {audioFx.enhanceError && (
                    <div className="video-hint video-audio-warn">
                      {audioFx.enhanceError === 'ERR_REMOTE' ? t('video.audio.remote') : t('video.audio.unavailable')}
                    </div>
                  )}
                  {/* R91.3b: AI 降噪（DTLN，语音增强——会压非语音成分，默认关） */}
                  <div className="video-audio-denoise">
                    <label className="video-audio-toggle">
                      <input
                        type="checkbox"
                        checked={audioFx.denoiseStatus === 'on'}
                        disabled={audioFx.denoiseStatus === 'downloading' || audioFx.denoiseStatus === 'starting'}
                        onChange={(e) => audioFx.toggleDenoise(e.target.checked)}
                      />
                      <span>{t('video.denoise.title')}</span>
                    </label>
                    {audioFx.denoiseStatus === 'on' && (
                      <div className="video-audio-gain">
                        <span className="video-label">{t('video.denoise.strength')}</span>
                        <input
                          type="range" min={0} max={1} step={0.05}
                          value={audioFx.denoiseStrength}
                          aria-label={t('video.denoise.strength')}
                          aria-valuetext={`${Math.round(audioFx.denoiseStrength * 100)}%`}
                          onChange={(e) => audioFx.setDenoiseStrength(Number(e.target.value))}
                        />
                        <span className="video-audio-gain-val">{Math.round(audioFx.denoiseStrength * 100)}%</span>
                      </div>
                    )}
                    {audioFx.denoiseStatus === 'downloading' && (
                      <span className="video-hint">{t('video.denoise.downloading')}</span>
                    )}
                    {audioFx.denoiseStatus === 'starting' && (
                      <span className="video-hint">{t('video.denoise.starting')}</span>
                    )}
                    {audioFx.denoiseStatus === 'error' && (
                      <span className="video-hint video-audio-warn">{t('video.denoise.error')}{audioFx.denoiseMessage ? ` (${audioFx.denoiseMessage})` : ''}</span>
                    )}
                    {audioFx.denoiseStatus === 'idle' && (
                      <span className="video-hint video-denoise-hint">{t('video.denoise.hint')}</span>
                    )}
                  </div>
                </div>
              )}

              {/* R93: AI 画质增强弹出面板（同音频面板先例：点击不冒泡） */}
              {mode === 'player' && superresPanelOpen && mediaLoaded && (
                <div className="video-superres-panel" onClick={(e) => e.stopPropagation()}>
                  <label className="video-audio-toggle">
                    <input
                      type="checkbox"
                      checked={superres.status === 'on'}
                      disabled={superres.status === 'downloading' || superres.status === 'starting'}
                      onChange={(e) => superres.toggle(e.target.checked)}
                    />
                    <span>{t('video.superres.title')}</span>
                  </label>
                  <div className="video-audio-gain">
                    <span className="video-label">{t('video.superres.scale')}</span>
                    <select
                      className="profile-select"
                      value={superres.scale}
                      aria-label={t('video.superres.scale')}
                      onChange={(e) => superres.setScale(Number(e.target.value) as 2 | 3 | 4)}
                    >
                      {[2, 3, 4].map((s) => <option key={s} value={s}>{s}×</option>)}
                    </select>
                  </div>
                  {superres.status === 'on' && (
                    <div className="video-superres-stats">
                      <span>{backendLabel(superres.backend ?? 'wasm')}</span>
                      <span>{superres.fps} fps</span>
                      {superres.backend === 'wasm' && (
                        <span className="video-audio-warn">{t('video.superres.cpuLimited')}</span>
                      )}
                    </div>
                  )}
                  {superres.status === 'downloading' && (
                    <span className="video-hint">
                      {t('video.superres.downloading')}{superres.progress != null ? ` ${superres.progress}%` : ''}
                    </span>
                  )}
                  {superres.status === 'starting' && (
                    <span className="video-hint">{t('video.superres.starting')}</span>
                  )}
                  {superres.status === 'error' && (
                    <span className="video-hint video-audio-warn">
                      {superres.message === 'ERR_REMOTE'
                        ? t('video.superres.remote')
                        : `${t('video.superres.error')}${superres.message ? ` (${superres.message})` : ''}`}
                    </span>
                  )}
                  {superres.status === 'idle' && (
                    <span className="video-hint video-denoise-hint">{t('video.superres.hint')}</span>
                  )}
                </div>
              )}

              {/* R91.1: 断点续播提示条（同上：点击不冒泡触发播放/暂停） */}
              {resumePrompt && (
                <div className="video-resume-bar" onClick={(e) => e.stopPropagation()}>
                  <span className="video-resume-text">
                    {t('video.resume.lastseen')} {formatMediaTime(resumePrompt.at)}
                  </span>
                  {/* R150 (review V2): the footer 打开文件 stays the view's single
                      accent primary — the transient resume CTA reads as secondary. */}
                  <button type="button" className="video-btn" onClick={resumeContinue}>{t('video.resume.continue')}</button>
                  <button type="button" className="video-btn" onClick={resumeRestart}>{t('video.resume.restart')}</button>
                </div>
              )}

              {/* Empty-state overlay */}
              {!mediaLoaded && (
                <div className="video-empty">
                  <Film size={40} />
                  <span>{streamError ? `⚠ ${streamError}` : t('video.player.empty')}</span>
                </div>
              )}

              {/* R334: 全屏鼠标活动时显示正在播放文件名（5s 自动隐藏） */}
              {playerTitleVisible && playerName && (
                <div className="video-player-title-chip" aria-hidden="true">{playerName}</div>
              )}

              {/* R336: 换集大字横幅——上半个屏居中显示将要播放的文件名（4s 自动消失） */}
              {episodeBanner && (
                <div className="video-player-episode-banner" aria-hidden="true">
                  <span className="video-player-episode-banner-text">{episodeBanner}</span>
                </div>
              )}

              {/* R75.1: zoom control bar — R94: hides with the player controls
                  (same 3s inactivity / mouse-move cadence) instead of pinning
                  over the video forever. */}
              {mediaLoaded && playerControlsVisible && (
                <PreviewZoomBar
                  percent={playerZoom.percent}
                  onZoomIn={() => playerZoom.zoomBy(1.1)}
                  onZoomOut={() => playerZoom.zoomBy(1 / 1.1)}
                  onReset={playerZoom.reset}
                  onOneToOne={playerZoom.oneToOne}
                  disabled={!mediaLoaded}
                />
              )}

              {/* Subtitle overlay (R71.4: gated on mediaLoaded so a stale last
                  line doesn't hover over the empty-state placeholder) */}
              {mediaLoaded && currentSubText && (
                <div className="video-subtitle-overlay">
                  {currentSubText.split('\n').map((line, i) => <span key={i}>{line}</span>)}
                </div>
              )}

              {/* Custom controls overlay */}
              {mediaLoaded && (
                <div className={`video-player-controls-overlay${playerControlsVisible ? ' visible' : ''}`}>
                  {/* Progress bar */}
                  <div className="video-player-progress-row" onClick={(e) => e.stopPropagation()}>
                    <span className="video-player-time">{formatMediaTime(playerCurrentTime)}</span>
                    <div className="video-player-seek-wrap">
                      <input
                        type="range"
                        className="video-player-seek"
                        min={0}
                        max={playerDuration > 0 ? playerDuration : 1}
                        step={0.1}
                        value={playerCurrentTime}
                        disabled={playerLive}
                        aria-label={t('video.player.progress')}
                        aria-valuetext={formatMediaTime(playerCurrentTime)}
                        onPointerDown={() => { seekDraggingRef.current = true }}
                        onPointerUp={() => { seekDraggingRef.current = false }}
                        onPointerCancel={() => { seekDraggingRef.current = false }}
                        onLostPointerCapture={() => { seekDraggingRef.current = false }}
                        onChange={(e) => { e.stopPropagation(); playerSeek(Number(e.target.value)) }}
                      />
                      {/* R71.7: visual trim span — also makes it obvious when
                          the points don't fit the current video. */}
                      {trimMode && trimEnd > trimStart && playerDuration > 0 && (
                        <div
                          className="video-player-trim-mark"
                          style={{
                            left: `${(trimStart / playerDuration) * 100}%`,
                            width: `${((trimEnd - trimStart) / playerDuration) * 100}%`,
                          }}
                        />
                      )}
                    </div>
                    {/* R71.5: live streams have no finite end — show LIVE instead
                        of "0:00" and keep the slider disabled. */}
                    <span className="video-player-time">{playerLive ? 'LIVE' : formatMediaTime(playerDuration)}</span>
                  </div>

                  {/* Buttons row */}
                  <div className="video-player-btn-row" onClick={(e) => e.stopPropagation()}>
                    {/* R161.2: aria-label on every icon-only control; loop also
                        exposes aria-pressed; the ±10s titles were hardcoded
                        English — localized with the same keys. */}
                    {/* R334: 上一集（与 ±10s 的 SkipBack/SkipForward 用
                        ChevronsLeft/Right 区分图标语义）。 */}
                    <button
                      type="button"
                      className="video-player-btn"
                      onClick={() => goToAdjacent(-1)}
                      disabled={prevPlayableIndex < 0}
                      title={t('video.player.prevEp')}
                      aria-label={t('video.player.prevEp')}
                    >
                      <ChevronsLeft size={14} />
                    </button>
                    <button type="button" className="video-player-btn" onClick={() => playerSeek(Math.max(0, playerCurrentTime - 10))} title={t('video.player.back10')} aria-label={t('video.player.back10')}>
                      <SkipBack size={14} />
                    </button>
                    <button type="button" className="video-player-btn" onClick={togglePlayerPlay} title={playerPlaying ? t('video.player.pause') : t('video.player.play')} aria-label={playerPlaying ? t('video.player.pause') : t('video.player.play')}>
                      {playerPlaying ? <Pause size={16} /> : <Play size={16} />}
                    </button>
                    <button type="button" className="video-player-btn" onClick={() => playerSeek(Math.min(playerDuration, playerCurrentTime + 10))} title={t('video.player.fwd10')} aria-label={t('video.player.fwd10')}>
                      <SkipForward size={14} />
                    </button>
                    {/* R334: 下一集 */}
                    <button
                      type="button"
                      className="video-player-btn"
                      onClick={() => goToAdjacent(1)}
                      disabled={nextPlayableIndex < 0}
                      title={t('video.player.nextEp')}
                      aria-label={t('video.player.nextEp')}
                    >
                      <ChevronsRight size={14} />
                    </button>
                    {/* R334: 自动连播开关（ended 沿播放序列推进下一集） */}
                    <button
                      type="button"
                      className={`video-player-btn${autoNext ? ' active' : ''}`}
                      onClick={toggleAutoNext}
                      title={t('video.player.autoNext')}
                      aria-label={t('video.player.autoNext')}
                      aria-pressed={autoNext}
                    >
                      <ListVideo size={14} />
                    </button>
                    <button
                      type="button"
                      className={`video-player-btn${playerLoop ? ' active' : ''}`}
                      onClick={() => setPlayerLoop((v) => !v)}
                      title={t('video.player.loop')}
                      aria-label={t('video.player.loop')}
                      aria-pressed={playerLoop}
                    >
                      <RefreshCw size={14} />
                    </button>
                    <button type="button" className="video-player-btn" onClick={() => setPlayerMuted(v => !v)} title={playerMuted ? t('video.player.unmute') : t('video.player.mute')} aria-label={playerMuted ? t('video.player.unmute') : t('video.player.mute')}>
                      {playerMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                    </button>
                    <input
                      type="range"
                      className="video-player-volume"
                      min={0}
                      max={1}
                      step={0.01}
                      value={playerMuted ? 0 : playerVolume}
                      title={t('video.player.volume')}
                      aria-label={t('video.player.volume')}
                      aria-valuetext={`${Math.round((playerMuted ? 0 : playerVolume) * 100)}%`}
                      onChange={(e) => { setPlayerVolume(Number(e.target.value)); setPlayerMuted(false) }}
                    />
                    <select
                      className="video-player-speed"
                      value={playerRate}
                      title={t('video.player.speed')}
                      onChange={(e) => setPlayerRate(Number(e.target.value))}
                    >
                      {[0.25, 0.5, 1, 1.5, 2, 4].map((r) => <option key={r} value={r}>{r}×</option>)}
                    </select>
                    <div className="video-player-spacer" />
                    <button type="button" className="video-player-btn" onClick={() => subFileInputRef.current?.click()} title={t('video.player.loadSub')}>
                      <FileText size={14} />
                    </button>
                    <input ref={subFileInputRef} type="file" accept=".srt,.vtt,.ass,.ssa" style={{ display: 'none' }} onChange={handleSubFile} />
                    <button type="button" className="video-player-btn" onClick={togglePlayerFullscreen} title={t('video.player.fullscreen')}>
                      <Maximize2 size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* ── Live preview (camera / screen) ────────────────────────── */
            <div className="video-preview-wrap" ref={liveWrapRef}>
              <div className="video-zoom-layer" style={liveZoom.layerStyle} onDoubleClick={liveZoom.reset}>
                <video
                  ref={videoRef}
                  className="video-preview video-preview-rect"
                  style={{
                    filter: filterStyle,
                    transform: mirror && mode === 'camera' ? 'scaleX(-1)' : undefined,
                    left: liveZoom.contentRect.w > 0 ? liveZoom.contentRect.x : undefined,
                    top: liveZoom.contentRect.w > 0 ? liveZoom.contentRect.y : undefined,
                    width: liveZoom.contentRect.w > 0 ? liveZoom.contentRect.w : '100%',
                    height: liveZoom.contentRect.h > 0 ? liveZoom.contentRect.h : '100%',
                  }}
                  autoPlay
                  playsInline
                  muted
                />
              </div>

              {/* Empty-state overlay */}
              {!streaming && (
                <div className="video-empty">
                  {mode === 'camera' ? <CameraOff size={40} /> : <Monitor size={40} />}
                  <span>{streamError ? `⚠ ${streamError}` : t('video.notLive')}</span>
                </div>
              )}

              {/* Live badges */}
              {streaming && (
                <div className="video-badges">
                  {streamInfo && <span className="video-badge">{streamInfo}</span>}
                  {rec.recording && <span className={`video-badge video-badge-rec${rec.recPaused ? ' paused' : ''}`}><Circle size={9} fill="currentColor" /> {rec.recPaused ? 'PAUSED' : 'REC'} {formatElapsed(rec.recElapsed)}</span>}
                </div>
              )}

              <button
                type="button"
                className="video-fs-btn"
                title={t(fullscreen ? 'video.exitFullscreen' : 'video.fullscreen')}
                onClick={toggleFullscreen}
              >
                {fullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              </button>

              {/* R75.1: zoom control bar */}
              {streaming && (
                <PreviewZoomBar
                  percent={liveZoom.percent}
                  onZoomIn={() => liveZoom.zoomBy(1.1)}
                  onZoomOut={() => liveZoom.zoomBy(1 / 1.1)}
                  onReset={liveZoom.reset}
                  onOneToOne={liveZoom.oneToOne}
                  disabled={!streaming}
                />
              )}
            </div>
          )}

          {/* Transport controls */}
          {/* R77.1 胶片栏 + R75.3 框选 + R76 标注编排随 R333 迁往 ImageStudioView。 */}
          <div className="video-transport">
            {mode === 'camera' && (
              <>
                {streaming ? (
                  <button type="button" className="video-btn" onClick={stopStream}><CameraOff size={15} /> {t('video.stop')}</button>
                ) : (
                  <button type="button" className="video-btn video-btn-primary" onClick={() => void startCamera()}><Camera size={15} /> {t('video.start')}</button>
                )}
                <button type="button" className={`video-btn ${mirror ? 'active' : ''}`} onClick={() => setMirror((v) => !v)} title={t('video.mirror')} aria-label={t('video.mirror')}><FlipHorizontal size={15} /></button>
              </>
            )}
            {mode === 'screen' && streaming && (
              <button type="button" className="video-btn" onClick={stopStream}><Square size={15} /> {t('video.stop')}</button>
            )}
            {mode === 'player' && (
              <>
                <button type="button" className="video-btn video-btn-primary" onClick={() => playerFileInputRef.current?.click()}><Video size={15} /> {t('video.player.open')}</button>
                {/* R91.3: 电影 EQ 弹出面板（与 R93 超分面板互斥——同位置弹出层） */}
                <button
                  type="button"
                  className={`video-btn ${audioPanelOpen ? 'active' : ''}`}
                  disabled={!mediaLoaded}
                  onClick={() => { setAudioPanelOpen((v) => !v); setSuperresPanelOpen(false) }}
                ><SlidersHorizontal size={15} /> {t('video.audio.button')}</button>
                {/* R93: AI 画质增强弹出面板 */}
                <button
                  type="button"
                  className={`video-btn ${superresPanelOpen ? 'active' : ''}`}
                  disabled={!mediaLoaded}
                  onClick={() => { setSuperresPanelOpen((v) => !v); setAudioPanelOpen(false) }}
                ><Sparkles size={15} /> {t('video.superres.button')}</button>
                {/* R298: accept 收窄——.avi/.flv/.ts Chromium 解封装器必拒(评审 08:
                    宣称与实际差距),选错文件的挫败不如不显示;mkv/mov 大多可播保留 */}
                <input ref={playerFileInputRef} type="file" accept="video/*,.mkv,.mov" style={{ display: 'none' }} onChange={onPlayerFile} />
                <input ref={videoFileInputRef} type="file" style={{ display: 'none' }} />
                <input ref={videoFolderInputRef} type="file" style={{ display: 'none' }} />
                {subFilename && (
                  <span className="video-hint video-sub-name"><FileText size={12} /> {subFilename}</span>
                )}
              </>
            )}

            {/* Universal stage buttons (live + player) — photo/snip moved to the
                Image Studio (R333); ambient + recording stay video-domain. */}
            {(streaming || (mode === 'player' && mediaLoaded)) && (
              <>
                <span className="video-transport-sep" />
                {/* R299 video-ambient:当前画面驱动灯墙(需工作台选「屏幕氛围」效果) */}
                <button type="button" className={`video-btn ${ambientSync ? 'active' : ''}`} onClick={() => setAmbientSync(v => !v)} title={t('video.ambientHint')} aria-pressed={ambientSync}><MonitorPlay size={15} /> {t('video.ambient')}</button>
                {mode !== 'player' && (
                  rec.recording
                    ? <>
                      {/* R297: 暂停/续录——暂停时冻结计时,文件时长感知暂停 */}
                      <button type="button" className="video-btn" onClick={rec.toggleRecPause} disabled={rec.recorderRef.current === null}>
                        {rec.recPaused ? <Play size={13} /> : <Pause size={13} />} {rec.recPaused ? t('video.recResume') : t('video.recPause')}
                      </button>
                      <button type="button" className="video-btn video-btn-rec" onClick={rec.stopRecording}><Square size={15} /> {t('video.recStop')}</button>
                    </>
                    : <button type="button" className="video-btn" onClick={rec.startRecording}><Circle size={13} fill="currentColor" /> {t('video.rec')}</button>
                )}
              </>
            )}
          </div>

          {/* R297 录制控制包:码率档位 + 系统声(仅直播模式;持久化 rgbbox:videoRecOpts) */}
          {mode !== 'player' && streaming && (
            <div className="video-rec-opts">
              <span className="video-rec-opts-label">{t('video.recBitrateLabel')}</span>
              <div className="video-rec-opts-tiers">
                {(Object.keys(REC_BITRATE_TIERS) as RecBitrateTier[]).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    className={`video-chip ${rec.recBitrate === tier ? 'active' : ''}`}
                    onClick={() => rec.setRecBitrate(tier)}
                    disabled={rec.recording}
                    title={t(`video.recBitrate.${tier}`)}
                  >
                    {t(`video.recBitrate.${tier}`)}
                  </button>
                ))}
              </div>
              {mode === 'screen' && (
                <label className="video-rec-opts-audio" title={t('video.recSysAudioHint')}>
                  <input
                    type="checkbox"
                    checked={rec.recSystemAudio}
                    onChange={(e) => rec.setRecSystemAudio(e.target.checked)}
                    disabled={rec.recording}
                  />
                  {t('video.recSysAudio')}
                </label>
              )}
            </div>
          )}


          {/* R76 in-place annotator 挂载随 R333 迁往 ImageStudioView（组件文件不动）。 */}
        </div>

        {/* ── Inspector ─────────────────────────────────────────────────── */}
        <aside className="video-inspector">
          {mode === 'camera' && (
            <section className="video-panel">
              <h3 className="video-panel-title">{t('video.cameraSettings')}</h3>
              <label className="video-field-label">{t('video.device')}</label>
              <div className="video-row">
                <select className="profile-select" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                  {devices.length === 0 && <option value="">{t('video.noCamera')}</option>}
                  {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                </select>
                <button type="button" className="video-btn video-btn-icon" onClick={() => void refreshDevices()} title={t('video.refresh')} aria-label={t('video.refresh')}><RefreshCw size={14} /></button>
              </div>

              <label className="video-field-label">{t('video.resolution')}</label>
              <select className="profile-select" value={resIndex} onChange={(e) => setResIndex(Number(e.target.value))}>
                {RESOLUTIONS.map((r, i) => <option key={r.label} value={i}>{r.label}</option>)}
              </select>

              <label className="video-field-label">{t('video.frameRate')}</label>
              <select className="profile-select" value={fps} onChange={(e) => setFps(Number(e.target.value))}>
                {FRAME_RATES.map((f) => <option key={f} value={f}>{f} fps</option>)}
              </select>

              {streaming && Object.keys(trackCaps).length > 0 && (
                <>
                  <h3 className="video-panel-title" style={{ marginTop: 14 }}>{t('video.hwControls')}</h3>
                  {(Object.keys(trackCaps) as TrackControl[]).map((key) => {
                    const cap = trackCaps[key]!
                    return (
                      <div key={key} className="video-slider-row">
                        <span className="video-label">{t(`video.hw.${key}` as never)}</span>
                        <input
                          type="range" min={cap.min} max={cap.max} step={cap.step || 1}
                          value={trackVals[key] ?? cap.min}
                          aria-label={t(`video.hw.${key}` as never)}
                          onChange={(e) => applyTrackControl(key, Number(e.target.value))}
                        />
                      </div>
                    )
                  })}
                </>
              )}
              {streaming && (
                <p className="video-hint">{t('video.start')} ✓ — {streamInfo}</p>
              )}
            </section>
          )}

          {mode === 'screen' && (
            <section className="video-panel">
              <div className="video-row">
                <h3 className="video-panel-title" style={{ flex: 1 }}>{t('video.sources')}</h3>
                <button type="button" className="video-btn video-btn-icon" onClick={() => void refreshSources()} title={t('video.refresh')} aria-label={t('video.refresh')}><RefreshCw size={14} /></button>
              </div>
              <div className="video-source-filter">
                {(['all', 'screen', 'window'] as const).map((f) => (
                  <button key={f} type="button" className={`video-chip ${sourceFilter === f ? 'active' : ''}`} onClick={() => setSourceFilter(f)}>
                    {f === 'screen' ? <Monitor size={12} /> : f === 'window' ? <AppWindow size={12} /> : null}
                    {t(`video.source.${f}` as never)}
                  </button>
                ))}
              </div>
              <div className="video-source-grid">
                {loadingSources && <p className="video-hint">{t('video.loadingSources')}</p>}
                {!loadingSources && filteredSources.length === 0 && <p className="video-hint">{t('video.noSources')}</p>}
                {filteredSources.map((s) => (
                  <div
                    key={s.id}
                    className={`video-source-card ${activeSourceId === s.id ? 'active' : ''}`}
                    title={s.name}
                  >
                    <button
                      type="button"
                      className="video-source-pick"
                      aria-label={s.name}
                      onClick={() => void startScreenCapture(s.id)}
                    >
                      {s.thumbnail
                        ? <img src={s.thumbnail} alt="" />
                        : <div className="video-source-thumb-empty"><Monitor size={24} /></div>}
                      <span className="video-source-name">
                        {s.appIcon && <img className="video-source-icon" src={s.appIcon} alt="" />}
                        {s.name}
                      </span>
                    </button>
                    {/* R290.2 窗口源截图按钮随 R333 迁往 ImageStudioView 源卡片。 */}
                  </div>
                ))}
              </div>
            </section>
          )}

          {mode === 'player' && (
            <>
              {/* Video Playlist — R334: 树形展示 + 面板占 inspector 主高度 */}
              <section className="video-panel video-playlist-panel">
                <div className="video-row" style={{ alignItems: 'center' }}>
                  <button
                    type="button"
                    className="video-panel-toggle"
                    onClick={() => setPlaylistVisible(v => !v)}
                    aria-expanded={playlistVisible}
                    style={{ flex: 1, textAlign: 'left', display: 'flex', alignItems: 'center', gap: 4 }}
                  >
                    {playlistVisible ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <span className="video-panel-title" style={{ flex: 1 }}>{t('video.playlist.title')}</span>
                    <span style={{ fontSize: '0.625rem', opacity: 0.5 }}>{videoPlaylist.length}</span>
                  </button>
                  <button type="button" className="video-btn video-btn-icon" onClick={handleAddVideoFiles} title={t('video.playlist.addFiles')} aria-label={t('video.playlist.addFiles')}><Plus size={13} /></button>
                  <button type="button" className="video-btn video-btn-icon" onClick={handleAddVideoFolder} title={t('video.playlist.addFolder')} aria-label={t('video.playlist.addFolder')}><FolderOpen size={13} /></button>
                </div>
                {playlistVisible && playRecords.length > 0 && (
                  /* R339: 播放记录——每个文件夹一条「上次播放」，点击回播并定位 */
                  <div className="video-play-history" data-field="video-play-history">
                    <button
                      type="button"
                      className="video-panel-toggle video-play-history-toggle"
                      onClick={() => setHistoryCollapsed(v => !v)}
                      aria-expanded={!historyCollapsed}
                    >
                      {historyCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                      <span className="video-panel-title" style={{ flex: 1, textAlign: 'left' }}>{t('video.history.title')}</span>
                      <span style={{ fontSize: '0.625rem', opacity: 0.5 }}>{playRecords.length}</span>
                    </button>
                    {!historyCollapsed && (
                      <div className="video-play-history-list">
                        {playRecords.map(r => (
                          <button
                            key={r.group}
                            type="button"
                            className={`video-play-history-item${r.missing ? ' missing' : ''}${r.index === currentVideoIndex ? ' active' : ''}`}
                            disabled={r.missing}
                            onClick={() => jumpToRecord(r)}
                            title={r.missing ? t('video.history.missing') : t('video.history.jump')}
                          >
                            <Folder size={11} />
                            <span className="video-play-history-folder">{r.folder}</span>
                            <span className="video-play-history-file">{r.name}</span>
                            <time className="video-play-history-time" dateTime={new Date(r.at).toISOString()}>
                              {formatRelativeTime(r.at, lang)}
                            </time>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {playlistVisible && (
                  <div ref={playlistScrollRef} className="video-playlist-scroll">
                    {videoPlaylist.length === 0 && <p className="video-hint">{t('video.playlist.empty')}</p>}
                    {playlistTree.map(node => renderTreeNode(node, 0))}
                  </div>
                )}
              </section>

              {/* Player URL + subtitle settings — R339: 头部可折叠（状态持久化），
                  空出的高度让给播放列表 */}
              <section className="video-panel">
                <button type="button" className="video-panel-toggle" onClick={() => setUrlPanelOpen(v => !v)} aria-expanded={urlPanelOpen}>
                  {urlPanelOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span className="video-panel-title">{t('video.player.title')}</span>
                </button>
                {urlPanelOpen && (
                  <>
                    <label className="video-field-label">{t('video.player.streamUrl')}</label>
                    <div className="video-row">
                      <input
                        className="profile-select video-url-input"
                        type="text"
                        inputMode="url"
                        spellCheck={false}
                        placeholder={t('video.player.streamPlaceholder')}
                        value={streamUrl}
                        onChange={(e) => setStreamUrl(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') loadStreamUrl(streamUrl) }}
                      />
                      <button
                        type="button"
                        className="video-btn video-btn-icon"
                        onClick={() => loadStreamUrl(streamUrl)}
                        title={t('video.player.loadUrl')}
                        disabled={!streamUrl.trim()}
                      >
                        <LinkIcon size={14} />
                      </button>
                    </div>
                    <p className="video-hint">{playerName || t('video.player.empty')}</p>
                    <p className="video-hint" style={{ opacity: 0.6 }}>{t('video.player.formats')}</p>
                    <label className="video-field-label" style={{ marginTop: 10 }}>{t('video.player.subtitle')}</label>
                    <div className="video-row">
                      <span className="video-hint" style={{ flex: 1 }}>{subFilename || t('video.player.noSub')}</span>
                      <button type="button" className="video-btn video-btn-icon" onClick={() => subFileInputRef.current?.click()} title={t('video.player.loadSub')} aria-label={t('video.player.loadSub')}>
                        <FileText size={14} />
                      </button>
                      {subCues.length > 0 && (
                        <button type="button" className="video-btn video-btn-icon" onClick={() => { setSubCues([]); setSubFilename('') }} title={t('video.player.subOff')} aria-label={t('video.player.subOff')}>
                          ×
                        </button>
                      )}
                    </div>
                  </>
                )}
              </section>

              {/* Trim / Clip — R339: 标题点击等价 scissors 开关（与其余面板同一折叠手感） */}
              {mediaLoaded && (
                <section className="video-panel">
                  <div className="video-row">
                    <button type="button" className="video-panel-toggle" onClick={() => setTrimMode(v => !v)} aria-expanded={trimMode}>
                      {trimMode ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span className="video-panel-title" style={{ textAlign: 'left' }}>{t('video.trim.title')}</span>
                    </button>
                    <button
                      type="button"
                      className={`video-btn video-btn-icon ${trimMode ? 'active' : ''}`}
                      onClick={() => setTrimMode(v => !v)}
                      title={t('video.trim.toggle')}
                    >
                      <Scissors size={14} />
                    </button>
                  </div>
                  {trimMode && (
                    <>
                      <div className="video-row" style={{ gap: 6, marginBottom: 6 }}>
                        <button type="button" className="video-btn" onClick={() => setTrimPoint('start')}>
                          {t('video.trim.setIn')} [{formatMediaTime(trimStart)}]
                        </button>
                        <button type="button" className="video-btn" onClick={() => setTrimPoint('end')}>
                          {t('video.trim.setOut')} [{formatMediaTime(trimEnd)}]
                        </button>
                      </div>
                      <div className="video-row" style={{ gap: 4, marginBottom: 6, fontSize: '0.6875rem', opacity: 0.75 }}>
                        <span>{t('video.trim.duration')}: {formatMediaTime(Math.max(0, trimEnd - trimStart))}</span>
                      </div>
                      <label className="video-field-label">{t('video.trim.quality')}</label>
                      <select
                        className="profile-select"
                        value={trimQuality}
                        onChange={(e) => setTrimQuality(e.target.value as typeof trimQuality)}
                      >
                        <option value="lossless">{t('video.trim.quality.lossless')}</option>
                        <option value="high">{t('video.trim.quality.high')}</option>
                        <option value="balanced">{t('video.trim.quality.balanced')}</option>
                      </select>
                      <button
                        type="button"
                        className="video-btn video-btn-primary"
                        style={{ marginTop: 8, width: '100%' }}
                        onClick={() => void exportTrimmedClip()}
                        disabled={trimExporting || trimEnd <= trimStart}
                      >
                        <Download size={14} /> {trimExporting ? t('video.trim.exporting') : t('video.trim.export')}
                      </button>
                    </>
                  )}
                </section>
              )}
            </>
          )}

          {/* Filters apply to every mode — collapsed by default so they don't crowd the preview */}
          <section className="video-panel">
            <div className="video-row">
              <button
                type="button"
                className="video-panel-toggle"
                onClick={() => setFiltersOpen((v) => !v)}
                aria-expanded={filtersOpen}
              >
                {filtersOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="video-panel-title" style={{ flex: 1, textAlign: 'left' }}>{t('video.filters')}</span>
              </button>
              {filtersOpen && (
                <button type="button" className="video-btn video-btn-icon" onClick={() => setFilters(DEFAULT_FILTERS)} title={t('video.reset')} aria-label={t('video.reset')}><RefreshCw size={14} /></button>
              )}
            </div>
            {filtersOpen && ([
              ['brightness', 0, 200], ['contrast', 0, 200], ['saturate', 0, 300], ['hue', 0, 360],
              ['blur', 0, 20], ['grayscale', 0, 100], ['sepia', 0, 100], ['invert', 0, 100],
            ] as Array<[keyof FilterState, number, number]>).map(([key, min, max]) => (
              <div key={key} className="video-slider-row">
                <span className="video-label">{t(`video.filter.${key}` as never)}</span>
                <input
                  type="range" min={min} max={max}
                  value={filters[key]}
                  aria-label={t(`video.filter.${key}` as never)}
                  onChange={(e) => setFilters((f) => ({ ...f, [key]: Number(e.target.value) }))}
                />
              </div>
            ))}
          </section>
        </aside>
      </div>

      {editorToastMsg && <div className="video-editor-toast">{editorToastMsg}</div>}

      {/* R91.2: 悬浮迷你播放器（视图隐藏且播放器有源时接管；portal 到 body） */}
      {!visible && mode === 'player' && mediaLoaded && !miniDismissed && (
        <MiniPlayerCard
          videoRef={playerRef}
          title={playerName}
          playing={playerPlaying}
          currentTime={playerCurrentTime}
          duration={playerDuration}
          live={playerLive}
          volume={playerVolume}
          muted={playerMuted}
          onTogglePlay={togglePlayerPlay}
          onSeek={playerSeek}
          onVolume={(v) => setPlayerVolume(v)}
          onToggleMute={() => setPlayerMuted((m) => !m)}
          onReturn={onReturnToVideo ?? (() => {})}
          onClose={() => {
            playerRef.current?.pause()
            setMiniDismissed(true)
          }}
        />
      )}
    </div>
  )
}
