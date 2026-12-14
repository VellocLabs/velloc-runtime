import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

import { useT } from '../i18n'
import { SettingsRow } from '../settings/SettingsSubpageLayout'
import { SHAPE_LABEL_KEYS, useShellSandboxShapeChoice } from './shellSandboxShapeChoice'
import type { ShellSandboxContextValue } from './shellSandboxView'

/**
 * The Debug page's override of the sandbox's shape and options (F-44 R39e):
 * a choice among the shapes the host lists, and the LocalLow option where the
 * host takes it. Nothing renders for a host that lists no shapes.
 */
export function ShellSandboxShapeControls({ sandbox }: { sandbox: ShellSandboxContextValue }) {
  const t = useT()
  const choice = useShellSandboxShapeChoice(sandbox)
  if (!choice) return null
  return (
    <>
      <SettingsRow
        bare
        stacked
        label={t('shellSandbox.shape.label')}
        description={t('shellSandbox.shape.description')}
        control={
          <Select
            value={choice.shape}
            options={choice.shapes.map(value => ({ value, label: t(SHAPE_LABEL_KEYS[value]) }))}
            disabled={choice.disabled}
            onValueChange={choice.pickShape}
            align="end"
            testId="shell-sandbox-shape"
          />
        }
      />
      {choice.offersDenyLocalLow ? (
        <SettingsRow
          bare
          label={t('shellSandbox.option.denyLocalLow')}
          description={t('shellSandbox.option.denyLocalLowDescription')}
          control={
            <Switch
              checked={choice.denyLocalLow}
              disabled={choice.disabled || !choice.denyLocalLowUsable}
              onCheckedChange={choice.setDenyLocalLow}
              aria-label={t('shellSandbox.option.denyLocalLow')}
              data-testid="shell-sandbox-deny-local-low"
            />
          }
        />
      ) : null}
      {choice.saveFailed ? (
        <p role="alert" className="px-4 pb-3 text-[13px] text-warning">
          {t('shellSandbox.settings.saveFailed')}
        </p>
      ) : null}
    </>
  )
}
