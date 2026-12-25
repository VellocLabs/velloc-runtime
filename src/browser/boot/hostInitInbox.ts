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

/** What the handshake learns from the host's ping. */
export type HostInitAnswer = {
  hostWindow: WindowProxy
  hostOrigin: string
  /** Which panel hosts this guest, when the host says. */
  panelId?: string
}

/**
 * Contract: resolves with the first trusted `nexus-init`, live or held, after sending its source
 * one `nexus-init-ack`; its `source` is the only route to the embedder's window.
 * Security: a ping from an origin that is not trusted is ignored and the wait goes on.
 */
export function answerHostInit(options: {
  target?: InboxTarget
  trusted?: (origin: string) => boolean
  trace?: (message: string, details?: unknown) => void
} = {}): Promise<HostInitAnswer> {
  const target = options.target ?? globalThis
  const trusted = options.trusted ?? isTrustedHostOrigin
  const trace = options.trace ?? (() => {})
  return new Promise(resolve => {
    const onMessage = (event: HostInitMessage): void => {
      const data = event.data as Record<string, unknown> | null
      if (data?.type !== 'nexus-init' || data.nexus !== true || !event.source) return
      if (!trusted(event.origin)) {
        trace('ignored nexus-init from an untrusted origin', { origin: event.origin })
        return
      }
      trace('received nexus-init', { origin: event.origin })
      target.removeEventListener('message', onMessage as unknown as EventListener)
      try {
        ;(event.source as WindowProxy).postMessage({ type: 'nexus-init-ack' }, event.origin)
        trace('sent nexus-init-ack', { origin: event.origin })
      } catch {
        // The host went away; its next page starts over.
      }
      const panelId = typeof data['panelId'] === 'string' ? data['panelId'] : undefined
      resolve({
        hostWindow: event.source as WindowProxy,
        hostOrigin: event.origin,
        ...(panelId ? { panelId } : {}),
      })
    }
    target.addEventListener('message', onMessage as unknown as EventListener)
    // A ping that came before this listener is answered now.
    const early = takeHeldHostInit()
    if (early) onMessage(early)
  })
}

/** Tests only: forget what was held and allow holding again. */
export function resetHostInitInboxForTests(): void {
  stopHolding?.()
  stopHolding = null
  held = null
}
