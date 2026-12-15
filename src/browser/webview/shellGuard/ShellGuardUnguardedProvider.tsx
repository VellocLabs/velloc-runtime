import * as React from 'react'

import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { UnguardedState } from '../../../shellGuard/guardUnguarded'
import { readUnguardedState, SHELL_GUARD_UNGUARDED_TOPIC } from '../../../shellGuard/guardUnguardedProtocol'

export const ShellGuardUnguardedContext = React.createContext<UnguardedState | null>(null)

/** The reasons a session's calls ran without the write guard (F-45 G23), in the order first seen. */
export function useUnguardedReasons(sessionId: string | null | undefined): readonly string[] {
  const state = React.useContext(ShellGuardUnguardedContext)
  return (sessionId && state?.sessions[sessionId]) || []
}

/**
 * Feeds the unguarded-call strip from the runtime's `shellGuard/unguarded`
 * topic. Nothing is kept in client storage (P-3).
 */
export function ShellGuardUnguardedProvider({
  runtimeConnection,
  children,
}: {
  runtimeConnection?: () => Promise<RuntimeConnection>
  children: React.ReactNode
}) {
  const [state, setState] = React.useState<UnguardedState | null>(null)
  React.useEffect(() => {
    if (!runtimeConnection) {
      setState(null)
      return
    }
    let live = true
    let release: (() => void) | null = null
    void runtimeConnection().then(
      conn => {
        if (!live) return
        release = conn.subscribe<unknown>(SHELL_GUARD_UNGUARDED_TOPIC, event => {
          const next = readUnguardedState(event.payload)
          if (live && next) setState(next)
        })
      },
      () => {
        // No connection: no strip.
      },
    )
    return () => {
      live = false
      release?.()
    }
  }, [runtimeConnection])
  return <ShellGuardUnguardedContext.Provider value={state}>{children}</ShellGuardUnguardedContext.Provider>
}
