/**
 * `$.agent` (F-25): `register` a `<plugin>:<name>` agent type, `list` the session's
 * subagents, `spawn` through `agent.spawn` (`{ model, agentId }` or `{ deny }`). The
 * engine-free half: checks, definitions, the registry.
 */

import type { AgentDefinitionFull } from '../agents/agentRegistry'
import { parseDeclaredMode } from '../permissions/childMode'
import type { SubAgentListEntry } from '../team/subAgentController'
import type { DispatchContext, Origin } from './modTypes'
import type { ModAgentViewTarget } from './modAgentView'

/** What `$.agent` needs of the session; bound late like `$.tool`. */
export type ModAgentHost = {
  register(spec: ModAgentSpec, plugin: string): string
  /** Takes the type `plugin` registered as `name` out of the session; an
   *  agent already started from it is left to finish. Optional. */
  unregister?(name: string, plugin: string): void
  forget(plugin: string): void
  list(): ModAgentInfo[]
  /** `$.ui.view`'s lookup: where a subagent's or teammate's transcript is. */
  viewTarget?(agentId: string): ModAgentViewTarget | undefined
  spawn(
    args: ModAgentSpawnArgs,
    raise: { context: DispatchContext; signal?: AbortSignal },
  ): Promise<{ model: string; agentId: string } | { deny: string }>
  /** `$.agent.wait`: resolves when the session's subagent `agentId` ends,
   *  with its outcome; the parent is then not told of that result again.
   *  `signal` abandons the wait and leaves the subagent running. */
  wait(agentId: string, options: { signal?: AbortSignal }): Promise<ModAgentOutcome>
  /** `$.agent.call`: one tool call made as an agent of the session, or as
   *  the main conversation when `agentId` is absent. */
  call(
    args: ModAgentCallArgs,
    raise: { context: DispatchContext; signal?: AbortSignal },
  ): Promise<ModAgentCallAnswer>
  /** `$.agent.limits`: the bounds the session's agents run under now. */
  limits(): ModAgentLimits
}

/** How a run ended, as `agent.report` and `$.agent.wait` spell it. */
export type ModAgentEnding = 'completed' | 'failed' | 'stopped'

/** What `$.agent.wait` answers: how the run ended and the report as the
 *  `agent.report` hooks left it. `consumed` is the reason of a hook that
 *  took the report; `text` is then empty. */
export type ModAgentOutcome = {
  agentId: string
  status: ModAgentEnding
  text: string
  description: string
  type: string
  consumed?: string
}

/** The engine's statuses as `$.agent.list` spells them. */
export function agentStatusOf(status: string): string {
  return status === 'success' ? 'completed' : status === 'error' ? 'failed' : status === 'stopped' ? 'killed' : status
}

/** A terminal status as a report's `status`. */
export function agentEndingOf(status: 'success' | 'error' | 'stopped'): ModAgentEnding {
  return status === 'success' ? 'completed' : status === 'error' ? 'failed' : 'stopped'
}

const DEFAULT_AGENT_TYPE = 'general-purpose'

/** A terminal controller snapshot as a `ModAgentOutcome`. */
export function agentOutcomeOf(run: {
  agentId: string
  status: 'success' | 'error' | 'stopped'
  text: string
  description: string
  agentType?: string
  consumed?: string
}): ModAgentOutcome {
  return {
    agentId: run.agentId,
    status: agentEndingOf(run.status),
    text: run.consumed !== undefined ? '' : run.text,
    description: run.description,
    type: run.agentType ?? DEFAULT_AGENT_TYPE,
    ...(run.consumed !== undefined ? { consumed: run.consumed } : {}),
  }
}

export function isModAgentOutcome(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.agentId === 'string' &&
    (value.status === 'completed' || value.status === 'failed' || value.status === 'stopped') &&
    typeof value.text === 'string'
  )
}

/** Who provides an agent type. */
export type ModAgentProvider = Origin

/** `e` of `agent.report`: one run's report, before its parent reads it.
 *  `text` is the hook's to rewrite; the rest is pinned. */
export type AgentReportInput = {
  agentId: string
  /** The agent the report is for; absent for the main conversation. */
  parentAgentId?: string
  subagentType: string
  provider: Origin
  status: 'completed' | 'failed' | 'stopped'
  text: string
}

/** What an `agent.report` hook returns and `next(e)` resolves to. `review`
 *  is core's: `off`, no report is reviewed in this engine. */
export type AgentReportResult =
  | { text: string; review?: 'off'; consumed?: undefined }
  | { consumed: string; text?: undefined; review?: undefined }

/** What the engine does with a report once the hooks answered. */
export type AgentReportSettlement = { text: string } | { consumed: string }

export function isAgentReportResult(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (value.consumed !== undefined) return typeof value.consumed === 'string' && value.consumed !== ''
  return typeof value.text === 'string'
}

const REPORT_PINNED = ['agentId', 'parentAgentId', 'subagentType', 'status'] as const

/** Why a rewritten `e` is refused, or null: only `text` may change. */
export function agentReportInputProblem(original: AgentReportInput, e: unknown): string | null {
  if (!isRecord(e)) return 'e is not an object'
  for (const field of REPORT_PINNED) {
    if (e[field] !== original[field]) return `${field} is pinned`
  }
  const provider = e.provider
  if (!isRecord(provider) || provider.plugin !== original.provider.plugin || provider.tier !== original.provider.tier) {
    return 'provider is pinned'
  }
  if (typeof e.text !== 'string') return 'text is not a string'
  return null
}

/** `e` of `agent.report` from a finished run, keyed by the public task id a
 *  spawn answered. */
export function agentReportInputOf(
  record: {
    taskId: string
    status: 'success' | 'error' | 'stopped'
    summary: string
    agentType?: string
  },
  provider: ModAgentProvider,
  parentAgentId?: string,
): AgentReportInput {
  return {
    agentId: record.taskId,
    ...(parentAgentId !== undefined ? { parentAgentId } : {}),
    subagentType: record.agentType ?? DEFAULT_AGENT_TYPE,
    provider,
    status: agentEndingOf(record.status),
    text: record.summary,
  }
}

/** `$.agent.call`'s argument, checked: a tool, its arguments, whose call. */
export type ModAgentCallArgs = {
  tool: string
  input: Record<string, unknown>
  agentId?: string
}

export function modAgentCallArgsOf(value: unknown): ModAgentCallArgs {
  if (!isRecord(value) || typeof value.tool !== 'string' || value.tool === '') {
    throw new TypeError('$.agent.call(args): args.tool must be a tool name')
  }
  if (!isRecord(value.input)) throw new TypeError('$.agent.call(args): args.input must be an object')
  if (value.agentId !== undefined && (typeof value.agentId !== 'string' || value.agentId === '')) {
    throw new TypeError('$.agent.call(args): args.agentId must be an agent id')
  }
  return {
    tool: value.tool,
    input: { ...value.input },
    ...(value.agentId !== undefined ? { agentId: value.agentId } : {}),
  }
}

/** What `$.agent.call` answers: the tool's result with what hooks left for
 *  the model after it, or `{ deny }`. */
export type ModAgentCallAnswer =
  | { deny: string }
  | { ref?: number; result: unknown; text?: string; isError?: true; isReadOnly?: true; context?: string[] }

export function isModAgentCallAnswer(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (value.deny !== undefined) return typeof value.deny === 'string'
  return Object.prototype.hasOwnProperty.call(value, 'result') || typeof value.ref === 'number'
}

/** The `deny` of a call its signal cut. */
export const AGENT_CALL_CUT = 'the call was cut by its signal'

/** What `$.agent.limits` answers. */
export type ModAgentLimits = {
  /** How many agents may run at once: the bound a plugin's spawn meets. */
  concurrent: number
  /** How deep agents nest: one the main conversation starts is at depth 1,
   *  and one at this depth starts none. */
  depth: number
  isBackgroundEnabled: boolean
}

/** How many of a session's agents may run when a plugin spawns another. */
export const MOD_AGENT_CONCURRENT_LIMIT = 20

/** `$.agent.wait(agentId)`'s argument, checked. */
export function modAgentWaitArgsOf(value: unknown): { agentId: string } {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError('$.agent.wait(agentId): agentId must be a non-empty string')
  }
  return { agentId: value }
}

const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const APPROVAL_MODE_IDS = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']

/** What `$.agent.register` takes, checked. The fields the declaration names;
 *  any other rides into the definition untouched ("any other field of an
 *  agent definition"). */
export type ModAgentSpec = {
  name: string
  description: string
  prompt: string
  tools?: string[]
  disallowedTools?: string[]
  model?: string
  effort?: string | number
  permissionMode?: string
  mcpServers?: Array<string | Record<string, unknown>>
  hooks?: Record<string, unknown>
  maxTurns?: number
  skills?: string[]
  [key: string]: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringList(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item !== '')) {
    throw new TypeError(`$.agent.register: ${field} must be a list of names`)
  }
  return [...(value as string[])]
}

/** The checked spec: each refusal names the field. */
export function modAgentSpecOf(value: unknown): ModAgentSpec {
  if (!isRecord(value)) throw new TypeError('$.agent.register(spec): spec must be { name, description, prompt, … }')
  const { name, description, prompt, tools, disallowedTools, model, effort, permissionMode, mcpServers, hooks, maxTurns, skills, ...rest } = value
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new TypeError('$.agent.register: name must be letters, digits, "_" or "-", up to 64')
  }
  if (typeof description !== 'string' || description.trim() === '') {
    throw new TypeError('$.agent.register: description must be a non-empty string')
  }
  if (typeof prompt !== 'string' || prompt.trim() === '') {
    throw new TypeError('$.agent.register: prompt must be a non-empty string')
  }
  if (model !== undefined && (typeof model !== 'string' || model === '')) throw new TypeError('$.agent.register: model must be an alias or id')
  if (effort !== undefined && !(typeof effort === 'number' && Number.isInteger(effort) && effort > 0) && !EFFORTS.includes(effort as string)) {
    throw new TypeError(`$.agent.register: effort must be one of ${EFFORTS.join(', ')} or an integer budget`)
  }
  if (permissionMode !== undefined && !APPROVAL_MODE_IDS.includes(permissionMode as string)) {
    throw new TypeError(`$.agent.register: permissionMode must be one of ${APPROVAL_MODE_IDS.join(', ')}`)
  }
  if (mcpServers !== undefined && (!Array.isArray(mcpServers) || !mcpServers.every(s => typeof s === 'string' || isRecord(s)))) {
    throw new TypeError('$.agent.register: mcpServers must be a list of server names or configs')
  }
  if (hooks !== undefined && !isRecord(hooks)) throw new TypeError('$.agent.register: hooks must be an object in settings.json\'s shape')
  if (maxTurns !== undefined && !(typeof maxTurns === 'number' && Number.isInteger(maxTurns) && maxTurns > 0)) {
    throw new TypeError('$.agent.register: maxTurns must be a positive integer')
  }
  const toolList = stringList(tools, 'tools')
  const denied = stringList(disallowedTools, 'disallowedTools')
  const skillList = stringList(skills, 'skills')
  return {
    ...rest,
    name,
    description,
    prompt,
    ...(toolList ? { tools: toolList } : {}),
    ...(denied ? { disallowedTools: denied } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort: effort as string | number } : {}),
    ...(permissionMode !== undefined ? { permissionMode: permissionMode as string } : {}),
    ...(mcpServers !== undefined ? { mcpServers: [...(mcpServers as Array<string | Record<string, unknown>>)] } : {}),
    ...(hooks !== undefined ? { hooks: { ...(hooks as Record<string, unknown>) } } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(skillList ? { skills: skillList } : {}),
  }
}

/** The type's full name: `<plugin>:<name>`, "as a plugin's agent file
 *  `agents/<name>.md` names one". */
export function modAgentFullName(plugin: string, name: string): string {
  return `${plugin}:${name}`
}

/** A definition the Agent tool dispatches; `modPlugin` marks it for `forget`. */
export type ModRegisteredAgent = AgentDefinitionFull & { readonly modPlugin: string }

export function isModRegisteredAgent(agent: { modPlugin?: unknown; [key: string]: unknown }): agent is ModRegisteredAgent {
  return typeof agent.modPlugin === 'string'
}

export function buildModAgentDefinition(plugin: string, spec: ModAgentSpec): ModRegisteredAgent {
  const { name, description, prompt, tools, disallowedTools, model, permissionMode, ...rest } = spec
  const declaredMode = parseDeclaredMode(permissionMode)
  return {
    ...rest,
    ...(declaredMode ? { permissionMode: declaredMode } : {}),
    name: modAgentFullName(plugin, name),
    description,
    systemPrompt: prompt,
    ...(tools ? { tools } : {}),
    ...(disallowedTools ? { disallowedTools } : {}),
    ...(model !== undefined ? { model } : {}),
    source: 'plugin',
    pluginName: plugin,
    modPlugin: plugin,
  }
}

/** The engine's registry of plugin agent types: by full name, replaced on a
 *  second registration. */
export class ModRegisteredAgents {
  private readonly agents = new Map<string, ModRegisteredAgent>()

  constructor(private readonly onChanged: (agents: readonly ModRegisteredAgent[]) => void) {}

  register(spec: ModAgentSpec, plugin: string): string {
    const agent = buildModAgentDefinition(plugin, spec)
    this.agents.set(agent.name, agent)
    this.onChanged(this.list())
    return agent.name
  }

  /** Drops the type `plugin` registered as `name` (the spec's, unprefixed). */
  unregister(name: string, plugin: string): void {
    if (this.agents.delete(modAgentFullName(plugin, name))) this.onChanged(this.list())
  }

  forget(plugin: string): void {
    let changed = false
    for (const [name, agent] of this.agents) {
      if (agent.modPlugin !== plugin) continue
      this.agents.delete(name)
      changed = true
    }
    if (changed) this.onChanged(this.list())
  }

  list(): ModRegisteredAgent[] {
    return [...this.agents.values()]
  }
}

/** What `$.agent.spawn` takes: `prompt`, and the Agent tool's other
 *  parameters as the chain may rewrite them. */
export type ModAgentSpawnArgs = {
  prompt: string
  description?: string
  subagentType?: string
  model?: string
  name?: string
  cwd?: string
  /** `'worktree'`: the subagent works in its own git worktree when the
   *  project is a repository, as the Agent tool's `isolation`. */
  isolation?: 'worktree'
  /** A running `$.task` of the plugin's that the subagent works for: the
   *  task's stop stops it too (`children: 'stop'`). */
  task?: string
}

export function modAgentSpawnArgsOf(value: unknown): ModAgentSpawnArgs {
  if (!isRecord(value) || typeof value.prompt !== 'string' || value.prompt.trim() === '') {
    throw new TypeError('$.agent.spawn(input): input.prompt must be a non-empty string')
  }
  const out: ModAgentSpawnArgs = { prompt: value.prompt }
  for (const field of ['description', 'subagentType', 'model', 'name', 'cwd'] as const) {
    const given = value[field]
    if (given === undefined) continue
    if (typeof given !== 'string' || given === '') throw new TypeError(`$.agent.spawn: input.${field} must be a string`)
    out[field] = given
  }
  if (value.isolation !== undefined) {
    if (value.isolation !== 'worktree') throw new TypeError("$.agent.spawn: input.isolation must be 'worktree'")
    out.isolation = 'worktree'
  }
  if (value.task !== undefined) {
    if (typeof value.task !== 'string' || value.task === '') throw new TypeError('$.agent.spawn: input.task must be a task id')
    out.task = value.task
  }
  return out
}

/** The Agent tool's input for a plugin's spawn: in the background, so the
 *  call resolves once the subagent started; its answer comes through
 *  `$.agent.wait` or `agent.report`. A `description` the plugin left out
 *  is the prompt's first words. */
export function agentToolInputOf(args: ModAgentSpawnArgs): Record<string, unknown> {
  const description = args.description ?? args.prompt.trim().split(/\s+/).slice(0, 5).join(' ')
  return {
    tool: 'Agent',
    prompt: args.prompt,
    description,
    ...(args.subagentType !== undefined ? { subagent_type: args.subagentType } : {}),
    ...(args.model !== undefined ? { model: args.model } : {}),
    ...(args.isolation !== undefined ? { isolation: args.isolation } : {}),
    run_in_background: true,
  }
}

/** The tool's text when the Agent tool refused to start: "Agent could not
 *  start: <reason>" (an `agent.spawn` deny, a type not offered, a route
 *  error), else undefined. */
export function denialOfLaunch(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined
  const match = /^Agent could not start: (.*)$/s.exec(text.trim())
  return match?.[1]?.trim()
}

/** `AgentInfo` as the declaration spells it. */
export type ModAgentInfo = {
  id: string
  description: string
  type: string
  status: string
  parentId?: string
  spawnedBy?: string
  name?: string
}

/** A controller row as `$.agent.list` answers it: the engine's statuses
 *  spelled as the declaration's (`success` → `completed`, `error` →
 *  `failed`, `stopped` → `killed`). */
export function agentInfoOf(entry: SubAgentListEntry, spawnedBy?: string): ModAgentInfo {
  const status = agentStatusOf(entry.status)
  return {
    id: entry.sessionId,
    description: entry.description,
    type: entry.agentType ?? 'general-purpose',
    status,
    ...(spawnedBy !== undefined ? { spawnedBy } : {}),
  }
}

/** The controller rows `$.agent.list` answers: sub-agents only, never a
 *  background shell or script listed beside them. */
export function agentInfosOf(entries: readonly SubAgentListEntry[]): ModAgentInfo[] {
  return agentRowsOf(entries).map(entry => agentInfoOf(entry))
}

/** The sub-agent rows of a controller list; a row with no `kind` is one. */
export function agentRowsOf(entries: readonly SubAgentListEntry[]): SubAgentListEntry[] {
  return entries.filter(entry => (entry.kind ?? 'agent') === 'agent')
}
