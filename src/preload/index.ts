import { contextBridge, ipcRenderer } from 'electron'
import { ipcChannels } from '../shared/ipc'
import { validateChatMessages } from '../shared/aiChatValidation'
import type { LanGame } from '../shared/lanProtocol'
import type { AgentEvent, AgentSendArgs, AgentSessionMeta, TtsEngineStatus, TtsModelProgress, AiChatMessage, AiChatOutcome, AiErrorHint, AiProfile, AudioAiAstResult, AudioAiStatus, AudioAiStreamTick, AudioAiVadResult, AvatarResult, CaptureEntry, CaptureProviderStatus, CaptureSource, CrashRecord, DesktopAudioSource, DisplayTopology, EngineStatus, ModelDownloadProgress, OverlayConfig, Profile, ProcessCpuSample, ProfileMeta, RgbFrame, ScreenCaptureRequest, OverlayFrameTiming, SnipPushFrame, WindowSnipResult } from '../shared/types'

export interface AudioInput {
  bass: number
  mid: number
  high: number
  beat: number
  freqBands?: number[]  // 32 log-spaced bands 20 Hz – 20 kHz, each 0..1
}


const api = {
  // R306/T16: read-only launch context — true only when main forwarded the
  // CDP diagnostic launch (gates renderer E2E seams; see main window creation)
  isE2e: process.argv.includes('--rgbbox-e2e'),
  getAppVersion: (): Promise<string> => ipcRenderer.invoke(ipcChannels.appVersion),
  getDisplayTopology: (): Promise<DisplayTopology> => ipcRenderer.invoke(ipcChannels.getDisplayTopology),
  getDefaultProfile: (): Promise<Profile> => ipcRenderer.invoke(ipcChannels.getDefaultProfile),
  saveProfile: (profile: Profile): Promise<Profile> => ipcRenderer.invoke(ipcChannels.saveProfile, profile),
  getEngineStatus: (): Promise<EngineStatus> => ipcRenderer.invoke(ipcChannels.getEngineStatus),
  setEngineRunning: (running: boolean): Promise<EngineStatus> => ipcRenderer.invoke(ipcChannels.setEngineRunning, running),
  renderPreviewFrame: (profile: Profile, audio?: AudioInput, textMasks?: Record<string, boolean[]>): Promise<RgbFrame> =>
    ipcRenderer.invoke(ipcChannels.renderPreviewFrame, profile, audio, textMasks),

  // Capture screen pixels only (no render) — used when engine runs in renderer worker
  captureScreenSample: (request: ScreenCaptureRequest): Promise<RgbFrame | null> =>
    ipcRenderer.invoke(ipcChannels.captureScreenSample, request),
  getCaptureProviderStatus: (): Promise<CaptureProviderStatus> =>
    ipcRenderer.invoke(ipcChannels.getCaptureProviderStatus),
  // R46: per-process CPU% breakdown (main/renderer/gpu-process/utility)
  getProcessCpuSamples: (): Promise<ProcessCpuSample[]> =>
    ipcRenderer.invoke(ipcChannels.getProcessCpuSamples),
  // R158.3: local-only crash records (list for the Diagnostics card; export
  // resolves to the saved path, or null when the dialog was cancelled).
  getCrashLogs: (): Promise<CrashRecord[]> =>
    ipcRenderer.invoke(ipcChannels.crashLogList),
  exportCrashLog: (fileName: string): Promise<string | null> =>
    ipcRenderer.invoke(ipcChannels.crashLogExport, fileName),
  // R46: ONLY sent by the --perf-selftest harness — asks the renderer to
  // toggle the overlay for a display through its own normal open/close path.
  onPerfSelfTestToggleOverlay: (callback: (displayId: number) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, displayId: number): void => callback(displayId)
    ipcRenderer.on(ipcChannels.perfSelfTestToggleOverlay, handler)
    return () => ipcRenderer.off(ipcChannels.perfSelfTestToggleOverlay, handler)
  },
  // R48.1: ONLY used by the --perf-selftest harness — main asks the overlay
  // window for a frame-arrival timing snapshot (carrying a requestId to
  // correlate the reply). The overlay computes stats from its onOverlayFrame
  // interval buffer, sends them back via reportPerfSelfTestTiming, then clears
  // its buffer so each scenario is measured independently.
  onPerfSelfTestCollectTiming: (callback: (requestId: number) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, requestId: number): void => callback(requestId)
    ipcRenderer.on(ipcChannels.perfSelfTestCollectOverlayTiming, handler)
    return () => ipcRenderer.off(ipcChannels.perfSelfTestCollectOverlayTiming, handler)
  },
  reportPerfSelfTestTiming: (report: OverlayFrameTiming): void =>
    ipcRenderer.send(ipcChannels.perfSelfTestOverlayTimingReport, report),

  // Push a rendered frame to any open overlay windows (fire-and-forget)
  pushFrameToOverlays: (frame: RgbFrame): void =>
    ipcRenderer.send(ipcChannels.overlayPushFrame, frame),

  // Push a rendered frame to ONE specific display overlay (linked-display mode)
  pushFrameToDisplay: (displayId: number, frame: RgbFrame): void =>
    ipcRenderer.send(ipcChannels.overlayPushFrameForDisplay, displayId, frame),

  // Multi-display overlay
  openOverlay: (displayId: number, config?: OverlayConfig): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.openOverlay, displayId, config),
  closeOverlay: (displayId: number): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.closeOverlay, displayId),
  setOverlayConfig: (displayId: number, config?: OverlayConfig): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.setOverlayConfig, displayId, config),
  getOverlayDisplayIds: (): Promise<number[]> =>
    ipcRenderer.invoke(ipcChannels.getOverlayDisplayIds),
  // R29.3 (revised): audio visualizer projector windows
  openAudioVizWindow: (displayId: number): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.openAudioVizWindow, displayId),
  closeAudioVizWindow: (displayId: number): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.closeAudioVizWindow, displayId),
  getAudioVizWindowIds: (): Promise<number[]> =>
    ipcRenderer.invoke(ipcChannels.getAudioVizWindowIds),
  // R136: hidden vision pipeline host window (data flows via BroadcastChannel)
  visionHostOpen: (): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.visionHostOpen),
  visionHostClose: (): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.visionHostClose),
  getDesktopAudioSourceId: (): Promise<string | null> =>
    ipcRenderer.invoke(ipcChannels.getDesktopAudioSourceId),
  getDesktopAudioSources: (): Promise<DesktopAudioSource[]> =>
    ipcRenderer.invoke(ipcChannels.getDesktopAudioSources),
  getCaptureSources: (types?: Array<'screen' | 'window'>): Promise<CaptureSource[]> =>
    ipcRenderer.invoke(ipcChannels.getCaptureSources, types),
  selectCaptureSource: (sourceId: string): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.selectCaptureSource, sourceId),

  onOverlayFrame: (callback: (frame: RgbFrame) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, frame: RgbFrame): void => callback(frame)
    ipcRenderer.on(ipcChannels.overlayFrame, handler)
    return () => ipcRenderer.off(ipcChannels.overlayFrame, handler)
  },

  onOverlayClosed: (callback: (displayId: number) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, displayId: number): void => callback(displayId)
    ipcRenderer.on(ipcChannels.overlayClosed, handler)
    return () => ipcRenderer.off(ipcChannels.overlayClosed, handler)
  },

  showOverlayContextMenu: (
    displayId: number,
    effects: Array<{ kind: string; label: string }>
  ): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.overlayShowContextMenu, displayId, effects),

  onOverlayEffectChanged: (callback: (kind: string | null) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, kind: string | null): void =>
      callback(kind)
    ipcRenderer.on(ipcChannels.overlayEffectChanged, handler)
    return () => ipcRenderer.off(ipcChannels.overlayEffectChanged, handler)
  },

  // Fired when a display is added, removed, or its metrics change (hotplug)
  onDisplayTopologyChanged: (callback: () => void): (() => void) => {
    const handler = (): void => callback()
    ipcRenderer.on(ipcChannels.displayTopologyChanged, handler)
    return () => ipcRenderer.off(ipcChannels.displayTopologyChanged, handler)
  },

  // R43: fired when the main window is minimized/restored/hidden/shown —
  // definitive signal from the main process (see ipc.ts for why
  // document.hidden isn't relied on for this).
  onMainWindowVisibilityChanged: (callback: (visible: boolean) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: boolean): void => callback(visible)
    ipcRenderer.on(ipcChannels.mainWindowVisibilityChanged, handler)
    return () => ipcRenderer.off(ipcChannels.mainWindowVisibilityChanged, handler)
  },

  // Power save blocker
  getPowerSaveBlock: (): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.getPowerSaveBlock),
  setPowerSaveBlock: (enable: boolean): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.setPowerSaveBlock, enable),

  // R73: OS-level scheduled shutdown (Windows-first)
  shutdownArm: (seconds: number): Promise<{ ok: boolean; armed: boolean; deadlineMs?: number; error?: string }> =>
    ipcRenderer.invoke(ipcChannels.shutdownArm, seconds),
  shutdownCancel: (): Promise<{ ok: boolean; armed: boolean; error?: string }> =>
    ipcRenderer.invoke(ipcChannels.shutdownCancel),
  shutdownStatus: (): Promise<{ armed: boolean; deadlineMs?: number }> =>
    ipcRenderer.invoke(ipcChannels.shutdownStatus),

  // R74: light-effect screensaver
  screensaverGetSettings: (): Promise<{ enabled: boolean; idleMinutes: number }> =>
    ipcRenderer.invoke(ipcChannels.screensaverGetSettings),
  screensaverSetSettings: (settings: { enabled?: boolean; idleMinutes?: number }): Promise<{ enabled: boolean; idleMinutes: number }> =>
    ipcRenderer.invoke(ipcChannels.screensaverSetSettings, settings),
  // R76: write a PNG dataURL to the OS clipboard (main-process nativeImage)
  clipboardWriteImage: (dataUrl: string): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.clipboardWriteImage, dataUrl),
  // R77: persistent capture cache
  capturesList: (): Promise<CaptureEntry[]> => ipcRenderer.invoke(ipcChannels.capturesList),
  capturesAdd: (dataUrl: string, kind: CaptureEntry['kind']): Promise<CaptureEntry | null> =>
    ipcRenderer.invoke(ipcChannels.capturesAdd, dataUrl, kind),
  /** R290.2: 按窗口句柄截图（sourceId 来自 getCaptureSources 的 window 源）。 */
  snipCaptureWindow: (sourceId: string): Promise<WindowSnipResult> =>
    ipcRenderer.invoke(ipcChannels.snipCaptureWindow, sourceId),
  capturesDelete: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.capturesDelete, id),
  capturesRead: (id: string): Promise<string | null> =>
    ipcRenderer.invoke(ipcChannels.capturesRead, id),
  capturesImport: (): Promise<CaptureEntry[]> => ipcRenderer.invoke(ipcChannels.capturesImport),
  /** R339: 在系统文件管理器中显示截图（文件缺失返回 false）。 */
  capturesReveal: (id: string): Promise<boolean> => ipcRenderer.invoke(ipcChannels.capturesReveal, id),
  // R78: clipboard text + native OCR
  clipboardWriteText: (text: string): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.clipboardWriteText, text),
  // R116: dual-format clipboard write (text + html) — structured-document copy
  clipboardWriteRich: (text: string, html: string): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.clipboardWriteRich, text, html),
  // R117: AI8 artifact cache — returns the absolute path written (or null)
  ai8SaveArtifact: (name: string, content: string): Promise<string | null> =>
    ipcRenderer.invoke(ipcChannels.ai8SaveArtifact, name, content),
  ai8ShowItemInFolder: (path: string): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.ai8ShowItemInFolder, path),
  clipboardReadText: (): Promise<string> => ipcRenderer.invoke(ipcChannels.clipboardReadText),
  ocrRecognize: (dataUrl: string): Promise<{ ok: boolean; text: string; hint?: string; engine?: 'rapid' | 'winrt' }> =>
    ipcRenderer.invoke(ipcChannels.ocrRecognize, dataUrl),
  // R80/R130: standalone global snip tool — 冻结帧由主进程推送（BGRA 原始位图，
  // 二进制 IPC 无 base64 膨胀）；渲染端绘制完成后回 ack，主进程等画面真正
  // 上屏才 show 窗口（「窗口出现 = 冻结画面就绪」）
  snipOnFrame: (callback: (frame: SnipPushFrame) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, frame: SnipPushFrame): void => callback(frame)
    ipcRenderer.on(ipcChannels.snipPushFrame, handler)
    return () => ipcRenderer.off(ipcChannels.snipPushFrame, handler)
  },
  snipAckPainted: (): void => {
    ipcRenderer.send(ipcChannels.snipFramePainted)
  },
  snipFinish: (dataUrl: string, action: 'copy' | 'save'): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.snipFinish, { dataUrl, action }),
  snipCancel: (): void => {
    ipcRenderer.send(ipcChannels.snipCancel)
  },
  // R80.12: notify main of UI language so the tray menu rebuilds to match
  setUiLocale: (l: 'zh' | 'en'): void => {
    ipcRenderer.send(ipcChannels.uiSetLocale, l)
  },
  // R224.3: push the resolved UI theme so the native window-controls strip recolors
  setTitleBarTheme: (theme: 'dark' | 'light'): void => {
    ipcRenderer.send(ipcChannels.uiSetTitleBarTheme, theme)
  },
  // R81: global snip hotkey preference
  snipGetHotkey: (): Promise<string> => ipcRenderer.invoke(ipcChannels.snipGetHotkey),
  // R333: start a global snip session from the Image Studio view
  snipStart: (): Promise<boolean> => ipcRenderer.invoke(ipcChannels.snipStart),
  snipSetHotkey: (accel: string): Promise<{ ok: boolean; hotkey: string }> =>
    ipcRenderer.invoke(ipcChannels.snipSetHotkey, accel),
  // R83: OCR AI-cleanup (OpenAI-compatible chat API)
  aiGetSettings: (): Promise<{ baseUrl: string; apiKey: string; model: string; keyUnreadable?: boolean; encryptionAvailable?: boolean }> =>
    ipcRenderer.invoke(ipcChannels.aiGetSettings),
  aiSetSettings: (cfg: { baseUrl: string; apiKey: string; model: string }): Promise<{ baseUrl: string; apiKey: string; model: string }> =>
    ipcRenderer.invoke(ipcChannels.aiSetSettings, cfg),
  aiCleanupText: (text: string): Promise<{ ok: boolean; text: string; hint?: AiErrorHint }> =>
    ipcRenderer.invoke(ipcChannels.aiCleanupText, text),
  aiTranslateText: (text: string): Promise<{ ok: boolean; text: string; hint?: AiErrorHint }> =>
    ipcRenderer.invoke(ipcChannels.aiTranslateText, text),
  // R88.2/R89.3: AI Lab — connection test (optionally against an explicit unsaved
  // profile) + multi-turn chat + named profile CRUD
  aiTestConnection: (profile?: { baseUrl: string; apiKey: string; model: string }): Promise<AiChatOutcome> =>
    ipcRenderer.invoke(ipcChannels.aiTestConnection, profile),
  aiChat: (messages: AiChatMessage[]): Promise<AiChatOutcome> => {
    const valid = validateChatMessages(messages)
    return valid === null
      ? Promise.resolve({ ok: false, text: '', hint: 'parse' as AiErrorHint, latencyMs: 0 })
      : ipcRenderer.invoke(ipcChannels.aiChat, valid)
  },
  aiGetProfiles: (): Promise<{ profiles: AiProfile[]; activeId: string; unreadableIds?: string[]; encryptionAvailable?: boolean }> =>
    ipcRenderer.invoke(ipcChannels.aiGetProfiles),
  aiSaveProfile: (profile: AiProfile): Promise<AiProfile> =>
    ipcRenderer.invoke(ipcChannels.aiSaveProfile, profile),
  aiDeleteProfile: (id: string): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.aiDeleteProfile, id),
  // R111: AI8 embedded login — resolves {ok:true, token, account} once the
  // user signs in inside the child window, {ok:false} if it was closed.
  ai8OpenLogin: (opts?: { fresh?: boolean }): Promise<{ ok: boolean; token?: string; account?: string }> =>
    ipcRenderer.invoke(ipcChannels.ai8OpenLogin, opts),
  // R121: remembered credentials — save/clear + the main-side auto sign-in
  // (the plaintext password never crosses IPC after the save)
  ai8SaveCredentials: (account: string, password: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(ipcChannels.ai8SaveCredentials, account, password),
  ai8ClearCredentials: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(ipcChannels.ai8ClearCredentials),
  ai8AutoLogin: (): Promise<{ ok: boolean; token?: string; account?: string; reason?: string }> =>
    ipcRenderer.invoke(ipcChannels.ai8AutoLogin),
  // R126: folder-batch draw — folder pick + MD reads happen main-side; the
  // image write goes back into that same (main-validated) folder
  ai8PickMdFolder: (): Promise<{ folder: string; files: { name: string; content: string }[] }> =>
    ipcRenderer.invoke(ipcChannels.ai8PickMdFolder),
  ai8SaveImageToFolder: (folder: string, fileName: string, dataUrl: string): Promise<string | null> =>
    ipcRenderer.invoke(ipcChannels.ai8SaveImageToFolder, folder, fileName, dataUrl),
  aiSetActiveProfile: (id: string): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.aiSetActiveProfile, id),
  // R90 P1: audio AI test lab (pcm = mono Float32Array @16kHz, 1–30s)
  audioAiStatus: (): Promise<AudioAiStatus> =>
    ipcRenderer.invoke(ipcChannels.audioAiStatus),
  audioAiRunVad: (pcm: Float32Array): Promise<AudioAiVadResult> =>
    ipcRenderer.invoke(ipcChannels.audioAiRunVad, pcm),
  audioAiRunAst: (pcm: Float32Array): Promise<AudioAiAstResult> =>
    ipcRenderer.invoke(ipcChannels.audioAiRunAst, pcm),
  // R90.8: streaming detection session
  audioAiStreamStart: (): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.audioAiStreamStart),
  audioAiStreamFeed: (pcm: Float32Array): Promise<AudioAiStreamTick> =>
    ipcRenderer.invoke(ipcChannels.audioAiStreamFeed, pcm),
  audioAiStreamStop: (): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.audioAiStreamStop),

  // Auto-launch at login
  getAutoLaunch: (): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.getAutoLaunch),
  setAutoLaunch: (enable: boolean): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.setAutoLaunch, enable),

  // Named profile slots
  listProfiles: (): Promise<ProfileMeta[]> =>
    ipcRenderer.invoke(ipcChannels.listProfiles),
  loadProfileById: (id: string): Promise<Profile | null> =>
    ipcRenderer.invoke(ipcChannels.loadProfileById, id),
  saveProfileAs: (profile: Profile): Promise<ProfileMeta> =>
    ipcRenderer.invoke(ipcChannels.saveProfileAs, profile),
  deleteProfile: (id: string): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.deleteProfile, id),
  exportProfileDialog: (profile: Profile): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.exportProfileDialog, profile),
  importProfileDialog: (): Promise<Profile | null> =>
    ipcRenderer.invoke(ipcChannels.importProfileDialog),

  // On-demand 3D model assets
  modelGetCachedPaths: (): Promise<Record<string, string>> =>
    ipcRenderer.invoke(ipcChannels.modelGetCachedPaths),
  modelDownload: (name: string): Promise<string> =>
    ipcRenderer.invoke(ipcChannels.modelDownload, name),
  onModelDownloadProgress: (callback: (p: ModelDownloadProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, p: ModelDownloadProgress): void => callback(p)
    ipcRenderer.on(ipcChannels.modelDownloadProgress, handler)
    return () => ipcRenderer.off(ipcChannels.modelDownloadProgress, handler)
  },

  // R91.3b: DTLN real-time denoise (inference in a utility process)
  denoiseStart: (): Promise<{ ok: boolean; missing?: string[]; message?: string }> =>
    ipcRenderer.invoke(ipcChannels.denoiseStart),
  denoiseSendFrames: (id: number, blocks: Float32Array[]): void => {
    ipcRenderer.send(ipcChannels.denoiseFrames, { id, blocks })
  },
  denoiseStop: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(ipcChannels.denoiseStop),
  onDenoiseFramesError: (callback: (payload: { id: number; message: string }) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, payload: { id: number; message: string }): void => callback(payload)
    ipcRenderer.on(ipcChannels.denoiseFramesErr, handler)
    return () => ipcRenderer.off(ipcChannels.denoiseFramesErr, handler)
  },
  onDenoiseFrames: (callback: (payload: { id: number; blocks: Float32Array[] }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { id: number; blocks: Float32Array[] }): void => callback(payload)
    ipcRenderer.on(ipcChannels.denoiseFramesOut, handler)
    return () => ipcRenderer.off(ipcChannels.denoiseFramesOut, handler)
  },

  // Audio Studio file persistence
  audioGetSavedPaths: (): Promise<Array<{ id: string; name: string; path: string; group: string }>> =>
    ipcRenderer.invoke(ipcChannels.audioGetSavedPaths),
  audioSavePaths: (paths: Array<{ id: string; name: string; path: string; group: string }>): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.audioSavePaths, paths),
  audioOpenFiles: (): Promise<Array<{ path: string; name: string }>> =>
    ipcRenderer.invoke(ipcChannels.audioOpenFiles),
  audioOpenFolder: (): Promise<Array<{ path: string; name: string; folder: string }>> =>
    ipcRenderer.invoke(ipcChannels.audioOpenFolder),

  // Video Studio file persistence
  // R91.1: entries carry optional resume progress (seconds / epoch ms)
  // R339: lastPlayedAt = epoch ms of the last time the item started playing
  // (play-history records; omitted = never played).
  // R317d: exists = main-process stat precheck (false → renderer marks missing
  // and skips auto-restore; cross-machine dead paths stay listed but silent)
  videoGetSavedPaths: (): Promise<Array<{ id: string; name: string; path: string; group: string; progress?: number; duration?: number; updatedAt?: number; lastPlayedAt?: number; exists?: boolean }>> =>
    ipcRenderer.invoke(ipcChannels.videoGetSavedPaths),
  videoSavePaths: (paths: Array<{ id: string; name: string; path: string; group: string; progress?: number; duration?: number; updatedAt?: number; lastPlayedAt?: number }>): Promise<void> =>
    ipcRenderer.invoke(ipcChannels.videoSavePaths, paths),
  videoOpenFiles: (): Promise<Array<{ path: string; name: string }>> =>
    ipcRenderer.invoke(ipcChannels.videoOpenFiles),
  videoOpenFolder: (): Promise<Array<{ path: string; name: string; folder: string }>> =>
    ipcRenderer.invoke(ipcChannels.videoOpenFolder),
  /** R339: 按绝对路径重扫描文件夹（刷新播放列表）；目录不可读返回 null。 */
  videoRescanFolder: (dir: string): Promise<Array<{ path: string; name: string; rel: string }> | null> =>
    ipcRenderer.invoke(ipcChannels.videoRescanFolder, dir),

  // ── R172: coding-agent workbench ────────────────────────────────────────────
  agentSend: (args: AgentSendArgs): Promise<{ ok: boolean; sessionId: string; error?: string }> =>
    ipcRenderer.invoke(ipcChannels.agentSend, args),
  agentCancel: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(ipcChannels.agentCancel),
  agentApprovalRespond: (id: string, decision: 'once' | 'always' | 'deny'): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(ipcChannels.agentApprovalRespond, { id, decision }),
  agentSessionsList: (): Promise<AgentSessionMeta[]> => ipcRenderer.invoke(ipcChannels.agentSessionsList),
  agentSessionLoad: (id: string): Promise<AgentEvent[]> => ipcRenderer.invoke(ipcChannels.agentSessionLoad, id),
  // R191: session lifecycle
  agentSessionRename: (id: string, title: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(ipcChannels.agentSessionRename, { id, title }),
  agentSessionDelete: (id: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(ipcChannels.agentSessionDelete, id),
  agentPickWorkspace: (): Promise<string | null> => ipcRenderer.invoke(ipcChannels.agentPickWorkspace),
  onAgentEvent: (callback: (ev: AgentEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, ev: AgentEvent): void => callback(ev)
    ipcRenderer.on(ipcChannels.agentEvent, handler)
    return () => ipcRenderer.off(ipcChannels.agentEvent, handler)
  },

  // ── R173-S2/R179: offline TTS — model panel + downloader + WAV export ───────
  ttsEngineStatus: (): Promise<TtsEngineStatus> => ipcRenderer.invoke(ipcChannels.ttsEngineStatus),
  ttsModelDownload: (paths?: string[], opts?: { piper?: boolean }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(ipcChannels.ttsModelDownload, paths, opts),
  onTtsModelProgress: (callback: (ev: TtsModelProgress) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, ev: TtsModelProgress): void => callback(ev)
    ipcRenderer.on(ipcChannels.ttsModelProgress, handler)
    return () => ipcRenderer.off(ipcChannels.ttsModelProgress, handler)
  },
  ttsSynthesize: (segments: string[], opts?: { voice?: string; zhVoice?: string; speed?: number }): Promise<{ ok: boolean; wav?: ArrayBuffer; sampleRate?: number; error?: string }> =>
    ipcRenderer.invoke(ipcChannels.ttsSynthesize, { segments, ...opts }),
  ttsExport: (segments: string[], opts?: { voice?: string; zhVoice?: string; speed?: number }): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke(ipcChannels.ttsExport, { segments, ...opts }),
  // R187: on-demand voice bin + lexicon JSON file I/O
  ttsVoiceDownload: (voice: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke(ipcChannels.ttsVoiceDownload, voice),
  voiceLexiconExport: (json: string): Promise<{ ok: boolean; path?: string; error?: string }> => ipcRenderer.invoke(ipcChannels.voiceLexiconExport, json),
  voiceLexiconImport: (): Promise<{ ok: boolean; text?: string; error?: string }> => ipcRenderer.invoke(ipcChannels.voiceLexiconImport),

  // System display list (for multi-monitor spectrum pop-out)
  getDisplays: (): Promise<Array<{ id: number; label: string; bounds: { x: number; y: number; width: number; height: number }; primary: boolean }>> =>
    ipcRenderer.invoke(ipcChannels.getDisplays),

  // R209 (FR-LN01-05): LAN 联机 —— 传输层在主进程,渲染层只经此白名单桥接入
  // 三期(FR-LN05): lanHost 透传房间类型+tetris 开局种子;welcome 回带 seed
  lanState: (): Promise<{ role: 'idle' | 'host' | 'guest'; room: { name: string; game: LanGame; port: number; seed?: number } | null; peers: number }> => ipcRenderer.invoke(ipcChannels.lanState),
  lanHost: (name: string, game: LanGame, seed?: number): Promise<{ port: number }> => ipcRenderer.invoke(ipcChannels.lanHost, name, game, seed),
  lanJoin: (ip: string, port: number): Promise<{ ok: true; game: LanGame; resume?: boolean; seq?: number; seed?: number } | { ok: false; reason: string }> => ipcRenderer.invoke(ipcChannels.lanJoin, ip, port),
  lanLeave: (): Promise<boolean> => ipcRenderer.invoke(ipcChannels.lanLeave),
  lanDiscover: (on: boolean): Promise<boolean> => ipcRenderer.invoke(ipcChannels.lanDiscover, on),
  lanCmd: (c: unknown): Promise<boolean> => ipcRenderer.invoke(ipcChannels.lanCmd, c),
  lanSnapshot: (s: unknown, h: string): Promise<boolean> => ipcRenderer.invoke(ipcChannels.lanSnapshot, s, h),
  lanSpectate: (): Promise<boolean> => ipcRenderer.invoke(ipcChannels.lanSpectate),
  onLanEvent: (callback: (e: { kind: string; detail?: unknown }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, e: { kind: string; detail?: unknown }): void => callback(e)
    ipcRenderer.on(ipcChannels.lanEvent, handler)
    return () => ipcRenderer.off(ipcChannels.lanEvent, handler)
  },

  // ── R213: 角色头像(P1–P4)——主进程落盘 128×128 PNG,渲染层读 dataURL ──
  avatarGet: (slot: number): Promise<string | null> =>
    ipcRenderer.invoke(ipcChannels.avatarGet, slot),
  avatarSet: (slot: number): Promise<AvatarResult> =>
    ipcRenderer.invoke(ipcChannels.avatarSet, slot),
  avatarClear: (slot: number): Promise<boolean> =>
    ipcRenderer.invoke(ipcChannels.avatarClear, slot),
}

contextBridge.exposeInMainWorld('rgbbox', api)

export type RgbBoxApi = typeof api

