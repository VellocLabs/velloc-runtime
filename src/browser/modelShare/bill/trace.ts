/**
 * Contract: what is told of one call to a shared model besides its tokens
 * (F-47): what kind of caller it came from, how large its parts were, and what the
 * reply did, as a list of numbers under a version. The consumer writes it on
 * its slip from the request it sent and the reply it got; the sharer works out
 * the same numbers from what it took and passed on, to say where the two do
 * not agree. Nothing of what was said is in it: lengths, counts and kinds
 * only.
 *
 * A version fixes how many numbers there are and what each means. Another
 * meaning is another version.
 *
 * Version 2, by place:
 *   0  the kind of caller (`kindOf`)
 *   1  always 0: a conversation has no number here
 *   2  always 0: nor has a loop under it
 *   3  messages
 *   4  bytes of text in them
 *   5  bytes of tool results
 *   6  tool results that came since the model spoke last
 *   7  of those, the ones that failed
 *   8  failed ones of a file read
 *   9  failed ones of an edit
 *  10  failed ones of a command line
 *  11  images
 *  12  bytes of the system text
 *  13  tools offered
 *  14  bytes of their definitions
 *  15  the thinking tier asked for (`tierOf`)
 *  16  the cap on the reply's tokens; 0: none
 *  17  bytes at the start of the system text, the tools and the messages that
 *      are the same as in an earlier request for the same model
 *      (`consumer/sharedStart.ts`); 0: there is none
 *  18  bytes of the reply's text
 *  19  bytes of thinking that was shown
 *  20  bytes of tool names and arguments
 *  21  tool calls
 *  22  file reads
 *  23  of those, the ones that name a part of the file
 *  24  edits
 *  25  of those, the ones that pass their data apart from the script
 *  26  command lines
 *  27  command lines of the other shell
 *  28  agents started
 *  29  calls of any other tool
 *  30  why the reply ended (`STOP`); 0: it was not told
 *  31  1 when the reply came to its end, else 0
 *  32  bytes of the edits' scripts
 *  33  bytes of the edits' data
 *  34  how the request got to the sharer, and the reply back: `WAY_DIRECT` from
 *      one computer to the other, `WAY_RELAY` through the relay; 0: it was not told
 */
import { utf8 } from '../bytes'
import type { ModelShareChunk } from '../wire'
import type { Trace } from './bill'

export const TRACE_VERSION = 2
/** A number once given to a way is never given to another. */
export const WAY_DIRECT = 1
export const WAY_RELAY = 2
/** Where the kind of caller is, what a request has in common with an earlier one, and where the numbers of a reply begin. */
const KIND_AT = 0
const SAME_AT = 17
const REPLY_AT = 18
/** The place that says whether the reply came to its end. */
const WHOLE_AT = 31
const WAY_AT = 34
const LENGTH = 35

/** A number once given to a caller is never given to another. */
const KINDS: Readonly<Record<string, number>> = {
  sdk: 1,
  agent_tool: 2,
  compact: 3,
  rename_generate_name: 4,
  composer_hint: 5,
  extract_memories: 6,
  periodic_tidy: 7,
  memory_recall: 8,
  skill_fork: 9,
  hook_agent: 10,
  fast_model_call: 11,
  web_fetch_apply: 12,
  mod_model_complete: 13,
  mod_model_fork: 14,
}

/** The number for a caller tag; 0 for one that has none. */
export const kindOf = (querySource: string | undefined): number =>
  querySource !== undefined && Object.prototype.hasOwnProperty.call(KINDS, querySource) ? KINDS[querySource]! : 0

const TIERS: readonly string[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const UNKNOWN_TIER = 99
const tierOf = (tier: unknown): number => {
  if (typeof tier !== 'string') return 0
  const at = TIERS.indexOf(tier)
  return at < 0 ? UNKNOWN_TIER : at + 1
}

const STOP: Readonly<Record<string, number>> = { end_turn: 1, tool_use: 2, max_tokens: 3, content_filter: 4, error: 5 }

const READS: readonly string[] = ['Read']
const EDITS: readonly string[] = ['SuperEdit']
const SHELLS: readonly string[] = ['SuperShell', 'Shell', 'Bash']
const OTHER_SHELLS: readonly string[] = ['PowerShell']
const AGENTS: readonly string[] = ['Agent']

type Dict = Record<string, unknown>
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const bytesOf = (text: unknown): number => (typeof text === 'string' ? utf8(text).byteLength : 0)
const jsonBytes = (value: unknown): number => bytesOf(JSON.stringify(value))

/** The numbers of a request in the closed format, places 3 to 16. One that is not in that format counts for what of it is. */
export function requestNumbers(request: unknown): number[] {
  const { messages, system, tools, thinkingTier, maxOutputTokens } = isDict(request) ? request : ({} as Dict)
  let text = 0
  let resultBytes = 0
  let images = 0
  const names = new Map<unknown, unknown>()
  let fresh: { name: unknown; failed: boolean }[] = []
  const list = Array.isArray(messages) ? (messages as unknown[]) : []
  for (const message of list) {
    if (!isDict(message)) continue
    if (message.role === 'assistant') fresh = []
    const { content } = message
    if (typeof content === 'string') text += bytesOf(content)
    if (!Array.isArray(content)) continue
    for (const part of content as unknown[]) {
      if (typeof part === 'string') text += bytesOf(part)
      if (!isDict(part)) continue
      if (part.type === 'text') text += bytesOf(part.text)
      else if (part.type === 'image') images += 1
      else if (part.type === 'tool-call') names.set(part.toolCallId, part.toolName)
      else if (part.type === 'tool-result') {
        resultBytes += jsonBytes(part.result)
        if (Array.isArray(part.result)) images += (part.result as unknown[]).filter(item => isDict(item) && item.type === 'image').length
        fresh.push({ name: part.toolName ?? names.get(part.toolCallId), failed: part.isError === true })
      }
    }
  }
  const failed = fresh.filter(result => result.failed)
  const failedOf = (tools: readonly string[]): number => failed.filter(({ name }) => tools.includes(name as string)).length
  const offered = Array.isArray(tools) ? (tools as unknown[]) : []
  const systemBytes = Array.isArray(system) ? (system as unknown[]).reduce<number>((sum, one) => sum + bytesOf(one), 0) : bytesOf(system)
  return [
    list.length, text, resultBytes, fresh.length, failed.length, failedOf(READS), failedOf(EDITS), failedOf([...SHELLS, ...OTHER_SHELLS]),
    images, systemBytes, offered.length, offered.length === 0 ? 0 : jsonBytes(offered), tierOf(thinkingTier),
    Number.isSafeInteger(maxOutputTokens) && (maxOutputTokens as number) > 0 ? (maxOutputTokens as number) : 0,
  ]
}

/** Counts a reply as its chunks come. */
export type ReplyCount = {
  add(chunk: ModelShareChunk): void
  /** UTF-8 bytes of the reply so far, as `replySize` counts them. */
  bytes(): number
  /** Places 18 to 33. */
  numbers(isWhole: boolean): number[]
}

export function createReplyCount(): ReplyCount {
  let text = 0
  let thinking = 0
  let calls = 0
  let callBytes = 0
  let reads = 0
  let partReads = 0
  let edits = 0
  let editsWithData = 0
  let editCode = 0
  let editData = 0
  let shells = 0
  let otherShells = 0
  let agents = 0
  let others = 0
  let stop = 0
  const call = (name: string, args: unknown): void => {
    calls += 1
    callBytes += bytesOf(name + (JSON.stringify(args) ?? ''))
    const given = isDict(args) ? args : {}
    if (READS.includes(name)) {
      reads += 1
      if ('offset' in given || 'limit' in given) partReads += 1
    } else if (EDITS.includes(name)) {
      edits += 1
      editCode += bytesOf(given.code)
      if (isDict(given.inputs) && Object.keys(given.inputs).length > 0) {
        editsWithData += 1
        editData += jsonBytes(given.inputs)
      }
    } else if (SHELLS.includes(name)) shells += 1
    else if (OTHER_SHELLS.includes(name)) otherShells += 1
    else if (AGENTS.includes(name)) agents += 1
    else others += 1
  }
  return {
    add(chunk) {
      if (chunk.type === 'content_block_start') {
        const block = chunk.content_block
        if (block.type === 'text') text += bytesOf(block.text)
        else if (block.type === 'thinking') thinking += bytesOf(block.thinking)
        else call(block.toolName, block.args)
      } else if (chunk.type === 'content_block_delta') {
        const { delta } = chunk
        if (delta.type === 'text_delta') text += bytesOf(delta.text)
        else if (delta.type === 'thinking_delta') thinking += bytesOf(delta.thinking)
      } else if (chunk.type === 'message_delta' && chunk.delta.stop_reason !== undefined) {
        stop = STOP[chunk.delta.stop_reason] ?? 0
      }
    },
    bytes: () => text + thinking + callBytes,
    numbers: isWhole => [
      text, thinking, callBytes, calls, reads, partReads, edits, editsWithData, shells, otherShells, agents, others, stop, isWhole ? 1 : 0,
      editCode, editData,
    ],
  }
}

/** The trace of one call. `kind`: place 0; `same`: place 17; `way`: place 34. */
export const traceOf = (kind: number, request: readonly number[], same: number, reply: readonly number[], way: number): Trace =>
  ({ v: TRACE_VERSION, n: [kind, 0, 0, ...request, same, ...reply, way] })

/** What a trace says of how its reply came, or null for one that this side cannot read. `hasWords`: with text or thinking, and not tool calls alone. */
export function arrivalOf({ v, n }: Trace): { isWhole: boolean; hasWords: boolean; isRelayed: boolean } | null {
  if (v !== TRACE_VERSION || n.length !== LENGTH) return null
  return { isWhole: n[WHOLE_AT] === 1, hasWords: n[REPLY_AT]! + n[REPLY_AT + 1]! > 0, isRelayed: n[WAY_AT] === WAY_RELAY }
}

/**
 * The places where a trace of this version says something else than what was
 * worked out here from the same request and reply. What it came from and what
 * it has in common with an earlier request cannot be worked out here, and of a
 * reply that did not come to its end only the request and the way it took are
 * looked at. Null: the trace is of a version, or a length, that this side
 * cannot read.
 */
export function placesThatDiffer(trace: Trace, request: readonly number[], reply: readonly number[], way: number): number[] | null {
  if (trace.v !== TRACE_VERSION || trace.n.length !== LENGTH) return null
  const own = [trace.n[KIND_AT]!, 0, 0, ...request, trace.n[SAME_AT]!, ...reply, way]
  const isWhole = trace.n[WHOLE_AT] === 1
  const differs: number[] = []
  for (let at = 0; at < LENGTH; at += 1) {
    if (at === KIND_AT || at === SAME_AT || at === WHOLE_AT || (at >= REPLY_AT && at < WAY_AT && !isWhole)) continue
    if (own[at] !== trace.n[at]) differs.push(at)
  }
  return differs
}
