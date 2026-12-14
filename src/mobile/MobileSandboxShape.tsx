import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

import { useT } from '../browser/webview/i18n'
import { SHAPE_LABEL_KEYS, useShellSandboxShapeChoice } from '../browser/webview/shellSandbox/shellSandboxShapeChoice'
import type { ShellSandboxContextValue } from '../browser/webview/shellSandbox/shellSandboxView'

/** The phone sheet's override of the sandbox's shape and options (F-44 R39e); nothing for a host that lists no shapes. */
export function MobileSandboxShape({ sandbox }: { sandbox: ShellSandboxContextValue }) {
  const t = useT()
  const choice = useShellSandboxShapeChoice(sandbox)
  if (!choice) return null
  return (
    <div className="flex flex-col">
      <div className="flex min-h-12 items-center gap-3 px-3 py-2">
        <span className="min-w-0 flex-1 text-body">{t('shellSandbox.shape.label')}</span>
        <Select
          value={choice.shape}
          options={choice.shapes.map(value => ({ value, label: t(SHAPE_LABEL_KEYS[value]) }))}
          disabled={choice.disabled}
          onValueChange={choice.pickShape}
          align="end"
          testId="mobile-sandbox-shape"
        />
      </div>
      {choice.offersDenyLocalLow ? (
        <label className="flex min-h-12 items-center gap-3 px-3 py-2">
          <span className="min-w-0 flex-1 text-body">{t('shellSandbox.option.denyLocalLow')}</span>
          <Switch
            checked={choice.denyLocalLow}
            disabled={choice.disabled || !choice.denyLocalLowUsable}
            onCheckedChange={choice.setDenyLocalLow}
            aria-label={t('shellSandbox.option.denyLocalLow')}
            data-testid="mobile-sandbox-deny-local-low"
          />
        </label>
      ) : null}
      {choice.saveFailed ? (
        <p role="alert" className="px-3 pb-2 text-sm text-warning">
          {t('shellSandbox.settings.saveFailed')}
        </p>
      ) : null}
    </div>
  )
}
