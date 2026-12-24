/**
 * Handing a share-link open to an app window that is already there (F-24).
 * The host can bring a window forward but not say which page it shows, so the
 * open is announced on `remote/appLaunch` and counts only once the page in
 * front has taken it with `remote.takeAppLaunch`; else a new window opens.
 * Security: the topic and the action are `manager`, and the topic carries an
 * id alone. What is taken names a session, never a link or a secret.
 */
import type { TopicId } from '../runtimeProtocol'
import type { VoiceLaunch } from '../webview/remote/voiceLaunch'
import { scopeAllows } from './CapabilityRegistry'
import type { SnapshotPage, TopicProvider } from './types'

export const REMOTE_APP_LAUNCH_TOPIC: TopicId = 'remote/appLaunch'

/** How long the page in front has to take a launch. */
export const APP_LAUNCH_TAKE_MS = 1_500

/** How many windows at the address are tried: another program's may be on top. */
export const APP_WINDOWS_TRIED = 3

/** How long a browser just started may take to show its window. */
export const APP_WINDOW_SHOWING_MS = 4_000

/** How long a window just opened may take to load its page. */
export const APP_WINDOW_LOADING_MS = 15_000

export type AppLaunchTaken = { taken: false } | { taken: true; voice: VoiceLaunch | null }

export type AppWindowLaunches = {
  /** Announces a launch; whether a page took it in time. */
  offer(voice: VoiceLaunch | null): Promise<boolean>
  /** The launch `id` names, to the first page that asks. */
  take(id: string): AppLaunchTaken
  /** The latest launch no page has taken yet, while it can still be taken. */
  waiting(): string | null
}

export function createAppWindowLaunches(announce: (id: string) => void): AppWindowLaunches {
  const open = new Map<string, { voice: VoiceLaunch | null; answer: (taken: boolean) => void }>()
  return {
    offer(voice) {
      const id = crypto.randomUUID()
      return new Promise(resolve => {
        const answer = (taken: boolean) => {
          clearTimeout(timer)
          open.delete(id)
          resolve(taken)
        }
        const timer = setTimeout(() => answer(false), APP_LAUNCH_TAKE_MS)
        open.set(id, { voice, answer })
        announce(id)
      })
    },
    take(id) {
      const launch = open.get(id)
      if (!launch) return { taken: false }
      launch.answer(true)
      return { taken: true, voice: launch.voice }
    },
    waiting: () => [...open.keys()].at(-1) ?? null,
  }
}

/**
 * `remote/appLaunch`: `{id}` per launch. The snapshot names the one still
 * waiting: a page that has just loaded may subscribe after it was announced.
 */
export function appLaunchTopicProvider(waiting: () => string | null): TopicProvider {
  return {
    matches: id => id === REMOTE_APP_LAUNCH_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'manager'),
    async *snapshot(): AsyncIterable<SnapshotPage> {
      yield { payload: { id: waiting() }, type: 'launch' }
    },
  }
}
