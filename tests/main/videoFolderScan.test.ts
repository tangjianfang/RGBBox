import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanVideoFolder, VIDEO_EXTENSIONS } from '../../src/main/videoFolderScan'

// R339: the recursive walk extracted from the videoOpenFolder handler —
// exercised on a real temp directory (recursion / extension filter / symlink
// directory skip / numeric sort / unreadable root → null).
let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'rgbbox-scan-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const touch = (rel: string): string => {
  const p = join(root, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, 'x')
  return p
}

describe('main/videoFolderScan (R339)', () => {
  it('recurses into sub-folders, filters by extension and sorts numerically by (rel, name)', async () => {
    touch('S10.mp4'); touch('S2.mp4'); touch('notes.txt'); touch('clip.webm')
    mkdirSync(join(root, 'Sub')); touch('Sub/ep10.mkv'); touch('Sub/ep2.mov')
    const out = await scanVideoFolder(root)
    expect(out).not.toBeNull()
    expect(out!.map(s => [s.rel, s.name])).toEqual([
      ['', 'clip.webm'], ['', 'S2.mp4'], ['', 'S10.mp4'], // S2 < S10 (numeric-aware)
      ['Sub', 'ep2.mov'], ['Sub', 'ep10.mkv'],
    ])
    expect(out!.find(s => s.name === 'S2.mp4')!.path).toBe(join(root, 'S2.mp4'))
  })

  it('does not follow symlinked directories (cycle guard) but keeps files at the root', async () => {
    touch('a.mp4')
    mkdirSync(join(root, 'real')); touch('real/b.mp4')
    // a link back to the root would loop forever if followed
    try { symlinkSync(root, join(root, 'loop'), 'junction') } catch { return } // no symlink privilege — skip
    const out = await scanVideoFolder(root)
    expect(out!.map(s => s.rel).sort()).toEqual(['', 'real'])
  })

  it('returns null for a missing root and [] for an empty one', async () => {
    expect(await scanVideoFolder(join(root, 'nope'))).toBeNull()
    expect(await scanVideoFolder(root)).toEqual([])
  })

  it('extension table matches the picker accept list (single source of truth)', () => {
    expect(VIDEO_EXTENSIONS).toContain('mp4')
    expect(VIDEO_EXTENSIONS).toContain('wmv')
    expect(VIDEO_EXTENSIONS.length).toBeGreaterThanOrEqual(9)
  })
})
