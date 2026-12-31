/**
 * videoFolderScan — R339 视频文件夹递归扫描（主进程纯模块）。
 *
 * 从 videoOpenFolder handler 内联的 walk（R334）抽出，供「打开文件夹」与
 * 「刷新播放列表文件夹」两个 handler 共用：递归 readdir、跳符号链接目录
 * （Dirent.isDirectory 对符号链接为 false，天然防环）、扩展名过滤、按
 * （相对目录，文件名）数字感知排序。只返回相对目录 rel（'' = 根），分组
 * 前缀由调用方决定——打开时 folder = '根名/rel'，刷新时 group = '节点路径/rel'。
 * 无 Electron / dialog 依赖，可用临时目录单测。
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'ts', 'm4v', 'wmv']
const VIDEO_RE = new RegExp(`\\.(${VIDEO_EXTENSIONS.join('|')})$`, 'i')

export interface ScannedVideo {
  /** 绝对路径。 */
  path: string
  /** 文件名。 */
  name: string
  /** 所在目录相对根的路径（'/' 分层；'' = 根目录直接条目）。 */
  rel: string
}

/** 根目录不可读（不存在 / 非目录 / 无权限）时返回 null；空目录返回 []。 */
export async function scanVideoFolder(rootDir: string): Promise<ScannedVideo[] | null> {
  const collected: ScannedVideo[] = []
  let rootReadable = false
  const walk = async (rel: string): Promise<void> => {
    const dir = rel ? join(rootDir, rel) : rootDir
    let dirents: Array<import('node:fs').Dirent> = []
    try { dirents = await readdir(dir, { withFileTypes: true }) } catch { return }
    if (!rel) rootReadable = true
    for (const d of dirents) {
      if (d.isDirectory()) {
        await walk(rel ? `${rel}/${d.name}` : d.name)
      } else if (VIDEO_RE.test(d.name)) {
        collected.push({ path: join(dir, d.name), name: d.name, rel })
      }
    }
  }
  await walk('')
  if (!rootReadable) return null
  const numeric = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  collected.sort((a, b) => numeric.compare(a.rel, b.rel) || numeric.compare(a.name, b.name))
  return collected
}
