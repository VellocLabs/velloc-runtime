/** Contract: a short fact as an icon, with a figure beside it where it has one. Its words show on hover and on focus. */
import type { LucideIcon } from 'lucide-react'

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const TONES = { good: 'text-success', warning: 'text-warning', muted: 'text-muted-foreground' }

export type Mark = { icon: LucideIcon; text: string; tone?: keyof typeof TONES }

export function IconMark({ icon: Icon, text, tone = 'muted', filled = false, value, testId, ...data }: Mark & {
  filled?: boolean
  /** The figure that is seen beside the icon; `text` says it too. */
  value?: string
  testId?: string
  'data-way'?: string
}) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            {...data}
            tabIndex={0}
            className={cn('relative inline-flex shrink-0 items-center gap-1 rounded-sm', TONES[tone])}
            data-testid={testId}
          >
            <Icon aria-hidden className={cn('size-3.5', filled && 'fill-current')} />
            {value === undefined ? null : <span aria-hidden className="text-xs tabular-nums">{value}</span>}
            <span className="sr-only">{text}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-80">{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
