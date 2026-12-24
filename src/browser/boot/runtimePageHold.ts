/**
 * Contract: while a turn runs over this window page's host port, the runtime asks the page to stay
 * (`port.holdPage`); the page then outlives its window until the runtime lets it go, so closing
 * the window cuts off neither the turn's model call nor its tools. (P-2)
 */
import { holdParkedPage } from '../../glic/parkedPageHold'

type HoldPort = Pick<MessagePort, 'addEventListener'>

export function holdPageForRuntime(port: HoldPort, hold: () => () => void = holdParkedPage): void {
  let release: (() => void) | null = null
  port.addEventListener('message', event => {
    const data = event.data as { type?: unknown; held?: unknown } | null
    if (data?.type !== 'port.holdPage') return
    if (data.held === true) {
      release ??= hold()
    } else {
      release?.()
      release = null
    }
  })
}
