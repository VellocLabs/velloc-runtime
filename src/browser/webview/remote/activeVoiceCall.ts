/**
 * The page's one voice conversation (F-24): which session holds it, and what
 * the call bar shows and does while that session is off screen. The composer
 * that runs the call publishes it here; every other composer reads it and
 * offers neither a call nor dictation meanwhile, since the page listens to
 * one recognition at a time.
 */
import type { DictationFailure } from './speechDictation'
import type { VoiceCallMode } from './voiceCall'

export type ActiveVoiceCall = {
  /** The composer that runs it; only this one replaces or clears the entry. */
  owner: object
  sessionId: string | undefined
  /** Whether the call view itself can be seen, so no bar is needed. */
  onScreen: boolean
  mode: VoiceCallMode
  muted: boolean
  /** Set once the call has failed: it holds nothing then and is only reported. */
  failure: DictationFailure | null
  setMuted: (muted: boolean) => void
  end: () => void
}

let current: ActiveVoiceCall | null = null
// To this browser's other pages of the same desktop; open while the shell is up.
let pages: BroadcastChannel | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

export function activeVoiceCall(): ActiveVoiceCall | null {
  return current
}

export function subscribeActiveVoiceCall(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** True while a composer other than `owner` holds a running call. */
export function voiceCallHeldElsewhere(owner: object | null): boolean {
  return current !== null && current.failure === null && current.owner !== owner
}

/** The session whose call is running, or null. */
export function voiceCallSessionId(): string | null {
  return current !== null && current.failure === null ? (current.sessionId ?? null) : null
}

/** Puts up `call`; refused (false) while another composer's call runs. */
export function publishVoiceCall(call: ActiveVoiceCall): boolean {
  if (voiceCallHeldElsewhere(call.owner)) return false
  if (call.failure === null && voiceCallSessionId() === null) pages?.postMessage('started')
  current = call
  notify()
  return true
}

/** Takes down what `owner` put up; anyone else's stays. */
export function clearVoiceCall(owner: object): void {
  if (current?.owner !== owner) return
  current = null
  notify()
}

/**
 * Keeps one conversation among this browser's windows of the same desktop: a
 * call started in another one ends this page's, so two never send what one
 * microphone hears. Returns the release.
 */
export function shareVoiceCallAcrossPages(): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {}
  const channel = new BroadcastChannel('nexus.voice-call')
  channel.onmessage = () => {
    if (current !== null && current.failure === null) current.end()
  }
  pages = channel
  return () => {
    if (pages === channel) pages = null
    channel.close()
  }
}
