import { useCallback, useEffect, useState } from 'react'

import {
  readGuestColorScheme,
  subscribeGuestColorScheme,
  writeGuestColorScheme,
  type GuestColorScheme,
} from '../boot/guestColorScheme'

/**
 * This client's colour mode, kept current across every control that sets it
 * (Settings → Appearance, the conversation's theme menu), and its setter. A
 * choice holds for the page's lifetime even where storage refuses it.
 */
export function useGuestColorScheme(): readonly [GuestColorScheme, (scheme: GuestColorScheme) => void] {
  const [scheme, setScheme] = useState<GuestColorScheme>(() => readGuestColorScheme())
  useEffect(() => {
    const unsubscribe = subscribeGuestColorScheme(setScheme)
    // A change that landed between the first render and this effect is missed
    // by the subscription, so read the current value once it is installed.
    setScheme(readGuestColorScheme())
    return unsubscribe
  }, [])
  const set = useCallback((next: GuestColorScheme) => writeGuestColorScheme(next), [])
  return [scheme, set] as const
}
