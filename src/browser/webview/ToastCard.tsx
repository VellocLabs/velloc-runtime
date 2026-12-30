import type { ReactNode } from 'react'
import { XIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

/** How long a toast stays before it leaves on its own. */
export const TOAST_MS = 6000

/** Where toasts stand: the window's lower right corner, one above the other. `fitted`: as wide as what they say, up to a limit. */
export function ToastStack({ testId, fitted = false, children }: { testId: string; fitted?: boolean; children: ReactNode }) {
  return (
    <div
      data-testid={testId}
      className={cn(
        'pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col gap-2',
        fitted ? 'w-fit max-w-[min(36rem,calc(100vw-2rem))]' : 'w-80 max-w-[calc(100vw-2rem)]',
      )}
    >
      {children}
    </div>
  )
}

export type ToastCardProps = {
  testId: string
  icon: ReactNode
  title: ReactNode
  /** The whole title, where parts of it can be cut off. */
  fullTitle?: string
  detail?: string
  /** Read out at once; without it, when the screen reader has time. */
  urgent?: boolean
  /** Absent: it cannot be dismissed. */
  dismiss?: { label: string; onDismiss: () => void }
  /** Further `data-` attributes of the card. */
  data?: Record<`data-${string}`, string>
}

/** One toast: an icon, a line, a smaller text under it if there is one, and a button that closes it. */
export function ToastCard({ testId, icon, title, fullTitle, detail, urgent = false, dismiss, data }: ToastCardProps) {
  return (
    <div
      role={urgent ? 'alert' : 'status'}
      data-testid={testId}
      {...data}
      className="pointer-events-auto flex items-start gap-3 rounded-xl border bg-popover p-3.5 text-popover-foreground shadow-lg animate-in fade-in-0 slide-in-from-bottom-2"
    >
      {icon}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="truncate text-sm font-medium" title={fullTitle}>{title}</p>
        {detail === undefined ? null : <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p>}
      </div>
      {dismiss ? (
        <button
          type="button"
          data-testid={`${testId}-dismiss`}
          aria-label={dismiss.label}
          title={dismiss.label}
          onClick={dismiss.onDismiss}
          className="-m-1 shrink-0 rounded-md p-1 text-muted-foreground hover:bg-highlight hover:text-foreground focus-visible:outline-none focus-visible:focus-ring"
        >
          <XIcon aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}
