/** `$.process.open` and the five calls on the child it holds, as nouns (F-25). */
import { heldChildrenOf, type ChildCall, type HeldChildren } from './modChildren'
import type { NounMethod } from './modNouns'

/** One of `$.process`'s calls on a held child, which raises its own events. */
function onChild(act: (children: HeldChildren, context: ChildCall) => Promise<unknown>): NounMethod {
  return {
    raisesItself: true,
    run: (_e, { call, session, dispatcher }) =>
      act(heldChildrenOf(session), { call, dispatcher, hold: session.process?.hold?.bind(session.process), cwd: session.cwd() }),
  }
}

export const CHILD_NOUNS: Record<string, NounMethod> = {
  open: onChild((children, context) => children.open(context)),
  send: onChild((children, context) => children.send(context)),
  end: onChild((children, context) => children.endInput(context)),
  read: onChild((children, context) => children.read(context)),
  signal: onChild((children, context) => children.signal(context)),
  close: onChild((children, context) => children.close(context)),
}
