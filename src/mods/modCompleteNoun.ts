/** `$.model.complete`'s core (F-25), and the session's model host. */
import type { ModModelCompleteRequest, ModModelCompleteResult, ModModelHost } from './modModel'
import { isRecord, notSupported } from './modNounKit'
import type { ModNounHost, NounContext } from './modNouns'
import { raiseOp } from './modRaise'

export function completionsHost(session: ModNounHost): ModModelHost {
  if (!session.completions) notSupported('$.model is not available: this session has no model transport')
  return session.completions!
}

/** Core of `model.complete`. A request that goes on from the conversation is a
 *  fork of it too, so `model.fork` is raised beneath; a hook there may rewrite
 *  the prompt, not which conversation it goes on from. */
export async function completeModel(e: unknown, { call, session, dispatcher }: NounContext): Promise<ModModelCompleteResult> {
  const complete = (request: unknown): Promise<ModModelCompleteResult> =>
    completionsHost(session).complete(request as ModModelCompleteRequest, { ...(call.signal ? { signal: call.signal } : {}) })
  const from = isRecord(e) ? e.from : undefined
  if (from === undefined) return complete(e)
  return raiseOp(
    { call, dispatcher },
    'model.fork',
    e,
    async arrived => {
      if (!isRecord(arrived) || JSON.stringify(arrived.from) !== JSON.stringify(from)) {
        throw new TypeError('model.fork: a hook may not change which conversation the call goes on from')
      }
      return complete(arrived)
    },
    value => isRecord(value) && typeof value.isAnswered === 'boolean',
  )
}
