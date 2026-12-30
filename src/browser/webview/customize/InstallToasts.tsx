import * as React from 'react'
import { CircleAlertIcon, CircleCheckIcon, Loader2Icon, PackageXIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

import { useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { TOAST_MS, ToastCard, ToastStack } from '../ToastCard'
import type { InstallNotice } from './useMarketplaceCatalog'

/** How long a finished install's toast stays before it leaves on its own. */
export const INSTALL_TOAST_MS = TOAST_MS

const TEXT = {
  running: ['customize.install.toast.running', 'customize.install.toast.runningDetail'],
  installed: ['customize.install.toast.installed', 'customize.install.toast.installedDetail'],
  notListed: ['customize.install.toast.notListed', 'customize.install.toast.notListedDetail'],
  failed: ['customize.install.toast.failed', 'customize.install.toast.failedDetail'],
} as const satisfies Record<InstallNotice['phase'], readonly [MessageKey, MessageKey]>

/**
 * The installs started on the Customize screen, in the window's lower right
 * corner (F-35): one toast per install, saying it runs in the background
 * while the marketplace downloads, then how it ended. A finished toast
 * leaves after a few seconds or when dismissed.
 */
export function InstallToasts({
  notices,
  onDismiss,
}: {
  notices: readonly InstallNotice[]
  onDismiss: (key: string) => void
}) {
  if (notices.length === 0) return null
  return (
    <ToastStack testId="customize-install-toasts">
      {notices.map(notice => (
        <InstallToast key={notice.key} notice={notice} onDismiss={onDismiss} />
      ))}
    </ToastStack>
  )
}

function InstallToast({ notice, onDismiss }: { notice: InstallNotice; onDismiss: (key: string) => void }) {
  const t = useT()
  const { key, phase } = notice
  React.useEffect(() => {
    if (phase === 'running') return
    const timer = window.setTimeout(() => onDismiss(key), INSTALL_TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [key, phase, onDismiss])

  const [title, detail] = TEXT[phase]
  const params = { name: notice.plugin, marketplace: notice.marketplace }
  return (
    <ToastCard
      testId="customize-install-toast"
      data={{ 'data-phase': phase, 'data-key': key }}
      urgent={phase === 'failed' || phase === 'notListed'}
      icon={<ToastIcon phase={phase} />}
      title={t(title, params)}
      detail={t(detail, params)}
      {...(phase === 'running' ? {} : { dismiss: { label: t('customize.install.toast.dismiss'), onDismiss: () => onDismiss(key) } })}
    />
  )
}

function ToastIcon({ phase }: { phase: InstallNotice['phase'] }) {
  const box = 'mt-0.5 size-4 shrink-0'
  switch (phase) {
    case 'running':
      return <Loader2Icon aria-hidden className={cn(box, 'animate-spin text-muted-foreground')} />
    case 'installed':
      return <CircleCheckIcon aria-hidden className={cn(box, 'text-primary')} />
    case 'notListed':
      return <PackageXIcon aria-hidden className={cn(box, 'text-destructive')} />
    case 'failed':
      return <CircleAlertIcon aria-hidden className={cn(box, 'text-destructive')} />
  }
}
