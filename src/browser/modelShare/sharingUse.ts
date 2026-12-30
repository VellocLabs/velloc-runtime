/**
 * Contract: when this computer last used shared models or let somebody use its
 * own (F-47). The account asks it (F-48): a key that was ended elsewhere must
 * not go on being used for long. Imports nothing, as the account loads it alone.
 */
let usedAt = -Infinity
/** Resolves with false when the account, asked because of this use, is over on this computer. `isAwaited`: that is waited for. */
type UseListener = (isAwaited: boolean) => void | Promise<boolean>
const listeners = new Set<UseListener>()

/** A shared request begins or its reply goes on, or somebody is let in. */
export function noteSharingUsed(): void {
  void tell(false)
}

/** The same, and resolves once all that asked because of it know: false when this computer's key is over. */
export const mayBeUsed = (): Promise<boolean> => tell(true)

async function tell(isAwaited: boolean): Promise<boolean> {
  usedAt = Date.now()
  const answers = await Promise.all(Array.from(listeners, listener => listener(isAwaited)))
  return !answers.includes(false)
}

export const sharingUsedAt = (): number => usedAt

/** Returns how to stop listening. */
export function onSharingUsed(listener: UseListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
