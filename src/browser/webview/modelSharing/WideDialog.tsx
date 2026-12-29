/**
 * Contract: the frame of the dialogs that add shared models (F-47), with the
 * title and the buttons always in view. The form grows with what is in it.
 */
import type { ComponentProps, ReactNode } from 'react'

import { DialogContent } from '@/components/ui/dialog'

export function WideDialogContent({
  header,
  footer,
  children,
  onSubmit,
  ...props
}: Omit<ComponentProps<typeof DialogContent>, 'onSubmit' | 'className'> & {
  header: ReactNode
  footer: ReactNode
  onSubmit: () => void
}) {
  return (
    <DialogContent
      {...props}
      className="flex max-h-[88vh] w-[calc(100%-2rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0"
    >
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={event => {
          event.preventDefault()
          onSubmit()
        }}
      >
        <div className="border-b py-4 ps-6 pe-12 [&_[data-slot=dialog-header]]:text-start">{header}</div>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
          {children}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-3">{footer}</div>
      </form>
    </DialogContent>
  )
}
