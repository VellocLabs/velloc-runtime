import { useState } from 'react'
import { ArrowRightIcon, RefreshCwIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import { useT } from './i18n'
import { useCan } from './useCan'
import { useAppUpdateStatus } from './appUpdateView'

/**
 * The bottom-of-sidebar notice that an installed update waits for a restart
 * (F-30): one pill button whose tooltip names the new version. Renders only
 * in phase `ready` and only for a connection allowed to relaunch the host;
 * no dismissal, it leaves when the app restarts.
 */
export function AppUpdateBar({
  runtimeConnection,
  variant,
}: {
  runtimeConnection?: () => Promise<RuntimeConnection>
  /** `bar` under the session list; `rail` as an icon in the collapsed rail. */
  variant: 'bar' | 'rail'
}) {
  const t = useT()
  const canRelaunch = useCan('appUpdate', 'relaunch')
  const { state, relaunch } = useAppUpdateStatus(runtimeConnection)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  if (!canRelaunch || state?.phase !== 'ready' || !state.target) return null

  const version = state.target
  const restart = () => {
    setPending(true)
    setFailed(false)
    relaunch().catch(() => {
      setPending(false)
      setFailed(true)
    })
  }

  if (variant === 'rail') {
    const label = t('appUpdate.restartAria', { version })
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-testid="app-update-rail"
        aria-label={label}
        title={failed ? t('appUpdate.restartFailed') : label}
        disabled={pending}
        className="relative mb-1 size-9 shrink-0 hover:bg-highlight"
        onClick={restart}
      >
        <RefreshCwIcon className="size-4" />
        <span aria-hidden className="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary" />
      </Button>
    )
  }

  return (
    <div data-testid="app-update-bar" role="status" className="mx-2 mb-2 flex shrink-0 flex-col gap-1.5">
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid="app-update-restart"
              aria-label={pending ? undefined : t('appUpdate.restartAria', { version })}
              disabled={pending}
              onClick={restart}
              className="flex h-11 w-full items-center gap-2 rounded-xl border bg-muted px-4 text-left text-sm text-foreground transition-colors outline-none hover:bg-highlight focus-visible:focus-ring disabled:opacity-60"
            >
              <span className="min-w-0 flex-1 truncate">
                {pending ? t('appUpdate.restarting') : t('appUpdate.restart')}
              </span>
              <ArrowRightIcon aria-hidden className="size-4 shrink-0" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="right"
            sideOffset={8}
            data-testid="app-update-version"
            className="bg-foreground font-medium text-background text-sm [&>svg]:bg-foreground [&>svg]:fill-foreground"
          >
            {t('appUpdate.versionTip', { version })}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {failed && <span className="px-1 text-destructive text-xs">{t('appUpdate.restartFailed')}</span>}
    </div>
  )
}
