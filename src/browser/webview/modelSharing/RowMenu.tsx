/** Contract: the menu at the end of a row of the sharing screen (F-47). */
import { EllipsisVerticalIcon } from 'lucide-react'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type MenuAction = {
  id: string
  label: string
  run: () => void
  /** Why it cannot be done now. */
  blocked?: string | null
  danger?: boolean
}

const ITEM_CLASS =
  'flex cursor-default select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-highlight data-[disabled]:opacity-50'

export function RowMenu({ label, testId, actions }: { label: string; testId: string; actions: readonly MenuAction[] }) {
  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>
        <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label={label} data-testid={testId}>
          <EllipsisVerticalIcon className="size-4" />
        </Button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align="end"
          sideOffset={4}
          className="z-50 min-w-[12rem] overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {actions.map(({ id, label: text, run, blocked, danger }) => (
            <div key={id}>
              {danger && actions.length > 1 ? <DropdownMenuPrimitive.Separator className="my-1 h-px bg-border" /> : null}
              <DropdownMenuPrimitive.Item
                className={cn(ITEM_CLASS, danger && 'text-destructive data-[highlighted]:bg-destructive/10')}
                disabled={!!blocked}
                title={blocked ?? undefined}
                aria-description={blocked ?? undefined}
                onSelect={run}
                data-testid={`${testId}-${id}`}
              >
                {text}
              </DropdownMenuPrimitive.Item>
            </div>
          ))}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  )
}
