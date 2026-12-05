/**
 * `$.tool.register` (F-25): an ordinary engine tool `mcp__<plugin>__<name>`,
 * permission-checked as an MCP tool. The plugin serves it from a `tool.run` hook
 * on its name, behind the permission flow, or from a `tool.call` hook, ahead of
 * it; core fails ("a call no hook answers fails"). Unloading the plugin takes its
 * tools with it.
 */

import { declareTool, type ToolContract, type ToolArgsJsonShape } from '../toolkit/toolContract'
import { traceLine } from '../utils/debugLog'

export const MOD_TOOL_NAME_PREFIX = 'mcp__'
const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/** What `$.tool.register` takes, checked: `inputSchema` filled in,
 *  `isDeferred` as the plugin gave it. */
export type ModToolSpec = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** `true` waits behind ToolSearch, `false` is listed in front; left out,
   *  behind ToolSearch, as an MCP server's tool. */
  isDeferred?: boolean
} & ModToolTraits

/**
 * Fixed facts a plugin declares about its tool. Declared, not proven:
 * the permission flow ignores them. `isConcurrencySafe` lets the tool's calls
 * run beside others in one batch; the texts are one line each.
 */
export type ModToolTraits = {
  isReadOnly?: true
  isConcurrencySafe?: true
  isDestructive?: true
  runsCode?: true
  searchHint?: string
  whenToUse?: string
  title?: string
}

const FLAG_TRAITS = ['isReadOnly', 'isConcurrencySafe', 'isDestructive', 'runsCode'] as const
const TEXT_TRAITS = ['searchHint', 'whenToUse', 'title'] as const
/** The longest one-line trait text kept. */
export const MOD_TOOL_TRAIT_TEXT_MAX = 200

/**
 * The well-formed traits of a spec. A bad one is dropped and `dropped` is
 * told why, and registration goes on. `isReadOnly` contradicts
 * `isDestructive` and `runsCode`: beside either, it is removed.
 */
export function modToolTraitsOf(value: Record<string, unknown>, dropped: (field: string, why: string) => void): ModToolTraits {
  const traits: ModToolTraits = {}
  for (const field of FLAG_TRAITS) {
    if (value[field] === undefined) continue
    if (value[field] === true) traits[field] = true
    else dropped(field, 'it must be true or left out')
  }
  if (traits.isReadOnly && (traits.isDestructive || traits.runsCode)) {
    delete traits.isReadOnly
    dropped('isReadOnly', 'a read-only tool is neither destructive nor runs code')
  }
  for (const field of TEXT_TRAITS) {
    const text = value[field]
    if (text === undefined) continue
    if (typeof text !== 'string' || text.trim() === '' || /[\r\n]/.test(text) || text.length > MOD_TOOL_TRAIT_TEXT_MAX) {
      dropped(field, `it must be one line of text, up to ${MOD_TOOL_TRAIT_TEXT_MAX} characters`)
      continue
    }
    traits[field] = text.trim()
  }
  return traits
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The checked spec: each refusal names the field. A malformed trait is
 *  not a refusal: `traceLine` notes it and the spec omits it. */
export function modToolSpecOf(value: unknown): ModToolSpec {
  if (!isRecord(value)) {
    throw new TypeError('$.tool.register(tool): tool must be { name, description, inputSchema?, isDeferred? }')
  }
  const { name, description, inputSchema, isDeferred } = value
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new TypeError('$.tool.register: name must be letters, digits, "_" or "-", up to 64')
  }
  if (typeof description !== 'string' || description.trim() === '') {
    throw new TypeError('$.tool.register: description must be a non-empty string')
  }
  if (inputSchema !== undefined && (!isRecord(inputSchema) || (inputSchema.type !== undefined && inputSchema.type !== 'object'))) {
    throw new TypeError('$.tool.register: inputSchema must be a JSON schema object of type "object"')
  }
  if (isDeferred !== undefined && typeof isDeferred !== 'boolean') {
    throw new TypeError('$.tool.register: isDeferred must be true, false or left out')
  }
  return {
    name,
    description: description.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, (half, lead: string) =>
      half.length === 1 ? '�' : `${lead}�`,
    ),
    inputSchema: inputSchema !== undefined ? { ...inputSchema, type: 'object' } : { type: 'object' },
    ...(isDeferred !== undefined ? { isDeferred } : {}),
    ...modToolTraitsOf(value, (field, why) =>
      traceLine(`mods: $.tool.register(${name}): ${field} is dropped: ${why}`, { level: 'debug' }),
    ),
  }
}

/** Whether a registered tool waits behind ToolSearch: unless it said `false`. */
export function isModToolDeferred(spec: Pick<ModToolSpec, 'isDeferred'>): boolean {
  return spec.isDeferred !== false
}

/** The name the model calls: `mcp__<plugin>__<name>`. */
export function modToolFullName(plugin: string, name: string): string {
  return `${MOD_TOOL_NAME_PREFIX}${plugin}__${name}`
}

/** A tool the engine lists for a plugin: the spec's description and schema,
 *  a core that fails ("a call no hook answers fails"). `modPlugin` marks it
 *  for `forget`; `modTraits` is what the plugin said of it. */
export type ModRegisteredTool = ToolContract & {
  readonly modPlugin: string
  readonly modDeferred: boolean
  readonly modTraits: ModToolTraits
}

export function isModRegisteredTool(tool: ToolContract): tool is ModRegisteredTool {
  return typeof (tool as { modPlugin?: unknown }).modPlugin === 'string'
}

export function noHookAnsweredText(plugin: string, fullName: string): string {
  return `${fullName} was called but no hook of ${plugin} answered it, at tool.run or at tool.call: the plugin registered the tool and must serve it with a tool.run hook on { tool: "${fullName}" }`
}

export function buildModTool(plugin: string, spec: ModToolSpec): ModRegisteredTool {
  const fullName = modToolFullName(plugin, spec.name)
  const tool = declareTool({
    name: fullName,
    // Named and permission-matched as an MCP tool is (`mcp__<plugin>` rules);
    // no `skill`: its deferral unit is its own name (`modDeferred`); no
    // `mcpInfo`: there is no server.
    fromMcpServer: true,
    argsSchema: spec.inputSchema as ToolArgsJsonShape,
    description: async () => spec.description,
    parallelSafe: () => spec.isConcurrencySafe === true,
    // A plugin's word is no proof: the permission flow reads every call as one that may write.
    readsOnly: () => false,
    async call() {
      // Core: the plugin's hook answered above, or nothing did. An error
      // result, as a tool that failed, so the model reads why.
      return { data: { error: noHookAnsweredText(plugin, fullName), isError: true }, isError: true }
    },
  }) as unknown as ToolContract
  const { isReadOnly, isConcurrencySafe, isDestructive, runsCode, searchHint, whenToUse, title } = spec
  const modTraits: ModToolTraits = JSON.parse(
    JSON.stringify({ isReadOnly, isConcurrencySafe, isDestructive, runsCode, searchHint, whenToUse, title }),
  )
  return Object.assign(tool, { modPlugin: plugin, modDeferred: isModToolDeferred(spec), modTraits })
}

const disposedTools = new WeakSet<ModRegisteredTool>()

/** Whether `tool` left the list by its registration's `dispose()`, not with its plugin. */
export function wasModToolDisposed(tool: ModRegisteredTool): boolean {
  return disposedTools.has(tool)
}

/**
 * What a loop under a slot lists after the slot's tools changed: `listed`,
 * and each tool the loop `had` that was disposed since and whose name is not
 * listed again.
 */
export function keepDisposedModTools(
  had: readonly ModRegisteredTool[],
  listed: readonly ModRegisteredTool[],
): ModRegisteredTool[] {
  const names = new Set(listed.map(tool => tool.name))
  return [...listed, ...had.filter(tool => wasModToolDisposed(tool) && !names.has(tool.name))]
}

/** The engine's registry: by full name, replaced on a second registration. */
export class ModRegisteredTools {
  private readonly tools = new Map<string, ModRegisteredTool>()

  constructor(private readonly onChanged: (tools: readonly ModRegisteredTool[]) => void) {}

  /** Registers `spec` for `plugin`; the full name. A name registered again
   *  is replaced. */
  register(spec: ModToolSpec, plugin: string): string {
    const tool = buildModTool(plugin, spec)
    this.tools.set(tool.name, tool)
    this.onChanged(this.list())
    return tool.name
  }

  /** Drops the tool `plugin` registered as `name` (the spec's, unprefixed).
   *  A loop that already lists it keeps it (`wasModToolDisposed`). */
  unregister(name: string, plugin: string): void {
    const fullName = modToolFullName(plugin, name)
    const tool = this.tools.get(fullName)
    if (!tool) return
    disposedTools.add(tool)
    this.tools.delete(fullName)
    this.onChanged(this.list())
  }

  /** Drops every tool `plugin` registered. */
  forget(plugin: string): void {
    let changed = false
    for (const [name, tool] of this.tools) {
      if (tool.modPlugin !== plugin) continue
      this.tools.delete(name)
      changed = true
    }
    if (changed) this.onChanged(this.list())
  }

  list(): ModRegisteredTool[] {
    return [...this.tools.values()]
  }
}
