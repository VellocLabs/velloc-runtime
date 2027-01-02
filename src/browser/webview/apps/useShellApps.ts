import { useRef, useMemo } from 'react'
import { createOpenApp } from './appLaunch'
import { sessionOpenFailed } from '../assistantUiAdapter'
import type { BrowserRuntimeClientState } from '../BrowserRuntimeClient'
import { useMcpAuthLatest, type AppSignInContext, createAppSignIn } from '../mcpAuthView'
import { type AppPressContext, createAppPressPort } from './appPress'
import type { useSessionManager, LocalSessionEntry } from '../useSessionManager'
import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { TranslateFn } from '../i18n/translate'
import type { OpenSidePane } from '../openSidePane'
import type { CapabilityQuery } from '../useCan'

export interface ShellAppsInputs {
  runtimeConnection: (() => Promise<RuntimeConnection>) | undefined
  t: TranslateFn
  runtimeCapabilities: CapabilityQuery
  sessions: LocalSessionEntry[]
  focusSession: ReturnType<typeof useSessionManager>['focusSession']
  openNewSession: ReturnType<typeof useSessionManager>['openNewSession']
  openSidePane: OpenSidePane
  sessionStates: ReadonlyMap<string, BrowserRuntimeClientState>
}

/** Apps' topbar presses (F-40): opening an app's session and pane, its background module's press, and signing in its MCP servers (F-10). */
export function useShellApps({
  runtimeConnection, t, runtimeCapabilities, sessions, focusSession, openNewSession, openSidePane,
  sessionStates,
}: ShellAppsInputs) {
  // An app's topbar icon (F-40): today's session of the app, or a new one, its pane covering the chat.
  const appSessionsRef = useRef(sessions)
  appSessionsRef.current = sessions
  const sessionStatesRef = useRef(sessionStates)
  sessionStatesRef.current = sessionStates
  const handleOpenApp = useMemo(
    () => createOpenApp(appSessionsRef, focusSession, openNewSession, openSidePane, {
      openFailed: sessionId => {
        const state = sessionStatesRef.current.get(sessionId)
        return state !== undefined && sessionOpenFailed(state)
      },
    }),
    [focusSession, openNewSession, openSidePane],
  )
  // At an app's press, its MCP servers that wait on a sign-in get one (F-10).
  const appMcpAuthLatest = useMcpAuthLatest(runtimeConnection)
  const appSignInContextRef = useRef<AppSignInContext>({ runtimeConnection, t })
  appSignInContextRef.current = { runtimeConnection, t }
  const handleAppSignIn = useMemo(() => createAppSignIn(appMcpAuthLatest, appSignInContextRef), [appMcpAuthLatest])
  // An app's press is first offered to its background module (F-40).
  const appPressContextRef = useRef<AppPressContext>({ runtimeConnection, t, canSignIn: false, canSignOut: false })
  appPressContextRef.current = {
    runtimeConnection,
    t,
    canSignIn: runtimeCapabilities.can('mcpAuth', 'signIn'),
    canSignOut: runtimeCapabilities.can('mcpAuth', 'signOut'),
  }
  const appPressPort = useMemo(() => createAppPressPort(appPressContextRef), [])
  return {
    handleOpenApp, handleAppSignIn, appPressPort,
  }
}
