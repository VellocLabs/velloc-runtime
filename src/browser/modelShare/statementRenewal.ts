/**
 * Contract: how sharing has the account renew the statement of the user id
 * (F-47, F-48) before it is shown with an invite. Imports nothing, as the
 * account loads it alone.
 */
type Renewer = () => Promise<void>
const renewers = new Set<Renewer>()

/** Resolves once a statement that ran out was renewed and saved, or could not be. Never rejects. */
export async function renewStatement(): Promise<void> {
  await Promise.allSettled(Array.from(renewers, renew => renew()))
}

/** Returns how to stop. */
export function onStatementRenewal(renew: Renewer): () => void {
  renewers.add(renew)
  return () => renewers.delete(renew)
}
