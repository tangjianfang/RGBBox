// R113: local persistence for the AI8 workbench — session history (ChatGPT-
// style) + user preferences, both auto-saved on every change.

export interface Ai8Turn {
  role: 'user' | 'assistant'
  content: string
  error?: string
  /** R117.3: draw replies — returned image URLs (rendered as a grid). */
  images?: string[]
  /** R117.5: absolute local paths of cached artifacts (docs / images). */
  saved?: string[]
  /** R122.2: draw tasks — the server task id, persisted the moment the submit
   *  is accepted so polling can resume after a stop / restart. */
  taskId?: string
  /** R121: video replies — the playable video URL. */
  videoUrl?: string
  /** R126: batch draw — the source MD file name (renders as the turn's tag)
   *  and the live/stopped generation timer (seconds while running, persisted
   *  as the final elapsed once the turn settles). */
  file?: string
  timerStart?: number
  elapsed?: number
}

export interface Ai8Session {
  id: string | number
  model: string
  title: string
  turns: Ai8Turn[]
  createdAt: number
  updatedAt: number
  /** R116.3: true once the AI-generated title attempt has run (one-shot guard;
   *  a failed attempt keeps the truncated fallback title). */
  titled?: boolean
  /** R117.4/R121: chat (default) vs draw vs video — draw renders image grids,
   *  video renders an inline player. */
  kind?: 'chat' | 'draw' | 'video'
  /** R126: folder-batch draw — progress bookkeeping for the session header. */
  batch?: {
    folder: string
    total: number
    done: number
    failed: number
    /** epoch ms of the whole batch's start (drives the header total timer) */
    startedAt?: number
    /** true once every file settled (summary line rendered) */
    finished?: boolean
  }
}

/** R121: three workbench modes — chat / draw / video. */
export type Ai8Mode = 'chat' | 'draw' | 'video'

export interface Ai8Prefs {
  model: string
  thinking: boolean
  webSearch: boolean
  mode: Ai8Mode
  /** R117.3: the selected DRAW model (draw template namespace). */
  drawModel: string
  /** R121: selected video provider id + version value. */
  videoModel: string
  videoVersion: string
}

const SESSIONS_KEY = 'rgbbox:ai8Sessions'
const ACTIVE_KEY = 'rgbbox:ai8Active'
const PREFS_KEY = 'rgbbox:ai8Prefs'

export const DEFAULT_PREFS: Ai8Prefs = { model: '', thinking: false, webSearch: false, mode: 'chat', drawModel: '', videoModel: '', videoVersion: '' }

export function readSessions(): Ai8Session[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY)
    const list = raw === null ? [] : JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

export function writeSessions(sessions: Ai8Session[]): void {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions))
  } catch {
    return
  }
}

export function readActiveId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_KEY)
  } catch {
    return null
  }
}

export function writeActiveId(id: string | number | null): void {
  try {
    if (id === null) localStorage.removeItem(ACTIVE_KEY)
    else localStorage.setItem(ACTIVE_KEY, String(id))
  } catch {
    return
  }
}

export function readPrefs(): Ai8Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (raw === null) return { ...DEFAULT_PREFS }
    // R121 migration: the pre-video prefs stored `draw: boolean` — map it onto
    // the new `mode` field (and drop the legacy key) so nothing resets on the
    // first run after the upgrade.
    const { draw, ...parsed } = JSON.parse(raw) as Partial<Ai8Prefs> & { draw?: boolean }
    const mode: Ai8Mode = parsed.mode ?? (draw === true ? 'draw' : 'chat')
    return { ...DEFAULT_PREFS, ...parsed, mode }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

export function writePrefs(prefs: Ai8Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    return
  }
}

// ── R117.8: sent-input history (Claude Code style ↑/↓ recall) ──────────────

const INPUT_HISTORY_KEY = 'rgbbox:ai8InputHistory'
const INPUT_HISTORY_CAP = 50
/** P2-9 review fix: per-entry cap — an imported 512KB prompt ×50 would blow
 *  past the localStorage quota and silently kill persistence. */
const INPUT_ENTRY_CAP = 4000

export function readInputHistory(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(INPUT_HISTORY_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function pushInputHistory(entry: string): string[] {
  let trimmed = entry.trim()
  if (trimmed === '') return readInputHistory()
  if (trimmed.length > INPUT_ENTRY_CAP) trimmed = trimmed.slice(0, INPUT_ENTRY_CAP) + '…'
  const next = [trimmed, ...readInputHistory().filter((x) => x !== trimmed)].slice(0, INPUT_HISTORY_CAP)
  try {
    localStorage.setItem(INPUT_HISTORY_KEY, JSON.stringify(next))
  } catch {
    return next
  }
  return next
}

/** R113.1: group models per provider, newest `perProvider` entries each.
 *  The API order is NOT newest-first — rank by version tokens parsed from the
 *  label ("Gpt 5.4 Nano" → [5,4]); same version pushes lesser tiers last
 *  (R338: word-boundary hints, then the later template entry wins). */
export interface Ai8ProviderGroup {
  provider: string
  models: { label: string; value: string; integral?: string }[]
}

/** R338: one entry of the live chat template, as far as ranking goes. */
interface RankableModel {
  label: string
  value: string
  attr?: { providerKey?: string; integral?: string }
}

/** R338: within one version, the plain model sorts before its lesser tiers. Matched on
 *  word boundaries — R113's substring test made "Gemini" hit `mini`. */
const LOWER_TIER_HINTS = ['nano', 'mini', 'lite', 'small', 'tiny', 'flash', 'fast', 'sonnet', 'haiku', 'low', 'medium', 'high', 'xhigh', 'minimal']

/** `true` when a whole word of `label` is one of `hints` ("Gpt-5-Nano" → nano; "Gemini" → not mini). */
function hasWord(label: string, hints: string[]): boolean {
  const words = ' ' + label.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' '
  return hints.some((hint) => words.includes(` ${hint} `))
}

/** R338: the model's version as comparable tokens — [] when the label carries none.
 *  The R113 parser only knew dotted "5.4" versions, so every undotted flagship
 *  ("Gpt-6-luna", "Claude Opus 5-5", "Gemini 4 Argon", "Kimi-k3") ranked as [0] and
 *  fell off the per-provider cap. Each rule is pinned by a real upstream label:
 *   - a standalone `v` before digits is a prefix ("Deepseek V4" → [4]); `vl3.5`
 *     (vision-language) is not a version;
 *   - dates, date-stamped snapshots and ids are dropped first (4+ digit runs), so
 *     "Gpt-4o-2024-11-20" → [] and "Gpt-5.4-2026-03-05-Vip" → [5,4];
 *   - a component is 1–2 digits not followed by a letter/digit (128k / 49b / 4o are
 *     not versions); digits MAY follow a letter ("Qwen3", "Kimi K3", "Baichuan4");
 *   - components joined by a single `.` `-` `_` or space form one version, and the
 *     FIRST one in the label is the model's version. */
function versionTokens(label: string): number[] {
  const text = label
    .toLowerCase()
    .replace(/(^|[^a-z0-9])v(?=\d)/g, '$1')
    .replace(/vl\d+(?:\.\d+)*/g, 'vlx')
    .replace(/\d{4}[-_. ]?\d{1,2}[-_. ]?\d{1,2}(?!\d)/g, ' ')
    .replace(/\d{4,}/g, ' ')
  const component = /(^|[^0-9])(\d{1,2})(?![0-9a-z])/g
  let first: number[] | null = null
  let current: number[] | null = null
  let lastEnd = -2
  for (let match = component.exec(text); match !== null; match = component.exec(text)) {
    const gap = text.slice(Math.max(lastEnd, 0), match.index + match[1].length)
    const joined = lastEnd >= 0 && /^[.\-_ ]+$/.test(gap)
    if (current === null || !joined) {
      // a second, separate number is not the version — stop at the first run
      if (first !== null) break
      current = []
    }
    current.push(Number(match[2]))
    lastEnd = component.lastIndex
    if (first === null) first = current
  }
  return first ?? []
}

function cmpVersionDesc(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const d = (b[i] ?? 0) - (a[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** R338: newest first — version desc, then lesser tiers last, then the LATER template
 *  entry (upstream appends new models at the tail of each provider block). */
function rankNewestFirst<T extends RankableModel>(models: T[]): T[] {
  return models
    .map((model, index) => ({ model, index, version: versionTokens(model.label) }))
    .sort((a, b) =>
      cmpVersionDesc(a.version, b.version)
      || Number(hasWord(a.model.label, LOWER_TIER_HINTS)) - Number(hasWord(b.model.label, LOWER_TIER_HINTS))
      || b.index - a.index)
    .map((entry) => entry.model)
}

export function groupModelsByProvider(models: RankableModel[], perProvider = 6): Ai8ProviderGroup[] {
  const order: string[] = []
  const byProvider = new Map<string, RankableModel[]>()
  for (const model of models) {
    const provider = model.attr?.providerKey || 'other'
    const bucket = byProvider.get(provider)
    if (bucket) bucket.push(model)
    else {
      byProvider.set(provider, [model])
      order.push(provider)
    }
  }
  return order.map((provider) => ({
    provider,
    models: rankNewestFirst(byProvider.get(provider) as RankableModel[])
      .slice(0, perProvider)
      .map(({ label, value, attr }) => ({ label, value, integral: attr?.integral })),
  }))
}

/** ChatGPT-style title: first user message, truncated. */
export function titleFromContent(content: string): string {
  const trimmed = content.replace(/\s+/g, ' ').trim()
  return trimmed.length <= 24 ? trimmed : trimmed.slice(0, 24) + '…'
}

/** R116.3: clean a model-generated title — take the first non-empty line, drop
 *  markdown headings /「标题：」prefixes / wrapping quotes / trailing punctuation,
 *  cap at 24 chars. Returns '' when nothing usable remains (caller keeps the
 *  truncated fallback). */
export function cleanGeneratedTitle(raw: string): string {
  const QUOTE_PAIRS: [string, string][] = [['「', '」'], ['『', '』'], ['“', '”'], ['"', '"'], ["'", "'"]]
  let line = raw.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? ''
  line = line.replace(/^#+\s*/, '').replace(/^(标题|题目|title)\s*[:：]\s*/i, '').trim()
  for (let i = 0; i < 2; i++) {
    const pair = QUOTE_PAIRS.find(([open]) => line.startsWith(open))
    if (!pair) break
    const close = pair[1]
    if (!line.endsWith(close) || line.length <= 2) break
    line = line.slice(1, -1).trim()
  }
  line = line.replace(/[。．.!！?？，,;；~～\s]+$/, '').trim()
  return line.slice(0, 24)
}

// ── R115.2 introduced the curated recommendation groups as a HARDCODED roster matched
// against live tmpl data. R338: that roster had gone stale (「🏆旗舰 · 最新最强」 still
// led with Gpt-6-astra while the site defaulted to Gpt-6-luna) — the groups are now
// DERIVED from the live list on every call, so upstream releases show up on their own.

/** R338: the site's own default chat model (`chat/tmpl.defModel`), recorded by whichever
 *  tab fetched the template; matchCurated pins it into 旗舰. */
export const ai8ChatDefault = { defModel: '' }

/** R338: mainstream providers whose newest model leads 旗舰 / 快速, in display order. */
const CURATED_PROVIDERS = ['openai_chat', 'claude_chat', 'gemini_chat', 'x_chat', 'deepseek_chat', 'moonshot_chat', 'zhipu_chat']

/** The lesser tiers that make a model a "quick" pick for ⚡快速. */
const QUICK_TIER_HINTS = ['mini', 'flash', 'fast', 'lite', 'nano', 'sonnet', 'haiku']

/** Not general chat models — never a curated pick (image / web-search / safety / utility). */
const UTILITY_LABEL = /绘图|联网|search|image|safety|guard|pii|translate|calibration/i

/** A date-stamped snapshot ("Gpt-5-Nano-2025-08-07") — the plain name is the one to recommend. */
const DATED_SNAPSHOT = /\d{4}[-_. ]?\d{1,2}[-_. ]?\d{1,2}(?!\d)/

/** `attr.integral` ("1004积分" / "免费") → credits: 0 for free, null when absent/unreadable. */
function creditsOf(model: RankableModel): number | null {
  const raw = model.attr?.integral
  if (raw === undefined || raw === '') return null
  if (/free|免费/i.test(raw)) return 0
  const credits = Number.parseInt(raw.replace(/[^\d]/g, ''), 10)
  return Number.isNaN(credits) ? null : credits
}

/** The newest model of `ranked` (newest-first) that satisfies `pick`; when several share
 *  the leading version the priciest tier wins (Gemini 4 Carbon over its siblings). */
function newestPick(ranked: RankableModel[], pick: (model: RankableModel) => boolean): RankableModel | null {
  const candidates = ranked.filter(pick)
  const lead = candidates[0]
  if (lead === undefined) return null
  const leadVersion = versionTokens(lead.label)
  return candidates
    .filter((model) => cmpVersionDesc(versionTokens(model.label), leadVersion) === 0)
    .sort((a, b) => (creditsOf(b) ?? -1) - (creditsOf(a) ?? -1))[0]
}

export type CuratedGroups = Record<string, { label: string; value: string }[]>

/** R338: derive the four recommendation groups from the live list.
 *  旗舰 = each mainstream provider's newest full model + the site default;
 *  快速 = each one's newest mini/flash/fast-tier model; 免费 = zero credits;
 *  白菜价 = the 5 cheapest. Group ids and the shape are unchanged (both pickers and
 *  the i18n labels keep working); an empty group is omitted. */
export function matchCurated(models: RankableModel[], defModel: string = ai8ChatDefault.defModel): CuratedGroups {
  const out: CuratedGroups = {}
  const byProvider = new Map<string, RankableModel[]>()
  for (const model of models) {
    const provider = model.attr?.providerKey || 'other'
    const bucket = byProvider.get(provider)
    if (bucket) bucket.push(model)
    else byProvider.set(provider, [model])
  }
  const recommendable = (model: RankableModel): boolean => !UTILITY_LABEL.test(model.label) && !DATED_SNAPSHOT.test(model.label)
  const perProvider = (quick: boolean): RankableModel[] => CURATED_PROVIDERS
    .map((provider) => newestPick(rankNewestFirst(byProvider.get(provider) ?? []), (model) =>
      recommendable(model) && hasWord(model.label, QUICK_TIER_HINTS) === quick))
    .filter((model): model is RankableModel => model !== null)

  const flagship = perProvider(false)
  const siteDefault = defModel === '' ? undefined : models.find((model) => model.value === defModel)
  if (siteDefault !== undefined && !flagship.some((model) => model.value === siteDefault.value)) flagship.push(siteDefault)
  if (flagship.length > 0) out.flagship = flagship

  const fast = perProvider(true)
  if (fast.length > 0) out.fast = fast

  const free = models.filter((model) => creditsOf(model) === 0)
  if (free.length > 0) out.free = free

  const budget = models
    .filter((model) => recommendable(model))
    .map((model) => ({ model, credits: creditsOf(model) }))
    .filter((entry): entry is { model: RankableModel; credits: number } => entry.credits !== null && entry.credits > 0)
    .sort((a, b) => a.credits - b.credits)
    .slice(0, 5)
    .map((entry) => entry.model)
  if (budget.length > 0) out.budget = budget
  return out
}
