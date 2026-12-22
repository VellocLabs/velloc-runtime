/**
 * Contract: one run of one hook in the mod worker (F-25) - its record, the mirror
 * of the runtime's own-time clock behind `next.budget`, and the hook forms.
 */

import type { NextBudget, TraceEntry } from './modTypes'

export type HookFunction = (dollar: unknown, e: unknown, next: unknown) => unknown

export type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

export type Invocation = {
  id: string
  controller: AbortController
  /** The error object the latest rejected `next` threw into the hook. */
  lastRejection?: Error
  trace: readonly TraceEntry[]
  /** Mirror of the runtime's own-time clock, for `next.budget`. */
  budgetMs: number
  started: number
  waited: number
  waitDepth: number
  waitBegan: number
  /** A streaming hook's generator, once created; and how its budget is
   *  counted (`pull`: anew at each pull). */
  gen?: AsyncGenerator<unknown, unknown, unknown>
  budgetPer?: 'stream' | 'pull'
}

/** Whether `fn` is an `async function*`: the one form that loads on a
 *  streaming event. Read off the function itself — a generator's call does
 *  not run its body, so nothing else tells before it is pulled. */
export function isAsyncGeneratorFunction(fn: unknown): boolean {
  return typeof fn === 'function' && Object.prototype.toString.call(fn) === '[object AsyncGeneratorFunction]'
}

export const beginWait = (invocation: Invocation): void => {
  if (invocation.waitDepth === 0) invocation.waitBegan = performance.now()
  invocation.waitDepth += 1
}
export const endWait = (invocation: Invocation): void => {
  if (invocation.waitDepth === 0) return
  invocation.waitDepth -= 1
  if (invocation.waitDepth === 0) {
    invocation.waited += performance.now() - invocation.waitBegan
  }
}
export const budgetOf = (invocation: Invocation): NextBudget => {
  const now = performance.now()
  const waiting = invocation.waitDepth > 0 ? now - invocation.waitBegan : 0
  const own = now - invocation.started - invocation.waited - waiting
  return Object.freeze({
    ms: invocation.budgetMs,
    remainingMs: Math.max(0, invocation.budgetMs - own),
  })
}
