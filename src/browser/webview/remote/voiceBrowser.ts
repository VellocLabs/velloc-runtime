/**
 * The browser the desktop opens for voice (F-24): the one last chosen on this
 * computer, and the request that opens a session in it.
 */
import { isAppWindowBrowser, type AppWindowBrowser } from '../../bridge/protocol/appWindow'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { VoiceLaunch } from './voiceLaunch'

const LISTEN_WAIT_MS = 6000
const LISTEN_POLL_MS = 250

/** Browser product names: proper nouns, the same in every language. */
export const APP_BROWSER_NAMES: Record<AppWindowBrowser, string> = {
  chrome: 'Google Chrome',
  edge: 'Microsoft Edge',
}

export function rememberedVoiceBrowser(): AppWindowBrowser | null {
  try {
    const kept = globalThis.localStorage?.getItem('nexus.voiceBrowser')
    return isAppWindowBrowser(kept) ? kept : null
  } catch {
    return null
  }
}

function rememberVoiceBrowser(browser: AppWindowBrowser): void {
  try {
    globalThis.localStorage?.setItem('nexus.voiceBrowser', browser)
  } catch {
    // Not remembered: the choice is asked again.
  }
}

/** The installed browsers that can show the voice window, Microsoft Edge first; none when they cannot be read. */
export async function voiceBrowsers(connection: Pick<RuntimeConnection, 'request'>): Promise<AppWindowBrowser[]> {
  try {
    const answer = await connection.request<{ browsers?: unknown }>('remote.appBrowsers', {})
    const listed: unknown = answer?.browsers
    const known = Array.isArray(listed) ? listed.filter(isAppWindowBrowser) : []
    return known.sort((a, b) => Number(b === 'edge') - Number(a === 'edge'))
  } catch {
    return []
  }
}

/** `access`: remote access itself did not start, so no browser can show the page. */
export type VoiceWindowResult = 'opened' | 'browser' | 'access'

/**
 * Opens `launch` in a window of `browser`, or says what did not start. While
 * remote access is off it is first switched on at the loopback address alone,
 * so no other device can connect. A browser that opened is remembered.
 */
export async function openVoiceWindow(
  connection: Pick<RuntimeConnection, 'request'>,
  accessEnabled: boolean,
  browser: AppWindowBrowser,
  launch: VoiceLaunch,
): Promise<VoiceWindowResult> {
  if (!accessEnabled) {
    try {
      await connection.request('remote.setAccess', { enabled: true, bindAddress: '127.0.0.1' })
    } catch {
      return 'access'
    }
  }
  try {
    // The listener may still be starting, which answers `no_link`.
    for (let waited = 0; ; waited += LISTEN_POLL_MS) {
      const answer = await connection.request<{ opened?: unknown; reason?: unknown }>('remote.openShareLinkApp', {
        browser,
        voice: launch,
      })
      if (answer?.opened === true) {
        rememberVoiceBrowser(browser)
        return 'opened'
      }
      if (answer?.reason === 'disabled') return 'access'
      if (answer?.reason !== 'no_link') return 'browser'
      const access = await connection.request<{ state?: unknown }>('remote.getAccess', {})
      if (access?.state === 'error' || waited >= LISTEN_WAIT_MS) return 'access'
      await new Promise(resolve => setTimeout(resolve, LISTEN_POLL_MS))
    }
  } catch {
    return 'browser'
  }
}
