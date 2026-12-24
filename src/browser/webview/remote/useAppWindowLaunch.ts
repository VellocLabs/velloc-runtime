/**
 * The app window's side of a repeated open (F-24): the desktop brought this
 * window to the front and names a launch; the page in front takes it, shows
 * its session and starts voice there. Any other page of the desktop, behind or
 * on another device, leaves it alone.
 */
import * as React from 'react'

import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import { activeVoiceCall } from './activeVoiceCall'
import { receiveVoiceLaunch, voiceLaunchOf } from './voiceLaunch'

// The window is asked to the front just before; shorter than the runtime waits.
const FOCUS_WAIT_MS = 1_000

/** Whether this page has the keyboard focus, waiting shortly for it to arrive. */
function inFront(): Promise<boolean> {
  if (document.hasFocus()) return Promise.resolve(true)
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      window.removeEventListener('focus', done)
      resolve(document.hasFocus())
    }
    const timer = setTimeout(done, FOCUS_WAIT_MS)
    window.addEventListener('focus', done)
  })
}

/** Shows what a taken launch names; one call runs at a time, so another session's ends. */
export function showVoiceLaunch(value: unknown, openSession: (sessionId: string) => void): void {
  const launch = voiceLaunchOf(value)
  if (!launch) return
  const call = activeVoiceCall()
  const running = call !== null && call.failure === null
  if (!running || call.sessionId !== launch.sessionId || launch.mode !== 'talk') {
    if (running) call.end()
    receiveVoiceLaunch(launch)
  }
  openSession(launch.sessionId)
}

/** `enabled`: a remote page at this computer's own address whose pairing may take a launch. */
export function useAppWindowLaunch(
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined,
  enabled: boolean,
  openSession: (sessionId: string) => void,
): void {
  const openRef = React.useRef(openSession)
  openRef.current = openSession
  React.useEffect(() => {
    if (!runtimeConnection || !enabled) return
    let live = true
    let release: (() => void) | null = null
    const take = async (connection: RuntimeConnection, id: string) => {
      if (!(await inFront()) || !live) return
      const answer = await connection.request<{ taken?: unknown; voice?: unknown }>('remote.takeAppLaunch', { id })
      if (live && answer?.taken === true) showVoiceLaunch(answer.voice, sessionId => openRef.current(sessionId))
    }
    void runtimeConnection().then(
      connection => {
        if (!live) return
        release = connection.subscribe<{ id?: unknown } | null>('remote/appLaunch', event => {
          const id = event.payload?.id
          // A launch not taken opens a new window instead.
          if (typeof id === 'string') void take(connection, id).catch(() => {})
        })
      },
      () => {},
    )
    return () => {
      live = false
      release?.()
    }
  }, [runtimeConnection, enabled])
}
