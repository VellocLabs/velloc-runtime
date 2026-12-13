import { ShieldIcon } from 'lucide-react'

import { useT } from '../i18n'
import { failureText, useShellSandbox } from './shellSandboxView'

/**
 * Above the composer while a shell call of this session waits for its
 * project to be prepared (F-44 R40, R41), or when that preparation failed
 * (R42). Progress is the object count; Stop ends the wait. Nothing shows for
 * a session that is not waiting.
 */
export function ShellSandboxSessionNotice({ sessionId }: { sessionId: string | null | undefined }) {
  const t = useT()
  const sandbox = useShellSandbox()
  if (!sandbox || !sessionId) return null
  const workspace = sandbox.state.workspaces.find(w => w.waitingSessions?.includes(sessionId))
  if (!workspace || (workspace.state !== 'preparing' && workspace.state !== 'failed')) return null
  const persistent = sandbox.state.backend?.preparation === 'persistent'
  const done = workspace.progress?.done ?? 0
  return (
    <div
      data-slot="shell-sandbox-session-notice"
      data-state={workspace.state}
      className="flex w-full items-start gap-2 rounded-lg border border-info/30 bg-info/5 px-3 py-1.5 text-xs"
    >
      <ShieldIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-0.5">
        {workspace.state === 'preparing' ? (
          <>
            <span>{t('shellSandbox.session.preparing', { done })}</span>
            {persistent ? <span className="text-muted-foreground">{t('shellSandbox.session.persistentHint')}</span> : null}
          </>
        ) : (
          <span role="alert" className="text-warning">
            {t('shellSandbox.session.failed', { root: workspace.root, cause: failureText(t, workspace.error) })}
          </span>
        )}
      </div>
    </div>
  )
}
