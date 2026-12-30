/** Contract: a person's picture, else the first letter of their name, else a neutral mark (F-48). Decorative: the name stands beside it. */
import { useEffect, useState } from 'react'
import { UserRoundIcon } from 'lucide-react'

import { cn } from '@/lib/utils'

import type { Account } from '../../account/accountState'
import { askAccount, type AccountConnection } from './useAccount'

/** The pictures this window has shown, by id; an id never names another picture. */
const loaded = new Map<string, string>()

function usePicture(conn: AccountConnection, id: string | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    setUrl((id && loaded.get(id)) ?? null)
    if (!id || loaded.has(id)) return
    let live = true
    void askAccount<{ type: string; data: string }>(conn, 'picture', { id }).then(answer => {
      if (!answer.ok) return
      const found = `data:${answer.type};base64,${answer.data}`
      loaded.set(id, found)
      if (live) setUrl(found)
    })
    return () => { live = false }
  }, [conn, id])
  return url
}

export function AccountAvatar({ conn, name, account, big = false }: {
  conn: AccountConnection
  name: string
  account: Account | null
  big?: boolean
}) {
  const url = usePicture(conn, account?.picture?.id)
  const size = big ? 'size-10 text-[17px]' : 'size-5 text-[11px]'
  if (url) return <img src={url} alt="" className={cn('shrink-0 rounded-full object-cover', size)} data-testid="account-picture" />
  const initial = Array.from(name.trim())[0]?.toUpperCase()
  if (!initial) {
    return (
      <span aria-hidden className={cn('grid shrink-0 place-items-center rounded-full border-[1.5px] border-muted-foreground text-muted-foreground', size)}>
        <UserRoundIcon className={big ? 'size-5' : 'size-3'} />
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-full font-semibold',
        account ? 'bg-primary text-primary-foreground' : 'bg-muted-foreground text-background',
        size,
      )}
    >
      {initial}
    </span>
  )
}
