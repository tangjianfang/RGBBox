// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'
import { SettingsView, type SettingsViewProps } from '../../../src/renderer/src/components/SettingsView'

beforeEach(() => { localStorage.clear(); cleanup() })

function makeProps(over: Partial<SettingsViewProps> = {}): SettingsViewProps {
  return {
    running: true,
    onToggleEngine: vi.fn(),
    powerSaveBlock: false,
    onPowerSaveBlock: vi.fn(),
    autoLaunch: false,
    onAutoLaunch: vi.fn(),
    cornerDockHidden: false,
    onCornerDockHidden: vi.fn(),
    screensaverEnabled: false,
    screensaverMinutes: 5,
    onScreensaver: vi.fn(),
    snipHotkey: 'Alt+A',
    onSnipHotkey: vi.fn(),
    uiFontScale: 'md',
    onUiFontScale: vi.fn(),
    uiTheme: 'dark',
    onUiTheme: vi.fn(),
    ...over
  }
}

describe('SettingsView', () => {
  it('renders the four config groups (appearance added by R160.4; AI group moved to AI Lab, R88)', () => {
    const { container } = render(<SettingsView {...makeProps()} />)
    const groups = container.querySelectorAll('.settings-group h3')
    const titles = [...groups].map((g) => g.textContent)
    expect(titles).toEqual([
      'settings.group.run', 'settings.group.screensaver', 'settings.group.hotkey', 'settings.group.appearance', 'settings.group.games',
      'settings.group.gestures',
    ])
  })

  it('R306/T8: gesture macros — preset apply persists, matrix edits round-trip, conflicts surface live', () => {
    const { container } = render(<SettingsView {...makeProps()} />)
    const section = container.querySelector('[data-macro="gestures"]') as HTMLElement
    expect(section).toBeTruthy()
    // preset picker: default + the three shipped presets
    const presetSel = section.querySelector('[data-setting="macro-preset"]') as HTMLSelectElement
    expect(presetSel.options.length).toBe(4)
    fireEvent.change(presetSel, { target: { value: 'party' } })
    // R309d: applying is TWO-STEP now — the preview shows the exact cell diffs
    // and nothing is stored until 确认
    const stored = () => JSON.parse(localStorage.getItem('rgbbox:gestureMacros') ?? 'null')
    expect(stored()).toBeNull()
    const preview = section.querySelector('[data-field="macro-preview"]') as HTMLElement
    expect(preview).toBeTruthy()
    expect(preview.querySelectorAll('[data-diff]').length).toBeGreaterThan(0)
    expect(preview.textContent).toContain('dir8')
    fireEvent.click(preview.querySelector('[data-action="macro-apply"]') as HTMLElement)
    expect(stored().dir8.workspace.action).toBe('brightnessStep')
    expect(section.querySelector('[data-field="macro-preview"]')).toBeNull()
    // shipped preset → zero conflicts
    expect(section.querySelector('[data-field="macro-conflicts"]')!.textContent).toContain('0')
    // editing one cell through the matrix round-trips the same storage
    const cell = section.querySelector('[data-cell="dir8:workspace"]') as HTMLSelectElement
    fireEvent.change(cell, { target: { value: 'nextCurated' } })
    expect(stored().dir8.workspace.action).toBe('nextCurated')
    // games scenes stay exempt — no games column in the matrix
    expect(section.querySelector('[data-cell="pinch:games"]')).toBeNull()
  })

  it('R331: the 8-column macro matrix lives inside a scrollable region (never spills out of its card)', () => {
    const { container } = render(<SettingsView {...makeProps()} />)
    const region = container.querySelector('.macro-table-scroll')
    expect(region).toBeTruthy()
    expect(region!.getAttribute('role')).toBe('region')
    // the table rides INSIDE the region — a direct card child can overflow the card
    expect(region!.querySelector('.macro-table')).toBeTruthy()
    expect(container.querySelector('.settings-group > .macro-table')).toBeNull()
    // the full matrix moved along: 6 gestures × 7 scenes (games exempt)
    expect(region!.querySelectorAll('select.macro-cell').length).toBe(42)
  })

  it('runtime group: engine toggle, powerSaveBlock, autoLaunch callbacks fire', () => {
    const props = makeProps()
    const { container } = render(<SettingsView {...props} />)
    fireEvent.click(container.querySelector('.settings-group .icon-button') as HTMLElement)
    expect(props.onToggleEngine).toHaveBeenCalledOnce()
    const checks = [...container.querySelectorAll('.settings-group label.status-panel input[type="checkbox"]')]
    fireEvent.click(checks[0]); fireEvent.click(checks[1])
    expect(props.onPowerSaveBlock).toHaveBeenCalledWith(true)
    expect(props.onAutoLaunch).toHaveBeenCalledWith(true)
  })

  // R339: 悬浮坞（AI 听音 / 手势助手）关闭后从「运行」组重新打开。
  it('R339: corner-dock switch reflects cornerDockHidden and fires onCornerDockHidden', () => {
    const props = makeProps({ cornerDockHidden: true })
    const { container } = render(<SettingsView {...props} />)
    const run = container.querySelector('[data-group="run"]')!
    expect(run.textContent).toContain('settings.dock.label')
    expect(run.textContent).toContain('settings.dock.off')
    const dock = run.querySelector('label.status-panel input[aria-label="settings.dock.label"]') as HTMLInputElement
    expect(dock.checked).toBe(false) // hidden → unchecked
    fireEvent.click(dock)
    expect(props.onCornerDockHidden).toHaveBeenCalledWith(false) // 重新打开
  })

  it('screensaver toggle + threshold fire onScreensaver', () => {
    const props = makeProps({ screensaverEnabled: true, screensaverMinutes: 5 })
    const { container } = render(<SettingsView {...props} />)
    // 按 data-group 取（R339 起「运行」组多了一枚悬浮坞开关，位置索引不再稳定）
    const screensaver = container.querySelector('[data-group="screensaver"] label.status-panel input[type="checkbox"]') as HTMLInputElement
    fireEvent.click(screensaver)
    expect(props.onScreensaver).toHaveBeenCalledWith({ enabled: false })
    const select = container.querySelector('.settings-group select[data-setting="screensaver-minutes"]') as HTMLSelectElement
    fireEvent.change(select, { target: { value: '10' } })
    expect(props.onScreensaver).toHaveBeenCalledWith({ idleMinutes: 10 })
  })

  it('snip hotkey select fires onSnipHotkey', () => {
    const props = makeProps()
    const { container } = render(<SettingsView {...props} />)
    const select = container.querySelector('select[data-setting="snip-hotkey"]') as HTMLSelectElement
    expect([...select.querySelectorAll('option')].length).toBeGreaterThan(1)
    fireEvent.change(select, { target: { value: select.options[1].value } })
    expect(props.onSnipHotkey).toHaveBeenCalledWith(select.options[1].value)
  })

  it('ai group is gone (moved to AI Lab, R88)', () => {
    const { container } = render(<SettingsView {...makeProps()} />)
    expect(container.querySelector('.settings-group[data-group="ai"]')).toBeNull()
  })

  it('R160.4: font-scale select offers the five tiers and fires onUiFontScale', () => {
    const props = makeProps()
    const { container } = render(<SettingsView {...props} />)
    const select = container.querySelector('select[data-setting="ui-font-scale"]') as HTMLSelectElement
    expect([...select.querySelectorAll('option')].map((o) => o.value)).toEqual(['xs', 'sm', 'md', 'lg', 'xl'])
    fireEvent.change(select, { target: { value: 'lg' } })
    expect(props.onUiFontScale).toHaveBeenCalledWith('lg')
  })

  it('R148 S5: theme select offers dark/light/system and fires onUiTheme', () => {
    const props = makeProps()
    const { container } = render(<SettingsView {...props} />)
    const select = container.querySelector('select[data-setting="ui-theme"]') as HTMLSelectElement
    expect([...select.querySelectorAll('option')].map((o) => o.value)).toEqual(['dark', 'light', 'system'])
    fireEvent.change(select, { target: { value: 'light' } })
    expect(props.onUiTheme).toHaveBeenCalledWith('light')
  })

  it('R236.3: privacy note renders inside the appearance group', () => {
    const { container } = render(<SettingsView {...makeProps()} />)
    const note = container.querySelector('[data-field="privacy-note"]')
    expect(note).not.toBeNull()
    // label + statement both come from i18n (t returns the key in tests)
    expect(note?.textContent).toContain('settings.privacy.label')
    expect(note?.textContent).toContain('settings.privacy.note')
    // it sits under the appearance group, not a group of its own
    const groups = container.querySelectorAll('.settings-group')
    expect(groups.length).toBe(6) // R306/T8 added the gestures macro group
    expect(groups[3].contains(note as Node)).toBe(true)
  })
})
