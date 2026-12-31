// @vitest-environment happy-dom
// R142-E4b: the app-wide gesture assistant — toggle mounts the cursor overlay
// + badge; the chord 'menu' opens the radial; a direction gesture moves the
// selection; pinch (queue 'space') navigates. FakeHost plays the vision host.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import { VisionAssistant } from '../../../../src/renderer/src/components/vision/VisionAssistant'
import { setupRendererMocks } from '../../_helpers'
import type { EffectLayer } from '../../../../../src/shared/types'
import { PROTO_VERSION } from '../../../../src/renderer/src/vision/hostProtocol'

class FakeHost {
  channel: BroadcastChannel
  received: Array<{ type: string; [k: string]: unknown }> = []
  constructor() {
    this.channel = new BroadcastChannel('rgbbox-vision')
    this.channel.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type: string }
      this.received.push(msg)
      if (msg.type === 'init') this.channel.postMessage({ type: 'ready', delegate: 'GPU', v: PROTO_VERSION })
    }
  }
  send(msg: unknown): void { this.channel.postMessage(msg) }
  dispose(): void { this.channel.close() }
}

let host: FakeHost
let rgbbox: ReturnType<typeof setupRendererMocks>
const onNavigate = vi.fn()

beforeEach(() => {
  rgbbox = setupRendererMocks()
  localStorage.clear()
  // R246: these are the pre-onboarding-behavior locks — an already-onboarded
  // user (the wizard's own tests live in VisionOnboarding.test.tsx).
  localStorage.setItem('rgbbox:visionOnboarded', '1')
  host = new FakeHost()
  cleanup()
  // R282: 右下角悬浮坞(App 层渲染)——测试 DOM 挂同款容器供 portal 落位
  document.querySelector('.corner-dock')?.remove()
  document.body.insertAdjacentHTML('beforeend', '<div class="corner-dock"></div>')
})
// R223.5: 防御性 teardown——beforeEach 若中途抛错 host 未赋值,这里不再
// 连环 TypeError 掩盖一手错误
afterEach(() => host?.dispose())

const ACTIVE = { state: 'active', label: 'x', geom: { palm: { x: 0.5, y: 0.5 }, pinch: 1.1, scale: 0.18 }, stats: { infer: { n: 9, p50: 8, p95: 12, mean: 9 }, fps: 60, inferFps: 30, delegate: 'GPU', lowFps: false } }

function mount() {
  const root = document.createElement('main')
  document.body.appendChild(root)
  const rootRef = { current: root } as React.RefObject<HTMLElement | null>
  return render(<VisionAssistant activeView="dashboard" onNavigate={onNavigate} rootRef={rootRef} />)
}

describe('renderer/components/vision/VisionAssistant (R142-E4b)', () => {
  it('renders the toggle pill; enabling mounts badge + cursor and opens the host window', async () => {
    const { container } = mount()
    const pill = document.querySelector('.vision-assistant-pill') as HTMLButtonElement
    expect(pill).toBeTruthy()
    expect(container.querySelector('.vision-assistant-badge')).toBeNull()
    await act(async () => { fireEvent.click(pill) })
    await act(async () => { host.send({ type: 'snapshot', snapshot: ACTIVE }) })
    await waitFor(() => {
      expect(container.querySelector('.vision-assistant-badge')).toBeTruthy()
    })
    expect(rgbbox.visionHostOpen).toHaveBeenCalled()
    expect(document.querySelector('.vision-cursor')).toBeTruthy()
    expect(localStorage.getItem('rgbbox:visionAssistant')).toBe('1')
  })

  it('chord menu opens the radial; direction selects; pinch navigates to the view', async () => {
    const { container } = mount()
    await act(async () => { fireEvent.click(document.querySelector('.vision-assistant-pill') as HTMLButtonElement) })
    await act(async () => { host.send({ type: 'snapshot', snapshot: ACTIVE }) })
    await waitFor(() => expect(container.querySelector('.vision-assistant-badge')).toBeTruthy())
    await act(async () => {
      host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'menu', down: true }] })
    })
    await waitFor(() => expect(container.querySelector('.vision-radial')).toBeTruthy())
    // direction 'right' → slot 0 (workspace)
    await act(async () => {
      host.send({ type: 'events', events: [{ kind: 'direction', key: 'ArrowRight', down: true, dir: 'right' }] })
    })
    await waitFor(() => expect(container.querySelectorAll('.vision-radial-item')[0].className).toContain('sel'))
    // pinch confirm → navigate
    await act(async () => {
      host.send({ type: 'events', events: [{ kind: 'pinch', key: 'Space', down: true }] })
    })
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith('workspace'))
    await waitFor(() => expect(container.querySelector('.vision-radial')).toBeNull())
  })

  it('R306/T11: reserved chords land real consumers — pause toggles the session, next pages the radial, cancel dismisses it', async () => {
    const { container } = mount()
    await act(async () => { fireEvent.click(document.querySelector('.vision-assistant-pill') as HTMLButtonElement) })
    await act(async () => { host.send({ type: 'snapshot', snapshot: ACTIVE }) })
    await waitFor(() => expect(container.querySelector('.vision-assistant-badge')).toBeTruthy())
    // pause → the host receives {type:'pause', p:true}; again → resume
    await act(async () => { host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'pause', down: true }] }) })
    await waitFor(() => expect(host.received.filter((m) => m.type === 'pause' && m.p === true).length).toBe(1))
    await act(async () => { host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'pause', down: true }] }) })
    await waitFor(() => expect(host.received.filter((m) => m.type === 'pause' && m.p === false).length).toBe(1))
    // open the radial; next advances the selection (default 4 → 5)
    await act(async () => { host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'menu', down: true }] }) })
    await waitFor(() => expect(container.querySelector('.vision-radial')).toBeTruthy())
    await act(async () => { host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'next', down: true }] }) })
    await waitFor(() => expect(container.querySelectorAll('.vision-radial-item')[5].className).toContain('sel'))
    // cancel dismisses the radial (topmost overlay)
    await act(async () => { host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'cancel', down: true }] }) })
    await waitFor(() => expect(container.querySelector('.vision-radial')).toBeNull())
  })

  it('no pill inside the games view (the games hook owns the lifecycle there)', () => {
    const root = document.createElement('main')
    document.body.appendChild(root)
    const { container } = render(
      <VisionAssistant activeView="games" onNavigate={onNavigate} rootRef={{ current: root } as React.RefObject<HTMLElement | null>} />,
    )
    expect(document.querySelector('.vision-assistant-pill')).toBeNull()
  })

  // R247: 灯效环 v2 E2E over the FakeHost event stream — pinch held ≥600ms
  // adjusts the brightness parameter continuously (palm.y → intensity),
  // pinch up fixes it; the open-palm hold freezes the vision stream and a
  // second palm resumes it (host receives pause p:true / p:false).
  it('R247: pinch-hold adjusts brightness continuously; open palm freezes and resumes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const onUpdateLightLayer = vi.fn()
      const layer = (intensity: number): EffectLayer => ({
        id: 'l1', name: 'Rainbow', kind: 'rainbow', enabled: true, opacity: 1, blendMode: 'normal',
        parameters: { intensity, speed: 1 },
      })
      const root = document.createElement('main')
      document.body.appendChild(root)
      const { container } = render(
        <VisionAssistant
          activeView="dashboard"
          onNavigate={onNavigate}
          rootRef={{ current: root } as React.RefObject<HTMLElement | null>}
          curatedKinds={['rainbow', 'aurora']}
          onApplyLight={vi.fn()}
          selectedLayer={layer(0.5)}
          onUpdateLightLayer={onUpdateLightLayer}
        />,
      )
      await act(async () => { fireEvent.click(document.querySelector('.vision-assistant-pill') as HTMLButtonElement) })
      const snap = (y: number): void => {
        host.send({ type: 'snapshot', snapshot: { ...ACTIVE, geom: { palm: { x: 0.5, y }, pinch: 1.1, scale: 0.18 } } })
      }
      await act(async () => { snap(0.6) })
      await waitFor(() => expect(container.querySelector('.vision-assistant-badge')).toBeTruthy())

      await act(async () => {
        host.send({ type: 'events', events: [{ kind: 'pinch', key: 'Space', down: true }] })
      })
      await act(async () => { vi.advanceTimersByTime(600) }) // ≥600ms hold gate
      expect(container.querySelector('.vision-light-adjust')).toBeTruthy()
      expect(onUpdateLightLayer).toHaveBeenCalledTimes(1)
      expect(onUpdateLightLayer).toHaveBeenLastCalledWith({ parameters: { intensity: 0.4, speed: 1 } })

      await act(async () => { snap(0.2); vi.advanceTimersByTime(40) }) // hand up → brighter
      expect(onUpdateLightLayer).toHaveBeenLastCalledWith({ parameters: { intensity: 0.8, speed: 1 } })
      await act(async () => { snap(1); vi.advanceTimersByTime(40) }) // hand down → clamped min
      expect(onUpdateLightLayer).toHaveBeenLastCalledWith({ parameters: { intensity: 0, speed: 1 } })
      expect(onUpdateLightLayer).toHaveBeenCalledTimes(3)

      await act(async () => {
        host.send({ type: 'events', events: [{ kind: 'pinch', key: 'Space', down: false }] })
      })
      expect(container.querySelector('.vision-light-adjust')).toBeNull()

      await act(async () => {
        host.send({ type: 'events', events: [{ kind: 'offhand', name: 'pause', key: null, down: true }] })
      })
      expect(container.querySelector('.vision-light-frozen')).toBeTruthy()
      const pauses = host.received.filter((m) => m.type === 'pause') as Array<{ p: boolean }>
      expect(pauses).toHaveLength(1)
      expect(pauses[0].p).toBe(true)

      await act(async () => {
        vi.advanceTimersByTime(800) // past the freeze-toggle cooldown
        host.send({ type: 'events', events: [{ kind: 'offhand', name: 'pause', key: null, down: true }] })
      })
      expect(container.querySelector('.vision-light-frozen')).toBeNull()
      const pauses2 = host.received.filter((m) => m.type === 'pause') as Array<{ p: boolean }>
      expect(pauses2).toHaveLength(2)
      expect(pauses2[1].p).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('R246: first enable mounts the onboarding wizard; radial suppressed while open; Esc skip persists', async () => {
    localStorage.removeItem('rgbbox:visionOnboarded') // the first-run state
    const { container } = mount()
    await act(async () => { fireEvent.click(document.querySelector('.vision-assistant-pill') as HTMLButtonElement) })
    await act(async () => { host.send({ type: 'snapshot', snapshot: ACTIVE }) })
    await waitFor(() => expect(document.querySelector('.vision-onboarding')).toBeTruthy())
    // the badge still renders alongside — the wizard is an overlay, not a takeover
    await waitFor(() => expect(container.querySelector('.vision-assistant-badge')).toBeTruthy())
    // chord menu is the wizard's gesture while it is open — no radial behind
    await act(async () => {
      host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'menu', down: true }] })
    })
    expect(container.querySelector('.vision-radial')).toBeNull()
    // let the wizard walk env →(1s stability)→ cal → gestures so the funnel
    // records the calibration milestone before the skip
    await waitFor(() => expect(document.querySelector('.vision-onboarding[data-step="gestures"]')).toBeTruthy(), { timeout: 3000 })
    // Esc = skip → persisted + overlay gone + the funnel counted the open
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
    await waitFor(() => expect(document.querySelector('.vision-onboarding')).toBeNull())
    expect(localStorage.getItem('rgbbox:visionOnboarded')).toBe('1')
    expect(JSON.parse(localStorage.getItem('rgbbox:visionFunnel') ?? '{}')).toEqual({ opened: 1, calDone: 1, firstCmd: 0 })
    // and the radial works again once the wizard is gone
    await act(async () => {
      host.send({ type: 'events', events: [{ kind: 'chord', key: null, name: 'menu', down: true }] })
    })
    await waitFor(() => expect(container.querySelector('.vision-radial')).toBeTruthy())
  })

  // R339: 悬浮坞被关闭（系统设置 / 坞上「×」）→ 不再投递 pill；助手正开着则
  // 同步关闭——摄像头开着却无处可关是不可接受的。
  it('R339: dockHidden drops the pill and switches a running assistant off', async () => {
    localStorage.setItem('rgbbox:visionAssistant', '1') // 开机即开
    const root = document.createElement('main')
    document.body.appendChild(root)
    const rootRef = { current: root } as React.RefObject<HTMLElement | null>
    const { rerender } = render(<VisionAssistant activeView="dashboard" onNavigate={onNavigate} rootRef={rootRef} />)
    expect(document.querySelector('.vision-assistant-pill')).toBeTruthy()
    rerender(<VisionAssistant activeView="dashboard" onNavigate={onNavigate} rootRef={rootRef} dockHidden />)
    await waitFor(() => expect(localStorage.getItem('rgbbox:visionAssistant')).toBe('0'))
    expect(document.querySelector('.vision-assistant-pill')).toBeNull()
    // 重新打开坞 → pill 回来，但助手保持关闭（不自动重启摄像头）
    rerender(<VisionAssistant activeView="dashboard" onNavigate={onNavigate} rootRef={rootRef} dockHidden={false} />)
    expect(document.querySelector('.vision-assistant-pill')).toBeTruthy()
    expect(localStorage.getItem('rgbbox:visionAssistant')).toBe('0')
  })
})
