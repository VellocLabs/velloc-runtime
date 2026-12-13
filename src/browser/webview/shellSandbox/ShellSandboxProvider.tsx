import * as React from 'react'

import type { RuntimeConnection } from '../../runtimeClient/RuntimeConnection'
import type { ShellSandboxState as PublishedState } from '../../../shellSandbox/shellSandboxProtocol'
import { SHELL_SANDBOX_CAPABILITY } from '../../../shellSandbox/shellSandboxProtocol'
import { useCan } from '../useCan'
import { holdShellSandboxStatus, shellSandboxActions, shellSandboxViewState } from './shellSandboxStatus'
import { ShellSandboxContext, type ShellSandboxContextValue } from './shellSandboxView'

/**
 * Feeds the sandbox UI from the runtime (F-44): the published state, and the
 * requests when this connection may change the sandbox. No connection, or a
 * topic that has not answered: the context stays null and the UI renders
 * nothing.
 */
export function ShellSandboxProvider({
  runtimeConnection,
  children,
}: {
  runtimeConnection?: () => Promise<RuntimeConnection>
  children: React.ReactNode
}) {
  const [published, setPublished] = React.useState<PublishedState | null>(null)
  const mayChange = useCan(SHELL_SANDBOX_CAPABILITY, 'setEnabled')
  React.useEffect(() => {
    if (!runtimeConnection) {
      setPublished(null)
      return
    }
    let live = true
    let release: (() => void) | null = null
    void runtimeConnection().then(
      conn => {
        if (!live) return
        release = holdShellSandboxStatus(conn, next => {
          if (live) setPublished(next)
        })
      },
      () => {
        // No connection: no sandbox UI.
      },
    )
    return () => {
      live = false
      release?.()
    }
  }, [runtimeConnection])
  const actions = React.useMemo(
    () => (runtimeConnection && mayChange ? shellSandboxActions(runtimeConnection) : undefined),
    [runtimeConnection, mayChange],
  )
  const value = React.useMemo<ShellSandboxContextValue | null>(
    () => (published ? { state: shellSandboxViewState(published), ...(actions ? { actions } : {}) } : null),
    [published, actions],
  )
  return <ShellSandboxContext.Provider value={value}>{children}</ShellSandboxContext.Provider>
}
