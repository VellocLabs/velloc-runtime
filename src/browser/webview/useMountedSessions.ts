import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { voiceCallSessionId } from './remote/activeVoiceCall'

/**
 * Number of recent thread trees kept mounted: switching among them is a `display:` toggle;
 * an evicted session pays a full remount. Each mounted tree costs ~10 MB.
 */
export const MAX_MOUNTED_THREADS = 5

/**
 * The mounted sessions after `active` comes on screen, most recent first. `held` (the session
 * of a running voice conversation, which ends when its composer unmounts) is never the one dropped.
 */
export function nextMountedSessions(prev: string[], active: string, held: string | null): string[] {
  if (prev[0] === active) return prev
  const next = [active, ...prev.filter(id => id !== active)]
  if (next.length <= MAX_MOUNTED_THREADS) return next
  const kept = next.slice(0, MAX_MOUNTED_THREADS)
  if (held !== null && next.includes(held) && !kept.includes(held)) kept[kept.length - 1] = held
  return kept
}

/** Keeps the shell's mounted sessions in step with the active one, which goes to the front. */
export function useMountedSessions(
  activeSessionId: string,
  setMountedSessionIds: Dispatch<SetStateAction<string[]>>,
): void {
  useEffect(() => {
    setMountedSessionIds(prev => nextMountedSessions(prev, activeSessionId, voiceCallSessionId()))
  }, [activeSessionId, setMountedSessionIds])
}
