import { describe, expect, it } from 'vitest'
import { UpdateNoticeService, type UpdateNoticeHost } from '../../appUpdate/UpdateNoticeService'
import type { AppUpdateState } from '../../appUpdate/appUpdateProtocol'

const PAGE = 'https://velloc.app/client-download/'

function rig(answer: { status?: number; text?: string; error?: string }, current = '1.155.3.45') {
  const pages: string[] = []
  const lines: string[] = []
  const host: UpdateNoticeHost = {
    currentVersion: async () => current,
    fetchText: async () => {
      if (answer.error) throw new Error(answer.error)
      return { status: answer.status ?? 200, text: answer.text ?? '' }
    },
    openPage: async url => {
      pages.push(url)
    },
  }
  const states: AppUpdateState[] = []
  const service = new UpdateNoticeService({
    host,
    manifestUrl: 'https://velloc.app/client-update/linux-stable.json',
    now: () => 7,
    report: line => lines.push(line),
  })
  service.onStateChange(state => states.push(state))
  return { service, answer, pages, states, lines }
}

const manifest = (version: string, extra: object = {}) => JSON.stringify({ version, url: PAGE, ...extra })

describe('UpdateNoticeService', () => {
  it('names a newer version and opens its download page, and only that', async () => {
    const r = rig({ text: manifest('1.155.3.46') })
    await expect(r.service.openDownload()).rejects.toThrow('no newer version')
    await r.service.check()
    expect(r.states).toEqual([
      { available: true, phase: 'notice', current: '1.155.3.45', target: '1.155.3.46', checkedAt: 7 },
    ])
    await r.service.openDownload()
    expect(r.pages).toEqual([PAGE])
    await expect(r.service.relaunch()).rejects.toThrow('no installed update')
  })

  it('says nothing for the same or an older version, or one above the threshold', async () => {
    for (const text of [
      manifest('1.155.3.45'),
      manifest('1.155.3.44'),
      manifest('1.155.3.46', { min_version: '1.155.3.45' }),
    ]) {
      const r = rig({ text })
      await r.service.check()
      expect(r.service.getState().phase).toBe('idle')
      expect(r.service.getState().target).toBeUndefined()
    }
  })

  it('a channel without a Linux release is quiet, in the log too', async () => {
    const r = rig({ status: 404 })
    await r.service.check()
    expect(r.states).toEqual([])
    expect(r.lines).toEqual([])
  })

  it('no network or a bad manifest shows nothing', async () => {
    for (const answer of [
      { error: 'offline' },
      { status: 500 },
      { text: 'not json' },
      { text: '{}' },
      { text: JSON.stringify({ version: '1.155.3.46', url: 'https://velloc.app.example/' }) },
      { text: JSON.stringify({ version: '1.155.3.46', url: 'https://example.com/velloc.app' }) },
    ]) {
      const r = rig(answer)
      await r.service.check()
      expect(r.states).toEqual([])
      expect(r.lines).toHaveLength(1)
    }
  })

  it('keeps the notice when a later check fails, and drops it when it no longer holds', async () => {
    const r = rig({ text: manifest('1.155.3.46') })
    await r.service.check()
    r.answer.error = 'offline'
    await r.service.check()
    expect(r.service.getState().phase).toBe('notice')
    delete r.answer.error
    r.answer.text = manifest('1.155.3.45')
    await r.service.check()
    expect(r.service.getState().phase).toBe('idle')
    await expect(r.service.openDownload()).rejects.toThrow('no newer version')
  })

  it('checks after the first delay and again after each interval, until disposed', async () => {
    const timers: Array<{ fn: () => void; ms: number }> = []
    const cleared: unknown[] = []
    let checks = 0
    const service = new UpdateNoticeService({
      host: {
        currentVersion: async () => {
          checks += 1
          return '1.0.0.0'
        },
        fetchText: async () => ({ status: 404, text: '' }),
        openPage: async () => {},
      },
      manifestUrl: 'https://velloc.app/client-update/linux-stable.json',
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
