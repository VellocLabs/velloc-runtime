import { describe, expect, it, vi } from 'vitest'
import {
  startWindowChrome,
  startWindowChromeThenSettleTheme,
  type WindowChromeOptions,
} from '../browser/boot/windowChrome'

const ORIGIN = 'chrome://custom-browser-nexus'

function rig(buildTime = '2026-11-30T17:18:46.512Z') {
  const target = new EventTarget()
  const hostWindow = { postMessage: vi.fn() } as unknown as WindowProxy
  const forwarded: unknown[] = []
  const sharedWorkerPort = {
    postMessage: vi.fn((message: unknown) => forwarded.push(message)),
  } as unknown as MessagePort
  const publishBuildInfo = vi.fn()
  const options: WindowChromeOptions = {
    hostWindow,
    hostOrigin: ORIGIN,
    sharedWorkerPort,
    homeDir: '/home/alice',
    buildTime,
    publishBuildInfo,
    trace: () => {},
    target,
  }
  const attach = (panelId: string) => {
    const channel = new MessageChannel()
    const event = new Event('message') as unknown as MessageEvent
    Object.defineProperty(event, 'data', { value: { type: 'nexus-runtime-attach', nexus: true, panelId } })
    Object.defineProperty(event, 'source', { value: hostWindow })
    Object.defineProperty(event, 'origin', { value: ORIGIN })
    Object.defineProperty(event, 'ports', { value: [channel.port2] })
    target.dispatchEvent(event)
    channel.port1.close()
  }
  return { options, hostWindow, forwarded, publishBuildInfo, attach }
}

describe('startWindowChromeThenSettleTheme', () => {
  // The theme migration waits on the runtime, which can take seconds to start.
  // The panel must be able to attach, and the build time must be on its topic,
  // before then: otherwise the welcome learns the build time only as it closes.
  it('publishes the build time and forwards the panel before the theme settles', async () => {
    const r = rig()
    let settled = false
    const pending = startWindowChromeThenSettleTheme(r.options, () => new Promise(() => {}))
    void pending.then(() => { settled = true })
    await Promise.resolve()

    expect(settled).toBe(false)
    expect(r.publishBuildInfo).toHaveBeenCalledWith('2026-11-30T17:18:46.512Z')
    expect(r.hostWindow.postMessage).toHaveBeenCalledWith({ type: 'nexus-webui-bridge-ready', nexus: true }, ORIGIN)
    r.attach('panel-3')
    expect(r.forwarded).toEqual([{ type: 'bridge.attachRuntimePort', homeDir: '/home/alice', panelId: 'panel-3' }])
  })

  it('resolves once the theme has settled', async () => {
    const r = rig()
    const order: string[] = []
    r.publishBuildInfo.mockImplementation(() => order.push('build'))
    await startWindowChromeThenSettleTheme(r.options, async () => { order.push('theme') })
    expect(order).toEqual(['build', 'theme'])
  })
})

describe('startWindowChrome', () => {
  it('publishes nothing when the build time is unknown', () => {
    const r = rig('')
    expect(startWindowChrome(r.options)).not.toBeNull()
    expect(r.publishBuildInfo).not.toHaveBeenCalled()
  })

  it('reports a bootstrap that cannot start and still publishes the build time', () => {
    const r = rig()
    const trace = vi.fn()
    const broken = { ...r.options, trace, target: { addEventListener: () => { throw new Error('no target') } } as unknown as EventTarget }
    expect(startWindowChrome(broken)).toBeNull()
    expect(r.publishBuildInfo).toHaveBeenCalledOnce()
    expect(trace).toHaveBeenCalledWith('webUi bridge bootstrap install failed', { message: 'no target' })
  })

  it('reports a build time publish that throws and still forwards the panel', () => {
    const r = rig()
    const trace = vi.fn()
    r.publishBuildInfo.mockImplementation(() => {
      throw new Error('port closed')
    })
    expect(startWindowChrome({ ...r.options, trace })).not.toBeNull()
    expect(trace).toHaveBeenCalledWith('build time publish failed', { message: 'port closed' })
    r.attach('panel-4')
    expect(r.forwarded).toEqual([{ type: 'bridge.attachRuntimePort', homeDir: '/home/alice', panelId: 'panel-4' }])
  })
})
