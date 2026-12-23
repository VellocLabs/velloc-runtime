// @vitest-environment happy-dom
/**
 * Opening a session straight into voice (F-24): what the link carries, that
 * the page acts on it once, how the desktop opens the browser window, and how
 * a failure to start is told apart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { readRemotePairing } from '../browser/boot/remotePairing'
import { readBootSessionId, writeStoredActiveSessionId } from '../browser/webview/bootSessionPointer'
import { microphoneSettingsAddress, voiceProblemOf } from '../browser/webview/remote/microphoneAccess'
import { isLocalOnly, preferredShareLink, shareLinkRows } from '../browser/webview/remote/shareLink'
import { openVoiceWindow, rememberedVoiceBrowser, voiceBrowsers } from '../browser/webview/remote/voiceBrowser'
import {
  keepVoiceLaunch,
  takeVoiceLaunch,
  voiceLaunchFragment,
  voiceLaunchOf,
  voiceLaunchSession,
} from '../browser/webview/remote/voiceLaunch'

const NOW = 1_800_000_000_000

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the launch in the link', () => {
  it('opens the page on the named session and is taken once, by that session and mode', () => {
    keepVoiceLaunch(`#rt=x&${voiceLaunchFragment({ sessionId: 's-1', mode: 'talk' })}`, NOW)
    expect(voiceLaunchSession(NOW)).toBe('s-1')
    expect(takeVoiceLaunch('s-2', 'talk', NOW)).toBe(false)
    expect(takeVoiceLaunch('s-1', 'dictate', NOW)).toBe(false)
    expect(takeVoiceLaunch('s-1', 'talk', NOW)).toBe(true)
    expect(takeVoiceLaunch('s-1', 'talk', NOW)).toBe(false)
    expect(voiceLaunchSession(NOW)).toBeNull()
  })

  it('comes before the session last shown, which every window of the address shares', () => {
    keepVoiceLaunch(`#${voiceLaunchFragment({ sessionId: 's-1', mode: 'talk' })}`)
    writeStoredActiveSessionId('s-last')
    expect(readBootSessionId()).toBe('s-1')
    takeVoiceLaunch('s-1', 'talk')
    expect(readBootSessionId()).toBe('s-last')
  })

  it('is not acted on once it is old', () => {
    keepVoiceLaunch(`#${voiceLaunchFragment({ sessionId: 's-1', mode: 'talk' })}`, NOW)
    expect(voiceLaunchSession(NOW + 10 * 60_000)).toBeNull()
    expect(takeVoiceLaunch('s-1', 'talk', NOW + 10 * 60_000)).toBe(false)
  })

  it('ignores a link without one, and anything that is not a session id', () => {
    keepVoiceLaunch('#rt=x', NOW)
    keepVoiceLaunch('#voice=..%2F..%2Fx&voiceMode=talk', NOW)
    keepVoiceLaunch('#voice=s-1&voiceMode=shout', NOW)
    expect(voiceLaunchSession(NOW)).toBeNull()
    expect(voiceLaunchOf({ sessionId: 'a b', mode: 'talk' })).toBeNull()
    expect(voiceLaunchOf('s-1')).toBeNull()
  })

  it('is read with the pairing and erased from the address with it', () => {
    const pairing = { v: 1, pairId: 'p', pairSecret: 's', exp: NOW + 60_000 }
    const rt = btoa(JSON.stringify(pairing)).replace(/=+$/, '')
    const loc = {
      hash: `#rt=${rt}&${voiceLaunchFragment({ sessionId: 's-9', mode: 'dictate' })}`,
      pathname: '/',
      search: '',
      origin: 'http://127.0.0.1:47615',
    }
    const history = { replaceState: vi.fn(() => void (loc.hash = '')) }
    expect(readRemotePairing({ location: loc, history, now: NOW } as never)?.ok).toBe(true)
    expect(loc.hash).toBe('')
    expect(takeVoiceLaunch('s-9', 'dictate', NOW)).toBe(true)
  })

  it('a refused pairing opens nothing', () => {
    readRemotePairing({
      location: { hash: '#rt=broken&voice=s-1&voiceMode=talk', pathname: '/', search: '' },
      history: { replaceState: vi.fn() },
      now: NOW,
    } as never)
    expect(voiceLaunchSession(NOW)).toBeNull()
  })
})

describe('opening the browser window', () => {
  const launch = { sessionId: 's-1', mode: 'talk' as const }
  const connection = (answers: Array<unknown>) => {
    const request = vi.fn(async (route: string, _payload?: unknown) => {
      if (route !== 'remote.openShareLinkApp') return {}
      return answers.length > 1 ? answers.shift() : answers[0]
    })
    return { request } as { request: typeof request } & Parameters<typeof openVoiceWindow>[0]
  }

  it('switches remote access on for this computer alone, then opens and remembers the browser', async () => {
    const conn = connection([{ opened: true }])
    expect(await openVoiceWindow(conn, false, 'edge', launch)).toBe('opened')
    expect(conn.request.mock.calls).toEqual([
      ['remote.setAccess', { enabled: true, bindAddress: '127.0.0.1' }],
      ['remote.openShareLinkApp', { browser: 'edge', voice: launch }],
    ])
    expect(rememberedVoiceBrowser()).toBe('edge')
  })

  it('leaves remote access as it is when it is on already', async () => {
    const conn = connection([{ opened: true }])
    await openVoiceWindow(conn, true, 'chrome', launch)
    expect(conn.request.mock.calls.map(call => call[0])).toEqual(['remote.openShareLinkApp'])
  })

  it('waits for a listener that is still starting', async () => {
    vi.useFakeTimers()
    const conn = connection([{ opened: false, reason: 'no_link' }, { opened: true }])
    const opened = openVoiceWindow(conn, false, 'edge', launch)
    await vi.advanceTimersByTimeAsync(300)
    expect(await opened).toBe('opened')
  })

  it('says a browser that did not open, and does not remember it', async () => {
    expect(await openVoiceWindow(connection([{ opened: false, reason: 'refused:UI_ERROR' }]), true, 'edge', launch)).toBe('browser')
    const refusing = { request: vi.fn(async () => Promise.reject(new Error('denied'))) }
    expect(await openVoiceWindow(refusing as never, false, 'edge', launch)).toBe('access')
    expect(rememberedVoiceBrowser()).toBeNull()
  })

  it('does not blame the browser for a listener that could not start', async () => {
    const request = vi.fn(async (route: string) =>
      route === 'remote.getAccess' ? { state: 'error' } : { opened: false, reason: 'no_link' })
    expect(await openVoiceWindow({ request } as never, true, 'edge', launch)).toBe('access')
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('lists Microsoft Edge first, and nothing where the host cannot tell', async () => {
    const listing = (browsers: unknown) => ({ request: vi.fn(async () => ({ browsers })) }) as never
    expect(await voiceBrowsers(listing(['chrome', 'edge', 'opera']))).toEqual(['edge', 'chrome'])
    expect(await voiceBrowsers(listing(undefined))).toEqual([])
  })
})

describe('why a call did not start', () => {
  it('is told from the error and the permission', () => {
    expect(voiceProblemOf('not-allowed', 'denied')).toBe('blocked')
    expect(voiceProblemOf('not-allowed', undefined)).toBe('blocked')
    expect(voiceProblemOf('not-allowed', 'prompt')).toBe('dismissed')
    expect(voiceProblemOf('not-allowed', 'granted')).toBe('microphone')
    expect(voiceProblemOf('audio-capture', 'granted')).toBe('microphone')
    expect(voiceProblemOf('network', 'granted')).toBe('service')
    expect(voiceProblemOf('service-not-allowed', 'granted')).toBe('service')
    expect(voiceProblemOf(undefined, 'granted')).toBe('failed')
  })

  it('names the settings page of the browser in use', () => {
    expect(microphoneSettingsAddress('Mozilla/5.0 Chrome/155.0 Safari/537.36 Edg/155.0')).toBe('edge://settings/content/microphone')
    expect(microphoneSettingsAddress('Mozilla/5.0 Chrome/155.0 Safari/537.36')).toBe('chrome://settings/content/microphone')
  })
})

describe('a listener for this computer alone', () => {
  const addresses = [{ address: '192.168.1.10', interfaceName: 'Ethernet' }]
  it('hands out no link for other devices', () => {
    expect(isLocalOnly({ bindAddress: '127.0.0.1' })).toBe(true)
    expect(shareLinkRows({ addresses, port: 1, bindAddress: '127.0.0.1' }, 'rt=x')).toEqual([])
    expect(preferredShareLink({ addresses, port: 1, bindAddress: '127.0.0.1' }, 'rt=x')).toBeNull()
    expect(shareLinkRows({ addresses, port: 1, bindAddress: '0.0.0.0' }, 'rt=x')).toHaveLength(1)
  })
})
