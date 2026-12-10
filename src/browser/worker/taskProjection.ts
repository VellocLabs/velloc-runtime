/**
 * Pure projections for background tasks: transcript text/entries, finished-record snapshots, drawer
 * labels and `<task-notification>` formatting.
 */
import type {
  NexusTaskRunStats,
  NexusTaskTranscriptCall,
  NexusTaskTranscriptEntry,
} from '../bridge/protocol/ui'
import type { SubAgentSnapshot } from '../../team/subAgentController'
import type { ForkTaskStart } from '../../backgroundTasks/sideTaskSink'
import type { FinishedSubAgentRecord, NexusTaskDeliveryResult } from './taskTypes'
import { isSubAgentSessionId } from '../../utils/sidechainStoragePaths'

/**
 * The last assistant-message text in a StreamRecord list (block-array or top-level `text` shapes), or ''.
 */
export function extractFinalAssistantText(messages: readonly unknown[]): string {
  return extractFinalAssistantMessage(messages)?.text ?? ''
}

/**
 * The message `extractFinalAssistantText` reads, with its `uuid` when the
 * message carries one, or null when no assistant text exists. The teammate
 * turn-end report compares the uuid, not the text: two turns that end in the
 * same words are two reports, while a turn that produced no text re-reads the
 * SAME message and must not be reported again.
 */
export function extractFinalAssistantMessage(
  messages: readonly unknown[],
): { uuid?: string; text: string } | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as { type?: string; uuid?: unknown } | undefined
    if (!m || m.type !== 'assistant') continue
    const uuid = typeof m.uuid === 'string' ? m.uuid : undefined
    // Text blocks live at `message.content` on the canonical SDK assistant
    // shape (`{ type: 'assistant', message: { content: [...] } }` — what the
    // engine yields and `sanitizeSdkMessageForUi` preserves). A top-level
    // `content` / `text` is the fallback for provider/test shapes. Reading ONLY
    // the top-level form left the manager's sub-agent / headless summaries empty
    // (the run's actual answer is nested under `message`), so `TaskOutput` and
    // the auto-delivery reported "(no output)" for a sub-agent that did answer.
    const nested = (m as { message?: { content?: unknown } }).message?.content
    const blocks = Array.isArray(nested)
      ? nested
      : Array.isArray((m as { content?: unknown }).content)
        ? ((m as { content?: unknown }).content as unknown[])
        : null
    if (blocks) {
      const texts: string[] = []
      for (const b of blocks) {
        const block = b as { type?: string; text?: string }
        if (block?.type === 'text' && typeof block.text === 'string') {
          texts.push(block.text)
        }
      }
      if (texts.length > 0) {
        return { ...(uuid ? { uuid } : {}), text: texts.join('\n') }
      }
    }
    const top = (m as { text?: unknown }).text
    if (typeof top === 'string' && top.length > 0) {
      return { ...(uuid ? { uuid } : {}), text: top }
    }
  }
  return null
}

/**
 * Project a sub-agent's persisted transcript (raw `BrowserTranscriptEntry[]` or
 * a `BrowserConversationRecord`'s `messages`) into the compact read-only entries
 * the Background Tasks drawer's detail view renders: each user/assistant step's
 * text plus the tools the assistant invoked; with `withCalls` (the detail view
 * only) also each call's input and the result a later tool-result block carried. Skips meta/title
 * entries and tool-result-only user turns. Tolerant of the SDK + provider
 * message shapes (mirrors `extractFinalAssistantText`'s block handling).
 */
export function projectSubAgentTranscript(
  messages: readonly unknown[],
  options: { withCalls?: boolean } = {},
): NexusTaskTranscriptEntry[] {
  const out: NexusTaskTranscriptEntry[] = []
  const callsById = new Map<string, NexusTaskTranscriptCall>()
  for (const raw of messages) {
    const m = raw as {
      type?: string
      message?: { content?: unknown }
      content?: unknown
      text?: unknown
    }
    if (m?.type !== 'user' && m?.type !== 'assistant') continue
    const nested = m.message?.content
    const blocks = Array.isArray(nested)
      ? nested
      : Array.isArray(m.content)
        ? (m.content as unknown[])
        : null
    const texts: string[] = []
    const tools: string[] = []
    const calls: NexusTaskTranscriptCall[] = []
    if (blocks) {
      for (const b of blocks) {
        const block = b as {
          type?: string
          text?: string
          name?: string
          toolName?: string
          id?: string
          toolCallId?: string
          tool_use_id?: string
          input?: unknown
          args?: unknown
          content?: unknown
          result?: unknown
          output?: unknown
          is_error?: boolean
          isError?: boolean
        }
        if (block?.type === 'text' && typeof block.text === 'string') {
          texts.push(block.text)
        } else if (block?.type === 'tool_result' || block?.type === 'tool-result') {
          const call = callsById.get(
            String(block.tool_use_id ?? block.toolCallId ?? ''),
          )
          if (call && options.withCalls) {
            call.result = capTranscriptText(
              toolResultText(block.content ?? block.result ?? block.output),
            )
            const output = block.output as { type?: unknown } | undefined
            if (
              block.is_error === true ||
              block.isError === true ||
              (typeof output?.type === 'string' && output.type.startsWith('error'))
            ) {
              call.isError = true
            }
          }
        } else if (block?.type === 'tool-call' || block?.type === 'tool_use') {
          // Live stream messages carry the canonical Vercel shape
          // ({ type: 'tool-call', toolName }); persisted/bridge data carries the
          // legacy Anthropic shape ({ type: 'tool_use', name }). Recognizing
          // only the legacy one dropped every tool-only turn from a RUNNING
          // sub-agent — those turns have no text block, so the `!text && !tools`
          // guard below discarded them, collapsing a 141-turn Explore run to
          // just its intro + final text in the drawer. Accept both shapes.
          const toolName = block.toolName ?? block.name
          if (typeof toolName === 'string') {
            tools.push(toolName)
            if (!options.withCalls) continue
            const call: NexusTaskTranscriptCall = {
              name: toolName,
              input: capTranscriptText(jsonText(block.input ?? block.args)),
            }
            calls.push(call)
            const id = block.id ?? block.toolCallId
            if (typeof id === 'string') callsById.set(id, call)
          }
        }
      }
    } else if (typeof m.content === 'string') {
      texts.push(m.content)
    } else if (typeof m.text === 'string') {
      texts.push(m.text)
    }
    const text = texts.join('\n').trim()
    if (!text && tools.length === 0) continue
    out.push(
      calls.length > 0
        ? { role: m.type, text, tools, calls }
        : { role: m.type, text, tools },
    )
  }
  return out
}

/** Longest input or result text a transcript call carries. */
export const TRANSCRIPT_CALL_TEXT_CAP = 2000

function capTranscriptText(text: string): string {
  if (text.length <= TRANSCRIPT_CALL_TEXT_CAP) return text
  const end = text.charCodeAt(TRANSCRIPT_CALL_TEXT_CAP - 1) >= 0xd800
    && text.charCodeAt(TRANSCRIPT_CALL_TEXT_CAP - 1) <= 0xdbff
    ? TRANSCRIPT_CALL_TEXT_CAP - 1
    : TRANSCRIPT_CALL_TEXT_CAP
  return `${text.slice(0, end)}…`
}

function jsonText(value: unknown): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return String(value)
  }
}

function toolResultText(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        const p = part as { type?: string; text?: unknown }
        return typeof p?.text === 'string' ? p.text : jsonText(part)
      })
      .join('\n')
  }
  const wrapped = value as { type?: string; value?: unknown }
  if (wrapped && typeof wrapped === 'object' && 'value' in wrapped) {
    return jsonText(wrapped.value)
  }
  return jsonText(value)
}

type UsageFigures = Omit<NexusTaskRunStats, 'toolUses'>

type RunStatsScan = {
  scanned: number
  toolIds: Set<string>
  anonymousTools: number
  /** Usage per response id; a response split over several messages repeats it. */
  usageById: Map<string, UsageFigures>
  anonymousUsage: UsageFigures
}

const runStatsScans = new WeakMap<readonly unknown[], RunStatsScan>()

function tokenCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function usageFigures(usage: Record<string, unknown>): UsageFigures {
  return {
    inputTokens: tokenCount(usage.input_tokens),
    outputTokens: tokenCount(usage.output_tokens),
    cacheReadTokens: tokenCount(usage.cache_read_input_tokens),
    cacheWriteTokens: tokenCount(usage.cache_creation_input_tokens),
  }
}

function addFigures(into: UsageFigures, from: UsageFigures): void {
  into.inputTokens += from.inputTokens
  into.outputTokens += from.outputTokens
  into.cacheReadTokens += from.cacheReadTokens
  into.cacheWriteTokens += from.cacheWriteTokens
}

/**
 * Tool calls and token usage summed over a run's assistant messages (stream
 * records or persisted messages). A tool call counts once per block id and a
 * response's usage once per response id. Contract: `messages` is append-only;
 * each call scans only the messages added since the previous call on the same
 * array.
 */
export function computeRunStats(messages: readonly unknown[]): NexusTaskRunStats {
  let scan = runStatsScans.get(messages)
  if (!scan || scan.scanned > messages.length) {
    scan = {
      scanned: 0,
      toolIds: new Set(),
      anonymousTools: 0,
      usageById: new Map(),
      anonymousUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }
    runStatsScans.set(messages, scan)
  }
  for (let i = scan.scanned; i < messages.length; i += 1) {
    const m = messages[i] as { type?: string; message?: unknown; content?: unknown } | undefined
    if (!m || m.type !== 'assistant') continue
    const inner = (m.message && typeof m.message === 'object' ? m.message : undefined) as
      | { id?: unknown; content?: unknown; usage?: unknown }
      | undefined
    const blocks = Array.isArray(inner?.content)
      ? (inner!.content as unknown[])
      : Array.isArray(m.content)
        ? (m.content as unknown[])
        : []
    for (const b of blocks) {
      const block = b as { type?: string; id?: unknown; toolCallId?: unknown } | undefined
      if (block?.type !== 'tool_use' && block?.type !== 'tool-call') continue
      const id = typeof block.id === 'string' ? block.id : typeof block.toolCallId === 'string' ? block.toolCallId : undefined
      if (id) scan.toolIds.add(id)
      else scan.anonymousTools += 1
    }
    const usage = inner?.usage
    if (usage && typeof usage === 'object') {
      const figures = usageFigures(usage as Record<string, unknown>)
      if (typeof inner?.id === 'string' && inner.id) scan.usageById.set(inner.id, figures)
      else addFigures(scan.anonymousUsage, figures)
    }
  }
  scan.scanned = messages.length
  const total: UsageFigures = { ...scan.anonymousUsage }
  for (const figures of scan.usageById.values()) addFigures(total, figures)
  return { toolUses: scan.toolIds.size + scan.anonymousTools, ...total }
}

/** A `local_agent` run's figures: its earlier segments' plus its current messages'. */
export function subAgentRunStats(run: {
  messages: readonly unknown[]
  priorStats?: NexusTaskRunStats
}): NexusTaskRunStats {
  const current = computeRunStats(run.messages)
  const prior = run.priorStats
  if (!prior) return current
  return {
    toolUses: prior.toolUses + current.toolUses,
    inputTokens: prior.inputTokens + current.inputTokens,
    outputTokens: prior.outputTokens + current.outputTokens,
    cacheReadTokens: prior.cacheReadTokens + current.cacheReadTokens,
    cacheWriteTokens: prior.cacheWriteTokens + current.cacheWriteTokens,
  }
}

export function finishedRecordToSnapshot(rec: FinishedSubAgentRecord): SubAgentSnapshot {
  return {
    // Public `a…` taskId (fallback to native for directly-seeded test records).
    sessionId: rec.taskId ?? rec.sessionId,
    status: rec.status,
    description: rec.description,
    agentType: rec.agentType,
    output: rec.summary,
    startedAt: rec.startedAt,
    ...(rec.reportConsumed !== undefined ? { reportConsumed: rec.reportConsumed } : {}),
  }
}

/** Drawer display label for a fork task: the caller's own description when
 *  set, else a human name derived from the spawning side-channel. */
export function forkDisplayLabel(start: ForkTaskStart): string {
  if (start.description) return start.description
  switch (start.querySource) {
    case 'skill_fork':
      return `Skill: ${start.forkLabel}`
    case 'extract_memories':
      return 'Memory extraction'
    case 'periodic_tidy':
      return 'Periodic memory tidy'
    case 'hook_agent':
      return 'Hook agent'
    case 'agent_tool':
      return 'Fork'
    default:
      return start.forkLabel || 'Fork'
  }
}

/** English label for a fast-model one-shot, by its telemetry tag — the row's
 *  `description` for non-UI consumers. The worker has no locale: the drawer
 *  shows a catalog label resolved from the row's `querySource` instead
 *  (`taskRowLabelKey`, webview/backgroundSubAgents.ts); keep the two maps in
 *  step. */
export function fastCallDisplayLabel(querySource: string): string {
  switch (querySource) {
    case 'rename_generate_name':
      return 'Session title'
    case 'memory_recall':
      return 'Automatic recall'
    case 'web_fetch_apply':
      return 'WebFetch extraction'
    default:
      return 'Fast model call'
  }
}

/** Drawer display label for a `SuperEdit` task when the model gave no
 *  `description`. A worker-side default (like the fork/fast labels above); the
 *  drawer renders row descriptions raw, so this is an English literal ("Super
 *  Edit", a coined name kept as-is in every locale). */
export function runJsDisplayLabel(): string {
  return 'Super Edit'
}

/**
 * Mid-turn drain priority (drain now vs. drain later): shell work — a background
 * shell, or a SuperShell script, whose whole reason to exist is running
 * commands — is drained into the running turn after every tool round; anything
 * else (sub-agents) only after a round that ran Sleep.
 */
export function isNextPriorityTaskResult(result: NexusTaskDeliveryResult): boolean {
  return result.type === 'local_bash' || result.type === 'local_supershell'
}

/** Escape the XML metacharacters for text embedded in a `<task-notification>`. */
export function escapeTaskXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** The delivery queue's dedup key: one per report of a sub-agent run. */
export function taskDeliveryKey(result: NexusTaskDeliveryResult): string {
  return result.type === 'local_agent' && result.report ? `${result.taskId}#${result.report}` : result.taskId
}

/** What a sub-agent report adds after its text: whether more follows. */
function reportNote(r: NexusTaskDeliveryResult): string {
  if (r.type !== 'local_agent' || !r.report) return ''
  if (!r.interim) return `\n\n(Report ${r.report}, final: this sub-agent has finished.)`
  const shells = r.interim.runningShells
  return shells.length > 0
    ? `\n\n(Report ${r.report}, interim: this sub-agent is still running background shell${shells.length === 1 ? '' : 's'} ${shells.join(', ')}. It will send another report when ${shells.length === 1 ? 'it ends' : 'they end'}.)`
    : `\n\n(Report ${r.report}, interim: shell results reached this sub-agent after its turn ended. It will send another report once it has read them.)`
}

/**
 * Render finished results into ONE delivery turn of `<task-notification>` blocks, each with the public
 * `<task-id>`, `<task-type>`, status (completed|failed|killed) and, for shells, `<output-file>`.
 */
export function formatTaskNotifications(
  results: readonly NexusTaskDeliveryResult[],
): string {
  return results
    .map((r) => {
      const status =
        r.status === 'error'
          ? 'failed'
          : r.status === 'stopped'
            ? 'killed'
            : r.type === 'local_agent' && r.interim
              ? 'running'
              : 'completed'
      const outputFileLine =
        r.type === 'local_bash' && r.outputFilePath
          ? `\n<output-file>${escapeTaskXml(r.outputFilePath)}</output-file>`
          : ''
      const summary =
        r.type === 'local_bash'
          ? // The shell summary restates the command + status, then the
            // captured output.
            `Background command "${r.command}" ${status}${
              r.summary ? `\n${r.summary}` : ''
            }`
          : r.type === 'local_supershell'
            ? `SuperShell script "${r.description}" ${status}${r.summary ? `\n${r.summary}` : ''}`
            : r.type === 'local_plugin'
              ? `${r.description} (${r.plugin}): ${r.summary}`
              : r.agentType
                ? `${r.description} (${r.agentType}): ${r.summary}${reportNote(r)}`
                : `${r.description}: ${r.summary}${reportNote(r)}`
      return (
        `<task-notification>\n` +
        `<task-id>${escapeTaskXml(r.taskId)}</task-id>\n` +
        `<task-type>${r.type}</task-type>` +
        `${outputFileLine}\n` +
        `<status>${status}</status>\n` +
        `<summary>${escapeTaskXml(summary)}</summary>\n` +
        `</task-notification>`
      )
    })
    .join('\n')
}

/** The launching sub-agent of a task, as {@link resolveTaskOrigin} reads it. */
export type TaskOriginLink = {
  spawnerSessionId: string
  taskId: string
  description: string
  agentType?: string
}

/** Where a task launched from a sub-agent belongs (F-2). */
export type TaskOrigin = {
  ownerSessionId: string
  viaTaskId: string
  viaDescription: string
  viaAgentType?: string
}

/** Upper bound on the sub-agent links walked; a cycle stops here. */
const MAX_ORIGIN_LINKS = 8

/**
 * The user-facing session a task belongs to when its spawner is a sub-agent:
 * walks `lookup` (native sub-agent session id → its run or record) up to the
 * first spawner that is not a sub-agent. The `via…` fields name the sub-agent
 * that launched the task directly. Null when `spawnerSessionId` is not a
 * sub-agent, or the chain cannot be resolved to a user-facing session.
 */
export function resolveTaskOrigin(
  spawnerSessionId: string,
  lookup: (nativeSessionId: string) => TaskOriginLink | undefined,
): TaskOrigin | null {
  if (!isSubAgentSessionId(spawnerSessionId)) return null
  const direct = lookup(spawnerSessionId)
  if (!direct) return null
  let link: TaskOriginLink | undefined = direct
  for (let hops = 0; link && hops < MAX_ORIGIN_LINKS; hops++) {
    if (!isSubAgentSessionId(link.spawnerSessionId)) {
      if (!link.spawnerSessionId) return null
      return {
        ownerSessionId: link.spawnerSessionId,
        viaTaskId: direct.taskId,
        viaDescription: direct.description,
        ...(direct.agentType ? { viaAgentType: direct.agentType } : {}),
      }
    }
    link = lookup(link.spawnerSessionId)
  }
  return null
}

/**
 * The nested-session id predicates. A sub-agent (`subagent-…`) is never a user-facing session; a
 * teammate (`teammate-…`) is, and is hidden from the sidebar by `spawnerSessionId`, not this prefix.
 */
export {
  isSubAgentSessionId,
  isTeammateSessionId,
} from '../../utils/sidechainStoragePaths'
