/**
 * Contract: the difference between two JSON values, and the value rebuilt from
 * it (F-47). Both take values as `JSON.parse` makes them. `applyChange` keeps
 * the order of keys and items, shares the unchanged parts with `before` and
 * changes nothing in it.
 *
 * Security: a change comes from another person. Each part of `before` is used
 * at most once, so a small change cannot stand for a huge value; anything that
 * does not fit `before` exactly is unusable, never guessed at.
 */
import { alignItems, compareBudget, sharedEnds, type CompareBudget } from './alignItems'

export type JsonChange =
  /** Another value in its place. */
  | { v: unknown }
  /** A string: characters kept at the start and at the end, and the text between. */
  | { s: [number, number, string] }
  /** An object: the changed keys. `k` lists all keys in order when they are not those of before. */
  | { o: Record<string, JsonChange>; k?: string[] }
  /** A list, in order: n keeps n items, -n skips n, `v` adds one, any other change is one of the next item. */
  | { a: (number | JsonChange)[] }

/** Changes nested deeper than this are replaced whole. */
const DEPTH_MAX = 64
/** What wrapping a value as `{"v":…}` adds. */
const WHOLE_EXTRA = 6

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const json = (value: unknown): string => JSON.stringify(value)

function listChange(before: unknown[], after: unknown[], depth: number, budget: CompareBudget): JsonChange {
  const [was, is] = [before.map(json), after.map(json)]
  const steps: (number | JsonChange)[] = []
  const count = (by: number): void => {
    if (by === 0) return
    const last = steps.at(-1)
    if (typeof last === 'number' && (last > 0) === (by > 0)) steps[steps.length - 1] = last + by
    else steps.push(by)
  }
  let [at, to] = [0, 0]
  for (const [i, j] of [...alignItems(was, is, budget), [before.length, after.length] as const]) {
    count(at - i)
    for (; to < j; to += 1) steps.push({ v: after[to] })
    if (i === before.length) break
    const change = changeOf(before[i], after[j], was[i]!, is[j]!, depth + 1, budget)
    if (change === null) count(1)
    else if ('v' in change) {
      count(-1)
      steps.push(change)
    } else steps.push(change)
    at = i + 1
    to = j + 1
  }
  return { a: steps }
}

function objectChange(before: Dict, after: Dict, depth: number, budget: CompareBudget): JsonChange {
  const keys = Object.keys(after)
  const changed: [string, JsonChange][] = []
  for (const key of keys) {
    const change = Object.hasOwn(before, key)
      ? changeOf(before[key], after[key], json(before[key]), json(after[key]), depth + 1, budget)
      : { v: after[key] }
    if (change) changed.push([key, change])
  }
  const o = Object.fromEntries(changed)
  return json(Object.keys(before)) === json(keys) ? { o } : { o, k: keys }
}

function changeOf(before: unknown, after: unknown, was: string, is: string, depth: number, budget: CompareBudget): JsonChange | null {
  if (was === is) return null
  const whole = { v: after }
  if (depth >= DEPTH_MAX) return whole
  let change: JsonChange
  if (typeof before === 'string' && typeof after === 'string') {
    const [start, end] = sharedEnds(before, after)
    change = { s: [start, end, after.slice(start, after.length - end)] }
  } else if (Array.isArray(before) && Array.isArray(after)) change = listChange(before, after, depth, budget)
  else if (isDict(before) && isDict(after)) change = objectChange(before, after, depth, budget)
  else return whole
  return json(change).length < is.length + WHOLE_EXTRA ? change : whole
}

export function changeBetween(before: Dict, after: Dict): JsonChange {
  return changeOf(before, after, json(before), json(after), 0, compareBudget()) ?? { o: {} }
}

class Unusable extends Error {}
const unusable = (): never => {
  throw new Unusable()
}
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const only = (change: Dict, ...keys: string[]): boolean => Object.keys(change).every(key => keys.includes(key))

function rebuiltList(before: unknown, steps: unknown[], depth: number): unknown[] {
  if (!Array.isArray(before)) return unusable()
  const out: unknown[] = []
  let at = 0
  for (const step of steps) {
    if (typeof step === 'number') {
      const by = Math.abs(step)
      if (by === 0 || !isCount(by) || by > before.length - at) return unusable()
      if (step > 0) for (let i = at; i < at + by; i += 1) out.push(before[i])
      at += by
    } else if (isDict(step) && Object.hasOwn(step, 'v')) out.push(rebuilt(undefined, step, depth))
    else {
      if (at >= before.length) return unusable()
      out.push(rebuilt(before[at], step, depth))
      at += 1
    }
  }
  return at === before.length ? out : unusable()
}

function rebuiltObject(before: unknown, change: Dict, depth: number): Dict {
  const { o, k } = change
  if (!isDict(before) || !isDict(o)) return unusable()
  const keys = k === undefined ? Object.keys(before) : Array.isArray(k) && k.every(key => typeof key === 'string') ? (k as string[]) : unusable()
  const known = new Set(keys)
  if (known.size !== keys.length || !Object.keys(o).every(key => known.has(key))) return unusable()
  // `fromEntries` makes own keys of all names, `__proto__` included.
  return Object.fromEntries(keys.map(key => {
    const had = Object.hasOwn(before, key)
    if (!Object.hasOwn(o, key)) return had ? [key, before[key]] : unusable()
    const inner = o[key]
    return had || (isDict(inner) && Object.hasOwn(inner, 'v')) ? [key, rebuilt(before[key], inner, depth)] : unusable()
  }))
}

function rebuilt(before: unknown, change: unknown, depth: number): unknown {
  if (!isDict(change) || depth > DEPTH_MAX) return unusable()
  if (Object.hasOwn(change, 'v')) return only(change, 'v') ? change.v : unusable()
  if (Array.isArray(change.a)) return only(change, 'a') ? rebuiltList(before, change.a, depth + 1) : unusable()
  if (change.o !== undefined) return only(change, 'o', 'k') ? rebuiltObject(before, change, depth + 1) : unusable()
  if (!Array.isArray(change.s) || !only(change, 's') || typeof before !== 'string') return unusable()
  const [start, end, text, ...more] = change.s as unknown[]
  if (more.length > 0 || typeof text !== 'string' || !isCount(start) || !isCount(end) || start + end > before.length) return unusable()
  return before.slice(0, start) + text + before.slice(before.length - end)
}

/** The changed value, or undefined for a change that does not fit `before`. */
export function applyChange(before: unknown, change: unknown): unknown {
  try {
    return rebuilt(before, change, 0)
  } catch (error) {
    if (error instanceof Unusable) return undefined
    throw error
  }
}
