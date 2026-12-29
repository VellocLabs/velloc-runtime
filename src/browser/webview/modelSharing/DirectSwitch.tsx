/**
 * The switch that lets two computers connect without the relay, on either
 * side of a share (F-47). Its hint says that each then sees the other's IP
 * address.
 */
import { useId, type ReactNode } from 'react'

import { Switch } from '@/components/ui/switch'

import { useT } from '../i18n'

export function DirectSwitch({ on, hint, failed = false, disabled = false, onChange, children }: {
  on: boolean
  hint: string
  failed?: boolean
  disabled?: boolean
  onChange: (on: boolean) => void
  /** How the two are connected now. */
  children?: ReactNode
}) {
  const t = useT()
  const label = useId()
  const about = useId()
  return (
    <div className="flex items-start justify-between gap-4 text-sm" data-testid="shared-direct">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          <span id={label} className="font-medium">{t('modelSharing.directLabel')}</span>
          {children}
        </div>
        <p id={about} className="text-muted-foreground text-xs">{hint}</p>
        {failed ? <p role="alert" className="text-destructive text-xs">{t('modelSharing.actionFailed')}</p> : null}
      </div>
      <Switch
        checked={on}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-labelledby={label}
        aria-describedby={about}
        className="mt-0.5"
        data-testid="shared-direct-switch"
      />
    </div>
  )
}
