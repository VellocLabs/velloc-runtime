import { useState } from 'react'
import { ArrowRightIcon, DownloadIcon, RefreshCwIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import { useT } from './i18n'
import { useCan } from './useCan'
import { useAppUpdateStatus } from './appUpdateView'

/**
 * The bottom-of-sidebar notice of an update (F-30): one pill button whose
 * tooltip names the new version. In phase `ready` it relaunches the host into
 * the installed update; in phase `notice` it opens the download page. Renders
 * in no other phase and only for a connection allowed to do that; no
 * dismissal.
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
  const canDownload = useCan('appUpdate', 'openDownload')
  const { state, relaunch, openDownload } = useAppUpdateStatus(runtimeConnection)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  const download = state?.phase === 'notice'
  if (!state?.target || !(download ? canDownload : canRelaunch && state.phase === 'ready')) return null

  const version = state.target
  const act = () => {
    setPending(true)
    setFailed(false)
    // The page stays open after a download was asked for, so the button returns.
    ;(download ? openDownload().then(() => setPending(false)) : relaunch()).catch(() => {
      setPending(false)
      setFailed(true)
    })
  }
  const Icon = download ? DownloadIcon : RefreshCwIcon
  const ariaLabel = t(download ? 'appUpdate.downloadAria' : 'appUpdate.restartAria', { version })
  const failedText = t(download ? 'appUpdate.downloadFailed' : 'appUpdate.restartFailed')
  const text = download
    ? t('appUpdate.download')
    : pending ? t('appUpdate.restarting') : t('appUpdate.restart')

  if (variant === 'rail') {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-testid="app-update-rail"
        aria-label={ariaLabel}
        title={failed ? failedText : ariaLabel}
        disabled={pending}
        className="relative mb-1 size-9 shrink-0 hover:bg-highlight"
        onClick={act}
      >
        <Icon className="size-4" />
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
              data-testid={download ? 'app-update-download' : 'app-update-restart'}
              aria-label={pending && !download ? undefined : ariaLabel}
              disabled={pending}
              onClick={act}
              className="flex h-11 w-full items-center gap-2 rounded-xl border bg-muted px-4 text-left text-sm text-foreground transition-colors outline-none hover:bg-highlight focus-visible:focus-ring disabled:opacity-60"
            >
              <span className="min-w-0 flex-1 truncate">{text}</span>
              <ArrowRightIcon aria-hidden className="size-4 shrink-0" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="right"
            sideOffset={8}
            data-testid="app-update-version"
            className="font-medium text-sm"
          >
            {t('appUpdate.versionTip', { version })}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {failed && <span className="px-1 text-destructive text-xs">{failedText}</span>}
    </div>
  )
}
