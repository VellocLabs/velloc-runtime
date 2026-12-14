import * as React from 'react'

import { Switch } from '@/components/ui/switch'

import { useT } from '../i18n'
import { SettingsCard, SettingsRow, SettingsSection } from '../settings/SettingsSubpageLayout'
import { ShellSandboxShapeControls } from './ShellSandboxShapeControls'
import { backendAvailable, unavailableText, useShellSandbox } from './shellSandboxView'

/**
 * The one switch of the shell write sandbox (F-44 R44, R45): on or off, and
 * a line when the backend cannot confine; below it the Debug override of the
 * shape and options (R39a, R39b). It works without a backend, since
 * the setting then changes nothing. Without a sandbox context it renders
 * nothing; without actions it is read-only.
 */
export function ShellSandboxSwitch() {
  const t = useT()
  const sandbox = useShellSandbox()
  const [saving, setSaving] = React.useState(false)
  const [saveFailed, setSaveFailed] = React.useState(false)
  if (!sandbox) return null
  const { state, actions } = sandbox
  const available = backendAvailable(state.backend)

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
    <SettingsSection title={t('shellSandbox.settings.title')} testId="settings-shell-sandbox-switch">
      <SettingsCard>
        <SettingsRow
          bare
          label={t('shellSandbox.debug.toggle')}
          description={t('shellSandbox.debug.toggleDescription', { general: t('settings.nav.general') })}
          control={
            <Switch
              checked={state.enabled}
              disabled={!actions || saving}
              onCheckedChange={toggle}
              aria-label={t('shellSandbox.debug.toggle')}
              data-testid="shell-sandbox-enabled"
            />
          }
        />
        <ShellSandboxShapeControls sandbox={sandbox} />
        {!available || saveFailed ? (
          <div className="flex flex-col gap-2 px-4 pb-3 text-[13px] text-muted-foreground leading-relaxed">
            {!available ? (
              <p data-slot="shell-sandbox-unavailable" className="text-warning">
                {t('shellSandbox.settings.unavailable', { reason: unavailableText(t, state.backend) })}
              </p>
            ) : null}
            {saveFailed ? (
              <p role="alert" className="text-warning">
                {t('shellSandbox.settings.saveFailed')}
              </p>
            ) : null}
          </div>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  )
}
