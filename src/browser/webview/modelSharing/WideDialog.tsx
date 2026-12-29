/**
 * Contract: the frame of the sharing dialogs that hold a form (F-47), with the
 * title and the buttons always in view. The form is one column, which grows
 * with what is in it; `panes` are two, each of which scrolls by itself.
 */
import type { ComponentProps, ReactNode } from 'react'

import { DialogContent } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

export function WideDialogContent({
  header,
  footer,
  children,
  onSubmit,
  panes = false,
  ...props
}: Omit<ComponentProps<typeof DialogContent>, 'onSubmit' | 'className'> & {
  header: ReactNode
  footer: ReactNode
  onSubmit: () => void
  /** The children are `Panes`. */
  panes?: boolean
}) {
  return (
    <DialogContent
      {...props}
      className={cn('flex w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0', panes ? 'max-h-[94vh] max-w-[58rem] md:h-[51rem]' : 'max-h-[88vh] max-w-2xl')}
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={event => {
          event.preventDefault()
          onSubmit()
        }}
      >
        <div className="border-b py-4 ps-6 pe-12 [&_[data-slot=dialog-header]]:text-start">{header}</div>
        <div className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto', panes ? 'md:flex-row md:overflow-hidden' : 'gap-5 px-6 py-5')}>
          {children}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-3">{footer}</div>
      </form>
    </DialogContent>
  )
}

/** What is picked from at the start, the form beside it; one below the other where the window is narrow. */
export const Panes = ({ side, children }: { side: ReactNode; children: ReactNode }) => (
  <>
    <div className="flex flex-col border-b bg-muted/30 px-6 py-5 md:min-h-0 md:w-96 md:shrink-0 md:border-e md:border-b-0">{side}</div>
    <div className="flex min-w-0 flex-col gap-5 px-6 py-5 md:flex-1 md:overflow-y-auto">{children}</div>
  </>
)

/** Two fields of the same height side by side, one below the other where the window is narrow. */
export const FieldPair = ({ children }: { children: ReactNode }) => (
  <div className="grid gap-x-5 gap-y-5 sm:grid-cols-2">{children}</div>
)
