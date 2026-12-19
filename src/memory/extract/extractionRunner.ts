/**
 * End-of-turn memory extraction. After a main-agent turn, a restricted
 * sub-agent reads the new part of the conversation and files durable
 * memories; the topic files it wrote are announced at the start of the next
 * turn.
 */

import type { PermissionDecider } from '../../toolkit/permissionVerdict'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import type { Message, InstructionText } from '../../runtime/RuntimeTypes'
import type { RuntimeConfig } from '../../runtime/interfaces/RuntimeConfig'
import { fsForContext } from '../../utils/fs/runtimeFs'
import { captureForkPrefix, launchFork, type ChildContextOptions } from '../../agents/forkedRun'
import type { SidechainTranscriptStore } from '../../utils/sidechainTranscripts'
import { makeUserRow } from '../../messages/messageFactories'
import { getModelForSessionType } from '../../engine/contextWindow'
import {
  SHELL_TOOL_ID,
  FIND_FILES_TOOL_ID,
  SEARCH_TEXT_TOOL_ID,
} from '../../prompting/processToolNames'
import { READ_TOOL_ID } from '../../prompting/fileToolNames'
import { PWSH_TOOL_ID } from '../../toolkit/builtin/host/shellArgs'
import { SUPER_EDIT_TOOL_NAME } from '../../browser/runJs/runJsProtocol'
import type { RunScope, RunScopeTool } from '../../permissions/runScope'
import { isMemoryEnabled, resolveMemoryDir } from '../memoryPaths'
import { MEMORY_INDEX_FILE } from '../memoryPrompt'
import { listMemoryFiles, renderMemoryManifest } from '../memoryManifest'
import { RuntimeSlots } from '../runtimeSlots'
import { composeExtractionBrief } from './extractorPrompt'

export type MemoryExtractionContext = {
  messages: Message[]
  systemPrompt: InstructionText
  userContext: Record<string, string>
  systemContext: Record<string, string>
  toolUseContext: ToolCallContext
}

export type MemoryExtractorDeps = {
  runtimeConfig: RuntimeConfig
  sidechainStore?: SidechainTranscriptStore
  logEvent?: (event: string, payload: Record<string, unknown>) => void
}

// ---------------------------------------------------------------------------
// Paths and written files
// ---------------------------------------------------------------------------

function comparable(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

/** True when `path` sits under `dir` (slash style and case ignored). */
export function isInsideDir(path: string, dir: string): boolean {
  return comparable(path).startsWith(comparable(dir))
}

/**
 * The files the SuperEdit calls in `messages` wrote, read from each result's
 * detail record (`writtenPaths`); first-seen order, no repeats. A row whose
 * detail was already released names none.
 */
export function writtenFiles(messages: Message[]): string[] {
  const seen = new Set<string>()
  for (const message of messages) {
    if ((message as { type?: string }).type !== 'user') continue
    const detail = (message as { toolCallDetail?: { toolName?: unknown; writtenPaths?: unknown } }).toolCallDetail
    if (detail?.toolName !== SUPER_EDIT_TOOL_NAME || !Array.isArray(detail.writtenPaths)) continue
    for (const path of detail.writtenPaths) {
      if (typeof path === 'string') seen.add(path)
    }
  }
  return [...seen]
}

// ---------------------------------------------------------------------------
// Run scope
// ---------------------------------------------------------------------------

const READ_TOOLS: ReadonlySet<string> = new Set([READ_TOOL_ID, SEARCH_TEXT_TOOL_ID, FIND_FILES_TOOL_ID])
const SHELL_TOOLS: ReadonlySet<string> = new Set([SHELL_TOOL_ID, PWSH_TOOL_ID])

/**
 * Security: the limits of a memory capture or tidy run (F-11). Read tools
 * anywhere, a shell only for commands it reports read-only, SuperEdit with
 * every change confined to `memoryDir`; every other tool is refused.
 */
export function memoryRunScope(memoryDir: string): RunScope {
  return {
    writeRoot: memoryDir,
    admit(tool, input) {
      const name = tool?.name
      if (!name) return 'unknown tool'
      if (READ_TOOLS.has(name) || name === SUPER_EDIT_TOOL_NAME) return null
      if (SHELL_TOOLS.has(name)) {
        return tool.readsOnly?.(input) === true
          ? null
          : 'only read-only shell commands are permitted in a memory run (ls, find, grep, cat, stat, wc, head, tail, and similar)'
      }
      return `${name} is not permitted in a memory run; change memory files with ${SUPER_EDIT_TOOL_NAME}`
    },
  }
}

/** The fork's decider for nested calls: the scope's refusals, else allow. */
function scopeDecider(scope: RunScope): PermissionDecider {
  return async (tool: unknown, input: unknown) => {
    const refusal = scope.admit((tool ?? {}) as RunScopeTool, input)
    return refusal === null
      ? { behavior: 'allow' as const, updatedInput: input }
      : { behavior: 'deny' as const, message: refusal }
  }
}

/** What a memory fork runs with: its scope on the context and the matching decider. */
export function memoryForkLimits(
  memoryDir: string,
  parent: ToolCallContext,
): { canUseTool: PermissionDecider; overrides: ChildContextOptions } {
  const scope = memoryRunScope(memoryDir)
  return {
    canUseTool: scopeDecider(scope),
    overrides: { options: { ...parent.options, runScope: scope } },
  }
}

// ---------------------------------------------------------------------------
// Per-runtime state
// ---------------------------------------------------------------------------

type Extractor = {
  deps: MemoryExtractorDeps
  /** uuid of the last message the previous run covered. */
  cursor?: string
  busy: boolean
  queued?: MemoryExtractionContext
  saved: string[]
}

const extractors = new RuntimeSlots<Extractor>()
const inFlight = new Set<Promise<void>>()
let lastSaved: Extractor | undefined

export function registerMemoryExtractor(deps: MemoryExtractorDeps): void {
  extractors.put(deps.runtimeConfig, { deps, busy: false, saved: [] })
}

export function resetMemoryExtractionForTests(): void {
  extractors.clear()
  inFlight.clear()
  lastSaved = undefined
}

/** Topic files saved since the last call, or `null`; the list is cleared. */
export function takeSavedMemoryPaths(rc: RuntimeConfig | undefined): string[] | null {
  const owner = rc ? extractors.find(rc) : lastSaved
  if (!owner || owner.saved.length === 0) return null
  const paths = owner.saved
  owner.saved = []
  if (owner === lastSaved) lastSaved = undefined
  return paths
}

/** Resolves once every running extraction settles, or after `timeoutMs`. */
export async function awaitMemoryExtractions(timeoutMs = 60_000): Promise<void> {
  if (inFlight.size === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>(resolve => {
    timer = setTimeout(resolve, timeoutMs)
  })
  await Promise.race([Promise.allSettled([...inFlight]).then(() => undefined), timeout])
  if (timer !== undefined) clearTimeout(timer)
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

function isConversationTurn(message: Message): boolean {
  const type = (message as { type?: string }).type
  return type === 'user' || type === 'assistant'
}

function messagesAfter(messages: Message[], cursor: string | undefined): Message[] {
  if (cursor === undefined) return messages
  const at = messages.findIndex(m => (m as { uuid?: string }).uuid === cursor)
  return at < 0 ? messages : messages.slice(at + 1)
}

function lastUuid(messages: Message[]): string | undefined {
  return (messages[messages.length - 1] as { uuid?: string } | undefined)?.uuid
}

async function extractOnce(
  state: Extractor,
  ctx: MemoryExtractionContext,
  trailing: boolean,
): Promise<void> {
  const log = state.deps.logEvent ?? (() => {})
  const started = Date.now()
  try {
    const options = ctx.toolUseContext.options
    const settings = options.memorySettings
    const fs = fsForContext(ctx.toolUseContext)
    const memoryDir = await resolveMemoryDir(options.cwd, state.deps.runtimeConfig, fs, {
      projectRoot: options.projectRoot,
      homeDir: options.homeDir,
      memorySettings: settings,
    })

    const fresh = messagesAfter(ctx.messages, state.cursor)
    const newCount = fresh.filter(isConversationTurn).length
    const wroteDirectly = writtenFiles(fresh).some(p => isInsideDir(p, memoryDir))
    if (wroteDirectly) {
      state.cursor = lastUuid(ctx.messages) ?? state.cursor
      log('nexus_extract_memories_skipped_direct_write', { message_count: newCount })
      return
    }

    let manifest = ''
    try {
      manifest = renderMemoryManifest(
        await listMemoryFiles(memoryDir, ctx.toolUseContext.cancelSource.signal, fs),
      )
    } catch {
      manifest = ''
    }
    const prompt = composeExtractionBrief(
      newCount,
      manifest,
      settings?.memoryMaintenance === 'dailyLog',
    )

    const limits = memoryForkLimits(memoryDir, ctx.toolUseContext)
    const result = await launchFork({
      openingRows: [makeUserRow(state.deps.runtimeConfig, prompt)],
      forkPrefix: captureForkPrefix({
        systemPrompt: ctx.systemPrompt,
        userContext: ctx.userContext,
        systemContext: ctx.systemContext,
        toolUseContext: ctx.toolUseContext,
        messages: ctx.messages,
      }),
      canUseTool: limits.canUseTool,
      overrides: limits.overrides,
      modelLadder: getModelForSessionType(
        'memory_extract',
        options.mainLoopProviderId ?? '',
        options.mainLoopModel,
      ),
      querySource: 'extract_memories',
      forkLabel: 'extract_memories',
      useRealModelTransport: true,
      sidechainStore: state.deps.sidechainStore,
      spawnerSessionId: options.sessionId || undefined,
      maxTurns: 5,
      skipCacheWrite: true,
    })

    state.cursor = lastUuid(ctx.messages) ?? state.cursor
    const written = writtenFiles(result.messages)
    const topics = written.filter(p => p.split(/[\\/]/).pop() !== MEMORY_INDEX_FILE)
    if (topics.length > 0) {
      state.saved = [...new Set([...state.saved, ...topics])]
      lastSaved = state
    }
    log('nexus_extract_memories_extraction', {
      message_count: newCount,
      turn_count: result.messages.filter(m => (m as { type?: string }).type === 'assistant').length,
      files_written: written.length,
      memories_saved: topics.length,
      duration_ms: Date.now() - started,
      agent_id: result.agentId,
      is_trailing_run: trailing,
    })
  } catch (error) {
    log('nexus_extract_memories_error', {
      duration_ms: Date.now() - started,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}

async function drive(state: Extractor, first: MemoryExtractionContext): Promise<void> {
  let next: MemoryExtractionContext | undefined = first
  let trailing = false
  try {
    while (next) {
      await extractOnce(state, next, trailing)
      next = state.queued
      state.queued = undefined
      trailing = true
    }
  } finally {
    state.busy = false
  }
}

/** Called at the end of a main-agent turn. Never throws. */
export function runMemoryExtraction(ctx: MemoryExtractionContext): Promise<void> {
  const options = ctx.toolUseContext.options
  const state = extractors.find(options.runtimeConfig)
  if (!state) return Promise.resolve()
  if (ctx.toolUseContext.agentId) return Promise.resolve()
  if (!isMemoryEnabled(state.deps.runtimeConfig, options.memorySettings)) return Promise.resolve()
  if (options.memorySettings?.autoExtractEnabled !== true) return Promise.resolve()

  if (state.busy) {
    state.queued = ctx
    state.deps.logEvent?.('nexus_extract_memories_coalesced', {})
    return Promise.resolve()
  }
  state.busy = true
  const job = drive(state, ctx)
  inFlight.add(job)
  void job.finally(() => inFlight.delete(job))
  return job
}
