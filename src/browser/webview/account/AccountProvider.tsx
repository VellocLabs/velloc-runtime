/** Contract: the account's place in the shell (F-48): what its parts can open, and what is said for them over any screen. */
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'

import { AccountHost, type NewKeyQuestion } from './AccountHost'
import { AccountContext, type AccountConnection, type AccountSource } from './useAccount'

export function AccountProvider({ conn, remoteClient, openSettings, openApp, children }: {
  conn: AccountConnection | null | undefined
  /** This page is a remote client: the account is the desktop's own. */
  remoteClient: boolean
  openSettings: (section: 'general') => void
  openApp: ((type: string) => void) | null
  children: ReactNode
}) {
  const [newKey, setNewKey] = useState<NewKeyQuestion | null>(null)
  const [pausing, setPausing] = useState(false)
  const [said, setSaid] = useState<{ text: string; seq: number } | null>(null)
  const count = useRef(0)
  const onSaid = useCallback(() => setSaid(null), [])
  const onPaused = useCallback(() => setPausing(false), [])
  const source = useMemo<AccountSource | null>(
    () => (conn && !remoteClient ? {
      conn, openApp,
      openProfile: () => openSettings('general'),
      askNewKey: (problem, provider) => setNewKey({ problem, provider }),
      askPause: () => setPausing(true),
      say: text => {
        count.current += 1
        setSaid({ text, seq: count.current })
      },
    } : null),
    [conn, remoteClient, openSettings, openApp],
  )
  return (
    <AccountContext.Provider value={source}>
      {children}
      {source ? <AccountHost conn={source.conn} said={said} onSaid={onSaid} newKey={newKey} onNewKey={setNewKey} pausing={pausing} onPaused={onPaused} /> : null}
    </AccountContext.Provider>
  )
}
