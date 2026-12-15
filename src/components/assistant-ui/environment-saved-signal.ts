/**
 * Page-local signal that a session's environment changed, so the rail's
 * Environment card and the composer's folder chip read its name again (F-9).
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
