/**
 * An op event a noun raises itself (F-25): through the hooks, then `core`;
 * a `{ deny }` is thrown as a `DeniedError`, off a stream too.
 */
import type { ModDispatcher } from './ModDispatcher'
import type { ModCall } from './ModInstance'
import { isOpResult, isRecord } from './modNounKit'
import type { DispatchedStream } from './streamChain'

function denied(reason: string): Error {
  return Object.assign(new Error(reason), { name: 'DeniedError' })
}

/** Whether a streaming hook's result refuses the call. */
export function isDenial(value: unknown): value is { deny: string } {
  return isRecord(value) && typeof value.deny === 'string' && value.deny !== ''
}

/** `stream`, which fails where a hook returned `{ deny }`. Closing it closes
 *  `stream` at once, a pull in flight included. */
export function deniable<C, R>(stream: DispatchedStream<C, R>): DispatchedStream<C, R> {
  const result = stream.result.then(value => {
    if (isDenial(value)) throw denied(value.deny)
    return value
  })
  result.catch(() => undefined)
  const settle = (step: IteratorResult<C, R | undefined>): IteratorResult<C, R | undefined> => {
    if (step.done === true && isDenial(step.value)) throw denied(step.value.deny)
    return step
  }
  const wrapped = {
    next: () => stream.next().then(settle),
    return: (value: R | undefined | PromiseLike<R | undefined>) => stream.return(value),
    throw: (error: unknown) => stream.throw(error),
    result,
    [Symbol.asyncIterator]: () => wrapped,
    [Symbol.asyncDispose]: async () => {
      await stream.return(undefined)
    },
  }
  return wrapped as unknown as DispatchedStream<C, R>
}

export async function raiseOp<T>(
  { call, dispatcher }: { call: ModCall; dispatcher: ModDispatcher },
  event: string,
  e: unknown,
  core: (arrived: unknown) => Promise<T>,
  accepts: (value: unknown) => boolean,
): Promise<T> {
  if (!dispatcher.hasHooksFor(event)) return core(e)
  const settled = (await dispatcher.dispatch(event, e, async arrived => ({ value: await core(arrived) }), {
    context: call.context,
    scope: call.scope,
    ...(call.signal ? { signal: call.signal } : {}),
    accepts: result => isOpResult(result, accepts),
  })) as { value?: unknown; deny?: string }
  if (typeof settled.deny === 'string') throw denied(settled.deny)
  return settled.value as T
}
