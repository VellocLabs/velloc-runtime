import { useT } from '../i18n'
import {
  SettingsCard,
  SettingsGroupLabel,
  SettingsNotice,
  SettingsSection,
} from '../settings/SettingsSubpageLayout'
import { ShellSandboxWorkspaceRow } from './ShellSandboxWorkspaceRow'
import {
  backendAvailable,
  gapText,
  isLimitGap,
  limitGapText,
  shellToolName,
  unavailableText,
  useShellSandbox,
} from './shellSandboxView'

/**
 * Settings group of the shell write sandbox (F-44 R41, R44–R46): whether it
 * is on, what it does in Accept edits, what the backend limits and what it
 * leaves open, the lasting change preparation makes, and the prepared
 * projects with Revoke. The switch itself is on the Debug page. All of it is
 * worded from the backend description alone (R1). Without a sandbox context
 * the group renders nothing.
 */
export function ShellSandboxSettings() {
  const t = useT()
  const sandbox = useShellSandbox()
  if (!sandbox) return null
  const { state, actions } = sandbox
  const { backend, enabled } = state
  const available = backendAvailable(backend)
  const inUse = enabled && available

  const confines = backend?.confines
  const limits: string[] = []
  if (confines?.writes) limits.push(t('shellSandbox.settings.limitsWrites'))
  limits.push(t(confines?.reads ? 'shellSandbox.settings.limitsReads' : 'shellSandbox.settings.notReads'))
  limits.push(t(confines?.network ? 'shellSandbox.settings.limitsNetwork' : 'shellSandbox.settings.notNetwork'))
  const allGaps = inUse && backend?.enforcement === 'partial' ? backend.gaps : []
  const gaps = allGaps.filter(id => !isLimitGap(id))
  const limitGaps = allGaps.filter(isLimitGap)
  const localLowClosed =
    state.confinement.shape === 'fence' &&
    state.confinement.options.includes('deny-local-low') &&
    backend?.options?.includes('deny-local-low') === true
  const hiddenShells = inUse ? (backend?.unsupportedShells ?? []) : []
  // Prepared projects keep their change while the sandbox is off or the
  // backend is unavailable, so the list and Revoke stay (R46).
  const persistent = backend?.preparation === 'persistent'

  return (
    <SettingsSection title={t('shellSandbox.settings.title')} testId="settings-shell-sandbox">
      <SettingsCard>
        <div className="flex flex-col gap-2 px-4 py-3 text-[13px] text-muted-foreground leading-relaxed">
          {!enabled ? (
            <p data-slot="shell-sandbox-off">{t('shellSandbox.settings.off', { debug: t('settings.nav.debug') })}</p>
          ) : null}
          {!available ? (
            <p data-slot="shell-sandbox-unavailable" className="text-warning">
              {t('shellSandbox.settings.unavailable', { reason: unavailableText(t, backend) })}
            </p>
          ) : null}
          {!available && enabled ? (
            <p data-slot="shell-sandbox-on-unavailable">{t('shellSandbox.settings.onButUnavailable')}</p>
          ) : null}
          {inUse ? (
            <>
              <p data-slot="shell-sandbox-description" className="text-foreground">
                {t('shellSandbox.settings.description')}
              </p>
              <ul data-slot="shell-sandbox-limits" className="flex flex-col gap-0.5">
                {limits.map(line => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          ) : null}
          {gaps.length > 0 ? (
            <div data-slot="shell-sandbox-gaps">
              <p>{t('shellSandbox.settings.gapsIntro')}</p>
              <ul className="list-disc pl-5">
                {gaps.map(id => (
                  <li key={id} data-gap={id}>
                    {gapText(t, id, { localLowClosed })}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {limitGaps.map(id => (
            <p key={id} data-slot="shell-sandbox-limit-gap" data-gap={id}>
              {limitGapText(t, id)}
            </p>
          ))}
          {hiddenShells.map(id => (
            <p key={id} data-slot="shell-sandbox-hidden-shell" data-shell={id}>
              {t('shellSandbox.settings.shellHidden', { tool: shellToolName(id) })}
            </p>
          ))}
        </div>
      </SettingsCard>
      {persistent ? (
        <>
          {/* R41: the lasting change, said beside the projects it is made to. */}
          {inUse ? (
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
