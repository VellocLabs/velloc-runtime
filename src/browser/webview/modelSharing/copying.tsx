/**
 * Contract: copying from the sharing screens (F-47). The message for a mail or a
 * chat says who shares and ends with the link; the link alone, to be pasted as
 * an address, has a button of its own. Every press shows at the place that was pressed
 * whether it worked.
 */
import { CheckIcon, CircleAlertIcon, CopyIcon, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { writeClipboard } from '@/utils/clipboard'

import { useT } from '../i18n'
import type { TranslateFn } from '../i18n/translate'
import type { ModelSharingConnection } from './useModelSharing'

const SHOWN_MS = 2_500

/** One sentence, and the link on a line of its own. */
export const messageOf = (link: string, from: string, t: TranslateFn): string =>
  `${t('modelSharing.invite.shareText', { from })}\n${link}`

/**
 * False when the clipboard refused. A link is copied after the runtime made it,
 * when the click may no longer count for the page: the host writes it first.
 */
export async function copyOut(conn: ModelSharingConnection, text: string): Promise<boolean> {
  const answer = await conn.request<{ copied?: boolean }>('modelSharing.copyText', { text }).catch(() => null)
  return answer?.copied === true || writeClipboard(text)
}

export type CopyResult = { of: string; ok: boolean }

/** What came of the last copy, for a moment; `run` names what is copied. Copies run one after the other, in the order pressed. */
export function useCopyResult(): [CopyResult | null, (of: string, copy: () => Promise<boolean>) => Promise<boolean>] {
  const [result, setResult] = useState<CopyResult | null>(null)
  const last = useRef(0)
  const running = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(null), SHOWN_MS)
    return () => clearTimeout(timer)
  }, [result])
  const run = useCallback(async (of: string, copy: () => Promise<boolean>) => {
    const press = ++last.current
    setResult(null)
    const copying = running.current.then(copy, copy)
    running.current = copying
    const ok = await copying
    if (press === last.current) setResult({ of, ok })
    return ok
  }, [])
  return [result, run]
}

const FACES: Record<'idle' | 'copied' | 'failed', { Icon: LucideIcon; tone: string }> = {
  idle: { Icon: CopyIcon, tone: '' },
  copied: { Icon: CheckIcon, tone: 'text-success hover:text-success' },
  failed: { Icon: CircleAlertIcon, tone: 'text-destructive hover:text-destructive' },
}

/** A button that turns into what came of it; between its label and "copied" it keeps its width. */
export function CopyButton({
  label,
  result,
  className,
  ...props
}: { label: string; result: boolean | null } & Omit<ComponentProps<typeof Button>, 'children'>) {
  const t = useT()
  const face = result === null ? 'idle' : result ? 'copied' : 'failed'
  const texts = { idle: label, copied: t('modelSharing.invite.copied'), failed: t('modelSharing.invite.copyFailed') }
  const { Icon, tone } = FACES[face]
  return (
    <>
      <Button type="button" variant="outline" size="sm" {...props} className={cn(props.variant !== 'default' && tone, className)} data-copy={face}>
        {face === 'idle' ? null : <Icon className="size-4" />}
        <span className="grid justify-items-center">
          {(face === 'failed' ? ['failed' as const] : ['idle' as const, 'copied' as const]).map(one => (
            <span key={one} aria-hidden={one !== face} className={cn('col-start-1 row-start-1', one !== face && 'invisible')}>
              {texts[one]}
            </span>
          ))}
        </span>
      </Button>
      <span role="status" className="sr-only">{face === 'idle' ? null : texts[face]}</span>
    </>
  )
}

/** The same said beside a row whose menu asked for the copy. */
export function CopyNote({ ok }: { ok: boolean | null }) {
  const t = useT()
  const { Icon, tone } = FACES[ok ? 'copied' : 'failed']
  return (
    <span role="status" className={cn('flex shrink-0 items-center gap-1.5 self-center font-medium text-sm', tone)}>
      {ok === null ? null : (
        <>
          <Icon aria-hidden className="size-4" />
          {t(ok ? 'modelSharing.invite.copied' : 'modelSharing.invite.copyFailed')}
        </>
      )}
    </span>
  )
}
