/**
 * Keeps the host's first `nexus-init` until the boot code that answers it is listening.
 *
 * Contract: `holdFirstHostInit` listens from the page's first statement and keeps the first
 * `nexus-init` it sees; it answers nothing. `takeHeldHostInit` hands that message over once and
 * stops the listening; the caller answers it as it would a live one. Without it a ping that
 * arrives before the caller listens is lost, and the host's next one comes on a timer.
 *
 * Security: only a message from a trusted host origin is kept.
 */

import { isTrustedHostOrigin } from './hostTheme'

/** The parts of the host's message the handshake reads. */
export type HostInitMessage = Pick<MessageEvent, 'data' | 'origin' | 'source'>

type InboxTarget = Pick<typeof globalThis, 'addEventListener' | 'removeEventListener'>

let held: HostInitMessage | null = null
let stopHolding: (() => void) | null = null

export function isHostInitMessage(
  event: HostInitMessage,
  trusted: (origin: string) => boolean = isTrustedHostOrigin,
): boolean {
  const data = event.data as { type?: unknown; nexus?: unknown } | null
  return data?.type === 'nexus-init' && data.nexus === true && !!event.source && trusted(event.origin)
}

export function holdFirstHostInit(
  target: InboxTarget = globalThis,
  trusted: (origin: string) => boolean = isTrustedHostOrigin,
): void {
  if (stopHolding) return
  const onMessage = (event: MessageEvent): void => {
    if (held || !isHostInitMessage(event, trusted)) return
    held = { data: event.data, origin: event.origin, source: event.source }
    stopHolding?.()
  }
  stopHolding = () => {
    target.removeEventListener('message', onMessage as EventListener)
    stopHolding = () => {}
  }
  target.addEventListener('message', onMessage as EventListener)
}

export function takeHeldHostInit(): HostInitMessage | null {
  const message = held
  held = null
  stopHolding?.()
  return message
}

/** Tests only: forget what was held and allow holding again. */
export function resetHostInitInboxForTests(): void {
  stopHolding?.()
  stopHolding = null
  held = null
}
