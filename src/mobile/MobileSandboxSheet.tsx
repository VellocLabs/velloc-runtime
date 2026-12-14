/**
 * The phone shell's shell sandbox sheet (F-44), opened from the session drawer: the one switch,
 * what the sandbox does and leaves open, and the prepared projects with Cancel, Prepare and
 * Revoke. The phone shell has no settings pages, so the switch and the list both live here. It
 * reads the sandbox context; without one it renders nothing, and without actions it is read-only.
 */
import { useState } from 'react'

import { Switch } from '@/components/ui/switch'

import { useT } from '../browser/webview/i18n'
import {
  backendAvailable,
  failureText,
  reasonOf,
  unavailableText,
  useShellSandbox,
  workspaceAction,
  workspaceStatusText,
  type ShellSandboxActions,
  type ShellSandboxWorkspace,
} from '../browser/webview/shellSandbox/shellSandboxView'
import { MobileSandboxShape } from './MobileSandboxShape'
import { MobileSheet } from './MobileSheet'

export type MobileSandboxSheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

const ACTION_LABEL = {
  cancelPrepare: 'shellSandbox.workspace.cancel',
  retry: 'shellSandbox.workspace.retry',
  prepare: 'shellSandbox.workspace.prepare',
  revoke: 'shellSandbox.workspace.revoke',
} as const
const ACTION_ARIA = {
  cancelPrepare: 'shellSandbox.workspace.cancelAria',
  retry: 'shellSandbox.workspace.retryAria',
  prepare: 'shellSandbox.workspace.prepareAria',
  revoke: 'shellSandbox.workspace.revokeAria',
} as const

function ProjectRow({ workspace, actions }: { workspace: ShellSandboxWorkspace; actions?: ShellSandboxActions }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  // An action's error belongs to the state it was refused in.
  const shownState = `${workspace.state}:${workspace.revoked ? 'revoked' : ''}`
  const [actionError, setActionError] = useState<{ text: string; in: string } | null>(null)
  const { root, state } = workspace
  const offered = workspaceAction(workspace)

  const run = () => {
    if (!actions || busy) return
    setBusy(true)
    setActionError(null)
    actions[offered === 'retry' ? 'prepare' : offered](root).then(
      () => setBusy(false),
      (error: unknown) => {
        setBusy(false)
        setActionError({ text: failureText(t, reasonOf(error)), in: shownState })
      },
    )
  }

  return (
    <div
      data-testid="mobile-sandbox-project"
      data-root={root}
      data-state={state}
      className="flex min-h-12 items-center gap-3 px-3 py-2"
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-sm">{root}</span>
        <span
          data-testid="mobile-sandbox-project-status"
          className={state === 'failed' ? 'text-sm text-warning' : 'text-muted-foreground text-sm'}
        >
          {workspaceStatusText(t, workspace)}
        </span>
        {actionError && actionError.in === shownState ? (
          <span role="alert" data-testid="mobile-sandbox-action-error" className="text-sm text-warning">
            {t('shellSandbox.workspace.actionFailed', { cause: actionError.text })}
          </span>
        ) : null}
      </div>
      {actions ? (
        <button
          type="button"
          data-testid={`mobile-sandbox-${offered}`}
          disabled={busy}
          aria-label={t(ACTION_ARIA[offered], { root })}
          onClick={run}
          className="min-h-11 shrink-0 rounded-lg border border-border px-3 text-sm active:bg-accent disabled:opacity-50"
        >
          {t(ACTION_LABEL[offered])}
        </button>
      ) : null}
    </div>
  )
}

export function MobileSandboxSheet({ open, onOpenChange }: MobileSandboxSheetProps) {
  const t = useT()
  const sandbox = useShellSandbox()
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  if (!sandbox) return null
  const { state, actions } = sandbox
  const available = backendAvailable(state.backend)
  const inUse = state.enabled && available
  const confines = state.backend?.confines

  const toggle = (next: boolean) => {
    if (!actions) return
    setSaving(true)
    setSaveFailed(false)
    actions.setEnabled(next).then(
      () => setSaving(false),
      () => {
        setSaving(false)
        setSaveFailed(true)
      },
    )
  }

  return (
    <MobileSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('shellSandbox.settings.title')}
      testId="mobile-sandbox-sheet"
    >
      <label className="flex min-h-12 items-center gap-3 px-3 py-2">
        <span className="min-w-0 flex-1 text-body">{t('shellSandbox.debug.toggle')}</span>
        <Switch
          checked={state.enabled}
          disabled={!actions || saving}
          onCheckedChange={toggle}
          aria-label={t('shellSandbox.debug.toggle')}
          data-testid="mobile-sandbox-enabled"
        />
      </label>
      <MobileSandboxShape sandbox={sandbox} />
      <div className="flex flex-col gap-2 px-3 pb-2 text-muted-foreground text-sm leading-relaxed">
        {saveFailed ? (
          <p role="alert" className="text-warning">
            {t('shellSandbox.settings.saveFailed')}
          </p>
        ) : null}
        {!available ? (
          <p data-testid="mobile-sandbox-unavailable" className="text-warning">
            {t('shellSandbox.settings.unavailable', { reason: unavailableText(t, state.backend) })}
          </p>
        ) : null}
        {!available && state.enabled ? <p>{t('shellSandbox.settings.onButUnavailable')}</p> : null}
        {inUse ? (
          <>
            <p data-testid="mobile-sandbox-description">{t('shellSandbox.settings.description')}</p>
            {confines && !confines.reads ? <p>{t('shellSandbox.settings.notReads')}</p> : null}
            {confines && !confines.network ? <p>{t('shellSandbox.settings.notNetwork')}</p> : null}
          </>
        ) : null}
        {inUse && state.backend?.preparation === 'persistent' ? (
          <p data-testid="mobile-sandbox-persistent-notice">{t('shellSandbox.settings.persistentNotice')}</p>
        ) : null}
      </div>
      {state.backend?.preparation === 'persistent' ? (
        <section className="flex flex-col">
          <h2 className="px-3 pt-1 pb-1 text-muted-foreground text-sm">{t('shellSandbox.settings.projectsTitle')}</h2>
          {state.workspaces.length === 0 ? (
            <p data-testid="mobile-sandbox-projects-empty" className="px-3 py-2 text-muted-foreground text-sm">
              {t('shellSandbox.settings.projectsEmpty')}
            </p>
          ) : (
            state.workspaces.map(workspace => (
              <ProjectRow key={workspace.root} workspace={workspace} actions={actions} />
            ))
          )}
        </section>
      ) : null}
    </MobileSheet>
  )
}
