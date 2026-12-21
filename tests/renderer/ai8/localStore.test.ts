// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import {
  DEFAULT_PREFS,
  cleanGeneratedTitle,
  groupModelsByProvider,
  matchCurated,
  pushInputHistory,
  readInputHistory,
  readPrefs,
  readSessions,
  titleFromContent,
  writePrefs,
  writeSessions,
  type Ai8Session,
} from '../../../src/renderer/src/ai8/localStore'

describe('renderer/ai8 localStore (R113)', () => {
  beforeEach(() => localStorage.clear())

  it('groupModelsByProvider caps each provider at 6, ranked by version desc', () => {
    const models = [
      { label: 'Gpt 5.4 Nano', value: 'openai_chat::nano', attr: { providerKey: 'openai_chat' } },
      { label: 'Gpt 3.8', value: 'openai_chat::old', attr: { providerKey: 'openai_chat' } },
      ...Array.from({ length: 7 }, (_, i) => ({ label: `Gpt 5.${i}`, value: `openai_chat::v${i}`, attr: { providerKey: 'openai_chat' } })),
      { label: 'Gpt 5.7', value: 'openai_chat::top', attr: { providerKey: 'openai_chat' } },
      { label: 'Gemini 3.1 Pro', value: 'gemini_chat::pro', attr: { providerKey: 'gemini_chat' } },
    ]
    const groups = groupModelsByProvider(models)
    const openai = groups.find((g) => g.provider === 'openai_chat')
    expect(openai?.models.length).toBe(6)
    // highest version first; the 3.8 legacy and the nano variant must not lead
    expect(openai?.models[0].value).toBe('openai_chat::top')
    expect(openai?.models.map((m) => m.value)).not.toContain('openai_chat::old')
    // 5.4 Nano 与 Gpt 5.4 同版本：排在同版本之后（小模型垫底），但不跌出其版本档
    const values = openai?.models.map((m) => m.value) ?? []
    expect(values.indexOf('openai_chat::v4')).toBeLessThan(values.indexOf('openai_chat::nano'))
    expect(groups.find((g) => g.provider === 'gemini_chat')?.models.length).toBe(1)
  })

  // ── R338: the R113 parser only knew dotted "5.4" versions, so every undotted
  // flagship (Gpt-6-luna / Claude Opus 5-5 / Gemini 4) ranked as [0] and fell
  // off the per-provider cap. Labels below are real upstream names.
  const withProvider = (providerKey: string) => (label: string, i: number) => ({ label, value: `${providerKey}::${i}`, attr: { providerKey } })

  it('groupModelsByProvider ranks undotted OpenAI flagships and ignores dates (R338)', () => {
    const openai = [
      'Gpt 5.4 Nano', 'Gpt-5-2025-08-07', 'Gpt-4o-2024-11-20', 'Gpt-4o-Image-Vip-官网绘图-渠道2-vip-有进度条',
      'Gpt 5.5 Xhigh', 'Gpt 5.6 Terra', 'Gpt 5.6 Sol', 'Gpt 5.5', 'Gpt-6-astra',
      'Gpt-6-luna 支持任意文件-珍惜资源-请勿滥用-不支持温度', 'Gpt 6.2 Sol', 'Gpt 6.3 Astra',
    ].map(withProvider('openai_chat'))
    // 6.3 / 6.2 / 6 三种写法都排在 5.x 之前；日期快照与 4o 不再冒充版本号
    expect(groupModelsByProvider(openai)[0].models.map((m) => m.label)).toEqual([
      'Gpt 6.3 Astra', 'Gpt 6.2 Sol',
      'Gpt-6-luna 支持任意文件-珍惜资源-请勿滥用-不支持温度', 'Gpt-6-astra',
      'Gpt 5.6 Sol', 'Gpt 5.6 Terra',
    ])
  })

  it('groupModelsByProvider puts the Claude 5 generation above Opus 4, Opus before Sonnet (R338)', () => {
    const claude = [
      'claude-sonnet-4-6', 'Claude Opus 4 5 20251101 Vip', 'Claude 3 7 Sonnet 20250219 Vip', 'Claude Opus 4 8',
      'Claude Sonnet 5', 'Claude Opus 5', 'Claude Opus 5-5', 'Claude Sonnet 5-5',
    ].map(withProvider('claude_chat'))
    expect(groupModelsByProvider(claude)[0].models.map((m) => m.label)).toEqual([
      'Claude Opus 5-5', 'Claude Sonnet 5-5', 'Claude Opus 5', 'Claude Sonnet 5', 'Claude Opus 4 8', 'claude-sonnet-4-6',
    ])
  })

  it('groupModelsByProvider ranks Gemini 4 first and does not read "Gemini" as "mini" (R338)', () => {
    const gemini = ['Gemini 3.5 Flash Lite', 'Gemini 3.5 Flash', 'Gemini-3.8-flash', 'Gemini 4 Argon', 'Gemini 4 Carbon', 'Gemini 2.5 Pro']
      .map(withProvider('gemini_chat'))
    expect(groupModelsByProvider(gemini)[0].models.map((m) => m.label)).toEqual([
      'Gemini 4 Carbon', 'Gemini 4 Argon', 'Gemini-3.8-flash', 'Gemini 3.5 Flash', 'Gemini 3.5 Flash Lite', 'Gemini 2.5 Pro',
    ])
  })

  it('groupModelsByProvider keeps glued digits, drops date codes and the vl prefix (R338)', () => {
    const groups = groupModelsByProvider([
      ...['Moonshot V1 128k Vision Preview', 'Kimi K2 250905', 'Kimi-k3'].map(withProvider('moonshot_chat')),
      ...['Qwen3 Vl Flash', 'Qwq 32b'].map(withProvider('tongyi_chat')),
      ...['Ouyi-vl3.5-241b', 'Ouyi-Pro'].map(withProvider('ouyi_chat')),
      ...['Deepseek V4 Flash-最新', 'Deepseek V4 Pro-最新'].map(withProvider('deepseek_chat')),
    ])
    const labels = (key: string) => groups.find((g) => g.provider === key)?.models.map((m) => m.label)
    expect(labels('moonshot_chat')).toEqual(['Kimi-k3', 'Kimi K2 250905', 'Moonshot V1 128k Vision Preview'])
    expect(labels('tongyi_chat')).toEqual(['Qwen3 Vl Flash', 'Qwq 32b'])
    // vl3.5 不是版本号：两者都无版本，靠后者（模板里更晚出现）优先
    expect(labels('ouyi_chat')).toEqual(['Ouyi-Pro', 'Ouyi-vl3.5-241b'])
    // flash 与 pro 同为 V4：flash 是次级档位，排在 pro 之后
    expect(labels('deepseek_chat')).toEqual(['Deepseek V4 Pro-最新', 'Deepseek V4 Flash-最新'])
  })

  it('sessions round-trip through localStorage', () => {
    expect(readSessions()).toEqual([])
    const sessions: Ai8Session[] = [{ id: 7, model: 'ouyi_chat::ouyi-chat', title: 'hi', turns: [{ role: 'user', content: 'hi' }], createdAt: 1, updatedAt: 2 }]
    writeSessions(sessions)
    expect(readSessions()).toEqual(sessions)
  })

  it('prefs merge over defaults', () => {
    expect(readPrefs()).toEqual(DEFAULT_PREFS)
    writePrefs({ ...DEFAULT_PREFS, model: 'ouyi_chat::ouyi-chat', thinking: true })
    expect(readPrefs().thinking).toBe(true)
    expect(readPrefs().model).toBe('ouyi_chat::ouyi-chat')
  })

  it('migrates the pre-video draw flag onto mode (R121)', () => {
    localStorage.setItem('rgbbox:ai8Prefs', JSON.stringify({ model: 'm', thinking: false, webSearch: false, draw: true, drawModel: 'mj' }))
    const prefs = readPrefs()
    expect(prefs.mode).toBe('draw')
    expect(prefs.drawModel).toBe('mj')
    localStorage.setItem('rgbbox:ai8Prefs', JSON.stringify({ model: 'm', thinking: false, webSearch: false, draw: false }))
    expect(readPrefs().mode).toBe('chat')
    localStorage.setItem('rgbbox:ai8Prefs', JSON.stringify({ model: 'm', thinking: false, webSearch: false, mode: 'video', videoModel: 'kling', videoVersion: 'v3', drawModel: '' }))
    const video = readPrefs()
    expect(video.mode).toBe('video')
    expect(video.videoModel).toBe('kling')
    expect(video.videoVersion).toBe('v3')
  })

  it('titleFromContent truncates and collapses whitespace', () => {
    expect(titleFromContent('  hello   world  ')).toBe('hello world')
    expect(titleFromContent('x'.repeat(40))).toBe('x'.repeat(24) + '…')
  })

  // ── R338: curated groups are DERIVED from the live list (R115.2's hardcoded
  // roster had gone stale: 「旗舰」 still led with Gpt-6-astra while the site
  // defaulted to Gpt-6-luna). Labels / credits are real upstream values.
  const live = (providerKey: string, label: string, integral?: string) => ({ label, value: `${providerKey}::${label}`, attr: { providerKey, integral } })

  const LIVE_SAMPLE = [
    live('openai_chat', 'Gpt-6-astra', '1004积分'), live('openai_chat', 'Gpt-6-luna', '1006积分'), live('openai_chat', 'Gpt 6.3 Astra', '2000积分'),
    live('openai_chat', 'Gpt 5.4 Mini', '200积分'), live('openai_chat', 'Gpt-5-Nano', '9积分'), live('openai_chat', 'Gpt-5-Nano-2025-08-07', '9积分'),
    live('claude_chat', 'Claude Sonnet 5-5', '1010积分'), live('claude_chat', 'Claude Opus 5-5', '2001积分'),
    live('gemini_chat', 'Gemini 4 Argon', '1008积分'), live('gemini_chat', 'Gemini 4 Carbon', '1999积分'), live('gemini_chat', 'Gemini-3.8-flash', '211积分'),
    live('x_chat', 'Grok 4.6', '999积分'), live('x_chat', 'Grok 4.1 Image-绘图', '2000积分'),
    live('moonshot_chat', 'Kimi-k3', '1600积分'),
    live('zhipu_chat', 'Glm-5.3-Flash', '999积分'), live('zhipu_chat', 'Glm 5.2', '1000积分'),
    live('tongyi_chat', 'Qwen3 Vl Flash', '免费'),
    live('ouyi_chat', 'Ouyi-Chat', '12积分'),
    live('nvidia_chat', 'Nvidia-nemotron Content Safety Reasoning 4b', '100积分'),
  ]

  it('matchCurated derives 旗舰/快速/免费/白菜价 from live data and pins the site default (R338)', () => {
    const curated = matchCurated(LIVE_SAMPLE, 'openai_chat::Gpt-6-luna')
    // 旗舰 = 各主流厂商最新一款（同版本取积分最高的一档）+ 官网默认机型殿后
    expect(curated.flagship?.map((m) => m.label)).toEqual([
      'Gpt 6.3 Astra', 'Claude Opus 5-5', 'Gemini 4 Carbon', 'Grok 4.6', 'Kimi-k3', 'Glm 5.2', 'Gpt-6-luna',
    ])
    expect(curated.fast?.map((m) => m.label)).toEqual(['Gpt 5.4 Mini', 'Claude Sonnet 5-5', 'Gemini-3.8-flash', 'Glm-5.3-Flash'])
    expect(curated.free?.map((m) => m.label)).toEqual(['Qwen3 Vl Flash'])
    // 白菜价 = 积分最低的 5 款；绘图类工具模型与带日期的快照款不参与
    expect(curated.budget?.map((m) => m.label)).toEqual(['Gpt-5-Nano', 'Ouyi-Chat', 'Gpt 5.4 Mini', 'Gemini-3.8-flash', 'Grok 4.6'])
  })

  it('matchCurated never duplicates the site default and hides empty groups (R338)', () => {
    const tiny = [live('openai_chat', 'Gpt 6.3 Astra', '2000积分'), live('tongyi_chat', 'Qwen3 Vl Flash')]
    // 默认机型已在旗舰里 → 不重复
    expect(matchCurated(tiny, 'openai_chat::Gpt 6.3 Astra').flagship?.map((m) => m.label)).toEqual(['Gpt 6.3 Astra'])
    // 默认机型不在实时列表里 → 忽略；没有快速款/免费款 → 两组隐藏
    const curated = matchCurated(tiny, 'openai_chat::no-such-model')
    expect(curated.flagship?.map((m) => m.label)).toEqual(['Gpt 6.3 Astra'])
    expect(curated.fast).toBeUndefined()
    expect(curated.free).toBeUndefined()
    // 没有 defModel（旧调用方式）同样成立
    expect(matchCurated(tiny).flagship?.map((m) => m.label)).toEqual(['Gpt 6.3 Astra'])
  })

  it('cleanGeneratedTitle strips decorations and caps length (R116.3)', () => {
    expect(cleanGeneratedTitle('RGB 灯效调优')).toBe('RGB 灯效调优')
    expect(cleanGeneratedTitle('「RGB 灯效调优」')).toBe('RGB 灯效调优')
    expect(cleanGeneratedTitle('标题：RGB 灯效调优')).toBe('RGB 灯效调优')
    expect(cleanGeneratedTitle('### RGB 灯效调优')).toBe('RGB 灯效调优')
    expect(cleanGeneratedTitle('RGB 灯效调优。')).toBe('RGB 灯效调优')
    // multi-line: first non-empty line wins
    expect(cleanGeneratedTitle('\n\nRGB 灯效调优\n第二行解释')).toBe('RGB 灯效调优')
    // over-length title caps at 24 chars
    expect(cleanGeneratedTitle('一'.repeat(40))).toBe('一'.repeat(24))
    // nothing usable → '' (caller keeps the fallback)
    expect(cleanGeneratedTitle('')).toBe('')
    expect(cleanGeneratedTitle('。。。')).toBe('')
  })

  it('sessions round-trip the titled flag (R116.3)', () => {
    const sessions: Ai8Session[] = [{ id: 9, model: 'm', title: 't', turns: [], createdAt: 1, updatedAt: 2, titled: true }]
    writeSessions(sessions)
    expect(readSessions()[0].titled).toBe(true)
  })

  it('input history dedupes, fronts, and caps at 50 (R117.8)', () => {
    expect(readInputHistory()).toEqual([])
    pushInputHistory('第一条')
    pushInputHistory('第二条')
    expect(readInputHistory()).toEqual(['第二条', '第一条'])
    pushInputHistory('第一条')
    expect(readInputHistory()).toEqual(['第一条', '第二条'])
    for (let i = 0; i < 60; i++) pushInputHistory(`h${i}`)
    expect(readInputHistory().length).toBe(50)
    expect(readInputHistory()[0]).toBe('h59')
    expect(pushInputHistory('   ')).toEqual(readInputHistory())
  })

  it('sessions round-trip the draw kind (R117.4)', () => {
    const sessions: Ai8Session[] = [{ id: 'draw-1', kind: 'draw', model: 'mj', title: '猫', turns: [], createdAt: 1, updatedAt: 2 }]
    writeSessions(sessions)
    expect(readSessions()[0].kind).toBe('draw')
  })

  it('sessions round-trip the batch meta + per-file timer fields (R126)', () => {
    const sessions: Ai8Session[] = [{
      id: 'draw-b1', kind: 'draw', model: 'doubao-seedream-5-0', title: '批量 · scenes', createdAt: 1, updatedAt: 2,
      batch: { folder: 'C:/scenes', total: 12, done: 3, failed: 1, startedAt: 1000, finished: false },
      turns: [
        { role: 'assistant', content: '绘画中…', file: 'S01A.md', timerStart: 1234 },
        { role: 'assistant', content: 'https://cdn/a.png', images: ['https://cdn/a.png'], file: 'S00.md', elapsed: 47 },
      ],
    }]
    writeSessions(sessions)
    const back = readSessions()[0]
    expect(back.batch).toEqual({ folder: 'C:/scenes', total: 12, done: 3, failed: 1, startedAt: 1000, finished: false })
    expect(back.turns[0]).toMatchObject({ file: 'S01A.md', timerStart: 1234 })
    expect(back.turns[1]).toMatchObject({ file: 'S00.md', elapsed: 47 })
  })

  it('sessions round-trip the video kind + videoUrl turn (R121)', () => {
    const sessions: Ai8Session[] = [{ id: 'video-1', kind: 'video', model: 'kling', title: '猫追激光', turns: [{ role: 'assistant', content: 'https://v/x.mp4', videoUrl: 'https://v/x.mp4' }], createdAt: 1, updatedAt: 2 }]
    writeSessions(sessions)
    const back = readSessions()[0]
    expect(back.kind).toBe('video')
    expect(back.turns[0].videoUrl).toBe('https://v/x.mp4')
  })
})
