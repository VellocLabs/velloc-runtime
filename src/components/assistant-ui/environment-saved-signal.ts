/**
 * Page-local signal that a session's environment was saved from a dialog the
 * rail's Environment card does not own, so the card re-reads its name (F-9).
 */
type Listener = (sessionId: string) => void;

const listeners = new Set<Listener>();

export function notifyEnvironmentSaved(sessionId: string): void {
  for (const listener of listeners) listener(sessionId);
}

/** Returns the unsubscribe function. */
export function onEnvironmentSaved(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
