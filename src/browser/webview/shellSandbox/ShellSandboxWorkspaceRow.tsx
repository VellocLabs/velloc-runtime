import * as React from 'react'

import { Button } from '@/components/ui/button'

import { useT } from '../i18n'
import {
  failureText,
  reasonOf,
  type ShellSandboxActions,
  type ShellSandboxWorkspace,
} from './shellSandboxView'

type RowAction = 'prepare' | 'cancelPrepare' | 'revoke'

/**
 * One project in the sandbox's list (F-44 R39, R42, R46): its readiness,
 * progress by object count while preparing, Cancel, Try again after a
 * failure, and Revoke once prepared. Without `actions` the row is read-only.
 */
export function ShellSandboxWorkspaceRow({
  workspace,
  actions,
}: {
  workspace: ShellSandboxWorkspace
  actions?: ShellSandboxActions
}) {
  const t = useT()
  const [busy, setBusy] = React.useState(false)
  const { root, state } = workspace
  // An action's error belongs to the state it was refused in; a later
  // readiness change clears it.
  const shownState = `${state}:${workspace.revoked ? 'revoked' : ''}`
  const [actionError, setActionError] = React.useState<{ text: string; in: string } | null>(null)

  const run = (action: RowAction) => {
    if (!actions || busy) return
    setBusy(true)
    setActionError(null)
    actions[action](root).then(
      () => setBusy(false),
      (error: unknown) => {
        setBusy(false)
        setActionError({ text: failureText(t, reasonOf(error)), in: shownState })
      },
    )
  }

  const done = workspace.progress?.done ?? 0
  const failed = workspace.progress?.failed ?? 0
  const status =
    state === 'preparing'
      ? failed > 0
        ? t('shellSandbox.workspace.preparingWithFailures', { done, failed })
        : t('shellSandbox.workspace.preparing', { done })
      : state === 'ready'
        ? t('shellSandbox.workspace.ready')
        : state === 'failed'
          ? t('shellSandbox.workspace.failed', { cause: failureText(t, workspace.error) })
          : workspace.revoked
            ? t('shellSandbox.workspace.revoked')
            : t('shellSandbox.workspace.unprepared')

  const button = (action: RowAction, label: string, aria: string) => (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={busy}
      aria-label={aria}
      data-slot={`shell-sandbox-${action}`}
      onClick={() => run(action)}
    >
      {label}
    </Button>
  )

  return (
    <div
      data-slot="shell-sandbox-workspace"
      data-root={root}
      data-state={state}
      className="flex items-start justify-between gap-3 px-4 py-3"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-mono text-xs" title={root}>
          {root}
        </span>
        <span
          data-slot="shell-sandbox-workspace-status"
          className={state === 'failed' ? 'text-warning text-xs' : 'text-muted-foreground text-xs'}
        >
          {status}
        </span>
        {actionError && actionError.in === shownState ? (
          <span data-slot="shell-sandbox-action-error" role="alert" className="text-warning text-xs">
            {t('shellSandbox.workspace.actionFailed', { cause: actionError.text })}
          </span>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 gap-2">
          {state === 'preparing'
            ? button('cancelPrepare', t('shellSandbox.workspace.cancel'), t('shellSandbox.workspace.cancelAria', { root }))
            : null}
          {state === 'failed'
            ? button('prepare', t('shellSandbox.workspace.retry'), t('shellSandbox.workspace.retryAria', { root }))
            : null}
          {state === 'unprepared'
            ? button('prepare', t('shellSandbox.workspace.prepare'), t('shellSandbox.workspace.prepareAria', { root }))
            : null}
          {state === 'ready'
            ? button('revoke', t('shellSandbox.workspace.revoke'), t('shellSandbox.workspace.revokeAria', { root }))
            : null}
        </div>
      ) : null}
    </div>
  )
}
