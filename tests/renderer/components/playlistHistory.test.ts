// R339: 播放记录纯函数——每个文件夹一条「上次播放」+ 相对时间文案。
import { describe, it, expect } from 'vitest'
import { buildPlayRecords, formatRelativeTime } from '../../../src/renderer/src/components/video/playlistHistory'

describe('video/playlistHistory (R339)', () => {
  const items = [
    { id: 'a1', name: 'a1.mp4', group: 'Show', lastPlayedAt: 1000 },
    { id: 'a2', name: 'a2.mp4', group: 'Show', lastPlayedAt: 3000 }, // Show 里最新的一条
    { id: 'b1', name: 'b1.mp4', group: 'Movies/S2', lastPlayedAt: 2000, missing: true },
    { id: 'c1', name: 'c1.mp4', group: 'Movies' }, // 从未播放——不出现
    { id: 'd1', name: 'd1.mp4', group: 'Docs', lastPlayedAt: 3000 }, // 与 a2 同刻 → 列表序稳定
  ]

  it('one record per folder, newest first, missing flagged, index points at the item', () => {
    const r = buildPlayRecords(items)
    expect(r.map(x => x.folder)).toEqual(['Show', 'Docs', 'S2'])
    expect(r[0]).toEqual({ index: 1, itemId: 'a2', group: 'Show', folder: 'Show', name: 'a2.mp4', at: 3000, missing: false })
    expect(r[2]).toMatchObject({ itemId: 'b1', group: 'Movies/S2', missing: true })
    expect(buildPlayRecords([{ id: 'x', name: 'x', group: 'G' }])).toEqual([])
  })

  it('formatRelativeTime buckets by minute / hour / day, then falls back to a date', () => {
    const now = 10 * 3600_000
    expect(formatRelativeTime(now - 30_000, 'en', now)).toBe('now')
    expect(formatRelativeTime(now - 5 * 60_000, 'en', now)).toBe('5 minutes ago')
    expect(formatRelativeTime(now - 3 * 3600_000, 'en', now)).toBe('3 hours ago')
    expect(formatRelativeTime(now - 2 * 86400_000, 'en', now)).toBe('2 days ago')
    expect(formatRelativeTime(now - 30_000, 'zh', now)).toBe('现在')
    expect(formatRelativeTime(now - 3 * 3600_000, 'zh', now)).toBe('3小时前')
    // future timestamps (clock skew) read as "now", not "+n minutes ago"
    expect(formatRelativeTime(now + 90_000, 'en', now)).toBe('now')
    // older than a week → plain date
    const old = now - 8 * 86400_000
    expect(formatRelativeTime(old, 'en', now)).toBe(new Date(old).toLocaleDateString('en'))
  })
})
