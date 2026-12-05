/**
 * `tool.offer` on the tool path (F-25): the list each loop holds of what its
 * model is shown of the session's pool, and the ask of each model call.
 *
 * Contract: one list per runtime (its `runtimeConfig`), the list of that
 * runtime's own loop — the main conversation, or a worker subagent's loop.
 * An in-process run under that loop (an inline fork, a forked skill) shows
 * what the loop holds and asks nothing; the engine's own loops (an agent
 * hook's, memory upkeep) are never filtered. A tool not offered stays in the
 * pool: `$.tool.call` and a hook's own call still reach it.
 */

import { MSG_TYPE_SYSTEM, SYSTEM_SUBTYPE_COMPACT_BOUNDARY } from '../../runtime/VercelModelConstants'
import type { ToolCallContext } from '../toolCallContext'
import type { ToolContract } from '../toolContract'
import type { ToolOfferInput } from '../../mods/toolOfferEvent'
import { ENGINE_PROVIDER } from '../../mods/agentEvents'
import { deferralKeyFromContext } from './deferredTools'

const LOADER_TOOL = 'ToolSearch'

/** The loops the engine runs for itself: never asked, never filtered. */
const ENGINE_OWN_SOURCES = new Set(['hook_agent', 'extract_memories', 'periodic_tidy', 'compact'])

type LoopList = {
  /** The answers the list holds, by tool name. */
  answers: Map<string, boolean>
  /** Changed answers held back until a new thread or a compaction. */
  waiting: Map<string, boolean>
  /** The thread the answers were last applied in. */
  thread: string | undefined
  /** The asks again of this loop's list already taken in. */
  generation: number
  /** ToolSearch went out in this thread: it stays. */
  loaderSent: boolean
  /** A fork's copy of its parent's list: never asked. */
  frozen: boolean
  /** The settle in flight: a second one waits for it. */
  pending: Promise<unknown> | undefined
}

const lists = new WeakMap<object, LoopList>()
const keylessHolder = {}

function emptyList(): LoopList {
  return {
    answers: new Map(),
    waiting: new Map(),
    thread: undefined,
    generation: 0,
    loaderSent: false,
    frozen: false,
    pending: undefined,
  }
}

function listKey(callContext: Pick<ToolCallContext, 'options'>): object {
  return deferralKeyFromContext(callContext) ?? keylessHolder
}

function listOf(key: object): LoopList {
  let list = lists.get(key)
  if (!list) {
    list = emptyList()
    lists.set(key, list)
  }
  return list
}

/** A background fork's runtime keeps the list its parent held when it was
 *  forked: `notOffered` is never asked about again in it. */
export function seedForkToolOffer(runtimeConfig: object, notOffered: readonly string[]): void {
  const list = emptyList()
  for (const name of notOffered) list.answers.set(name, false)
  list.frozen = true
  lists.set(runtimeConfig, list)
}

/** Test seam: the keyless list (contexts with no `runtimeConfig`) starts empty. */
export function resetKeylessToolOfferForTests(): void {
  lists.delete(keylessHolder)
}

type OfferLoop =
  | { kind: 'own'; agentId?: string; subagentType?: string }
  | { kind: 'inherited' }
  | { kind: 'exempt' }

function offerLoopOf(callContext: ToolCallContext, querySource: string | undefined): OfferLoop {
  if (querySource !== undefined && ENGINE_OWN_SOURCES.has(querySource)) return { kind: 'exempt' }
  if (callContext.agentId) return { kind: 'inherited' }
  const mods = callContext.options.mods as { agentId?: string; subagentType?: string } | undefined
  return {
    kind: 'own',
    ...(mods?.agentId ? { agentId: mods.agentId } : {}),
    ...(mods?.subagentType ? { subagentType: mods.subagentType } : {}),
  }
}

function hasOfferHooks(callContext: ToolCallContext): boolean {
  const mods = callContext.options.mods
  return !!mods?.toolOffer && mods.hasToolOfferHooks?.() === true
}

/** The mark of the thread `messages` hold: its last compaction, else its first row. */
function threadMarkOf(messages: readonly unknown[] | undefined): string {
  if (!messages || messages.length === 0) return ''
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const row = messages[index] as { type?: unknown; subtype?: unknown; uuid?: unknown }
    if (row.type === MSG_TYPE_SYSTEM && row.subtype === SYSTEM_SUBTYPE_COMPACT_BOUNDARY) return `c:${String(row.uuid)}`
  }
  return `t:${String((messages[0] as { uuid?: unknown }).uuid)}`
}

/** The names the list leaves out of `tools`. ToolSearch not offered stays
 *  while an offered tool waits behind it, or once it went out. */
function leftOut(list: LoopList, tools: readonly ToolContract[], waitsBehindLoader: (tool: ToolContract) => boolean): Set<string> {
  const out = new Set<string>()
  for (const tool of tools) if (list.answers.get(tool.name) === false) out.add(tool.name)
  if (out.has(LOADER_TOOL)) {
    const needed = list.loaderSent || tools.some(tool => tool.name !== LOADER_TOOL && !out.has(tool.name) && waitsBehindLoader(tool))
    if (needed) out.delete(LOADER_TOOL)
  }
  return out
}

/**
 * The names to leave out of this request's tool list. For the loop's own
 * request (`querySource` set) it first asks `tool.offer` about each tool of
 * `tools` not yet in its list (all of them after `$.ui.invalidate`), then
 * applies the answers: a first answer at once; a changed one only with
 * `breakPromptCache`, else at the next thread or compaction. Without a
 * `querySource` (a measurement, not a request) it reads the list, asking
 * and recording nothing. With no hook on the event nothing is left out.
 * `waitsBehindLoader`: whether a tool is deferred and ToolSearch could load it.
 */
export async function settleToolOffer(
  callContext: ToolCallContext,
  tools: readonly ToolContract[],
  waitsBehindLoader: (tool: ToolContract) => boolean,
  querySource?: string,
): Promise<ReadonlySet<string>> {
  const loop = offerLoopOf(callContext, querySource)
  if (loop.kind === 'exempt' || !hasOfferHooks(callContext)) return new Set()
  const list = listOf(listKey(callContext))
  const asks = loop.kind === 'own' && !list.frozen && querySource !== undefined
  if (!asks) return leftOut(list, tools, waitsBehindLoader)
  // One settle at a time per list, so a tool is asked once.
  while (list.pending) await list.pending.catch(() => undefined)
  const settling = askAndApply(list, callContext, tools, loop)
  list.pending = settling
  try {
    await settling
  } finally {
    if (list.pending === settling) list.pending = undefined
  }
  const out = leftOut(list, tools, waitsBehindLoader)
  if (!out.has(LOADER_TOOL) && tools.some(tool => tool.name === LOADER_TOOL)) list.loaderSent = true
  return out
}

async function askAndApply(
  list: LoopList,
  callContext: ToolCallContext,
  tools: readonly ToolContract[],
  loop: { agentId?: string; subagentType?: string },
): Promise<void> {
  const thread = threadMarkOf(callContext.messages)
  if (list.thread !== undefined && thread !== list.thread) {
    for (const [name, isOffered] of list.waiting) list.answers.set(name, isOffered)
    list.waiting.clear()
    list.loaderSent = false
  }
  list.thread = thread
  const mods = callContext.options.mods!
  const generation = mods.toolOfferGeneration?.(loop.agentId) ?? 0
  const askAll = generation !== list.generation
  const asked = tools.filter(tool => askAll || !list.answers.has(tool.name))
  const signal = callContext.cancelSource.signal
  const answers = await Promise.all(asked.map(tool => mods.toolOffer!(offerInput(tool.name, 'list', loop), signal)))
  asked.forEach((tool, index) => {
    const answer = answers[index]!
    const held = list.answers.get(tool.name)
    if (held === undefined || answer.breakPromptCache || held === answer.isOffered) {
      list.answers.set(tool.name, answer.isOffered)
      list.waiting.delete(tool.name)
    } else {
      list.waiting.set(tool.name, answer.isOffered)
    }
  })
  // Taken in only once every answer is applied: an aborted ask asks again.
  list.generation = generation
}

/** What the loop's list leaves out now, asking nothing: for ToolSearch,
 *  which finds no tool its loop is not offered. */
export function notOfferedNow(callContext: ToolCallContext): ReadonlySet<string> {
  if (!hasOfferHooks(callContext)) return new Set()
  const list = lists.get(listKey(callContext))
  if (!list) return new Set()
  const out = new Set<string>()
  for (const [name, isOffered] of list.answers) if (!isOffered) out.add(name)
  return out
}

/**
 * The loop's model called `tool`: `tool.offer` asked for that call alone.
 * Resolves false when the call is refused. Not asked for a plugin's own
 * call, an in-process run's, or with no hook on the event.
 */
export async function isCallOffered(callContext: ToolCallContext, tool: string): Promise<boolean> {
  if (callContext.modCallContext || !hasOfferHooks(callContext)) return true
  const loop = offerLoopOf(callContext, undefined)
  if (loop.kind !== 'own') return true
  const answer = await callContext.options.mods!.toolOffer!(offerInput(tool, 'call', loop), callContext.cancelSource.signal)
  return answer.isOffered
}

function offerInput(tool: string, purpose: 'list' | 'call', loop: { agentId?: string; subagentType?: string }): ToolOfferInput {
  return {
    tool,
    provider: ENGINE_PROVIDER,
    for: purpose,
    ...(loop.agentId !== undefined ? { agentId: loop.agentId } : {}),
    ...(loop.subagentType !== undefined ? { subagentType: loop.subagentType } : {}),
  }
}
