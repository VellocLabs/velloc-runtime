/**
 * `tool.offer` (F-25): whether one loop's model is shown a tool of the
 * session's pool (`for: 'list'`), or may make one call of it (`for: 'call'`).
 * Every field of `e` is pinned. Pure shapes and answer checks.
 */

import type { Origin } from './modTypes'

export type ToolOfferInput = {
  tool: string
  provider: Origin
  for: 'list' | 'call'
  /** The loop's agent; absent for the main conversation. */
  agentId?: string
  /** That agent's type; absent for the main conversation. */
  subagentType?: string
}

export type ToolOfferResult = { isOffered: boolean; breakPromptCache?: boolean }

/** What the engine reads back: the answer, and whether a changed list may
 *  be sent at once. */
export type ToolOfferAnswer = { isOffered: boolean; breakPromptCache: boolean }

export const TOOL_OFFERED: ToolOfferAnswer = Object.freeze({ isOffered: true, breakPromptCache: false })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isToolOfferResult(value: unknown): boolean {
  if (!isRecord(value) || typeof value.isOffered !== 'boolean') return false
  return value.breakPromptCache === undefined || typeof value.breakPromptCache === 'boolean'
}

/** A rewritten `e`: every field pinned. Returns the reason it is refused, or null. */
export function toolOfferProblem(original: ToolOfferInput, e: unknown): string | null {
  if (!isRecord(e)) return 'the event argument is not an object'
  for (const key of ['tool', 'for', 'agentId', 'subagentType'] as const) {
    if (key in e && e[key] !== original[key]) return `${key} is pinned`
  }
  if ('provider' in e && JSON.stringify(e.provider) !== JSON.stringify(original.provider)) return 'provider is pinned'
  return null
}
