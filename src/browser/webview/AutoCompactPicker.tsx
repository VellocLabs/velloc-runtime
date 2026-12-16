// The context popover's "Auto-compact at" picker (F-3): the fixed windows the
// model holds, one marked recommended and checked while no window is saved.
// Picking one saves the active model's window, as `/autocompact` does; a window
// at or below the current usage is offered but cannot be picked (it would
// compact now).
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  fixedWindowOptions,
  recommendedWindow,
  shownChoice,
  thresholdForChoice,
  type WindowChoice,
} from '../../context/compaction/windowChoice'
import { formatTokens } from './layout/contextCardModel'
import { useLocale, useT } from './i18n'

const ITEM_CLASS =
  'flex h-8 cursor-default select-none items-center gap-3 rounded-md px-2 text-[13px] outline-none data-[highlighted]:bg-highlight data-[disabled]:text-muted-foreground/60'

export function AutoCompactPicker({
  modelId,
  providerId,
  value,
  usedTokens,
  disabled,
  onChoose,
}: {
  modelId: string | undefined
  providerId?: string
  /** The saved (or just-saved, pending) choice. */
  value: WindowChoice
  usedTokens: number
  /** Read-only: another settings file decides the window. */
  disabled?: boolean
  onChoose: (choice: WindowChoice) => void
}) {
  const t = useT()
  const locale = useLocale()
  const options = fixedWindowOptions(modelId, providerId)
  const recommended = recommendedWindow(modelId, providerId)
  const shown = shownChoice(value, modelId, providerId)
  const label = (choice: WindowChoice) =>
    choice === 'auto' ? t('tokenUsage.autoCompactAuto') : formatTokens(choice, locale)
  return (
    <div className="flex items-center justify-between gap-3">
      <span>{t('tokenUsage.autoCompactAt')}</span>
      <DropdownMenuPrimitive.Root>
        <DropdownMenuPrimitive.Trigger asChild disabled={disabled}>
          <button
            type="button"
            data-testid="composer-auto-compact-picker"
            data-value={shown}
            className="flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 tabular-nums outline-none hover:bg-highlight focus-visible:focus-ring disabled:opacity-60 disabled:hover:bg-transparent"
          >
            {label(shown)}
            <ChevronDownIcon aria-hidden strokeWidth={1.75} className="size-3.5 text-muted-foreground" />
          </button>
        </DropdownMenuPrimitive.Trigger>
        <DropdownMenuPrimitive.Portal>
          <DropdownMenuPrimitive.Content
            align="end"
            sideOffset={4}
            data-testid="composer-auto-compact-menu"
            className="z-50 min-w-[10rem] rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
          >
            {options.map(choice => {
              const compactsNow =
                choice !== shown && thresholdForChoice(choice, modelId, providerId) <= usedTokens
              return (
                <DropdownMenuPrimitive.Item
                  key={String(choice)}
                  disabled={compactsNow}
                  data-testid={`composer-auto-compact-option-${choice}`}
                  onSelect={() => {
                    if (choice !== shown) onChoose(choice)
                  }}
                  className={ITEM_CLASS}
                >
                  <span className="tabular-nums">{label(choice)}</span>
                  <span className="flex-1 text-[12px] text-muted-foreground/80">
                    {compactsNow
                      ? t('tokenUsage.wouldCompactNow')
                      : choice === recommended ? t('tokenUsage.autoCompactRecommended') : null}
                  </span>
                  <CheckIcon
                    aria-hidden
                    className={cn('size-4 text-primary', choice === shown ? 'visible' : 'invisible')}
                  />
                </DropdownMenuPrimitive.Item>
              )
            })}
          </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
      </DropdownMenuPrimitive.Root>
    </div>
  )
}
