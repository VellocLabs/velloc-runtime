import type { ThreadMessageLike } from '@assistant-ui/react'
import type { Message, ModelReplyRow } from '../../runtime/RuntimeTypes'
import {
  collectToolCalls,
  collectToolResults,
  scanSkillBodyRefs,
  type SkillBodyScan,
  type ThreadPart,
  type ToolCallInfo,
  type ToolResultEntry,
} from './assistantUiAdapterParts'
import { contentToAssistantParts } from './assistantUiAdapterContent'

/** A raw tool-call block of the persisted transcript, `seq` its position in transcript order. */
type CallBlock = { readonly seq: number; readonly block: unknown }

/**
 * What the per-update combine reads from the persisted transcript, built once per transcript so
 * a streaming update costs the size of the live tail, not of the history (F-22).
 */
export type TranscriptIndex = {
  /** The transcript it was built from; a different array needs a new index. */
  readonly source: readonly Message[]
  /** How many converted rows it describes. */
  readonly rowCount: number
  readonly persistedUuids: ReadonlySet<string>
  readonly calls: ReadonlyMap<string, ToolCallInfo>
  /** Tool-call ids with a persisted result. */
  readonly resultIds: ReadonlySet<string>
  readonly skillRefs: SkillBodyScan
  /** Tool-call id → its raw tool-call blocks in the transcript. */
  readonly callBlocks: ReadonlyMap<string, readonly CallBlock[]>
  /** Tool-call id → the converted rows with a tool-call part of that id. */
  readonly rowsByCallId: ReadonlyMap<string, readonly number[]>
}

/** The parts of the index the transcript conversion already computed. */
export type TranscriptIndexSeed = {
  readonly calls: ReadonlyMap<string, ToolCallInfo>
  readonly resultIds: ReadonlySet<string>
  readonly skillRefs: SkillBodyScan
}

export function buildTranscriptIndex(
  source: readonly Message[],
  rows: readonly ThreadMessageLike[],
  seed?: TranscriptIndexSeed,
): TranscriptIndex {
  const calls = seed?.calls ?? collectToolCalls(source)
  const resultIds = seed?.resultIds ?? new Set(collectToolResults(source, calls).keys())
  const skillRefs = seed?.skillRefs ?? scanSkillBodyRefs(source, calls)
  const persistedUuids = new Set<string>()
  const callBlocks = new Map<string, CallBlock[]>()
  let seq = 0
  for (const message of source) {
    if (typeof message.uuid === 'string' && message.uuid.length > 0) persistedUuids.add(message.uuid)
    if (message.type !== 'assistant') continue
    const content = (message as ModelReplyRow).message.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block.type !== 'tool-call' || typeof block.toolCallId !== 'string') continue
      const list = callBlocks.get(block.toolCallId)
      if (list) list.push({ seq: seq++, block })
      else callBlocks.set(block.toolCallId, [{ seq: seq++, block }])
    }
  }
  const rowsByCallId = new Map<string, number[]>()
  rows.forEach((row, at) => {
    if (!Array.isArray(row.content)) return
    for (const part of row.content as readonly ThreadPart[]) {
      if (part.type !== 'tool-call' || typeof part.toolCallId !== 'string') continue
      const list = rowsByCallId.get(part.toolCallId)
      if (!list) rowsByCallId.set(part.toolCallId, [at])
      else if (list.at(-1) !== at) list.push(at)
    }
  })
  return {
    source,
    rowCount: rows.length,
    persistedUuids,
    calls,
    resultIds,
    skillRefs,
    callBlocks,
    rowsByCallId,
  }
}

const indexByRows = new WeakMap<readonly ThreadMessageLike[], TranscriptIndex>()

/** `known` when it describes `source` and `rows`, else an index built (and kept) for them. */
export function transcriptIndexFor(
  source: readonly Message[],
  rows: readonly ThreadMessageLike[],
  known: TranscriptIndex | undefined,
): TranscriptIndex {
  if (known && known.source === source && known.rowCount === rows.length) return known
  const cached = indexByRows.get(rows)
  if (cached && cached.source === source) return cached
  const built = buildTranscriptIndex(source, rows)
  indexByRows.set(rows, built)
  return built
}

/**
 * The persisted tool-call parts whose result (or pending state) the live tail changes, rebuilt
 * from their raw blocks in transcript order; a later block of the same id wins.
 */
export function liveUpdatedToolParts(
  index: TranscriptIndex,
  liveResults: Map<string, ToolResultEntry>,
  pendingLiveCalls: ReadonlySet<string>,
  idCounter: { value: number },
): Map<string, ThreadPart> {
  const blocks: CallBlock[] = []
  for (const id of liveResults.keys()) blocks.push(...(index.callBlocks.get(id) ?? []))
  for (const id of pendingLiveCalls) {
    if (!liveResults.has(id)) blocks.push(...(index.callBlocks.get(id) ?? []))
  }
  blocks.sort((a, b) => a.seq - b.seq)
  const updated = new Map<string, ThreadPart>()
  for (const { block } of blocks) {
    for (const part of contentToAssistantParts([block], liveResults, index.calls, idCounter)) {
      if (
        part.type === 'tool-call' &&
        typeof part.toolCallId === 'string' &&
        (liveResults.has(part.toolCallId) || pendingLiveCalls.has(part.toolCallId))
      ) {
        updated.set(part.toolCallId, part)
      }
    }
  }
  return updated
}

/**
 * `rows` with `updated` folded into the tool-call parts that carry those ids. Every other row
 * keeps its identity, so assistant-ui's per-message caches hold across a streaming update.
 * Always a fresh array: the caller appends to it.
 */
export function withUpdatedToolParts(
  rows: readonly ThreadMessageLike[],
  index: TranscriptIndex,
  updated: ReadonlyMap<string, ThreadPart>,
): ThreadMessageLike[] {
  const out = rows.slice()
  if (updated.size === 0) return out
  const touched = new Set<number>()
  for (const id of updated.keys()) for (const at of index.rowsByCallId.get(id) ?? []) touched.add(at)
  for (const at of touched) {
    const row = out[at]
    if (!row || !Array.isArray(row.content)) continue
    out[at] = {
      ...row,
      content: (row.content as readonly ThreadPart[]).map(part =>
        part.type === 'tool-call' && typeof part.toolCallId === 'string' && updated.has(part.toolCallId)
          ? ({ ...part, ...updated.get(part.toolCallId) } as ThreadPart)
          : part,
      ),
    } as ThreadMessageLike
  }
  return out
}
