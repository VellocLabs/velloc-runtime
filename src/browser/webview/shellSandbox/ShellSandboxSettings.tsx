import * as React from 'react'

import { Switch } from '@/components/ui/switch'

import { useT } from '../i18n'
import {
  SettingsCard,
  SettingsGroupLabel,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
} from '../settings/SettingsSubpageLayout'
import { ShellSandboxWorkspaceRow } from './ShellSandboxWorkspaceRow'
import {
  backendAvailable,
  gapText,
  shellToolName,
  unavailableText,
  useShellSandbox,
} from './shellSandboxView'

/**
 * Settings group of the shell write sandbox (F-44 R41, R44–R46): the one
 * switch, what the backend limits and what it leaves open, the lasting
 * change preparation makes, and the prepared projects with Revoke. All of it
 * is worded from the backend description alone (R1). Without a sandbox
 * context the group renders nothing.
 */
export function ShellSandboxSettings() {
  const t = useT()
  const sandbox = useShellSandbox()
  const [saving, setSaving] = React.useState(false)
  const [saveFailed, setSaveFailed] = React.useState(false)
  if (!sandbox) return null
  const { state, actions } = sandbox
  const { backend, enabled } = state
  const available = backendAvailable(backend)
  // R45: an unavailable backend cannot be turned on; a setting already on
  // can still be turned off.
  const canSwitch = Boolean(actions) && !saving && (available || enabled)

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

  const confines = backend?.confines
  const limits: string[] = []
  if (confines?.writes) limits.push(t('shellSandbox.settings.limitsWrites'))
  limits.push(t(confines?.reads ? 'shellSandbox.settings.limitsReads' : 'shellSandbox.settings.notReads'))
  limits.push(t(confines?.network ? 'shellSandbox.settings.limitsNetwork' : 'shellSandbox.settings.notNetwork'))
  const gaps = available && backend?.enforcement === 'partial' ? backend.gaps : []
  const hiddenShells = available ? (backend?.unsupportedShells ?? []) : []
  // Prepared projects keep their change while the backend is unavailable,
  // so the list and Revoke stay (R46); the notice is for new preparations.
  const persistent = backend?.preparation === 'persistent'

  return (
    <SettingsSection title={t('shellSandbox.settings.title')} testId="settings-shell-sandbox">
      <SettingsCard>
        <SettingsRow
          bare
          label={t('shellSandbox.settings.toggle')}
          description={t('shellSandbox.settings.toggleDescription')}
          control={
            <Switch
              checked={enabled}
              disabled={!canSwitch}
              onCheckedChange={toggle}
              aria-label={t('shellSandbox.settings.toggle')}
              data-testid="shell-sandbox-enabled"
            />
          }
        />
        <div className="flex flex-col gap-2 px-4 pb-3 text-[13px] text-muted-foreground leading-relaxed">
          {!available ? (
            <p data-slot="shell-sandbox-unavailable" className="text-warning">
              {t('shellSandbox.settings.unavailable', { reason: unavailableText(t, backend) })}
            </p>
          ) : null}
          {!available && enabled ? (
            <p data-slot="shell-sandbox-on-unavailable">{t('shellSandbox.settings.onButUnavailable')}</p>
          ) : null}
          {available ? (
            <ul data-slot="shell-sandbox-limits" className="flex flex-col gap-0.5">
              {limits.map(line => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          {gaps.length > 0 ? (
            <div data-slot="shell-sandbox-gaps">
              <p>{t('shellSandbox.settings.gapsIntro')}</p>
              <ul className="list-disc pl-5">
                {gaps.map(id => (
                  <li key={id} data-gap={id}>
                    {gapText(t, id)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {hiddenShells.map(id => (
            <p key={id} data-slot="shell-sandbox-hidden-shell" data-shell={id}>
              {t('shellSandbox.settings.shellHidden', { tool: shellToolName(id) })}
            </p>
          ))}
          {saveFailed ? (
            <p role="alert" className="text-warning">
              {t('shellSandbox.settings.saveFailed')}
            </p>
          ) : null}
        </div>
      </SettingsCard>
      {persistent ? (
        <>
          {/* R41: said before any project is prepared, next to the switch. */}
          {available ? (
            <SettingsNotice testId="shell-sandbox-persistent-notice">
              {t('shellSandbox.settings.persistentNotice')}
            </SettingsNotice>
          ) : null}
          <SettingsGroupLabel>{t('shellSandbox.settings.projectsTitle')}</SettingsGroupLabel>
          <SettingsCard>
            {state.workspaces.length === 0 ? (
              <p data-slot="shell-sandbox-projects-empty" className="px-4 py-3 text-muted-foreground text-sm">
                {t('shellSandbox.settings.projectsEmpty')}
              </p>
            ) : (
              state.workspaces.map(workspace => (
                <ShellSandboxWorkspaceRow key={workspace.root} workspace={workspace} actions={actions} />
              ))
            )}
          </SettingsCard>
        </>
      ) : null}
    </SettingsSection>
  )
}
