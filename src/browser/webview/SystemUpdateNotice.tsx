import { useState } from 'react'
import { ArrowRightIcon, CheckIcon, CopyIcon, PackageIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { writeClipboard } from '@/utils/clipboard'
import { useT } from './i18n'

/** What the system's updater does, for a terminal. */
export const SYSTEM_UPDATE_COMMAND = 'sudo apt update && sudo apt install --only-upgrade velloc'

/**
 * The notice of a version the person installs with Ubuntu's updater (F-30):
 * a button of the sidebar whose panel says so and offers the command to copy.
 */
export function SystemUpdateNotice({ version, variant }: { version: string; variant: 'bar' | 'rail' }) {
  const t = useT()
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const ariaLabel = t('appUpdate.availableAria', { version })
  return (
    <Popover onOpenChange={() => setCopy('idle')}>
      <PopoverTrigger asChild>
        {variant === 'rail' ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-testid="app-update-rail"
            aria-label={ariaLabel}
            title={ariaLabel}
            className="relative mb-1 size-9 shrink-0 hover:bg-highlight"
          >
            <PackageIcon className="size-4" />
            <span aria-hidden className="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary" />
          </Button>
        ) : (
          <button
            type="button"
            data-testid="app-update-available"
            aria-label={ariaLabel}
            className="mx-2 mb-2 flex h-11 shrink-0 items-center gap-2 rounded-xl border bg-muted px-4 text-left text-sm text-foreground transition-colors outline-none hover:bg-highlight focus-visible:focus-ring"
          >
            <span className="min-w-0 flex-1 truncate">{t('appUpdate.available')}</span>
            <ArrowRightIcon aria-hidden className="size-4 shrink-0" />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent side="right" align="end" sideOffset={8} data-testid="app-update-how" className="flex w-80 flex-col gap-2 p-3 text-sm">
        <p>{t('appUpdate.systemUpdate', { version })}</p>
        <code className="select-all break-words rounded-md bg-muted px-2 py-1.5 font-mono text-xs">{SYSTEM_UPDATE_COMMAND}</code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="app-update-copy"
          className="self-end"
          onClick={() => void writeClipboard(SYSTEM_UPDATE_COMMAND).then(ok => setCopy(ok ? 'copied' : 'failed'))}
        >
          {copy === 'copied' ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          {t(copy === 'copied' ? 'messageMenu.copied' : 'action.copy')}
        </Button>
        {copy === 'failed' && <span role="status" className="text-destructive text-xs">{t('messageMenu.copyFailed')}</span>}
      </PopoverContent>
    </Popover>
  )
}
