/**
 * Contract: an allowed call's run raised as the `tool.run` event (F-25). Raised
 * after the permission flow and the classic pre-tool hooks, on the input the
 * call runs with; core runs the tool once. The chain settles on core's own
 * object (that run stands), a hook's `{ result }` (an ordinary success), or
 * `{ deny }` (the call's error). With no hook naming the event nothing is
 * dispatched. A chain that fails leaves the run that happened, or runs the tool.
 * Security: the event is pinned. A hook that hands `next` a changed call is
 * refused there, so nothing runs on an input the permission flow did not see.
 */

import type { ToolContract } from '../toolContract'
import type { DispatchContext } from '../../mods/modTypes'
import {
  isToolCallResult,
  toolCallContextOf,
  toolCallEventOf,
  type ToolCallCoreResult,
  type ToolRunCore,
} from '../../mods/toolCallEvent'
import { PART_IMAGE, PART_TEXT } from '../../runtime/VercelModelConstants'
import { traceLine } from '../../utils/debugLog'
import type { ToolResultContentPart } from '../../utils/toolResultParts'
import type { ToolCallExtensions } from '../toolExtensionSeam'
import { raisesToolCall } from './toolCallThroughMods'

/** What a `tool.run` raise needs of the session's extensions. */
export type ToolRunSeam = Partial<Pick<ToolCallExtensions, 'hasToolRunHooks' | 'toolRun' | 'report' | 'agentId'>>

/** What a second `next(e)` in one `tool.run` chain resolves to. */
export const TOOL_RUN_ONCE_TEXT = 'tool.run runs the tool once: next(e) was already called for this call'

const PINNED_TEXT = 'the rewritten event is refused: tool.run pins the call as it was allowed'

/** The bounds of an answer's `content`. */
export const TOOL_RUN_CONTENT_MAX_BLOCKS = 100
export const TOOL_RUN_CONTENT_MAX_IMAGES = 15
export const TOOL_RUN_CONTENT_MAX_TEXT_BESIDE_IMAGE = 50_000

const IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * An answer's `content` as the parts the model reads, or why it is left out.
 * Text blocks are trimmed, empty ones dropped and neighbours joined by a
 * newline; an image block is base64 of a png, jpeg, gif or webp.
 */
export function toolRunContentOf(value: unknown): { parts: ToolResultContentPart[] } | { problem: string } {
  if (!Array.isArray(value)) return { problem: 'content is not an array of blocks' }
  if (value.length > TOOL_RUN_CONTENT_MAX_BLOCKS) {
    return { problem: `content holds more than ${TOOL_RUN_CONTENT_MAX_BLOCKS} blocks` }
  }
  const parts: ToolResultContentPart[] = []
  let images = 0
  let textLength = 0
  for (const block of value) {
    if (!isRecord(block)) return { problem: 'a content block is not an object' }
    if (block.type === 'text') {
      if (typeof block.text !== 'string') return { problem: 'a text block has no text' }
      const text = block.text.trim()
      if (text === '') continue
      textLength += text.length
      const previous = parts.at(-1)
      if (previous?.type === PART_TEXT) previous.text = `${previous.text}\n${text}`
      else parts.push({ type: PART_TEXT, text })
      continue
    }
    if (block.type === 'image') {
      const source = block.source
      if (
        !isRecord(source) ||
        source.type !== 'base64' ||
        typeof source.media_type !== 'string' ||
        !IMAGE_MEDIA_TYPES.has(source.media_type) ||
        typeof source.data !== 'string' ||
        source.data === '' ||
        !BASE64_PATTERN.test(source.data)
      ) {
        return { problem: 'an image block is not base64 of a png, jpeg, gif or webp' }
      }
      images += 1
      parts.push({ type: PART_IMAGE, image: source.data, mimeType: source.media_type })
      continue
    }
    return { problem: `a content block of type ${JSON.stringify(block.type)} is neither text nor image` }
  }
  if (images > TOOL_RUN_CONTENT_MAX_IMAGES) {
    return { problem: `content holds more than ${TOOL_RUN_CONTENT_MAX_IMAGES} images` }
  }
  if (images > 0 && textLength > TOOL_RUN_CONTENT_MAX_TEXT_BESIDE_IMAGE) {
    return { problem: `content holds more than ${TOOL_RUN_CONTENT_MAX_TEXT_BESIDE_IMAGE} characters beside an image` }
  }
  if (parts.length === 0) return { problem: 'content holds nothing to read' }
  return { parts }
}

/** Whether two plain values hold the same data, key order aside. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const other = b as unknown[]
    return a.length === other.length && a.every((item, index) => sameData(item, other[index]))
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left).filter(key => left[key] !== undefined)
  if (keys.length !== Object.keys(right).filter(key => right[key] !== undefined).length) return false
  return keys.every(key => sameData(left[key], right[key]))
}

function portableJson(value: unknown): { value: unknown; json?: string } {
  if (value === undefined) return { value: undefined }
  try {
    const json = JSON.stringify(value)
    return json === undefined ? { value: undefined } : { value: JSON.parse(json), json }
  } catch {
    return { value: undefined }
  }
}

function abortedRun(): Error {
  const error = new Error('the tool call was aborted')
  error.name = 'AbortError'
  return error
}

/** How one call's `tool.run` settled, `T` being what the tool's run produced. */
export type ToolRunSettled<T> =
  /** The call's error: the text the model reads. */
  | { kind: 'denied'; text: string }
  | {
      kind: 'answered'
      /** The tool's own run, when it stands as the result. */
      ran?: T
      /** A hook's result standing in the tool's place. */
      own?: { data: unknown; isError: boolean }
      /** What the model reads in place of the result. */
      content?: ToolResultContentPart[]
      /** Stop the turn after this batch settles. */
      endsTurn: boolean
      /** Notes only the model reads, after the result. */
      context: string[]
    }

export type ToolRunThroughModsParams<T> = {
  mods: ToolRunSeam | undefined
  tool: ToolContract
  callRef: string
  /** The input the call runs with, as the permission flow left it. */
  input: Record<string, unknown>
  agentId?: string
  signal: AbortSignal
  /** A plugin's own call (`$.tool.call`): who raised it, and the hook to skip. */
  context?: DispatchContext
  /** A script's step or a plugin's own call: `isEnd` says nothing there. */
  cannotEndTurn?: boolean
  /** Runs the tool; `signal` aborts when the chain settled without waiting. */
  invoke: (signal: AbortSignal) => Promise<T>
  /** A run's result as the chain reads it. */
  read: (outcome: T) => { data: unknown; text?: string; isError: boolean }
}

/** Whether a call of `tool` is raised as `tool.run`: a hook names the event,
 *  and the tool does not wait for the user. */
export function raisesToolRun(mods: ToolRunSeam | undefined, tool: ToolContract): boolean {
  return mods?.toolRun !== undefined && mods.hasToolRunHooks?.() === true && raisesToolCall(tool)
}

/**
 * Runs `invoke` beneath the `tool.run` hooks. Rejects with the tool's own
 * error when its run threw and no hook answered in its place, and with an
 * AbortError when the turn was aborted before the tool ran.
 */
export async function runToolThroughRunHooks<T>(params: ToolRunThroughModsParams<T>): Promise<ToolRunSettled<T>> {
  const { mods, tool, signal } = params
  const plain = async (): Promise<ToolRunSettled<T>> => ({
    kind: 'answered',
    ran: await params.invoke(signal),
    endsTurn: false,
    context: [],
  })
  if (!mods?.toolRun || !raisesToolRun(mods, tool)) return plain()

  const report = (line: string): void => {
    if (mods.report) mods.report(line)
    else traceLine(line, { level: 'info' })
  }
  const event = toolCallEventOf(tool.name, params.callRef, params.input, params.agentId ?? mods.agentId)
  let started = false
  let ran: { outcome: T; handed?: string } | undefined
  let thrown: { error: unknown } | undefined
  let inFlight: Promise<unknown> | undefined

  const core: ToolRunCore = async (arrived, runSignal) => {
    if (!sameData(arrived, event)) throw new Error(PINNED_TEXT)
    if (started) return { deny: TOOL_RUN_ONCE_TEXT }
    started = true
    const run = params.invoke(runSignal)
    inFlight = run.catch(() => undefined)
    let outcome: T
    try {
      outcome = await run
    } catch (error) {
      thrown = { error }
      throw error
    }
    const read = params.read(outcome)
    const handed = portableJson(read.data)
    ran = { outcome, handed: handed.json }
    let isReadOnly = false
    try {
      isReadOnly = tool.readsOnly(params.input as never) === true
    } catch {
      isReadOnly = false
    }
    const answer: ToolCallCoreResult = {
      ref: 1,
      result: handed.value,
      ...(read.text !== undefined ? { text: read.text } : {}),
      ...(read.isError ? { isError: true as const } : {}),
      ...(isReadOnly ? { isReadOnly: true as const } : {}),
    }
    return answer
  }

  const settlement = await mods.toolRun(event, core, signal, params.context)
  // A run the chain left going was aborted as it settled: wait for it to end.
  if (inFlight) await inFlight

  if (!settlement.settled || !isToolCallResult(settlement.result)) {
    if (!settlement.settled && settlement.refused !== undefined) return { kind: 'denied', text: settlement.refused }
    if (ran) return { kind: 'answered', ran: ran.outcome, endsTurn: false, context: [] }
    if (thrown) throw thrown.error
    if (signal.aborted || started) throw abortedRun()
    return plain()
  }

  const result = settlement.result as Record<string, unknown>
  if (typeof result.deny === 'string') {
    traceLine(`[tool] ${tool.name} denied by a tool.run hook (${params.callRef})`, { level: 'info' })
    return {
      kind: 'denied',
      text: ran ? `${tool.name} ran, but a plugin withheld its result: ${result.deny}` : result.deny,
    }
  }

  const isRelayed =
    ran !== undefined &&
    result.ref === 1 &&
    (ran.handed === undefined || portableJson(result.result).json === ran.handed)
  const isError = isRelayed ? params.read(ran!.outcome).isError : result.isError === true

  let content: ToolResultContentPart[] | undefined
  if (result.content !== undefined) {
    if (isError) {
      report(`mods: tool.run answered content for ${tool.name} on an error; the model reads the error`)
    } else if (ran !== undefined && tool.fromMcpServer !== true) {
      report(`mods: tool.run answered content for ${tool.name} after the tool ran; the model reads its result`)
    } else {
      const read = toolRunContentOf(result.content)
      if ('problem' in read) report(`mods: tool.run answered content for ${tool.name} that is left out: ${read.problem}`)
      else content = read.parts
    }
  }

  let endsTurn = false
  if (result.isEnd !== undefined) {
    if (result.isEnd !== true && result.isEnd !== false) {
      report(`mods: tool.run answered isEnd for ${tool.name} that is left out: it is neither true nor false`)
    } else if (result.isEnd && !isError && params.cannotEndTurn !== true) {
      endsTurn = true
    }
  }

  return {
    kind: 'answered',
    ...(isRelayed ? { ran: ran!.outcome } : { own: { data: result.result, isError } }),
    ...(content ? { content } : {}),
    endsTurn,
    context: toolCallContextOf(result),
  }
}
