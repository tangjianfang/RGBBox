// R339: 刷新文件夹——重扫描结果按绝对路径合并回播放列表（纯函数）。
import { describe, it, expect } from 'vitest'
import { mergeRescannedFolder, resolveNodeDirectory, mediaPathOf } from '../../../src/renderer/src/components/video/playlistRefresh'
import { buildPlaylistTree } from '../../../src/renderer/src/components/video/playlistSequence'

describe('video/playlistRefresh (R339)', () => {
  const p = (rel: string) => `media://local?p=${encodeURIComponent(`C:\\d\\${rel}`)}`
  const items = [
    { id: 'a1', name: 'a1.mp4', url: p('Show\\a1.mp4'), group: 'Show' },
    { id: 'a2', name: 'a2.mp4', url: p('Show\\a2.mp4'), group: 'Show' },
    { id: 's1', name: 's1.mp4', url: p('Show\\S2\\s1.mp4'), group: 'Show/S2' },
    { id: 'm1', name: 'm1.mp4', url: p('Movies\\m1.mp4'), group: 'Movies' }, // 别的文件夹——不碰
    { id: 'g1', name: 'gone.mp4', url: p('Show\\gone.mp4'), group: 'Show', missing: true }, // 回来了
    { id: 'r1', name: 'remote', url: 'https://x/y.mp4', group: 'Show' }, // 非本地——不比对
  ]
  const scanned = [
    { path: 'C:\\d\\Show\\a1.mp4', name: 'a1.mp4', rel: '' },
    { path: 'C:\\d\\Show\\a3.mp4', name: 'a3.mp4', rel: '' }, // 新增（a2 盘上没了）
    { path: 'C:\\d\\Show\\S2\\s1.mp4', name: 's1.mp4', rel: 'S2' },
    { path: 'C:\\d\\Show\\S3\\s9.mp4', name: 's9.mp4', rel: 'S3' }, // 新增子夹
    { path: 'C:\\d\\Show\\gone.mp4', name: 'gone.mp4', rel: '' }, // 失效条目重新出现
  ]

  it('resolveNodeDirectory: direct entries → their dir; implicit ancestor → derived; no local entry → null', () => {
    const show = buildPlaylistTree(items).find(n => n.name === 'Show')!
    expect(resolveNodeDirectory(items, show)).toBe('C:\\d\\Show')

    const implicit = [{ id: 'x', name: 'x.mp4', url: 'media://local?p=D%3A%5CRoot%5CSub%5Cx.mp4', group: 'Root/Sub' }]
    const [root] = buildPlaylistTree(implicit)
    expect(root.indices).toHaveLength(0)
    expect(resolveNodeDirectory(implicit, root)).toBe('D:\\Root')

    const noLocal = [{ id: 'u', name: 'u', url: 'blob:x', group: 'G' }]
    expect(resolveNodeDirectory(noLocal, { name: 'G', path: 'G', indices: [0], children: [] })).toBeNull()
  })

  it('mergeRescannedFolder appends new, marks vanished missing, restores returned, leaves others alone', () => {
    const r = mergeRescannedFolder(items, 'Show', scanned, i => `new-${i}`)
    expect(r.added).toBe(2)
    expect(r.missing).toBe(1)
    expect(r.restored).toBe(1)
    expect(r.newGroups).toEqual(['Show/S3'])
    // 既有条目位置不变（currentVideoIndex 下标稳定），新条目追加在尾部
    expect(r.items.slice(0, items.length).map(v => v.id)).toEqual(items.map(v => v.id))
    expect(r.items.find(v => v.id === 'a2')!.missing).toBe(true) // 盘上没了
    expect(r.items.find(v => v.id === 'g1')!.missing).toBe(false) // 回来了
    expect(r.items.find(v => v.id === 'a1')).toBe(items[0]) // 在盘上且本来正常 → 原引用
    expect(r.items.find(v => v.id === 'm1')!.missing).toBeUndefined() // 别的文件夹
    expect(r.items.find(v => v.id === 'r1')).toBe(items[5]) // 非本地条目原引用
    expect(r.items.find(v => v.id === 'new-1')).toMatchObject({ name: 'a3.mp4', group: 'Show' })
    expect(r.items.find(v => v.id === 'new-3')).toMatchObject({ name: 's9.mp4', group: 'Show/S3' })
    expect(mediaPathOf(r.items.find(v => v.id === 'new-3')!.url)).toBe('C:\\d\\Show\\S3\\s9.mp4')
  })

  it('a scanned file that already belongs to another group is neither duplicated nor touched', () => {
    // 同目录下属于别的分组（手动分组 / 共享目录）：扫描会把它带回来，但不是本节点的新增
    const shared = [
      { id: 'a1', name: 'a1.mp4', url: p('X\\a1.mp4'), group: 'X' },
      { id: 'b1', name: 'b1.mp4', url: p('X\\b1.mp4'), group: 'Y' },
    ]
    const r = mergeRescannedFolder(shared, 'X', [
      { path: 'C:\\d\\X\\a1.mp4', name: 'a1.mp4', rel: '' },
      { path: 'C:\\d\\X\\b1.mp4', name: 'b1.mp4', rel: '' },
    ], () => 'x')
    expect(r.added).toBe(0)
    expect(r.missing).toBe(0)
    expect(r.items).toHaveLength(2)
  })

  it('nothing changed → same array content, zero counts, no new items', () => {
    const same = scanned.filter(s => s.name !== 'a3.mp4' && s.name !== 's9.mp4')
    const r = mergeRescannedFolder(items, 'Show', same, () => 'x')
    expect(r.added).toBe(0)
    expect(r.items).toHaveLength(items.length)
    expect(r.items.map(v => v.id)).toEqual(items.map(v => v.id))
  })

  it('path keys ignore separator style and drive-letter case (Windows)', () => {
    const one = [{ id: 'a', name: 'a.mp4', url: 'media://local?p=c%3A%2Fd%2Fa.mp4', group: 'G' }]
    const r = mergeRescannedFolder(one, 'G', [{ path: 'C:\\D\\a.mp4', name: 'a.mp4', rel: '' }], () => 'x')
    expect(r.added).toBe(0)
    expect(r.missing).toBe(0)
    expect(mediaPathOf('https://x/y.mp4')).toBe('')
    expect(mediaPathOf(undefined)).toBe('')
  })
})
