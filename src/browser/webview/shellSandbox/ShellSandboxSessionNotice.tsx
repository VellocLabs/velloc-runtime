import * as React from 'react'
import { ShieldIcon, XIcon } from 'lucide-react'

import { useT } from '../i18n'
import { failureText, useShellSandbox } from './shellSandboxView'

/**
 * Above the composer while this session's project is being prepared for the
 * sandbox (F-44 R40, R41), and after that preparation failed (R42) until the
 * person dismisses it. While preparing it shows the object count, the lasting
 * change a persistent preparation makes, and, when a shell call of the
 * session waits, that Stop ends the wait. Nothing shows with the sandbox off
 * or for a session whose project is neither.
 */
export function ShellSandboxSessionNotice({ sessionId }: { sessionId: string | null | undefined }) {
  const t = useT()
  const sandbox = useShellSandbox()
  // The failures dismissed in this view, by root.
  const [dismissed, setDismissed] = React.useState<readonly string[]>([])
  if (!sandbox || !sessionId || !sandbox.state.enabled) return null
  const workspace = sandbox.state.workspaces.find(
    w => w.sessions?.includes(sessionId) || w.waitingSessions?.includes(sessionId),
  )
  if (!workspace || (workspace.state !== 'preparing' && workspace.state !== 'failed')) return null
  if (workspace.state === 'failed' && dismissed.includes(workspace.root)) return null
  // A folder prepared before (another shape, moved entries) is no first-time change.
  const persistent = sandbox.state.backend?.preparation === 'persistent' && !workspace.preparedBefore
  const waiting = workspace.waitingSessions?.includes(sessionId) === true
  const done = workspace.progress?.done ?? 0
  return (
    <div
      data-slot="shell-sandbox-session-notice"
      data-state={workspace.state}
      className="flex w-full items-start gap-2 rounded-lg border border-info/30 bg-info/5 px-3 py-1.5 text-xs"
    >
      <ShieldIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {workspace.state === 'preparing' ? (
          <>
            <span>{t('shellSandbox.session.preparing', { done })}</span>
            {waiting ? <span data-slot="shell-sandbox-session-waiting">{t('shellSandbox.session.waiting')}</span> : null}
            {persistent ? <span className="text-muted-foreground">{t('shellSandbox.session.persistentHint')}</span> : null}
          </>
        ) : (
          <span role="alert" className="text-warning">
            {t('shellSandbox.session.failed', { root: workspace.root, cause: failureText(t, workspace.error) })}
          </span>
        )}
      </div>
      {workspace.state === 'failed' ? (
        <button
          type="button"
          data-slot="shell-sandbox-session-dismiss"
          aria-label={t('shellSandbox.session.dismiss')}
          title={t('shellSandbox.session.dismiss')}
          className="mt-0.5 shrink-0 rounded text-muted-foreground hover:text-foreground"
          onClick={() => setDismissed(roots => [...roots, workspace.root])}
        >
          <XIcon className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  )
}
