/** Contract: how two computers are connected now (F-47), as an icon whose words show on hover and on focus. */
import { CloudIcon, ZapIcon } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

import { useT } from '../i18n'

export function WayMark({ way, testId }: { way: 'direct' | 'relay'; testId: string }) {
  const t = useT()
  const text = t(way === 'direct' ? 'settings.models.shared.wayDirect' : 'settings.models.shared.wayRelay')
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="inline-flex shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid={testId}
            data-way={way}
          >
            {way === 'direct'
              ? <ZapIcon aria-hidden className="size-3.5 fill-current text-success" />
              : <CloudIcon aria-hidden className="size-3.5 text-muted-foreground" />}
            <span className="sr-only">{text}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
