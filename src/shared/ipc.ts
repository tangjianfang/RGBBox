export const ipcChannels = {
  appVersion: 'rgbbox:app:version',
  getDisplayTopology: 'rgbbox:system:get-display-topology',
  getDefaultProfile: 'rgbbox:profile:get-default',
  saveProfile: 'rgbbox:profile:save',
  getEngineStatus: 'rgbbox:engine:get-status',
  setEngineRunning: 'rgbbox:engine:set-running',
  renderPreviewFrame: 'rgbbox:engine:render-preview-frame',
  // Capture only the screen sample (no render); used when engine runs in renderer worker
  captureScreenSample: 'rgbbox:engine:capture-screen-sample',
  getCaptureProviderStatus: 'rgbbox:capture:get-provider-status',
  // R46: per-OS-process CPU% breakdown (main/renderer/gpu-process/utility) via
  // Electron's app.getAppMetrics() — lets CPU investigations be based on
  // which process is actually consuming CPU instead of one aggregate number.
  getProcessCpuSamples: 'rgbbox:system:get-process-cpu-samples',
  // R158.3: local-only crash visibility (uploadToServer:false crashReporter +
  // rotated uncaught-exception records under userData/logs) — list for the
  // Diagnostics card, export through a native save dialog. No network anywhere.
  crashLogList: 'rgbbox:system:crash-log-list',
  crashLogExport: 'rgbbox:system:crash-log-export',
  // R46: main → renderer push, ONLY sent by the --perf-selftest harness. Asks
  // the renderer to toggle the overlay for a display through its OWN normal
  // openOverlay()/closeOverlay() invoke + setOverlayDisplayIds() state update
  // path — calling openOverlay() directly from the main process (bypassing
  // the renderer) left the renderer's overlayDisplayIds state (and thus the
  // R42/R43 tick-loop gate) unaware an overlay existed, invalidating the
  // "minimized + overlay" self-test scenario. Never sent during normal use.
  perfSelfTestToggleOverlay: 'rgbbox:system:perf-selftest-toggle-overlay',
  // R48.1: main → overlay-renderer push, ONLY sent by the --perf-selftest
  // harness. Asks the overlay window for a snapshot of its frame-arrival
  // timing (inter-frame intervals, frames received, elapsed) collected since
  // the previous collect — the only signal that can answer "is the overlay
  // still being delivered frames at the right cadence when the main window is
  // minimized", since CPU% can't see compositor/GPU frame throttling. The
  // overlay replies via perfSelfTestOverlayTimingReport with the same
  // requestId, then clears its buffer so each scenario is measured
  // independently. Never sent during normal use.
  perfSelfTestCollectOverlayTiming: 'rgbbox:perf-selftest:collect-overlay-timing',
  // R48.1: overlay-renderer → main, fire-and-forget, ONLY sent in response to
  // a perfSelfTestCollectOverlayTiming request. Carries { requestId, stats }.
  perfSelfTestOverlayTimingReport: 'rgbbox:perf-selftest:overlay-timing-report',
  // Renderer → main: push a rendered frame to any open overlay windows (fire-and-forget)
  overlayPushFrame: 'rgbbox:overlay:push-frame',
  // Renderer → main: push a rendered frame to ONE specific display overlay (for linked-display mode)
  overlayPushFrameForDisplay: 'rgbbox:overlay:push-frame-for-display',
  // Multi-display overlay
  openOverlay: 'rgbbox:overlay:open',
  closeOverlay: 'rgbbox:overlay:close',
  setOverlayConfig: 'rgbbox:overlay:set-config',
  getOverlayDisplayIds: 'rgbbox:overlay:get-ids',
  // Overlay push channel (main → renderer, not invokable)
  overlayFrame: 'overlay:frame',
  // Overlay closed by user (main → renderer push)
  overlayClosed: 'rgbbox:overlay:closed',
  // Overlay context menu & effect switch
  overlayShowContextMenu: 'rgbbox:overlay:show-context-menu',
  overlayEffectChanged: 'rgbbox:overlay:effect-changed',
  // Power save blocker
  setPowerSaveBlock: 'rgbbox:system:set-power-save-block',
  getPowerSaveBlock: 'rgbbox:system:get-power-save-block',
  // Auto-launch at login
  getAutoLaunch: 'rgbbox:system:get-auto-launch',
  setAutoLaunch: 'rgbbox:system:set-auto-launch',
  // Desktop audio loopback source ID (for system audio capture)
  getDesktopAudioSourceId: 'rgbbox:audio:desktop-source-id',
  // All desktop audio capture sources (screens/displays)
  getDesktopAudioSources: 'rgbbox:audio:desktop-sources',
  // Screen/window/display capture sources for the Video Studio
  getCaptureSources: 'rgbbox:video:capture-sources',
  // Pre-select the capture source that the next getDisplayMedia() call should use
  selectCaptureSource: 'rgbbox:video:select-capture-source',
  // Main → renderer: display added/removed/metrics-changed (hotplug)
  displayTopologyChanged: 'rgbbox:system:display-topology-changed',
  // R43: main → renderer, fired on minimize/restore/hide/show of the main
  // window. Page Visibility API (document.hidden) turned out unreliable for
  // this after R38 disabled Chromium's occlusion/backgrounding tracking
  // (disable-backgrounding-occluded-windows) — that flag apparently also
  // stops visibilitychange from firing reliably for minimize. The main
  // process always knows this state definitively via native BrowserWindow
  // events, so it's pushed explicitly instead.
  mainWindowVisibilityChanged: 'rgbbox:system:main-window-visibility-changed',
  // Named profile management
  listProfiles: 'rgbbox:profiles:list',
  loadProfileById: 'rgbbox:profiles:load',
  saveProfileAs: 'rgbbox:profiles:save-as',
  deleteProfile: 'rgbbox:profiles:delete',
  exportProfileDialog: 'rgbbox:profiles:export-dialog',
  importProfileDialog: 'rgbbox:profiles:import-dialog',
  // On-demand 3D model asset management
  modelGetCachedPaths: 'rgbbox:models:get-cached-paths',
  modelDownload: 'rgbbox:models:download',
  modelDownloadProgress: 'rgbbox:models:download-progress',
  // R91.3b: DTLN real-time speech denoise — inference lives in a utility
  // process; the renderer's AudioWorklet relays 16k blocks through here.
  denoiseStart: 'rgbbox:denoise:start',
  denoiseFrames: 'rgbbox:denoise:frames',
  denoiseStop: 'rgbbox:denoise:stop',
  denoiseFramesOut: 'rgbbox:denoise:frames-out',
  // R310c: a FAILED batch must reach the renderer with its id — the worklet
  // resyncs its wet/dry pairing on it (a silent drop left dry permanently
  // 2 hops ahead = comb-filter skew until manual toggle)
  denoiseFramesErr: 'rgbbox:denoise:frames-err',
  // Audio Studio file persistence
  audioGetSavedPaths: 'rgbbox:audio:get-saved-paths',
  audioSavePaths: 'rgbbox:audio:save-paths',
  // Audio Studio native file/folder picker
  audioOpenFiles: 'rgbbox:audio:open-files',
  audioOpenFolder: 'rgbbox:audio:open-folder',
  // Video Studio file persistence
  videoGetSavedPaths: 'rgbbox:video:get-saved-paths',
  videoSavePaths: 'rgbbox:video:save-paths',
  // Video Studio native file/folder picker
  videoOpenFiles: 'rgbbox:video:open-files',
  videoOpenFolder: 'rgbbox:video:open-folder',
  // R339: rescan a playlist folder by absolute path (refresh while downloading)
  videoRescanFolder: 'rgbbox:video:rescan-folder',
  // System display list (for multi-monitor spectrum pop-out)
  getDisplays: 'rgbbox:system:get-displays',
  // R29.3 (revised): dedicated full-resolution "project audio visualizer to
  // display" windows — distinct from the LED overlay pipeline (openOverlay/
  // pushFrameToDisplay) so the smooth canvas animation is shown as-is instead
  // of being downsampled into a blocky LED grid.
  openAudioVizWindow: 'rgbbox:audioviz:open',
  closeAudioVizWindow: 'rgbbox:audioviz:close',
  getAudioVizWindowIds: 'rgbbox:audioviz:get-ids',
  // R136: hidden vision pipeline host window — the vision stack runs in its
  // own renderer process; the game window talks to it over a same-origin
  // BroadcastChannel ('rgbbox-vision'), these only manage the window itself.
  visionHostOpen: 'rgbbox:vision-host:open',
  visionHostClose: 'rgbbox:vision-host:close',
  // R73: OS-level scheduled shutdown (Windows `shutdown /s /t`, cancel /a)
  shutdownArm: 'rgbbox:system:shutdown-arm',
  shutdownCancel: 'rgbbox:system:shutdown-cancel',
  shutdownStatus: 'rgbbox:system:shutdown-status',
  // R74: light-effect screensaver (idle-triggered fullscreen effect windows)
  screensaverGetSettings: 'rgbbox:screensaver:get-settings',
  screensaverSetSettings: 'rgbbox:screensaver:set-settings',
  // R76: native clipboard write-image (Electron clipboard, deterministic
  // replacement for renderer navigator.clipboard which failed in practice)
  clipboardWriteImage: 'rgbbox:clipboard:write-image',
  // R77: persistent capture cache (filmstrip gallery)
  capturesList: 'rgbbox:captures:list',
  capturesAdd: 'rgbbox:captures:add',
  capturesDelete: 'rgbbox:captures:delete',
  capturesRead: 'rgbbox:captures:read',
  capturesImport: 'rgbbox:captures:import',
  // R339: show a capture in the OS file manager
  capturesReveal: 'rgbbox:captures:reveal',
  // R78: clipboard text (annotator copy/paste) + native OCR
  clipboardWriteText: 'rgbbox:clipboard:write-text',
  // R116: dual-format clipboard write (text+html) for structured-document copy
  clipboardWriteRich: 'rgbbox:clipboard:write-rich',
  // R117: AI8 artifact cache — save generated docs/images locally + reveal
  ai8SaveArtifact: 'rgbbox:ai8:save-artifact',
  ai8ShowItemInFolder: 'rgbbox:ai8:show-item-in-folder',
  clipboardReadText: 'rgbbox:clipboard:read-text',
  ocrRecognize: 'rgbbox:ocr:recognize',
  // R80: standalone global snip tool (frozen-frame windows + annotator)
  // R130.3: 帧投递改主进程→渲染端推送（BGRA 原始位图，二进制 IPC）+
  // 绘制完成 ack —— 主进程等到画面真正上屏才 show 窗口
  snipPushFrame: 'rgbbox:snip:push-frame',
  snipFramePainted: 'rgbbox:snip:frame-painted',
  snipFinish: 'rgbbox:snip:finish',
  snipCancel: 'rgbbox:snip:cancel',
  // R333: renderer-side entry to start a global snip session (Image Studio
  // button) — same startSnip() the tray menu and the global hotkey call.
  snipStart: 'rgbbox:snip:start',
  // R290.2: 按窗口句柄截图——sourceId 入参（desktopCapturer 窗口源），
  // 主进程直出原生分辨率 PNG 落 captureStore；{ok,code} 出参（denied 码
  // 不堵死跨平台——macOS ScreenCaptureKit 权限拒也可表达）。
  snipCaptureWindow: 'rgbbox:snip:capture-window',
  // R80.12: renderer i18n → main (tray menu follows UI language)
  uiSetLocale: 'rgbbox:ui:set-locale',
  // R224.3: renderer → main, fire-and-forget. Pushes the resolved UI theme so
  // the main window's Window Controls Overlay (min/max/close strip) recolors
  // to match — it is created dark and would otherwise stay dark in light theme.
  uiSetTitleBarTheme: 'rgbbox:ui:set-titlebar-theme',
  // R81: global snip hotkey preference (preset whitelist)
  snipGetHotkey: 'rgbbox:snip:get-hotkey',
  snipSetHotkey: 'rgbbox:snip:set-hotkey',
  // R83: OCR AI-cleanup (settings + invoke)
  aiGetSettings: 'rgbbox:ai:get-settings',
  aiSetSettings: 'rgbbox:ai:set-settings',
  aiCleanupText: 'rgbbox:ai:cleanup-text',
  // R84: OCR text translation via the same OpenAI-compatible API
  aiTranslateText: 'rgbbox:ai:translate-text',
  aiTestConnection: 'rgbbox:ai:test-connection',
  aiChat: 'rgbbox:ai:chat',
  aiGetProfiles: 'rgbbox:ai:get-profiles',
  aiSaveProfile: 'rgbbox:ai:save-profile',
  aiDeleteProfile: 'rgbbox:ai:delete-profile',
  aiSetActiveProfile: 'rgbbox:ai:set-active-profile',
  // R111: AI8 embedded login — open the official site in a child window and
  // auto-capture the token from its localStorage once the user signs in
  ai8OpenLogin: 'rgbbox:ai8:open-login',
  // R121: remembered AI8 credentials — save/clear (safeStorage at rest) and
  // the main-side auto sign-in via the site's own POST /user/login
  ai8SaveCredentials: 'rgbbox:ai8:save-credentials',
  ai8ClearCredentials: 'rgbbox:ai8:clear-credentials',
  ai8AutoLogin: 'rgbbox:ai8:auto-login',
  // R126: folder-batch draw — pick an MD folder (dialog + top-level *.md,
  // natural sort, contents read main-side) and write generated images back
  // into that same folder (folder validated against this session's pick)
  ai8PickMdFolder: 'rgbbox:ai8:pick-md-folder',
  ai8SaveImageToFolder: 'rgbbox:ai8:save-image-to-folder',
  // R90 P1: audio AI test lab
  audioAiStatus: 'rgbbox:audio-ai:status',
  audioAiRunVad: 'rgbbox:audio-ai:run-vad',
  audioAiRunAst: 'rgbbox:audio-ai:run-ast',
  audioAiStreamStart: 'rgbbox:audio-ai:stream-start',
  audioAiStreamFeed: 'rgbbox:audio-ai:stream-feed',
  audioAiStreamStop: 'rgbbox:audio-ai:stream-stop',
  // R172: coding-agent workbench (kernel engine + approval loop)
  agentSend: 'rgbbox:agent:send',
  agentCancel: 'rgbbox:agent:cancel',
  agentApprovalRespond: 'rgbbox:agent:approval-respond',
  agentSessionsList: 'rgbbox:agent:sessions-list',
  agentSessionLoad: 'rgbbox:agent:session-load',
  agentSessionRename: 'rgbbox:agent:session-rename',
  agentSessionDelete: 'rgbbox:agent:session-delete',
  agentPickWorkspace: 'rgbbox:agent:pick-workspace',
  agentEvent: 'rgbbox:agent:event', // main -> renderer push
  // R173-S2/R179: offline TTS (Kokoro) — own downloader + WAV export
  ttsEngineStatus: 'rgbbox:tts:engine-status',
  ttsModelDownload: 'rgbbox:tts:model-download',
  ttsModelProgress: 'rgbbox:tts:model-progress', // main -> renderer push
  ttsSynthesize: 'rgbbox:tts:synthesize',
  ttsExport: 'rgbbox:tts:export',
  // R187: on-demand voice bins + lexicon JSON import/export
  ttsVoiceDownload: 'rgbbox:tts:voice-download',
  voiceLexiconExport: 'rgbbox:voice:lexicon-export',
  voiceLexiconImport: 'rgbbox:voice:lexicon-import',
  // R209: LAN 联机(FR-LN01-05)——传输层在主进程,渲染层经此桥接入
  lanState: 'rgbbox:lan:state',
  lanHost: 'rgbbox:lan:host',
  lanJoin: 'rgbbox:lan:join',
  lanLeave: 'rgbbox:lan:leave',
  lanDiscover: 'rgbbox:lan:discover',
  lanCmd: 'rgbbox:lan:cmd',
  lanSnapshot: 'rgbbox:lan:snapshot',
  lanSpectate: 'rgbbox:lan:spectate',
  // R213: 角色头像(P1-P4)——主进程 nativeImage 缩裁 128×128 PNG 落盘,渲染层读 dataURL
  avatarGet: 'rgbbox:avatar:get',
  avatarSet: 'rgbbox:avatar:set',
  avatarClear: 'rgbbox:avatar:clear',
  lanEvent: 'rgbbox:lan:event', // main -> renderer push
} as const
