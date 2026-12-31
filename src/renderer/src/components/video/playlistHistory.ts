/**
 * playlistHistory — R339 播放记录纯函数：每个文件夹一条「上次播放」记录 +
 * 相对时间文案。条目的 lastPlayedAt 由 playVideoItem 起播时盖戳、随
 * video-playlist.json 持久化（旧数据无字段 = 无记录）。无 DOM / Electron 依赖。
 */

/** 列表条目最小结构（VideoItem 子集）。 */
export interface HistoryItemLike {
  id: string
  name: string
  group: string
  lastPlayedAt?: number
  missing?: boolean
}

/** 一条播放记录（每个 group 一条）。 */
export interface PlayRecord {
  /** 条目在列表中的索引（点击回播用）。 */
  index: number
  itemId: string
  /** 完整分组路径（'A/B'）。 */
  group: string
  /** 文件夹显示名（路径最后一段）。 */
  folder: string
  name: string
  /** 上次起播时间，epoch ms。 */
  at: number
  /** R317d 失效条目——记录保留但不可回播。 */
  missing: boolean
}

/** 每个 group 取 lastPlayedAt 最新的一条，按时间倒序；无时间戳的条目不参与。 */
export function buildPlayRecords(items: HistoryItemLike[]): PlayRecord[] {
  const latest = new Map<string, PlayRecord>()
  items.forEach((v, index) => {
    if (!v.lastPlayedAt) return
    const prev = latest.get(v.group)
    if (prev && prev.at >= v.lastPlayedAt) return
    latest.set(v.group, {
      index,
      itemId: v.id,
      group: v.group,
      folder: v.group.includes('/') ? v.group.slice(v.group.lastIndexOf('/') + 1) : v.group,
      name: v.name,
      at: v.lastPlayedAt,
      missing: !!v.missing,
    })
  })
  return [...latest.values()].sort((a, b) => b.at - a.at)
}

/**
 * 相对时间文案（Intl.RelativeTimeFormat，随应用语言）：1 分钟内「现在」、
 * 60 分钟内分钟、24 小时内小时、7 天内天，更早则落日期。未来时间戳按「现在」。
 * （「现在」直接给出：RelativeTimeFormat 对 0 的 numeric:'auto' 英文是
 * "this minute"，不是想要的 "now"。）
 */
export function formatRelativeTime(at: number, lang: string, now = Date.now()): string {
  const locale = lang === 'zh' ? 'zh' : 'en'
  const minutes = Math.floor((now - at) / 60000)
  if (minutes < 1) return locale === 'zh' ? '现在' : 'now'
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (minutes < 60) return rtf.format(-minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return rtf.format(-hours, 'hour')
  const days = Math.floor(hours / 24)
  if (days < 7) return rtf.format(-days, 'day')
  return new Date(at).toLocaleDateString(locale)
}
