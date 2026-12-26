import { describe, expect, it } from 'vitest'
import { UpdateNoticeService, type UpdateNoticeHost } from '../../appUpdate/UpdateNoticeService'
import type { AppUpdateState } from '../../appUpdate/appUpdateProtocol'

const HOUR = 60 * 60_000
const OLD = '1.155.3.72'
const NEW = '1.155.3.73'
const index = (...versions: string[]) => versions.map(v => `Package: velloc\nVersion: ${v}\n`).join('\n')

const SOURCE = 'Types: deb\nURIs: https://velloc.app/apt/beta/\nSuites: ./\n'

type Answer = { status?: number; text?: string; error?: string }

function rig(answer: Answer, installed: string | null = `beta ${OLD}\n`) {
  const world = { answer, installed, source: SOURCE as string | null, now: 0 }
  const asked: string[] = []
  const read: string[] = []
  const lines: string[] = []
  const states: AppUpdateState[] = []
  let relaunched = 0
  const host: UpdateNoticeHost = {
    currentVersion: async () => OLD,
    fetchText: async url => {
      asked.push(url)
      if (world.answer.error) throw new Error(world.answer.error)
      return { status: world.answer.status ?? 200, text: world.answer.text ?? '' }
    },
    readText: async path => {
      read.push(path)
      return path === '/opt/velloc/apt/channel' ? world.installed : world.source
    },
    relaunch: async () => {
      relaunched += 1
    },
  }
  const service = new UpdateNoticeService({ host, now: () => world.now, report: line => lines.push(line) })
  service.onStateChange(state => states.push(state))
  return { service, world, asked, read, lines, states, relaunched: () => relaunched }
}

describe('UpdateNoticeService', () => {
  it('names the newest version the index of the package\'s channel offers', async () => {
    const r = rig({ text: index(`${NEW}~beta`, `${OLD}~beta`) })
    await r.service.check()
    expect(r.read).toEqual(['/opt/velloc/apt/channel', '/etc/apt/sources.list.d/velloc.sources'])
    expect(r.asked).toEqual(['https://velloc.app/apt/beta/Packages'])
    expect(r.states).toEqual([{ available: true, phase: 'notice', current: OLD, target: NEW }])
    await expect(r.service.relaunch()).rejects.toThrow('no installed update')
    expect(r.relaunched()).toBe(0)
  })

  it('says nothing when the index has the running version or an older one', async () => {
    for (const version of [OLD, '1.155.3.9']) {
      const r = rig({ text: index(version) }, `stable ${OLD}\n`)
      await r.service.check()
      expect(r.asked).toEqual(['https://velloc.app/apt/stable/Packages'])
      expect(r.service.getState()).toEqual({ available: true, phase: 'idle', current: OLD })
    }
  })

  it('once the update is installed it asks for a restart, and no longer for the update', async () => {
    const r = rig({ text: index(NEW) })
    await r.service.check()
    r.world.installed = `beta ${NEW}\n`
    await r.service.check()
    expect(r.states.map(s => s.phase)).toEqual(['notice', 'ready'])
    expect(r.service.getState()).toEqual({ available: true, phase: 'ready', current: OLD, target: NEW })
    r.world.now = 7 * HOUR
    await r.service.check()
    expect(r.service.getState().phase).toBe('ready')
    expect(r.asked).toHaveLength(1)
    await r.service.relaunch()
    expect(r.relaunched()).toBe(1)
  })

  it('a package without an apt source is quiet and asks nobody', async () => {
    const r = rig({ text: index(NEW) }, null)
    await r.service.check()
    expect([r.asked, r.states, r.lines]).toEqual([[], [], []])
  })

  it('a source that is deleted or disabled gets no notice, but an installed update still asks for a restart', async () => {
    const r = rig({ text: index(NEW) })
    await r.service.check()
    r.world.source = `${SOURCE}Enabled: no\n`
    await r.service.check()
    expect(r.service.getState()).toEqual({ available: true, phase: 'idle', current: OLD })
    r.world.source = `Enabled: yes\n${SOURCE}`
    await r.service.check()
    expect(r.service.getState().phase).toBe('notice')
    r.world.source = null
    await r.service.check()
    expect(r.service.getState().phase).toBe('idle')
    r.world.installed = `beta ${NEW}\n`
    await r.service.check()
    expect(r.service.getState().phase).toBe('ready')
  })

  it('a channel without an index is quiet, in the log too', async () => {
    const r = rig({ status: 404 })
    await r.service.check()
    expect(r.service.getState().phase).toBe('idle')
    expect(r.lines).toEqual([])
  })

  it('no network or anything unexpected shows nothing', async () => {
    const answers: Answer[] = [{ error: 'offline' }, { status: 500 }, { text: '<html></html>' }, { text: index('9.9') }]
    for (const answer of answers) {
      const r = rig(answer)
      await r.service.check()
      expect(r.service.getState().phase).toBe('idle')
      expect(r.service.getState().target).toBeUndefined()
      expect(r.lines).toHaveLength(1)
    }
    const r = rig({ text: index(NEW) }, 'garbage')
    await r.service.check()
    expect([r.asked, r.states]).toEqual([[], []])
    expect(r.lines).toHaveLength(1)
  })

  it('looks at the package each time and at the index every six hours', async () => {
    const r = rig({ text: index(NEW) })
    await r.service.check()
    r.world.now = 6 * HOUR - 1
    await r.service.check()
    expect([r.read.length, r.asked.length]).toEqual([4, 1])
    r.world.now = 6 * HOUR
    r.world.answer = { error: 'offline' }
    await r.service.check()
    expect(r.asked).toHaveLength(2)
    // A failed look keeps the notice, and an unchanged state is told once.
    expect(r.service.getState().phase).toBe('notice')
    expect(r.states).toHaveLength(1)
    r.world.now = 12 * HOUR
    r.world.answer = { text: index(OLD) }
    await r.service.check()
    expect(r.service.getState().phase).toBe('idle')
  })

  it('a package of the other channel has its own index asked at once', async () => {
    const r = rig({ text: index(NEW) })
    await r.service.check()
    r.world.installed = `stable ${OLD}\n`
    r.world.answer = { status: 404 }
    await r.service.check()
    expect(r.asked).toEqual(['https://velloc.app/apt/beta/Packages', 'https://velloc.app/apt/stable/Packages'])
    expect(r.service.getState().phase).toBe('idle')
  })

  it('checks after the first delay and again after each interval, until disposed', async () => {
    const timers: Array<{ fn: () => void; ms: number }> = []
    const cleared: unknown[] = []
    let checks = 0
    const service = new UpdateNoticeService({
      host: {
        currentVersion: async () => OLD,
        fetchText: async () => ({ status: 404, text: '' }),
        readText: async () => {
          checks += 1
          return null
        },
        relaunch: async () => {},
      },
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: handle => cleared.push(handle),
      firstCheckDelayMs: 10,
      checkIntervalMs: 20,
    })
    service.start()
    expect(timers.map(t => t.ms)).toEqual([10])
    timers[0].fn()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(checks).toBe(1)
    expect(timers.map(t => t.ms)).toEqual([10, 20])
    service.dispose()
    expect(cleared).toEqual([2])
  })
})
