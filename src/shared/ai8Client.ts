// R110: ai8.rcouyi.com API client — TS port of the reference ai8-client.mjs.
// The site sends `Access-Control-Allow-Origin: *`, so the renderer fetches it
// directly; no main-process relay and no electron/ipcRenderer contact (R5.1).
// Protocol notes (from the reference README): Authorization carries the raw
// token with NO `Bearer ` prefix; responses wrap as {code, data, msg} with
// code=0 ok, code=2 login expired, code=-2 not activated.
// R337 (2026-12-21): the API no longer lives on ai8.rcouyi.com. Since the
// site's ~2026-12-10 redeploy every /api/* path there answers 200 text/html
// (the SPA shell), which unwrap() reports as Ai8Error code=-2 — the model
// lists showed「模型列表加载失败」. The site's own bootstrap (assets/app-*.js
// served from ai8.rcouyi.com) now hands out a DCDN node as the API base;
// AI8_BASE below is that node. If the model lists die again with the same
// HTML-for-JSON symptom, re-read that bootstrap for the current node.

const AI8_BASE = 'https://api-k7m2q9x4v8n3p6r1t5w0z2b9c4d7f8g1h6j3l0s5u9y2a4e8.dou-yin.top/api'
export const AI8_APP_VERSION = '3.4.1'

export class Ai8Error extends Error {
  code: number
  data: unknown

  constructor(code: number, msg?: string, data?: unknown) {
    super(msg || `AI8 API error code=${code}`)
    this.name = 'Ai8Error'
    this.code = code
    this.data = data
  }
}

export interface Ai8Model {
  label: string
  value: string
  attr?: {
    integral?: string
    modelType?: string
    providerKey?: string
    capabilities?: { thinking?: boolean; imageInput?: boolean; stream?: boolean }
  }
}

/** R122.1: the server enforces ONE running draw task per account — a submit
 *  rejected for that reason carries「上限」/「稍后再试」in its msg. Only this
 *  error class is adoptable (bind to the running task and receive its result);
 *  e.g.「没有可用的渠道」is a server-side outage and must surface as-is. */
export function isDrawLimitError(error: unknown): boolean {
  return error instanceof Ai8Error && /上限|稍后再试/.test(error.message)
}

interface Ai8ChatTemplate {
  defModel?: string
  models: Ai8Model[]
  webSearchOpen?: boolean
}

// ── R120: draw template parsing — the live /draw/template moved its model
// list from a flat top-level `models[]` into `cms[].models[]` (grouped per
// provider), and `meta` is now null. Pure function so tests can pin both the
// live shape and the legacy flat one (kept for the e2e mock).

interface Ai8DrawModel {
  label: string
  value: string
  /** R125.1: the model's default resolution — first `area[]` option value
   *  from the live template; sent as `args:{area}` on submit (the site's
   *  frontend always ships args for cms models; a task without it can sit
   *  "running" forever server-side and hold the ONE-task-per-account slot). */
  area?: string
  /** R128: state-family models submit as `model:<platform id>` with the
   *  version riding in `args.version` (bundle: `_csp_`/`sn`/`Vr` evidence);
   *  cms models leave this unset (model IS the version value). */
  platform?: string
}

export interface Ai8DrawModelGroup {
  provider: string
  models: Ai8DrawModel[]
}

interface Ai8DrawTemplateParsed {
  groups: Ai8DrawModelGroup[]
  /** First concrete model of the first group — mirrors the site's
   * firstModel (its `_csp_` platform entry resolves to the platform's first
   * concrete model on selection). */
  defaultModel: string
}

export function parseDrawTemplate(raw: unknown): Ai8DrawTemplateParsed {
  const tmpl = (raw ?? {}) as {
    models?: { label?: string; value?: string }[]
    meta?: { defInput?: { model?: string } } | null
    cms?: { name?: string; platform?: string; models?: { label?: string; value?: string; area?: { value?: unknown }[] }[] }[]
    state?: Record<string, { o?: unknown; versions?: Record<string, unknown> }>
  }
  const pick = (m: { label?: string; value?: string; area?: { value?: unknown }[] }): Ai8DrawModel | null => {
    if (typeof m.value !== 'string' || m.value === '') return null
    const firstArea = m.area?.[0]?.value
    return {
      label: typeof m.label === 'string' && m.label !== '' ? m.label : m.value,
      value: m.value,
      ...(typeof firstArea === 'string' && firstArea !== '' ? { area: firstArea } : {}),
    }
  }
  // live shape: cms[].models[] grouped per provider (即梦/千问…)
  const groups: Ai8DrawModelGroup[] = []
  for (const provider of tmpl.cms ?? []) {
    const models = (provider.models ?? []).map(pick).filter((m): m is Ai8DrawModel => m !== null)
    if (models.length === 0) continue
    const name = typeof provider.name === 'string' && provider.name !== '' ? provider.name : provider.platform ?? ''
    groups.push({ provider: name, models })
  }
  // R128: state[] carries the PLATFORM model families (GPT-Image / Nano
  // Banana / MJ / Grok / Kling…). Non-cms platforms submit as
  // `model:<platform>` + `args:{version}`; mj/niji have no versions (the
  // site's default model is literally 'mj') and no args (params go into the
  // prompt as `--ar` etc). volc-draw ships an EMPTY versions map here — its
  // version list lives hardcoded in a site chunk (unverified → skipped).
  const PLATFORM_LABELS: Record<string, string> = {
    'google-draw': 'Google · Nano Banana',
    'openai-draw': 'OpenAI',
    mj: 'Midjourney',
    niji: 'NijiJourney',
    'xai-draw': 'xAI Grok',
    'kling-draw': '可灵 Kling',
    'qwen-draw': '通义 Qwen',
    'wan-draw': '万相 Wan',
    'minimax-draw': 'MiniMax',
    'volc-draw': '火山 Volc',
  }
  const ACTION_SWITCHES = new Set(['blend', 'describe'])
  const platforms = Object.entries(tmpl.state ?? {})
    .filter(([key]) => !ACTION_SWITCHES.has(key))
    .map(([key, val], idx) => ({ key, order: typeof val?.o === 'number' ? val.o : 100 + idx, versions: Object.keys(val?.versions ?? {}) }))
    .sort((a, b) => a.order - b.order)
  for (const p of platforms) {
    if (p.versions.length > 0) {
      groups.push({
        provider: PLATFORM_LABELS[p.key] ?? p.key,
        models: p.versions.map((v) => ({ label: v, value: v, platform: p.key })),
      })
    } else if (p.key === 'mj' || p.key === 'niji') {
      groups.push({ provider: PLATFORM_LABELS[p.key] ?? p.key, models: [{ label: PLATFORM_LABELS[p.key] ?? p.key, value: p.key, platform: p.key }] })
    }
    // other versionless platforms (volc-draw today): skipped on purpose
  }
  if (groups.length > 0) return { groups, defaultModel: groups[0].models[0].value }
  // legacy flat shape (R117.3 era + e2e mock): models[] + meta.defInput.model
  const flat = (tmpl.models ?? []).map(pick).filter((m): m is Ai8DrawModel => m !== null)
  return { groups: flat.length > 0 ? [{ provider: '', models: flat }] : [], defaultModel: tmpl.meta?.defInput?.model ?? (flat[0]?.value ?? '') }
}

// ── R124: draw RESULT shape. The live draw page (draw-HaYo0BLq.js,
// draw-detail-*.js, 2026-09-18) renders images ONLY from `outImages[]`
// (members carry .url/.imgUrl/.smallImgUrl) or the top-level
// `imgUrl`/`smallImgUrl` — a protocol-level `list` field no longer exists
// (its only surviving namesakes are UI props `file-list`/`list-type`). The
// legacy `list[].url` read stays as the last branch so the e2e mocks and any
// old-server response keep working. Pure functions, shared by the poller and
// the records-adoption path (both drifted together).

/** Extract image URLs from a /draw/status/{id} or /draw records entry,
 *  best URL per outImages member (url > imgUrl > smallImgUrl). */
export function parseDrawImages(raw: unknown): string[] {
  const rec = (raw ?? {}) as {
    outImages?: { url?: unknown; imgUrl?: unknown; smallImgUrl?: unknown }[]
    imgUrl?: unknown
    smallImgUrl?: unknown
    list?: { url?: unknown }[]
  }
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
  const fromMember = (m: { url?: unknown; imgUrl?: unknown; smallImgUrl?: unknown }): string | null => str(m.url) ?? str(m.imgUrl) ?? str(m.smallImgUrl)
  const urls = Array.isArray(rec.outImages) ? rec.outImages.map(fromMember).filter((u): u is string => u !== null) : []
  if (urls.length > 0) return urls
  const top = str(rec.imgUrl) ?? str(rec.smallImgUrl)
  if (top !== null) return [top]
  return Array.isArray(rec.list) ? rec.list.map((item) => str(item?.url)).filter((u): u is string => u !== null) : []
}

/** The site's poll loop ends on truthy `end` (`t.end ? stop : repoll`); this
 *  ports that check with a guard against JSON string falsies ("0"/"false"). */
export function isDrawDone(raw: unknown): boolean {
  const end = ((raw ?? {}) as { end?: unknown }).end
  if (end === true || end === 1) return true
  if (end === '1' || end === 'true') return true
  return false
}

// ── R121: video generation protocol. The site's video board is in beta (its
// own notice caps generation at 3/day). /video/template needs the token and
// only tells WHICH providers are live (`state[].id`); the per-provider version
// lists are hardcoded in the site's frontend chunks — mirrored here from the
// production bundles (video-*.js + the 9 provider chunks, 2026-09-17).

interface Ai8VideoVersion {
  label: string
  value: string
}

export interface Ai8VideoProvider {
  id: string
  label: string
  versions: Ai8VideoVersion[]
}

export const AI8_VIDEO_PROVIDERS: Ai8VideoProvider[] = [
  {
    id: 'seedance',
    label: '即梦 Seedance',
    versions: [
      { label: '2.0', value: '2.0' },
      { label: '2.0 关键帧', value: '2.0-kf' },
      { label: '2.0 Fast', value: '2.0-fast' },
      { label: '2.0 Fast 关键帧', value: '2.0-fast-kf' },
      { label: '2.0 Mini', value: '2.0-mini' },
      { label: '1.5 Pro', value: '1.5-pro' },
      { label: '1.5 Pro 关键帧', value: '1.5-pro-kf' },
      { label: '1.0 Pro', value: 'pro' },
      { label: '1.0 Pro Fast', value: 'pro-fast' },
      { label: 'Lite 文生视频', value: 'lite-t2v' },
      { label: 'Lite 图生视频', value: 'lite-i2v' },
    ],
  },
  { id: 'sora', label: 'Sora', versions: [{ label: 'v2 Pro', value: 'v2-pro' }, { label: 'v2', value: 'v2' }] },
  {
    id: 'kling',
    label: '可灵 Kling',
    versions: [
      { label: 'V3 Turbo', value: 'v3-turbo' },
      { label: 'V3', value: 'v3' },
      { label: 'V3 Omni', value: 'v3-omni' },
      { label: 'O1', value: 'video-o1' },
      { label: '2.6', value: 'v2-6' },
      { label: '2.5 Turbo', value: 'v2-5-turbo' },
    ],
  },
  { id: 'cogvideox', label: 'CogVideoX', versions: [{ label: 'V3', value: '3' }, { label: 'V2', value: '2' }, { label: 'V1', value: '1' }] },
  {
    id: 'veo',
    label: 'Veo',
    versions: [
      { label: 'Veo 3.1', value: 'veo3.1' },
      { label: 'Veo 3.1 Fast', value: 'veo3.1-fast' },
      { label: 'Veo 3.1 Lite', value: 'veo3.1-lite' },
    ],
  },
  {
    id: 'vidu',
    label: 'Vidu',
    versions: [
      { label: 'Q3', value: 'q3' },
      { label: 'Q3 Pro', value: 'q3pro' },
      { label: 'Q3 Turbo', value: 'q3turbo' },
      { label: 'Q3 Pro Fast（图生）', value: 'q3profast' },
      { label: 'Q2', value: 'q2' },
      { label: 'Q1', value: 'q1' },
      { label: 'Q3 Pro 关键帧', value: 'q3pro-kf' },
      { label: 'Q3 Turbo 关键帧', value: 'q3turbo-kf' },
    ],
  },
  {
    id: 'minimax',
    label: 'MiniMax 海螺',
    versions: [
      { label: 'MiniMax H3', value: 'h3' },
      { label: 'Hailuo 2.3', value: 'hailuo2.3' },
      { label: 'Hailuo 2.3 Fast（仅图生）', value: 'hailuo2.3-fast' },
      { label: 'Hailuo 02', value: 'hailuo02' },
    ],
  },
  { id: 'wan', label: '万相 Wan', versions: [{ label: 'Wan 2.7', value: 'wan2.7' }, { label: 'Wan 2.6', value: 'wan2.6' }, { label: 'Wan 2.6 Fast', value: 'wan2.6-fast' }] },
  { id: 'xai', label: 'Grok Imagine', versions: [{ label: 'Grok Imagine', value: 'grok-imagine-video' }] },
]

interface Ai8VideoTemplateParsed {
  providers: Ai8VideoProvider[]
  /** Beta notice from the template (HTML stripped); '' when absent. */
  notice: string
}

/** Filter the hardcoded catalog by the live template: `state[].id` keeps only
 *  enabled providers (anonymous/failed → full catalog as a usable fallback);
 *  a state entry carrying a `versions` map further filters its version list.
 *  `notice` (html) → plain text. */
export function parseVideoTemplate(raw: unknown): Ai8VideoTemplateParsed {
  const tmpl = (raw ?? {}) as { state?: unknown; notice?: unknown }
  let enabled: { id?: unknown; versions?: Record<string, unknown> }[] = []
  if (Array.isArray(tmpl.state)) enabled = tmpl.state.filter((e): e is { id?: unknown; versions?: Record<string, unknown> } => typeof e === 'object' && e !== null)
  const ids = new Set(enabled.map((e) => e.id).filter((id): id is string => typeof id === 'string' && id !== ''))
  const byId = new Map(enabled.map((e) => [e.id, e]))
  const providers = (ids.size > 0 ? AI8_VIDEO_PROVIDERS.filter((p) => ids.has(p.id)) : AI8_VIDEO_PROVIDERS.slice()).map((p) => {
    const versions = byId.get(p.id)?.versions
    if (versions === undefined || versions === null || typeof versions !== 'object' || Array.isArray(versions)) return p
    const keep = new Set(Object.keys(versions))
    const filtered = p.versions.filter((v) => keep.has(v.value))
    return filtered.length > 0 ? { ...p, versions: filtered } : p
  })
  const notice = typeof tmpl.notice === 'string' ? tmpl.notice.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : ''
  return { providers, notice }
}

/** R121: the exact POST /video body the site's frontend sends —
 *  {model: <provider id>, action: 'all', isPublic, prompt, params:{version}}
 *  (bundle: `e.prompt=…; delete i.prompt; e.params=i`). */
export function buildVideoBody({ model, version, prompt }: { model: string; version: string; prompt: string }): Record<string, unknown> {
  return { model, action: 'all', isPublic: false, prompt, params: { version } }
}

type Ai8SseEvent =
  | { type: 'meta'; taskId: string }
  | { type: 'delta'; text: string }
  | { type: 'extra'; data: unknown }
  | { type: 'error'; message: string }
  | { type: 'done'; full: string }

export interface Ai8ChatOptions {
  thinking?: boolean
  webSearch?: boolean
  systemPrompt?: string
  reasoningEffort?: '' | 'low' | 'medium' | 'high'
  signal?: AbortSignal
  files?: { name: string; url: string }[]
}

/** R116.1 (round 2): the /chat/completions body, byte-for-byte the fields the
 *  live site's own frontend sends (verified against the production bundle).
 *  NO `model` here — the server routes by the session's stored model and its
 *  strict decoder 400s on unknown fields (an extra `model` key surfaces as a
 *  silent SSE-swallowed「请求失败 (network)」). Model belongs to the SESSION:
 *  set it at createSession / updateSession time. */
export function buildChatBody(sessionId: string | number, text: string, opts: Ai8ChatOptions = {}): Record<string, unknown> {
  return {
    text,
    sessionId,
    files: opts.files ?? [],
    thinking: !!opts.thinking,
    webSearch: !!opts.webSearch,
    nativeTools: [],
    nativeToolOptions: {},
    reasoningEffort: opts.reasoningEffort ?? '',
    ...(opts.systemPrompt ? { systemPrompt: opts.systemPrompt } : {}),
  }
}

const TOKEN_KEY = 'rgbbox:ai8Token'

export function readStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function writeStoredToken(token: string): void {
  try {
    if (token === '') localStorage.removeItem(TOKEN_KEY)
    else localStorage.setItem(TOKEN_KEY, token)
  } catch {
    return
  }
}

/** Parse one SSE `data:` payload the way the ai8 endpoint emits them. */
export function parseAi8SseLine(payload: string, full: string): { event: Ai8SseEvent; full: string; stop: boolean } {
  const trimmed = payload.trim()
  if (trimmed === '[DONE]') return { event: { type: 'done', full }, full, stop: true }
  let ev: { code?: number; data?: unknown; err?: string; msg?: string }
  try {
    ev = JSON.parse(trimmed) as typeof ev
  } catch {
    return { event: { type: 'done', full }, full, stop: false }
  }
  if (ev.code === 0) {
    if (typeof ev.data === 'string') return { event: { type: 'delta', text: ev.data }, full: full + ev.data, stop: false }
    if (ev.data && typeof ev.data === 'object') return { event: { type: 'extra', data: ev.data }, full, stop: false }
    return { event: { type: 'done', full }, full, stop: false }
  }
  return { event: { type: 'error', message: ev.err || ev.msg || JSON.stringify(ev) }, full, stop: true }
}

export class Ai8Client {
  token: string
  baseUrl: string
  onTokenExpired?: (msg: string) => void
  /** R308: short-request timeout (ms). A half-dead network must ABORT into
   *  the retry/error paths — never leave a fetch pending for the browser's
   *  multi-minute socket timeout. Injected for tests; 15s in production. */
  private readonly timeoutMs: number

  constructor({ token = '', baseUrl = AI8_BASE, onTokenExpired, timeoutMs = 15_000 }: { token?: string; baseUrl?: string; onTokenExpired?: (msg: string) => void; timeoutMs?: number } = {}) {
    this.token = token
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.onTokenExpired = onTokenExpired
    this.timeoutMs = timeoutMs
  }

  /** abort signal for SHORT JSON round-trips — ALL 8 of them in this file
   *  (get/post/login/templates/drawDelete/updateSession/deleteSession/…).
   *  The ONE streaming endpoint (chat completions) deliberately does NOT use
   *  it — long generations are legitimate there. */
  private timeoutSignal(): AbortSignal | undefined {
    return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(this.timeoutMs)
      : undefined
  }

  setToken(token: string): void {
    this.token = token
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    if (!this.token) throw new Ai8Error(-1, 'missing token')
    return {
      Authorization: this.token,
      'X-APP-VERSION': AI8_APP_VERSION,
      'X-Locale': 'zh-CN',
      ...extra,
    }
  }

  private async unwrap<T>(res: Response): Promise<T> {
    // typed explicitly: the node tsconfig types res.json() as unknown (the
    // web one says any) — this file compiles under BOTH now (R118 shared move)
    // R308 (inspector hole #4): a timeout firing DURING the body read must
    // stay a TimeoutError — swallowing it into {} here misclassifies a network
    // fault as the "-2 not activated" business code
    const body = (await res.json().catch((e: unknown) => {
      const name = (e as { name?: string })?.name
      if (name === 'TimeoutError' || name === 'AbortError') throw e
      return {}
    })) as { code?: number; data?: T; msg?: string }
    if (body.code === 0) return body.data as T
    if (body.code === 2) {
      this.onTokenExpired?.(body.msg ?? '')
      throw new Ai8Error(2, body.msg || 'login expired')
    }
    throw new Ai8Error(body.code ?? -2, body.msg, body.data)
  }

  private async get<T>(path: string, params?: Record<string, string | number>): Promise<T> {
    const qs = params ? '?' + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])) : ''
    const res = await fetch(this.baseUrl + path + qs, { headers: this.headers(), signal: this.timeoutSignal() })
    return this.unwrap<T>(res)
  }

  private async post<T>(path: string, data?: unknown): Promise<T> {
    const res = await fetch(this.baseUrl + path, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(data ?? {}),
      signal: this.timeoutSignal(),
    })
    return this.unwrap<T>(res)
  }

  /** Account+password login; `.token` on the returned auth object is the header token. */
  async login(account: string, password: string): Promise<{ token?: string } & Record<string, unknown>> {
    const res = await fetch(this.baseUrl + '/user/login', {
      signal: this.timeoutSignal(),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-APP-VERSION': AI8_APP_VERSION, 'X-Locale': 'zh-CN' },
      body: JSON.stringify({ account, password }),
    })
    const auth = await this.unwrap<{ token?: string } & Record<string, unknown>>(res)
    this.token = auth?.token ?? ''
    return auth
  }

  getUserInfo<T>(): Promise<T> {
    return this.get<T>('/user/info')
  }

  getBalance<T>(): Promise<T> {
    return this.get<T>('/user/frequency/balance')
  }

  /** Public endpoint — works without a token. */
  async getChatTemplate(): Promise<Ai8ChatTemplate> {
    const res = await fetch(this.baseUrl + '/chat/tmpl', {
      headers: { 'X-APP-VERSION': AI8_APP_VERSION, 'X-Locale': 'zh-CN' },
      signal: this.timeoutSignal(),
    })
    return this.unwrap<Ai8ChatTemplate>(res)
  }

  /** R117.3: the site's own draw flow — GET /draw/template is public. */
  async getDrawTemplate<T>(): Promise<T> {
    const res = await fetch(this.baseUrl + '/draw/template', {
      headers: { 'X-APP-VERSION': AI8_APP_VERSION, 'X-Locale': 'zh-CN' },
      signal: this.timeoutSignal(),
    })
    return this.unwrap<T>(res)
  }

  /** R117.3/R125.1/R128: submit a draw task — the site frontend's body shape
   *  (verified against draw-HaYo0BLq.js): {model, action, prompt, public,
   *  fast} plus `args:{area}` for cms models (default resolution from the
   *  template) or `args:{version, area:'auto'}` for state-platform models
   *  (`version` picks e.g. gpt-image-2; mj/niji take NO args — their params
   *  ride inside the prompt as `--ar` flags). */
  draw<T>(body: { model: string; prompt: string; action?: string; public?: boolean; fast?: boolean; area?: string; version?: string }): Promise<T> {
    const { area, version, ...rest } = body
    const args =
      version !== undefined
        ? { version, area: area ?? 'auto' }
        : area !== undefined
          ? { area }
          : undefined
    return this.post<T>('/draw', { action: 'IMAGINE', public: false, fast: false, ...rest, ...(args !== undefined ? { args } : {}) })
  }

  /** R125.3: delete a draw task — the site's own escape hatch for a stuck
   *  "running" task (it occupies the account's ONE running slot). */
  drawDelete<T>(taskId: string | number): Promise<T> {
    // R308 (inspector hole #1): the stuck-task ESCAPE HATCH must never hang on
    // a half-dead network — a pended DELETE starves the one-retry recovery
    return fetch(this.baseUrl + `/draw/${taskId}`, { method: 'DELETE', headers: this.headers(), signal: this.timeoutSignal() }).then((res) => this.unwrap<T>(res))
  }

  /** R117.3/R124: poll a draw task — parse with `parseDrawImages` (live
   *  outImages/imgUrl era) and end on truthy `end` (`isDrawDone`). */
  drawStatus<T>(taskId: string | number): Promise<T> {
    return this.get<T>(`/draw/status/${taskId}`)
  }

  /** R122.1: page through MY draw tasks — the site's own draw page reloads
   *  this right after a submit; records carry taskId/prompt/status/progress/
   *  startDate/endDate and (R124) outImages/imgUrl on completion. This is
   *  the recovery path for tasks whose polling was lost (stop button /
   *  restart / submitted from the web). */
  drawRecords<T>(page = 1, size = 6): Promise<T> {
    return this.get<T>('/draw', { page, size })
  }

  /** R121: video board — /video/template needs the token (anonymous returns
   *  empty state/subs); the notice board + live provider ids come from here. */
  getVideoTemplate<T>(): Promise<T> {
    return this.get<T>('/video/template')
  }

  /** R121: submit a video task (site body: buildVideoBody). */
  videoSubmit<T>(body: { model: string; version: string; prompt: string }): Promise<T> {
    return this.post<T>('/video', buildVideoBody(body))
  }

  /** R121: poll a video task — converges on `data.end`; the playable file is
   *  `data.videoUrl` (records also carry `url`). */
  videoStatus<T>(taskId: string | number): Promise<T> {
    return this.get<T>(`/video/${taskId}`)
  }

  async getModels(modelType = 'chat'): Promise<Ai8Model[]> {
    const tmpl = await this.getChatTemplate()
    const models = tmpl?.models ?? []
    return modelType ? models.filter((m) => m.attr?.modelType === modelType) : models
  }

  listSessions<T>(page = 1, search = ''): Promise<T> {
    return this.get<T>('/chat/session', { page, ...(search ? { search } : {}) })
  }

  createSession<T>({ model, name, prompt, contextCount, temperature, maxToken }: { model?: string; name?: string; prompt?: string; contextCount?: number; temperature?: number; maxToken?: number } = {}): Promise<T> {
    return this.post<T>('/chat/session', {
      ...(model ? { model } : {}),
      ...(name ? { name } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(contextCount !== undefined ? { contextCount } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxToken !== undefined ? { maxToken } : {}),
    })
  }

  updateSession<T>(sessionId: string | number, patch: Record<string, unknown>): Promise<T> {
    // R308 (inspector hole #2): chat-send critical path — a pended PUT swallows
    // the send permanently (input already cleared, no Stop button exists yet)
    return fetch(this.baseUrl + `/chat/session/${sessionId}`, {
      method: 'PUT',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(patch ?? {}),
      signal: this.timeoutSignal(),
    }).then((res) => this.unwrap<T>(res))
  }

  /** R116.3 (round 2): the site's NATIVE title endpoint — the server derives
   *  the title from the session content itself (POST /chat/generate-title/{id}
   *  → { name }), exactly what the web app calls after the first exchange. */
  generateTitle<T = { name?: string }>(sessionId: string | number): Promise<T> {
    return this.post<T>(`/chat/generate-title/${sessionId}`)
  }

  deleteSession(sessionId: string | number): Promise<unknown> {
    // R308 (inspector hole #3): fire-and-forget still needs a bounded failure
    return fetch(this.baseUrl + `/chat/session/${sessionId}`, { method: 'DELETE', headers: this.headers(), signal: this.timeoutSignal() }).then((res) => this.unwrap<unknown>(res))
  }

  listRecords<T>(sessionId: string | number, page = 1): Promise<T> {
    return this.get<T>(`/chat/record/${sessionId}`, { page })
  }

  /** SSE chat. Yields meta/delta/extra/error/done events; abort via opts.signal. */
  async *chat(sessionId: string | number, text: string, opts: Ai8ChatOptions = {}): AsyncGenerator<Ai8SseEvent> {
    const body = buildChatBody(sessionId, text, opts)
    const res = await fetch(this.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      signal: opts.signal,
    })
    const taskId = res.headers.get('X-Chat-Task-Id')
    if (taskId) yield { type: 'meta', taskId }
    const ctype = res.headers.get('content-type') ?? ''
    if (ctype.includes('application/json')) {
      const data = await this.unwrap<unknown>(res)
      const full = typeof data === 'string' ? data : JSON.stringify(data)
      yield { type: 'delta', text: full }
      yield { type: 'done', full }
      return
    }
    let full = ''
    for await (const payload of sseLines(res)) {
      const parsed = parseAi8SseLine(payload, full)
      full = parsed.full
      yield parsed.event
      if (parsed.stop) return
    }
    yield { type: 'done', full }
  }
}

/** Split a fetch Response body into SSE `data:` payloads. */
async function* sseLines(res: Response): AsyncGenerator<string> {
  const reader = res.body?.getReader()
  if (!reader) return
  const decoder = new TextDecoder()
  let buf = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let idx: number
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '')
      buf = buf.slice(idx + 1)
      if (line.startsWith('data:')) yield line.slice(5).replace(/^ /, '')
    }
  }
}
