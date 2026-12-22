/**
 * The six `$` hosts the session's extensions call: tools, model, agents,
 * transcript, conversation and prompt. Each call runs on a context of its
 * own whose abort is the calling hook's signal or the runtime scope going
 * away, never the turn's: an extension may call outside any turn.
 */
import type { ContentBlockParam, Message, InstructionText } from '../runtime/RuntimeTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { declareTool, type ToolArgsJsonShape, type ToolContract } from '../toolkit/toolContract'
import type { ModToolHost, ToolCallMods } from '../mods/toolCallEvent'
import { callToolAsAgent, callToolForMod, checkToolForMod, listToolsForMods } from '../toolkit/run/executeToolCall'
import { createGeneratedTimestamp, createGeneratedUserMessage, createGeneratedUuid, makeNoticeRow } from '../messages/messageFactories'
import { contextWindowOf, getFastModelForProvider, getTierModelForProvider } from './contextWindow'
import { tierFromEffort } from '../config/nexusModelConfig/providers/shared/listing'
import {
  DELTA_TEXT,
  MSG_TYPE_ASSISTANT,
  MSG_TYPE_STREAM_EVENT,
  ROLE_ASSISTANT,
  STREAM_CONTENT_BLOCK_DELTA,
  isAssistantMessage,
} from '../runtime/VercelModelConstants'
import { extractAssistantText } from '../models/fastModelCall'
import { ModRegisteredTools, isModRegisteredTool, modToolFullName, type ModRegisteredTool } from '../mods/modRegisteredTools'
import { modToolsInScope } from '../mcp/sessionMcpScope'
import { mcpServerSkillName } from '../mcp/toolAdapter'
import { registerExtensionToolUnits } from '../toolkit/run/deferredTools'
import {
  AGENT_CALL_CUT,
  MOD_AGENT_CONCURRENT_LIMIT,
  ModRegisteredAgents,
  agentInfosOf,
  agentOutcomeOf,
  agentRowsOf,
  agentToolInputOf,
  denialOfLaunch,
  isModRegisteredAgent,
  type ModAgentHost,
} from '../mods/modAgents'
import { agentCallRunnerUnder } from '../mods/modSlotRegistry'
import { MAX_SUBAGENT_DEPTH, getSubAgentController } from '../team/subAgentController'
import { getSubAgentSpawner } from '../team/subAgentSpawner'
import { isInternalUser } from '../utils/internalUser'
import {
  agentDeny,
  appendRefusal,
  compactCallResultOf,
  sessionUsageOf,
  type ModConversationHost,
  type ModTranscriptHost,
} from '../mods/sessionNouns'
import { describeAppendRow, type StoredRow } from '../mods/sessionAppendEvent'
import { tokensBeforeOf } from '../mods/sessionCompactEvent'
import { getTeamMessenger } from '../team/teamMessenger'
import { sendTeamMessage } from '../toolkit/builtin/teamTools'
import type { ModPromptHost } from '../mods/promptNouns'
import { sessionCostUsd } from './usageCost'
import { modModelHost, usageOf, type ModModelHost, type ModelOneShot, type ModelOneShotOutcome } from '../mods/modModel'
import { contentText, type ModelApiBlock, type ModelApiMessage, type ModelRequestTool } from '../mods/modModelMessages'
import { getRecordedMessagesForSession } from '../sessions/sessionStore'
import { composeSectionsOf } from '../mods/promptEvents'
import { resolvePromptProfile } from '../prompting/promptProfile'
import { traceLine } from '../utils/debugLog'
import { assembleTurnDependencies } from './turn/turnDependencies'
import { assemblePrompt, visibleToolNames } from './promptAssembly'
import { measureSessionWindow } from './windowBreakdownInput'
import { getProviderDriver, resolveProviderSpec } from '../models/drivers/driverRegistry'
import { clearConversationNow, compactTranscriptNow } from './builtinCommands'
import { rewindPlanOf, sessionLoadFormOf, type SessionLoadResult } from '../mods/sessionLoadEvent'
import { SESSION_LOAD_REFUSALS } from '../mods/sessionNouns'
import type { SessionLedger } from './sessionLedger'
import type { TranscriptWriter } from './transcriptWriter'

function refusal(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

/** A controller that aborts with `signal` or the runtime scope; `dispose`
 *  detaches it from both. */
function linkedToScope(ledger: SessionLedger, signal: AbortSignal | undefined): { controller: AbortController; dispose: () => void } {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const signals = [signal, ledger.config.runtimeScopeSignal].filter((each): each is AbortSignal => each !== undefined)
  for (const each of signals) {
    if (each.aborted) controller.abort()
    else each.addEventListener('abort', abort)
  }
  return { controller, dispose: () => { for (const each of signals) each.removeEventListener('abort', abort) } }
}

type HostParts = { ledger: SessionLedger; writer: TranscriptWriter; modTools: ModRegisteredTools; rewritten: () => void }

function toolHost({ ledger, modTools }: HostParts): ModToolHost {
  const { config } = ledger
  return {
    list: () => listToolsForMods(ledger.callContext()),
    // A plugin tool may not take the name space of a connected MCP server:
    // it would stand in for that server's tools and fall under the rules
    // the person granted the server.
    register: (spec, plugin) => {
      const prefix = modToolFullName(plugin, '')
      const server = config.mcpClients.find(client => typeof client.name === 'string' && `${mcpServerSkillName(client.name)}__` === prefix)
      const taken = config.tools.find(tool => !isModRegisteredTool(tool) && tool.name.startsWith(prefix))
      if (server || taken) {
        throw refusal(
          'NotAllowedError',
          `$.tool.register: ${modToolFullName(plugin, spec.name)} is refused — "${plugin}" names an MCP server ` +
            'of this session, whose tools and permission rules a plugin tool may not take',
        )
      }
      return modTools.register(spec, plugin)
    },
    unregister: (name, plugin) => modTools.unregister(name, plugin),
    forget: plugin => modTools.forget(plugin),
    call: async (input, raise, options) => {
      const mods = config.mods
      if (!mods?.toolCall || !mods.hasToolCallHooks) {
        throw refusal('NotSupportedError', '$.tool.call is not available: this session has no mod runtime')
      }
      const { controller, dispose } = linkedToScope(ledger, raise.signal)
      try {
        const context = ledger.callContext(undefined, controller)
        if (options?.onSubAgentLaunched) context.onSubAgentLaunched = options.onSubAgentLaunched
        if (options?.onChildSessionRegistered) context.onChildSessionRegistered = options.onChildSessionRegistered
        const confirm = context.requestToolUseConfirm
        const asksPerson = mods.whileAskingPerson?.bind(mods)
        // While the permission dialog is open the person is being waited
        // on, and the slot's time bounds pause.
        if (confirm && asksPerson) context.requestToolUseConfirm = (item, options) => asksPerson(() => confirm(item, options))
        return await callToolForMod({
          input,
          mods: mods as ToolCallMods,
          context: raise.context,
          canUseTool: config.decidePermission,
          callContext: context,
          deps: config.queryRuntimeDeps ?? assembleTurnDependencies(config.runtimeConfig),
        })
      } finally {
        dispose()
      }
    },
    callAsAgent: async (args, raise) => {
      const mods = config.mods
      if (!mods?.toolCall || !mods.hasToolCallHooks) {
        return { deny: 'this agent has no mod runtime to make the call through' }
      }
      const { controller, dispose } = linkedToScope(ledger, raise.signal)
      try {
        const context = ledger.callContext(undefined, controller)
        const confirm = context.requestToolUseConfirm
        const asksPerson = mods.whileAskingPerson?.bind(mods)
        if (confirm && asksPerson) context.requestToolUseConfirm = (item, options) => asksPerson(() => confirm(item, options))
        return await callToolAsAgent({
          tool: args.tool,
          input: args.input,
          mods: mods as ToolCallMods,
          ...(mods.agentId ? { agentId: mods.agentId } : {}),
          context: raise.context,
          canUseTool: config.decidePermission,
          callContext: context,
          deps: config.queryRuntimeDeps ?? assembleTurnDependencies(config.runtimeConfig),
        })
      } finally {
        dispose()
      }
    },
    check: async (input, raise) => {
      const mods = config.mods
      if (!mods?.toolCheck) throw refusal('NotSupportedError', '$.tool.check is not available: this session has no mod runtime')
      const { controller, dispose } = linkedToScope(ledger, raise.signal)
      try {
        return await checkToolForMod({ input, mods: mods as ToolCallMods, context: raise.context, callContext: ledger.callContext(undefined, controller) })
      } finally {
        dispose()
      }
    },
  }
}

/** An alias as the transport takes it: the provider's tier ladder for the
 *  tier names, the session's model for `inherit`, an id as it is. */
function resolveAlias(ledger: SessionLedger, model: string): string | undefined {
  const providerId = ledger.config.userSpecifiedProviderId
  switch (model) {
    case 'inherit':
    case 'session':
      return undefined
    case 'haiku':
    case 'fast':
      return getTierModelForProvider(providerId, 'fast')
    case 'sonnet':
    case 'balanced':
      return getTierModelForProvider(providerId, 'balanced')
    case 'opus':
    case 'best':
      return getTierModelForProvider(providerId, 'best')
    default:
      return model
  }
}

type OneShot = {
  messages: Message[]
  instructions: InstructionText
  userAmbient?: Record<string, string>
  hostAmbient?: Record<string, string>
  modelOverride?: string
  maxTokens?: number
  effort?: ModelOneShot['effort']
  signal: AbortSignal
  querySource: string
  /** Handed each piece of the reply's text as the model writes it. */
  onText?: (text: string) => void
  /** Offered to the model; a call of one comes back in the content, never run. */
  tools?: ModelOneShot['tools']
  /** Answer with the reply's blocks beside its text; a reply of tool calls alone answers. */
  wantsContent?: boolean
}

/** The text a streamed reply event adds, if it adds any. */
function textDeltaOf(message: unknown): string | undefined {
  const row = message as { type?: unknown; event?: { type?: unknown; delta?: { type?: unknown; text?: unknown } } }
  if (row?.type !== MSG_TYPE_STREAM_EVENT || row.event?.type !== STREAM_CONTENT_BLOCK_DELTA) return undefined
  const delta = row.event.delta
  return delta?.type === DELTA_TEXT && typeof delta.text === 'string' && delta.text !== '' ? delta.text : undefined
}

/** A request's tool as the transport lists it. Nothing ever calls it. */
function offeredTool(spec: ModelRequestTool): ToolContract {
  return declareTool({
    name: spec.name,
    argsSchema: { ...spec.inputSchema, type: 'object' } as ToolArgsJsonShape,
    description: async () => spec.description,
    strict: false,
    async call() {
      return { data: { error: 'a tool offered to one completion does not run', isError: true }, isError: true }
    },
  }) as unknown as ToolContract
}

/** A message of a mod's request as a transcript row. */
function rowOf(message: ModelApiMessage): Message {
  if (message.role === 'user') return createGeneratedUserMessage(message.content as Array<ContentBlockParam>, { isMeta: false })
  return {
    type: MSG_TYPE_ASSISTANT,
    uuid: createGeneratedUuid(),
    timestamp: createGeneratedTimestamp(),
    message: { role: ROLE_ASSISTANT, content: message.content },
  } as unknown as Message
}

/**
 * The rows a prompt goes on from: all of them, or those up to `upTo`. A tool
 * call with no result among them is left out, as is a reply that held only such.
 */
export function rowsToContinue(rows: readonly Message[], upTo?: string): Message[] {
  const end = upTo === undefined ? rows.length - 1 : rows.findIndex(row => row.uuid === upTo)
  if (upTo !== undefined && end === -1) throw new TypeError(`$.model.complete: request.from.upTo names no row of this conversation`)
  const kept = rows.slice(0, end + 1)
  const contentOf = (row: Message): unknown => (row as { message?: { content?: unknown } }).message?.content
  const answered = new Set<unknown>()
  for (const row of kept) {
    const content = contentOf(row)
    if (!isAssistantMessage(row) && Array.isArray(content)) for (const block of content) answered.add((block as { tool_use_id?: unknown }).tool_use_id)
  }
  return kept.flatMap(row => {
    const content = contentOf(row)
    if (!isAssistantMessage(row) || !Array.isArray(content)) return [row]
    const left = content.filter(block => (block as { type?: unknown }).type !== 'tool_use' || answered.has((block as { id?: unknown }).id))
    if (left.length === content.length) return [row]
    if (left.length === 0) return []
    return [{ ...row, message: { ...(row as unknown as { message: object }).message, content: left } } as unknown as Message]
  })
}

/** One completion through the session's own transport. */
async function runOneShot(ledger: SessionLedger, params: OneShot): Promise<ModelOneShotOutcome> {
  const { config } = ledger
  const callModel = config.queryRuntimeDeps?.callModel
  if (!callModel) throw refusal('NotSupportedError', '$.model is not available: this session has no model transport')
  const { controller, dispose } = linkedToScope(ledger, params.signal)
  const context: ToolCallContext = ledger.callContext(undefined, controller)
  const tools = (params.tools ?? []).map(offeredTool)
  context.options = {
    ...context.options,
    tools,
    // The request's own tools are no part of the session's list: no hook on
    // that list hears them.
    ...(tools.length > 0 ? { mods: undefined } : {}),
  }
  const content: ModelApiBlock[] = []
  const tier = params.effort !== undefined ? tierFromEffort(params.effort) : undefined
  let text = ''
  let usage = usageOf(undefined)
  let apiError: { error: string; status: number | null } | undefined
  try {
    for await (const message of callModel({
      messages: params.messages,
      baseInstructions: params.instructions,
      userContext: params.userAmbient ?? {},
      systemAmbient: params.hostAmbient ?? {},
      callContext: context,
      providerId: config.userSpecifiedProviderId,
      querySource: params.querySource,
      ...(params.modelOverride !== undefined ? { modelOverride: params.modelOverride } : {}),
      ...(params.maxTokens !== undefined ? { outputTokenCapOverride: params.maxTokens } : {}),
      ...(tier !== undefined ? { thinkingTier: tier as string } : {}),
      ...(tools.length === 0 ? { forceFinalResponse: true } : {}),
      noCacheWrite: true,
    })) {
      if (params.onText) {
        const piece = textDeltaOf(message)
        if (piece !== undefined) params.onText(piece)
      }
      if (!isAssistantMessage(message)) continue
      const row = message as Message & { usage?: unknown; message?: { usage?: unknown }; isApiErrorMessage?: boolean; apiError?: string; error?: string }
      const seen = row.message?.usage ?? row.usage
      if (seen !== undefined) usage = usageOf(seen)
      if (row.isApiErrorMessage === true || row.apiError === 'prompt_too_long') {
        // The error row names the kind of failure, never an HTTP status.
        apiError = { error: row.error ?? 'unknown', status: null }
        continue
      }
      const part = extractAssistantText(message)
      if (part) text = part
      const blocks = (row.message as { content?: unknown } | undefined)?.content
      if (params.wantsContent && Array.isArray(blocks)) {
        content.push(...(JSON.parse(JSON.stringify(blocks)) as ModelApiBlock[]))
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw error
    return { kind: 'api-error', error: 'unknown', status: null, usage }
  } finally {
    dispose()
  }
  if (text === '' && content.length === 0 && apiError) return { kind: 'api-error', ...apiError, usage }
  if (params.wantsContent) {
    const said = contentText(content)
    return said === '' && !content.some(block => block.type === 'tool_use')
      ? { kind: 'empty-reply', usage }
      : { kind: 'answered', text: said, content, usage }
  }
  if (text === '') return { kind: 'empty-reply', usage }
  return { kind: 'answered', text, usage }
}

/** The one user message of `$.model.complete`: its text, or its blocks with
 *  each mark as a prompt-cache breakpoint. */
function promptContent(request: ModelOneShot): string | Array<ContentBlockParam> {
  if (!request.promptBlocks) return request.prompt
  return request.promptBlocks.map(block => ({
    type: 'text' as const,
    text: block.text,
    ...(block.cache ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }))
}

function modelHost({ ledger }: HostParts): ModModelHost {
  return modModelHost({
    fastModel: () => getFastModelForProvider(ledger.config.userSpecifiedProviderId),
    complete: async request => {
      const shared = {
        modelOverride: resolveAlias(ledger, request.model),
        ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
        effort: request.effort,
        signal: request.signal,
        ...(request.onText ? { onText: request.onText } : {}),
      }
      const said = request.messages
        ? request.messages.map(rowOf)
        : [createGeneratedUserMessage(request.from ? request.prompt : promptContent(request), { isMeta: false })]
      const instructions = request.system !== undefined && request.system !== '' ? [request.system] : []
      if (request.from) {
        if (!ledger.rows.some(message => isAssistantMessage(message))) {
          throw new TypeError('$.model.complete: request.from has no conversation to go on from yet')
        }
        const rows = rowsToContinue(ledger.rows, request.from.upTo)
        const parts = await assemblePrompt(ledger, ledger.activeModel())
        return runOneShot(ledger, {
          ...shared,
          messages: [...rows, ...said],
          instructions: request.system !== undefined ? instructions : parts.defaultSystemPrompt,
          userAmbient: parts.userContext,
          hostAmbient: parts.systemContext,
          querySource: 'mod_model_fork',
          wantsContent: true,
        })
      }
      return runOneShot(ledger, {
        ...shared,
        messages: said,
        instructions,
        querySource: 'mod_model_complete',
        ...(request.tools ? { tools: request.tools } : {}),
        ...(request.messages ? { wantsContent: true } : {}),
      })
    },
    fork: async request => {
      // Nothing to fork before the conversation has a single reply.
      if (!ledger.rows.some(message => isAssistantMessage(message))) return { kind: 'nothing-to-fork' }
      const parts = await assemblePrompt(ledger, ledger.activeModel())
      return runOneShot(ledger, {
        messages: [...ledger.rows, createGeneratedUserMessage(request.prompt, { isMeta: false })],
        instructions: parts.defaultSystemPrompt,
        userAmbient: parts.userContext,
        hostAmbient: parts.systemContext,
        signal: request.signal,
        querySource: 'mod_model_fork',
      })
    },
  })
}

function agentHost({ ledger }: HostParts, registeredAgents: ModRegisteredAgents, tools: ModToolHost): ModAgentHost {
  const fallbackDenial = 'the Agent tool did not start a subagent'
  return {
    register: (spec, plugin) => registeredAgents.register(spec, plugin),
    unregister: (name, plugin) => registeredAgents.unregister(name, plugin),
    forget: plugin => registeredAgents.forget(plugin),
    list: () => agentInfosOf(getSubAgentController()?.list(ledger.sessionId()) ?? []),
    viewTarget: agentId => {
      // A subagent answers to its task id and to the id its own loop's events carry.
      const subagent = agentRowsOf(getSubAgentController()?.list(ledger.sessionId()) ?? [])
        .find(entry => entry.sessionId === agentId || entry.loopId === agentId)
      if (subagent) return { kind: 'subagent', sessionId: subagent.sessionId }
      const roster = getTeamMessenger()?.listMembers?.(ledger.sessionId()) ?? []
      return roster.some(member => member.sessionId === agentId) ? { kind: 'teammate', sessionId: agentId } : undefined
    },
    // A spawn is the plugin's own Agent tool call, in the background: it
    // resolves once the subagent started.
    spawn: async (args, raise) => {
      const running = agentRowsOf(getSubAgentController()?.list(ledger.sessionId()) ?? [])
        .filter(entry => entry.status === 'running').length
      if (running >= MOD_AGENT_CONCURRENT_LIMIT) {
        return { deny: `${running} agents are running, the most a plugin's spawn may join (${MOD_AGENT_CONCURRENT_LIMIT})` }
      }
      let agentId: string | undefined
      const answer = (await tools.call(agentToolInputOf(args), raise, {
        onSubAgentLaunched: taskId => {
          agentId = taskId
        },
      })) as { result?: unknown; text?: unknown } | undefined
      const text = typeof answer?.text === 'string' ? answer.text : answer?.result
      const denied = denialOfLaunch(text)
      if (denied !== undefined) return { deny: denied }
      if (agentId === undefined) {
        return { deny: typeof text === 'string' ? text.trim().split('\n')[0] ?? fallbackDenial : fallbackDenial }
      }
      return { model: ledger.activeModel(), agentId }
    },
    wait: async (agentId, { signal }) => {
      const controller = getSubAgentController()
      if (!controller) throw refusal('NotSupportedError', '$.agent.wait is not available: this session runs no subagents')
      if (!agentRowsOf(controller.list(ledger.sessionId())).some(entry => entry.sessionId === agentId)) {
        throw refusal('NotFoundError', `$.agent.wait: ${agentId} is not one of this session's agents`)
      }
      // Held before the run can end, so its notification is never queued
      // while the wait is in flight; the wait never passes its signal on,
      // since aborting a controller wait stops the subagent.
      const release = controller.holdResult?.(agentId)
      let consumed = false
      try {
        for (;;) {
          signal?.throwIfAborted()
          const snapshot = await untilAborted(controller.waitForCompletion(agentId, AGENT_WAIT_SLICE_MS), signal)
          if (!snapshot) throw refusal('NotFoundError', `$.agent.wait: ${agentId} is no longer known`)
          if (snapshot.status === 'running') continue
          consumed = true
          controller.acknowledgeResult?.(agentId)
          return agentOutcomeOf({
            agentId,
            status: snapshot.status,
            text: snapshot.output,
            description: snapshot.description,
            ...(snapshot.agentType !== undefined ? { agentType: snapshot.agentType } : {}),
            ...(snapshot.reportConsumed !== undefined ? { consumed: snapshot.reportConsumed } : {}),
          })
        }
      } finally {
        release?.(consumed)
      }
    },
    // Security: the id is matched exactly against this session's own agents,
    // and the call runs in the named agent's loop, under its tools and checks.
    call: async (args, raise) => {
      if (raise.signal?.aborted) return { deny: AGENT_CALL_CUT }
      const ask = { tool: args.tool, input: args.input }
      if (args.agentId === undefined) {
        return tools.callAsAgent
          ? tools.callAsAgent(ask, raise)
          : { deny: 'this session makes no tool call for a plugin' }
      }
      const row = agentRowsOf(getSubAgentController()?.list(ledger.sessionId()) ?? [])
        .find(entry => entry.sessionId === args.agentId || entry.loopId === args.agentId)
      if (!row) return { deny: `${args.agentId} is not one of this session's agents` }
      const runner = row.status === 'running' && row.loopId !== undefined
        ? agentCallRunnerUnder(ledger.sessionId(), row.loopId)
        : undefined
      if (!runner) return { deny: `${args.agentId} is not running: a call is made as a running agent only` }
      return runner(ask, raise)
    },
    limits: () => ({
      concurrent: MOD_AGENT_CONCURRENT_LIMIT,
      depth: isInternalUser() ? MAX_SUBAGENT_DEPTH : 1,
      isBackgroundEnabled: getSubAgentSpawner() !== null,
    }),
  }
}

/** One controller wait of `$.agent.wait`; it waits again until the run ends. */
const AGENT_WAIT_SLICE_MS = 60_000

/** `work`, or an `AbortError` as soon as `signal` aborts; `work` is left to
 *  settle on its own. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? refusal('AbortError', 'aborted'))
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function transcriptHost({ ledger }: HostParts, startedAt: number): Required<ModTranscriptHost> {
  const { config } = ledger
  return {
    rows: () => ledger.rows as unknown as readonly StoredRow[],
    agentRows: async agentId => {
      const listed = agentRowsOf(getSubAgentController()?.list(ledger.sessionId()) ?? []).some(entry => entry.sessionId === agentId)
      if (!listed) return agentDeny(agentId, "not one of this session's agents")
      const rows = await getRecordedMessagesForSession(agentId, config.conversationStore)
      if (rows.length === 0) return agentDeny(agentId, 'no saved transcript to read yet')
      return rows as unknown as readonly StoredRow[]
    },
    usage: () => {
      const usd = sessionCostUsd(ledger.rows)
      return sessionUsageOf({
        rows: ledger.rows as unknown as readonly StoredRow[],
        // With no model picked, the window of the model the last reply names.
        window: contextWindowOf(config.pickedModel ?? ledger.lastResponseModel(), config.userSpecifiedProviderId),
        fallbackStartedAt: startedAt,
        ...(usd !== undefined ? { costUsd: usd } : {}),
        ...cacheTtlOf(ledger),
      })
    },
    // Measured against the same window the plain figures report.
    breakdown: ({ columns }) =>
      measureSessionWindow(ledger, {
        model: config.pickedModel ?? ledger.lastResponseModel() ?? ledger.activeModel(),
        window: contextWindowOf(config.pickedModel ?? ledger.lastResponseModel(), config.userSpecifiedProviderId),
        ...(columns !== undefined ? { columns } : {}),
      }),
  }
}

/** How long the session's wire format keeps a cache entry, for `promptCache`. */
function cacheTtlOf(ledger: SessionLedger): { cacheTtl?: '5m' | '1h' } {
  const { config } = ledger
  const format = resolveProviderSpec(config.userSpecifiedProviderId, config.runtimeConfig, config.pickedModel ?? ledger.lastResponseModel())?.format
  const ttl = format !== undefined ? getProviderDriver(format)?.promptCacheTtl : undefined
  return ttl !== undefined ? { cacheTtl: ttl } : {}
}

/** A teammate's name for an id; an id with no teammate passes unchanged. */
function teammateNameFor(ledger: SessionLedger, id: string): string {
  const roster = getTeamMessenger()?.listMembers?.(ledger.sessionId()) ?? []
  return roster.find(member => member.sessionId === id)?.name ?? id
}

/** `rows` under fresh uuids, each field that named a copied row's uuid
 *  (`sourceToolAssistantUUID`, `parentUuid`, …) pointed at its copy. */
export function copiedRows(rows: readonly StoredRow[]): StoredRow[] {
  const renamed = new Map<string, string>()
  for (const row of rows) {
    if (typeof row.uuid === 'string') renamed.set(row.uuid, globalThis.crypto.randomUUID())
  }
  return rows.map(row => {
    const copy: Record<string, unknown> = { ...row }
    for (const [field, value] of Object.entries(copy)) {
      if (typeof value === 'string' && renamed.has(value)) copy[field] = renamed.get(value)
    }
    return copy as StoredRow
  })
}

function conversationHost(parts: HostParts): ModConversationHost {
  const { ledger, writer, rewritten } = parts
  let compacting = false
  return {
    compact: async (args, raise) => {
      ledger.refuseDuringModelTurn('$.session.compact')
      if (ledger.swapEnded) throw refusal('InvalidStateError', '$.session.compact cannot run while $.session.load swaps the conversation')
      if (compacting) throw refusal('InvalidStateError', '$.session.compact: a compaction this plugin call started is still running')
      if (ledger.rows.length === 0) return { skip: 'the conversation has no messages to compact' }
      compacting = true
      try {
        const { rows, didCompact, settled } = await compactTranscriptNow(ledger, {
          trigger: 'plugin',
          ...(args.instructions !== undefined ? { instructions: args.instructions } : {}),
          callContext: ledger.callContext(),
          raise,
        })
        // Appended, never replacing: the page and the store keep every row,
        // and a request slices at the boundary on its way to the model (F-3).
        const kept = await writer.appendRows(rows)
        ledger.rows.push(...kept)
        await writer.persist()
        rewritten()
        if (settled && 'skip' in settled) return { skip: settled.skip }
        if (!didCompact || !settled || !('boundaryMarker' in settled)) {
          throw new Error(`$.session.compact: ${settled && 'error' in settled ? settled.error : 'this session cannot compact'}`)
        }
        return compactCallResultOf(kept.slice(1) as unknown as StoredRow[], tokensBeforeOf(settled.boundaryMarker))
      } finally {
        compacting = false
      }
    },
    send: async (args, raise) => {
      const to = typeof args.to === 'string' ? args.to : teammateNameFor(ledger, 'sessionId' in args.to ? args.to.sessionId : args.to.agentId)
      const { sent } = await sendTeamMessage({
        options: ledger.callContext().options,
        to,
        text: args.text,
        origin: { kind: 'plugin', name: raise.context.origin.plugin },
        ...(raise.signal ? { signal: raise.signal } : {}),
        context: raise.context,
      })
      return sent
    },
    append: async (args, raise) => {
      if (args.agentId !== undefined) {
        throw refusal(
          'NotSupportedError',
          `$.session.append({ agentId: "${args.agentId}" }): this engine appends to the main conversation alone; omit agentId`,
        )
      }
      ledger.refuseDuringModelTurn('$.session.append')
      const refused = appendRefusal(args.message)
      if (refused !== null) throw new TypeError(`$.session.append: ${refused}`)
      const texts = args.message.content.map(block => String(block.text))
      const { name, data } = args.message
      // A named row with no block joins at once, as a notice with no text.
      const made: Message =
        args.message.type === 'system' || texts.length === 0
          ? makeNoticeRow(ledger.config.runtimeConfig, texts[0] ?? '')
          : createGeneratedUserMessage(texts.map(text => ({ type: 'text' as const, text })), { isMeta: true })
      const row: Message =
        name !== undefined ? { ...made, modName: name, ...(data !== undefined ? { modData: data } : {}) } : made
      const mods = ledger.config.mods
      const outcome = mods?.appendNote ? await mods.appendNote(row as unknown as StoredRow, raise) : { row: row as unknown as StoredRow }
      if ('deny' in outcome) return { deny: outcome.deny }
      ledger.rows.push(outcome.row as unknown as Message)
      await writer.persist()
      rewritten()
      const described = describeAppendRow(outcome.row)!
      return { message: described.message, uuid: described.uuid }
    },
    load: async (args, raise) => {
      if (ledger.submitEnded !== undefined || ledger.turnEnded !== undefined) {
        throw refusal('InvalidStateError', '$.session.load cannot run while a turn runs; call it between turns')
      }
      if (ledger.swapEnded !== undefined || compacting) {
        throw refusal('InvalidStateError', '$.session.load cannot run while another swap or a compaction of this session runs')
      }
      const form = sessionLoadFormOf(args)
      if (form === 'resume') throw refusal('NotSupportedError', SESSION_LOAD_REFUSALS.resume)
      if (form === 'branch') throw refusal('NotSupportedError', SESSION_LOAD_REFUSALS.branch)
      const mods = ledger.config.mods
      // The swap holds `swapEnded` from its first await: a submit, rows for
      // between turns, a compaction and another load wait or refuse.
      const swap = async (core: () => Promise<SessionLoadResult>): Promise<SessionLoadResult> => {
        let endSwap!: () => void
        const swapEnded = new Promise<void>(resolve => { endSwap = resolve })
        ledger.swapEnded = swapEnded
        try {
          return await (mods?.sessionLoad ? mods.sessionLoad(args, core, raise.signal, raise.context) : core())
        } finally {
          if (ledger.swapEnded === swapEnded) ledger.swapEnded = undefined
          endSwap()
        }
      }
      if (form === 'clear') {
        return swap(async () => {
          await clearConversationNow(ledger, ledger.callContext())
          await writer.persist()
          rewritten()
          return { id: ledger.sessionId() }
        })
      }
      if (args.id !== ledger.sessionId()) {
        throw refusal('NotSupportedError', `$.session.load: a rewind names the running session (${ledger.sessionId()}), not ${args.id}`)
      }
      const plan = rewindPlanOf(ledger.rows as unknown as readonly StoredRow[], args.messages ?? [])
      if ('refused' in plan) throw new TypeError(`$.session.load: ${plan.refused}`)
      let denied: string | undefined
      const settled = await swap(async () => {
        await ledger.config.conversationStore.startNewConversation?.()
        ledger.startOver()
        // Copies under ids of their own: the store keeps the ids it wrote.
        ledger.rows = copiedRows(plan.keep) as unknown as Message[]
        for (const text of plan.notes) {
          const note = createGeneratedUserMessage([{ type: 'text' as const, text }], { isMeta: true })
          const outcome = mods?.appendNote ? await mods.appendNote(note as unknown as StoredRow, raise) : { row: note as unknown as StoredRow }
          if ('deny' in outcome) {
            denied = outcome.deny
            break
          }
          ledger.rows.push(outcome.row as unknown as Message)
        }
        await writer.persist()
        rewritten()
        // What the kept rows held at the cut comes back.
        await mods?.keptStateReset?.(ledger.rows)
        return { id: ledger.sessionId() }
      })
      if (denied !== undefined) throw refusal('DeniedError', `$.session.load: the conversation was rewound, and a note was refused: ${denied}`)
      return settled
    },
  }
}

/** The engine's own render for the facts asked, without the session's
 *  prompt hooks, then `prompt.compose` with the caller's context. Nothing
 *  is stored. */
function promptHost({ ledger }: HostParts): Pick<ModPromptHost, 'compose'> {
  return {
    compose: async (args, raise) => {
      const model = args.model ?? ledger.activeModel()
      const providerId = ledger.config.userSpecifiedProviderId
      const tools = visibleToolNames(ledger, ledger.rows).filter(name => !args.tools || args.tools.includes(name))
      const parts = await assemblePrompt(ledger, model, ledger.rows, providerId, {
        withMods: false,
        ...(args.tools ? { onlyTools: args.tools } : {}),
      })
      const own = composeSectionsOf(parts.sections ?? parts.defaultSystemPrompt.map(text => ({ text })))
      const mods = ledger.config.mods
      if (!mods?.promptCompose) return { sections: own }
      const profile = resolvePromptProfile({ providerId, modelId: model })
      const sections = await mods.promptCompose(
        { model, promptModel: model, surfaces: ['desktop'], tools, outputStyle: null, traits: profile === 'lean' ? ['lean'] : [] },
        own,
        raise.signal,
        raise.context,
      )
      return { sections }
    },
  }
}

export class ExtensionHosts {
  readonly tools: ModToolHost
  readonly model: ModModelHost
  readonly agents: ModAgentHost
  readonly transcript: Required<ModTranscriptHost>
  readonly conversation: ModConversationHost
  readonly prompt: Pick<ModPromptHost, 'compose'>
  /** Agent types extensions registered, kept beside the session's own. */
  readonly registeredAgents: ModRegisteredAgents
  /** A loop under a slot: list the tools the slot's extensions registered,
   *  in place of any listed before. */
  readonly inheritRegisteredTools: (tools: readonly ModRegisteredTool[]) => void
  private rewrittenListener: (() => void) | undefined

  constructor(private readonly ledger: SessionLedger, writer: TranscriptWriter) {
    const { config } = ledger
    // Each change rebuilds the session's list: its own entries plus the
    // registered ones in the session's scope, replaced by name, each its own
    // deferral unit. Security: a tool outside `modToolScope` is not listed
    // and not published to the loops under the session (F-25).
    const listRegistered = (registered: readonly ModRegisteredTool[]): ModRegisteredTool[] => {
      const listed = modToolsInScope(registered, config.modToolScope)
      const names = new Set(listed.map(tool => tool.name))
      config.tools = [...config.tools.filter(tool => !isModRegisteredTool(tool) && !names.has(tool.name)), ...listed]
      registerExtensionToolUnits(
        new Map(listed.map(tool => [tool.name, tool.modDeferred])),
        config.runtimeConfig,
        config.tools,
      )
      return listed
    }
    const modTools = new ModRegisteredTools(registered => {
      const listed = listRegistered(registered)
      config.onModToolsChanged?.(listed)
    })
    this.inheritRegisteredTools = tools => {
      listRegistered(tools)
    }
    this.registeredAgents = new ModRegisteredAgents(registered => {
      const names = new Set(registered.map(agent => agent.name))
      config.agents = [
        ...config.agents.filter(agent => !isModRegisteredAgent(agent as { modPlugin?: unknown }) && !names.has(agent.name ?? '')),
        ...registered,
      ]
    })
    const parts: HostParts = { ledger, writer, modTools, rewritten: () => this.notifyRewritten() }
    this.tools = toolHost(parts)
    this.model = modelHost(parts)
    this.agents = agentHost(parts, this.registeredAgents, this.tools)
    this.transcript = transcriptHost(parts, Date.now())
    this.conversation = conversationHost(parts)
    this.prompt = promptHost(parts)
  }

  /** The worker's: told when an extension changed the conversation outside
   *  the stream it copies. */
  setRewrittenListener(listener: (() => void) | undefined): void {
    this.rewrittenListener = listener
  }

  /** `session.measure` after a main-thread turn; not awaited. */
  measure(): void {
    const mods = this.ledger.config.mods
    if (!mods?.sessionMeasure || mods.agentId !== undefined) return
    void mods.sessionMeasure(() => this.transcript.usage())
  }

  /** Tells the worker the rows changed outside the stream it copies. */
  notifyRewritten(): void {
    try {
      this.rewrittenListener?.()
    } catch (error) {
      traceLine(`[mods] the conversation listener failed: ${error instanceof Error ? error.message : String(error)}`, { level: 'warn' })
    }
  }
}
