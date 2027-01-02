import type { ThreadMessageLike } from '@assistant-ui/react'
import type { ModelReplyRow, Message, UserRow } from '../../runtime/RuntimeTypes'
import {
  INTERRUPTED_TOOL_RESULT,
  applySkillBodyRefs,
  backgroundResultKind,
  collectToolCalls,
  collectToolResults,
  extractPlainUserText,
  isInternalToolResultMessage,
  isInterruptMarkerMessage,
  scanSkillBodyRefs,
  type SkillBodyScan,
  type ToolCallInfo,
  type ToolResultEntry,
} from './assistantUiAdapterParts'
import { parseTeamMessageEnvelope } from '../../team/parseTeamFrame'
import {
  collectToolLineRanges,
  lineOf,
  PART_LINES_KEY,
  TEXT_LINES_KEY,
  TOOL_LINE_RANGES_KEY,
} from './assistantUiAdapterLines'
import { convertTranscriptMessage } from './assistantUiAdapterMessage'
import { buildTranscriptIndex, type TranscriptIndex } from './assistantUiAdapterIndex'
import { lastDerivation } from './rowDerivation'
import type { TranslateFn } from './i18n/translate'

/**
 * Per-message state of one conversion, kept so the next conversion of the same transcript
 * with rows appended converts only the new rows and the earlier rows they resolve (F-22).
 */
type ConversionMemo = {
  readonly source: readonly Message[]
  readonly t: TranslateFn | undefined
  readonly calls: ReadonlyMap<string, ToolCallInfo>
  /** Tool results before the skill bodies are folded in. */
  readonly rawResults: ReadonlyMap<string, ToolResultEntry>
  readonly refs: SkillBodyScan
  /** Per source message: its converted row before line stamping, or null. */
  readonly rows: readonly (ThreadMessageLike | null)[]
  /** Per source message: the fallback-id counter before it was converted. */
  readonly idsBefore: readonly number[]
  /** Per source message: the nearest earlier visible prompt it was converted with. */
  readonly prompts: readonly (string | undefined)[]
  readonly nextId: number
  readonly lastPrompt: string | undefined
}

/**
 * The transcript half of the conversion (the O(N) passes), memoized on
 * `state.transcriptMessages` alone. `nextId` carries the fallback-id counter on to
 * `combineThreadMessages`.
 */
export type ConvertedTranscript = {
  messages: ThreadMessageLike[]
  nextId: number
  /** What `combineThreadMessages` reads from the transcript; rebuilt when absent. */
  index?: TranscriptIndex
  /** Lets the next conversion of this transcript with rows appended reuse this one. */
  memo?: ConversionMemo
}

export function convertTranscriptToThreadMessages(
  transcriptMessages: readonly Message[],
  /**
   * Tool calls the RUNNING turn is deliberately parked on — the worker
   * snapshot's `pendingUserInteraction` keys (AskUserQuestion and any other
   * `requiresUserInteraction` halt). These are unresolved on purpose and must
   * NOT be stamped with the restart sentinel below; see the loop's comment.
   */
  liveHaltedToolCallIds?: ReadonlySet<string>,
  /**
   * Active-locale translator. Slash-command output carries `i18nContent`
   * parts that are rendered here rather than in a component, because the copy
   * button reads this function's output and not the DOM.
   */
  t?: TranslateFn,
  /**
   * The previous conversion of this session's transcript. When the new transcript is that
   * one with rows appended, only the new rows and the earlier rows whose tool calls they
   * resolve are converted again; the result is the same as a full conversion.
   */
  previous?: ConvertedTranscript,
): ConvertedTranscript {
  const memo =
    (previous?.memo && convertAppended(previous.memo, transcriptMessages, t)) ??
    convertAll(transcriptMessages, t)
  return finish(memo, liveHalted(liveHaltedToolCallIds))
}

function liveHalted(ids: ReadonlySet<string> | undefined): ReadonlySet<string> {
  return ids ?? new Set()
}

/** The prompt text `message` shows the user as their own turn, or undefined. */
function visibleUserPromptText(message: Message | undefined): string | undefined {
  if (!message || message.type !== 'user') return undefined
  const userMessage = message as UserRow
  if (
    userMessage.isMeta ||
    isInternalToolResultMessage(userMessage) ||
    isInterruptMarkerMessage(userMessage)
  ) {
    return undefined
  }
  const text = extractPlainUserText(userMessage)
  // Neither a background-task notification nor a peer's mailbox frame is
  // something the USER asked for, even though both arrive as user turns.
  if (
    text &&
    !backgroundResultKind(text) &&
    !(userMessage.origin === 'mailbox' && parseTeamMessageEnvelope(text))
  ) {
    return text
  }
  return undefined
}

function withSkillRefs(
  rawResults: ReadonlyMap<string, ToolResultEntry>,
  refs: SkillBodyScan,
): Map<string, ToolResultEntry> {
  const results = new Map(rawResults)
  applySkillBodyRefs(results, refs)
  return results
}

type ConvertContext = {
  readonly source: readonly Message[]
  readonly t: TranslateFn | undefined
  readonly calls: ReadonlyMap<string, ToolCallInfo>
  readonly results: Map<string, ToolResultEntry>
  readonly absorbed: ReadonlySet<string>
}

/** Converts one message with the fallback-id counter at `idsBefore`; binds its line to each part. */
function convertOne(
  context: ConvertContext,
  at: number,
  idsBefore: number,
  prompt: string | undefined,
): { row: ThreadMessageLike | null; idsAfter: number } {
  const message = context.source[at]!
  const counter = { value: idsBefore }
  let row: ThreadMessageLike | null
  try {
    row = convertTranscriptMessage(
      message,
      context.results,
      context.calls,
      counter,
      prompt,
      context.t,
      context.absorbed,
    )
  } catch (error) {
    // One message that cannot be drawn leaves the rest of the conversation in place.
    console.warn('A message of the conversation could not be drawn', error)
    return { row: null, idsAfter: idsBefore }
  }
  const line = lineOf(message)
  if (row !== null && line !== null && Array.isArray(row.content)) {
    // Bind the line to each PART OBJECT, not a positional list: later merges and dedup would
    // drift an index-aligned array.
    for (const part of row.content) {
      if (part && typeof part === 'object') {
        ;(part as { sourceLine?: number }).sourceLine = line
      }
    }
  }
  return { row, idsAfter: counter.value }
}

/** Converts `context.source` from `from` on, appending to the given per-message lists. */
function convertFrom(
  context: ConvertContext,
  from: number,
  start: { nextId: number; prompt: string | undefined },
  lists: {
    rows: (ThreadMessageLike | null)[]
    idsBefore: number[]
    prompts: (string | undefined)[]
  },
): { nextId: number; lastPrompt: string | undefined } {
  let nextId = start.nextId
  // The nearest earlier visible user prompt, carried forward in one pass.
  let prompt = start.prompt
  for (let at = from; at < context.source.length; at++) {
    const { row, idsAfter } = convertOne(context, at, nextId, prompt)
    lists.rows.push(row)
    lists.idsBefore.push(nextId)
    lists.prompts.push(prompt)
    nextId = idsAfter
    prompt = visibleUserPromptText(context.source[at]) ?? prompt
  }
  return { nextId, lastPrompt: prompt }
}

function convertAll(source: readonly Message[], t: TranslateFn | undefined): ConversionMemo {
  const calls = collectToolCalls(source)
  const rawResults = collectToolResults(source, calls)
  const refs = scanSkillBodyRefs(source, calls)
  const context: ConvertContext = {
    source,
    t,
    calls,
    results: withSkillRefs(rawResults, refs),
    absorbed: refs.absorbedMessageIds,
  }
  const lists = { rows: [], idsBefore: [], prompts: [] }
  const end = convertFrom(context, 0, { nextId: 0, prompt: undefined }, lists)
  return { source, t, calls, rawResults, refs, ...lists, ...end }
}

function mergeSkillScans(before: SkillBodyScan, added: SkillBodyScan): SkillBodyScan {
  return {
    byToolCallId: new Map([...before.byToolCallId, ...added.byToolCallId]),
    absorbedMessageIds: new Set([...before.absorbedMessageIds, ...added.absorbedMessageIds]),
    skillCallsByAssistant: new Map([...before.skillCallsByAssistant, ...added.skillCallsByAssistant]),
    pairedPerAssistant: new Map([...before.pairedPerAssistant, ...added.pairedPerAssistant]),
  }
}

function carriesCall(message: Message, ids: ReadonlySet<string>): boolean {
  if (message.type !== 'assistant') return false
  const content = (message as ModelReplyRow).message.content
  if (!Array.isArray(content)) return false
  return content.some(
    block => block.type === 'tool-call' && typeof block.toolCallId === 'string' && ids.has(block.toolCallId),
  )
}

/**
 * `previous` extended by the rows appended to its transcript, or null when `source` is not
 * that transcript plus new rows, or when the new rows could change an earlier row in a way
 * only a full conversion settles (a tool-call id seen before, a counter that moved).
 */
function convertAppended(
  previous: ConversionMemo,
  source: readonly Message[],
  t: TranslateFn | undefined,
): ConversionMemo | null {
  const kept = previous.source.length
  if (previous.t !== t || source.length < kept) return null
  for (let at = 0; at < kept; at++) if (source[at] !== previous.source[at]) return null
  if (source.length === kept) return { ...previous, source }

  const appended = source.slice(kept)
  const appendedCalls = collectToolCalls(appended)
  for (const id of appendedCalls.keys()) {
    if (previous.calls.has(id) || previous.rawResults.has(id)) return null
  }
  const calls = new Map([...previous.calls, ...appendedCalls])
  const appendedResults = collectToolResults(appended, calls)
  const rawResults = new Map([...previous.rawResults, ...appendedResults])
  const addedRefs = scanSkillBodyRefs(appended, calls, previous.refs)
  const refs = mergeSkillScans(previous.refs, addedRefs)
  const context: ConvertContext = {
    source,
    t,
    calls,
    results: withSkillRefs(rawResults, refs),
    absorbed: refs.absorbedMessageIds,
  }

  const rows = previous.rows.slice()
  const resolved = new Set([...appendedResults.keys(), ...addedRefs.byToolCallId.keys()])
  if (resolved.size > 0) {
    for (let at = 0; at < kept; at++) {
      if (!carriesCall(source[at]!, resolved)) continue
      const { row, idsAfter } = convertOne(context, at, previous.idsBefore[at]!, previous.prompts[at])
      const expectedAfter = at + 1 < kept ? previous.idsBefore[at + 1]! : previous.nextId
      if (idsAfter !== expectedAfter) return null
      rows[at] = row
    }
  }
  const lists = { rows, idsBefore: previous.idsBefore.slice(), prompts: previous.prompts.slice() }
  const end = convertFrom(context, kept, { nextId: previous.nextId, prompt: previous.lastPrompt }, lists)
  return { source, t, calls, rawResults, refs, ...lists, ...end }
}

const stampedRow = lastDerivation<ThreadMessageLike>()

/** `row` with the transcript lines it covers in `metadata.custom`; the same object for the same input. */
function stampRow(
  row: ThreadMessageLike,
  from: number,
  to: number,
  textLines: string,
  partLines: string,
  toolRanges: string,
): ThreadMessageLike {
  return stampedRow(row, `${from}|${to}|${textLines}|${partLines}|${toolRanges}`, () => {
    const metadata = (row.metadata ?? {}) as Record<string, unknown>
    const custom = (metadata.custom ?? {}) as Record<string, unknown>
    return {
      ...row,
      metadata: {
        ...metadata,
        custom: {
          ...custom,
          lineFrom: from,
          lineTo: to,
          ...(textLines ? { [TEXT_LINES_KEY]: textLines } : {}),
          ...(partLines ? { [PART_LINES_KEY]: partLines } : {}),
          ...(toolRanges ? { [TOOL_LINE_RANGES_KEY]: toolRanges } : {}),
        },
      },
    } as ThreadMessageLike
  })
}

function finish(memo: ConversionMemo, liveHaltedToolCallIds: ReadonlySet<string>): ConvertedTranscript {
  const { source } = memo
  // Attribute. A row covers its own line plus every following line that rendered nothing of
  // its own — a tool result folded into its card, an internal marker, a line the loader
  // dropped. That range is what a search hit is matched against.
  const rows: ThreadMessageLike[] = []
  const rowLine: (number | null)[] = []
  const rowFrom: number[] = []
  const rowTo: number[] = []
  for (let at = 0; at < source.length; at++) {
    const row = memo.rows[at]
    const line = lineOf(source[at])
    if (row !== null && row !== undefined) {
      rows.push(row)
      rowLine.push(line)
      rowFrom.push(line ?? Number.NaN)
      rowTo.push(line ?? Number.NaN)
      continue
    }
    const last = rows.length - 1
    if (last < 0 || line === null) continue
    if (Number.isNaN(rowFrom[last]!)) rowFrom[last] = line
    rowTo[last] = Math.max(Number.isNaN(rowTo[last]!) ? line : rowTo[last]!, line)
  }
  // Whole-conversation tool ranges, indexed by tool-call id so each row
  // can be stamped with ONLY the ranges for the tool calls it actually
  // renders — not a copy of every tool call in the conversation.
  const toolRangeById = collectToolLineRanges(source)
  const messages = rows.map((row, at) => {
    const from = rowFrom[at]!
    const to = rowTo[at]!
    if (Number.isNaN(from) || Number.isNaN(to)) return row
    const line = rowLine[at]
    const content = (Array.isArray(row.content) ? row.content : []) as ReadonlyArray<{
      type?: unknown
      toolCallId?: unknown
    }>
    const textLines = line === null
      ? ''
      : content.filter(part => part.type === 'text').map(() => line).join(' ')
    const partLines = line === null ? '' : content.map(() => line).join(' ')
    const own: string[] = []
    for (const part of content) {
      if (typeof part.toolCallId !== 'string') continue
      const range = toolRangeById.get(part.toolCallId)
      if (range !== undefined) own.push(range)
    }
    return stampRow(row, from, to, textLines, partLines, own.join(' '))
  })

  // A restored transcript is never live: stamp the LAST assistant message's unresolved tool
  // calls with a sentinel — except one the live turn is parked on (`liveHaltedToolCallIds`),
  // which is waiting for the user.
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (msg.role !== 'assistant') continue
    const parts = msg.content as ReadonlyArray<{
      type: string
      toolCallId?: string
      result?: unknown
    }> | undefined
    if (!Array.isArray(parts)) break
    let patched = false
    const newParts = parts.map((part) => {
      if (
        part.type === 'tool-call' &&
        part.result === undefined &&
        !(part.toolCallId !== undefined && liveHaltedToolCallIds.has(part.toolCallId))
      ) {
        patched = true
        return { ...part, result: INTERRUPTED_TOOL_RESULT }
      }
      return part
    })
    if (patched) {
      // The status was computed as 'requires-action' during conversion (because
      // hasPendingToolCalls saw result===undefined). Now that we've resolved
      // them, downgrade to 'complete' so isBackgroundRunning stays false.
      const status = (msg as { status?: { type?: string } }).status
      const newStatus =
        status?.type === 'requires-action'
          ? { type: 'complete' as const, reason: 'stop' as const }
          : status
      messages[i] = { ...msg, content: newParts, status: newStatus } as typeof msg
    }
    break
  }

  return {
    messages,
    nextId: memo.nextId,
    index: buildTranscriptIndex(source, messages, {
      calls: memo.calls,
      resultIds: new Set(memo.rawResults.keys()),
      skillRefs: memo.refs,
    }),
    memo,
  }
}
