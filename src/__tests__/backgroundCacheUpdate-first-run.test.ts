/**
 * When the background updater (`src/glic/backgroundCacheUpdate.ts`) first runs: 5 s after the page has both
 * loaded and shown its first screen, so its chunk warm-up never competes with the boot; 60 s after load when no
 * first-screen signal comes. The signal is the event `browser/boot/firstScreenSignal.ts` dispatches. The first
 * check also waits until the desktop boot has mirrored the web-update switch since the page loaded
 * (`browser/boot/webUpdatesSwitch.ts`), at most 60 s.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { signalFirstScreen } from '../browser/boot/firstScreenSignal'
import { syncWebUpdatesSwitch, WEB_UPDATES_FEATURE } from '../browser/boot/webUpdatesSwitch'
import type { RuntimeConnection } from '../browser/runtimeClient/RuntimeConnection'

const ROOT = 'https://app.velloc.app/v1/'
const MANIFEST_URL = `${ROOT}assets-manifest.json`
const BUILD = '2026-09-25T04:32:08.561Z'

type Listener = () => void

// `switchSynced`: the desktop boot mirrors the switch (updates on) right after the script starts.
// `mirroredBeforeStart`: it mirrors it after the page loaded but before the script runs.
// `storedAt`: a mirror left by an earlier launch.
async function bootUpdater({
  readyState = 'interactive',
  switchSynced = true,
  mirroredBeforeStart = false,
  storedAt = null as number | null,
} = {}) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
  const loadedAt = Date.now() - 100
  const fetched: string[] = []
  const listeners: Record<string, Listener[]> = {}
  const win = {
    addEventListener: (type: string, fn: Listener) => { (listeners[type] ??= []).push(fn) },
    removeEventListener: (type: string, fn: Listener) => {
      listeners[type] = (listeners[type] ?? []).filter(f => f !== fn)
    },
    dispatchEvent: (event: Event) => {
      for (const fn of listeners[event.type] ?? []) fn()
      return true
    },
  }
  const storage = () => {
    const store = new Map<string, string>()
    return {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    }
  }
  const local = storage()
  // Updates on, mirrored by an earlier launch.
  if (storedAt !== null) local.setItem('nexus.webUpdatesSyncedAt', String(storedAt))
  vi.stubGlobal('window', win)
  vi.stubGlobal('performance', { timeOrigin: loadedAt })
  vi.stubGlobal('location', new URL(ROOT))
  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('sessionStorage', storage())
  vi.stubGlobal('navigator', { language: 'en-US' })
  vi.stubGlobal('document', {
    baseURI: ROOT,
    readyState,
    visibilityState: 'visible',
    addEventListener: () => {},
    querySelector: (sel: string) =>
      sel === 'meta[name="nexus-build-time"]'
        ? { getAttribute: (name: string) => (name === 'content' ? BUILD : null) }
        : null,
    getElementById: () => null,
  })
  vi.stubGlobal('fetch', async (input: string) => {
    fetched.push(String(input))
    return new Response(JSON.stringify({ buildId: BUILD, assets: [] }), { status: 200 })
  })
  const syncSwitch = (background: boolean, now: () => number = Date.now) => {
    const request = async () => ({ enabled: { [WEB_UPDATES_FEATURE]: background } })
    const connection = async () => ({ request }) as unknown as Pick<RuntimeConnection, 'request'>
    return syncWebUpdatesSwitch(connection, local, win, now)
  }
  if (mirroredBeforeStart) await syncSwitch(true, () => loadedAt + 1)
  vi.resetModules()
  await import('../glic/backgroundCacheUpdate')
  if (switchSynced) await syncSwitch(true)
  return {
    syncSwitch,
    /** Another page of the origin wrote the mirror; this one hears `storage`. */
    otherPageSynced: () => {
      local.removeItem('nexus.webUpdatesPaused')
      local.setItem('nexus.webUpdatesSyncedAt', String(Date.now()))
      win.dispatchEvent(new Event('storage'))
    },
    load: () => win.dispatchEvent(new Event('load')),
    firstScreen: () => signalFirstScreen(win),
    advance: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    manifestFetches: () => fetched.filter(url => url === MANIFEST_URL).length,
    listenerCount: (type: string) => (listeners[type] ?? []).length,
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('background updater first run', () => {
  it('waits for the first screen, not just load', async () => {
    const page = await bootUpdater()
    page.load()
    await page.advance(30_000)
    expect(page.manifestFetches()).toBe(0)

    page.firstScreen()
    await page.advance(4_999)
    expect(page.manifestFetches()).toBe(0)
    await page.advance(1)
    expect(page.manifestFetches()).toBe(1)
  })

  it('waits for load when the first screen comes first', async () => {
    const page = await bootUpdater()
    page.firstScreen()
    await page.advance(30_000)
    expect(page.manifestFetches()).toBe(0)

    page.load()
    await page.advance(5_000)
    expect(page.manifestFetches()).toBe(1)
  })

  it('runs once, however often the signals repeat', async () => {
    const page = await bootUpdater()
    page.load()
    page.firstScreen()
    page.firstScreen()
    await page.advance(120_000)
    expect(page.manifestFetches()).toBe(1)
  })

  it('falls back to 60 s after load without a first-screen signal', async () => {
    const page = await bootUpdater()
    page.load()
    await page.advance(64_999)
    expect(page.manifestFetches()).toBe(0)
    await page.advance(1)
    expect(page.manifestFetches()).toBe(1)
  })

  it('waits for the switch to be mirrored, and never checks when it says off', async () => {
    const page = await bootUpdater({ switchSynced: false })
    page.load()
    page.firstScreen()
    await page.advance(10_000)
    expect(page.manifestFetches()).toBe(0)

    await page.syncSwitch(false)
    await page.advance(120_000)
    expect(page.manifestFetches()).toBe(0)
  })

  it('checks as soon as the switch is mirrored on', async () => {
    const page = await bootUpdater({ switchSynced: false })
    page.load()
    page.firstScreen()
    await page.advance(10_000)
    expect(page.manifestFetches()).toBe(0)

    await page.syncSwitch(true)
    await page.advance(0)
    expect(page.manifestFetches()).toBe(1)
  })

  it('hears a mirror written by another page of the origin', async () => {
    const page = await bootUpdater({ switchSynced: false })
    page.load()
    page.firstScreen()
    await page.advance(10_000)
    page.otherPageSynced()
    await page.advance(0)
    expect(page.manifestFetches()).toBe(1)
  })

  it('does not trust an "on" left by an earlier launch: a switch turned off since is honoured', async () => {
    const page = await bootUpdater({ switchSynced: false, storedAt: Date.now() - 1_000 })
    page.load()
    page.firstScreen()
    await page.advance(10_000)
    expect(page.manifestFetches()).toBe(0)

    await page.syncSwitch(false)
    await page.advance(120_000)
    expect(page.manifestFetches()).toBe(0)
  })

  it('trusts a mirror written after the page loaded but before the updater script ran', async () => {
    const page = await bootUpdater({ switchSynced: false, mirroredBeforeStart: true })
    page.load()
    page.firstScreen()
    await page.advance(5_000)
    expect(page.manifestFetches()).toBe(1)
  })

  it('stops hearing the switch once it has been mirrored', async () => {
    const page = await bootUpdater({ switchSynced: false })
    page.load()
    page.firstScreen()
    await page.advance(5_000)
    expect(page.listenerCount('storage')).toBe(1)
    page.otherPageSynced()
    await page.advance(0)
    expect(page.manifestFetches()).toBe(1)
    expect(page.listenerCount('storage')).toBe(0)
    expect(page.listenerCount('nexus:web-updates-switch-synced')).toBe(0)
  })

  it('checks after 60 s when no mirror ever comes', async () => {
    const page = await bootUpdater({ switchSynced: false })
    page.load()
    page.firstScreen()
    await page.advance(5_000 + 59_999)
    expect(page.manifestFetches()).toBe(0)
    await page.advance(1)
    expect(page.manifestFetches()).toBe(1)
  })

  it('counts a page that had already loaded as loaded', async () => {
    const page = await bootUpdater({ readyState: 'complete' })
    page.firstScreen()
    await page.advance(5_000)
    expect(page.manifestFetches()).toBe(1)
  })
})
