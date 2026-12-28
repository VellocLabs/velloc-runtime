/** Contract: the frame of the sharing dialogs that hold a form (F-47): wide, with the title and the buttons always in view. */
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
    <DialogContent {...props} className="flex max-h-[88vh] w-[calc(100%-2rem)] max-w-[54rem] flex-col gap-0 overflow-hidden p-0">
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={event => {
          event.preventDefault()
          onSubmit()
        }}
      >
        <div className="border-b py-4 ps-6 pe-12">{header}</div>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">{children}</div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-3">{footer}</div>
      </form>
    </DialogContent>
  )
}

/** Two halves side by side, one below the other where the window is narrow. */
export const Halves = ({ children }: { children: ReactNode }) => (
  <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">{children}</div>
)
