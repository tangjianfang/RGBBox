/**
 * playlistRefresh — R339 刷新文件夹：把重扫描结果按绝对路径合并回播放列表（纯函数）。
 *
 * - 新文件以 `节点路径/相对目录` 分组**追加**到列表尾部（既有条目位置不动 →
 *   currentVideoIndex 下标稳定；节点内显示 / 连播序由 buildPlaylistTree 排序）；
 * - 子树内盘上已不存在的条目标 missing（不删、保进度），重新出现的清除标记；
 * - 无 media:// 路径的条目（blob:/远程）不参与比对，也不用于定位目录。
 * 无 DOM / Electron 依赖。
 */
import type { PlaylistTreeNode } from './playlistSequence'

export interface RefreshItemLike {
  id: string
  name: string
  url?: string
  group: string
  missing?: boolean
}

export interface ScannedLike {
  path: string
  name: string
  /** 所在目录相对根的路径（'' = 根）。 */
  rel: string
}

export interface RefreshResult<T> {
  items: T[]
  added: number
  /** 本次新标记为失效的条目数。 */
  missing: number
  /** 之前失效、本次重新出现的条目数。 */
  restored: number
  /** 新条目引入的分组路径（需补进折叠态表）。 */
  newGroups: string[]
}

/** media://local?p= 的本地路径；非 media URL 返回 ''。 */
export function mediaPathOf(url?: string): string {
  if (!url || !url.startsWith('media://')) return ''
  try { return new URL(url).searchParams.get('p') ?? '' } catch { return '' }
}

/** 路径比较键：分隔符归一；带盘符的 Windows 路径大小写不敏感。 */
function pathKey(p: string): string {
  const norm = p.replace(/\\/g, '/')
  return /^[a-zA-Z]:\//.test(norm) ? norm.toLowerCase() : norm
}

function dirname(p: string): string {
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return cut > 0 ? p.slice(0, cut) : ''
}

/**
 * 节点在磁盘上的目录：有直接条目时取其所在目录（手动分组的混合目录按首个
 * 条目算）；无直接条目的隐式祖先节点由后代条目按 group 相对路径反推。
 * 子树内没有任何本地条目时返回 null。
 */
export function resolveNodeDirectory(items: RefreshItemLike[], node: PlaylistTreeNode): string | null {
  const firstLocal = (n: PlaylistTreeNode): RefreshItemLike | undefined =>
    n.indices.map(i => items[i]).find(v => v && mediaPathOf(v.url))
  const direct = firstLocal(node)
  if (direct) return dirname(mediaPathOf(direct.url))
  const stack = [...node.children]
  while (stack.length) {
    const n = stack.shift()!
    const hit = firstLocal(n)
    if (hit) {
      // hit.group = node.path + '/' + below…；从文件所在目录逐段上溯 below 的层数
      const below = hit.group.slice(node.path.length + 1).split('/')
      let dir = dirname(mediaPathOf(hit.url))
      for (let i = 0; i < below.length; i++) dir = dirname(dir)
      return dir || null
    }
    stack.push(...n.children)
  }
  return null
}

/** 合并重扫描结果（见文件头）。genId 为新条目生成 id。 */
export function mergeRescannedFolder<T extends RefreshItemLike>(
  items: T[],
  nodePath: string,
  scanned: ScannedLike[],
  genId: (i: number) => string,
): RefreshResult<T> {
  const inSubtree = (g: string) => g === nodePath || g.startsWith(`${nodePath}/`)
  const onDisk = new Set(scanned.map(s => pathKey(s.path)))
  // 已在列表里的路径一律不重复添加——同一目录下属于别的分组的条目（手动分组 /
  // 共享目录）扫描时也会回来，它们不属于本节点，不追加也不标失效
  const known = new Set<string>()
  for (const v of items) {
    const p = mediaPathOf(v.url)
    if (p) known.add(pathKey(p))
  }
  let missing = 0
  let restored = 0
  const mapped = items.map(v => {
    const p = mediaPathOf(v.url)
    if (!p || !inSubtree(v.group)) return v
    const key = pathKey(p)
    const present = onDisk.has(key)
    if (!present && !v.missing) { missing++; return { ...v, missing: true } }
    if (present && v.missing) { restored++; return { ...v, missing: false } }
    return v
  })
  const newItems: T[] = []
  const newGroups: string[] = []
  scanned.forEach((s, i) => {
    if (known.has(pathKey(s.path))) return
    const group = s.rel ? `${nodePath}/${s.rel}` : nodePath
    // 节点自身的路径不是「新分组」；只有新出现的子夹需要补进折叠态表
    if (group !== nodePath && !newGroups.includes(group)) newGroups.push(group)
    newItems.push({
      id: genId(i),
      name: s.name,
      url: `media://local?p=${encodeURIComponent(s.path)}`,
      group,
    } as T)
  })
  return {
    items: newItems.length ? [...mapped, ...newItems] : mapped,
    added: newItems.length,
    missing,
    restored,
    newGroups,
  }
}
