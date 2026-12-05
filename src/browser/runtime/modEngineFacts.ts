/**
 * The engine's facts a session's mods read under `{ plugin: "engine" }`
 * (F-25): the permission mode, the rules and added directories, the MCP
 * servers, and the plugins the slot loaded. `focus` is not known to the
 * runtime (the window is the page's) and reads `undefined`.
 */

import type { ModEngineStateHost, ModEngineStateValues, EngineRule, EngineStateKey } from '../../mods/modEngineState'
import type { ModState } from '../../mods/modRuntimeContract'
import type { McpServerOriginSources } from '../../mcp/serverOrigin'
import { mcpServerOrigin } from '../../mcp/serverOrigin'
import type { LiveServerLink } from '../../mcp/types'
import type { WorkingState } from '../../runtime/RuntimeTypes'

type PermissionRules = WorkingState['permissionRules']

export type ModEngineFactsInput = {
  permissionRules: () => PermissionRules
  /** The session's MCP pool; absent where the session offers no MCP. */
  servers?: {
    list: () => readonly Pick<LiveServerLink, 'name' | 'nativeServerId' | 'status'>[]
    origins: McpServerOriginSources
  }
  /** The plugins the slot selects its mods from, and how each module stands. */
  plugins: () => ReadonlyArray<{ name: string; source?: string }>
  statuses: () => readonly Pick<ModState, 'plugin' | 'state'>[]
  /** Each listener is told when any fact may have changed. */
  watch: (listener: () => void) => () => void
}

const BEHAVIORS = [
  ['allow', 'allowRuleBook'],
  ['deny', 'denyRuleBook'],
  ['ask', 'askRuleBook'],
] as const

export function rulesOf(rules: PermissionRules): NonNullable<ModEngineStateValues['rules']> {
  const out: EngineRule[] = []
  for (const [behavior, book] of BEHAVIORS) {
    for (const [source, list] of Object.entries(rules[book] ?? {})) {
      for (const rule of list) out.push({ behavior, rule, source })
    }
  }
  // Rules added during the session (always-allow, a session rule) live in the
  // flat list alone; they are the session's own.
  for (const behavior of BEHAVIORS) {
    for (const rule of rules.ruleLists?.[behavior[0]] ?? []) {
      if (!out.some(entry => entry.behavior === behavior[0] && entry.rule === rule)) {
        out.push({ behavior: behavior[0], rule, source: 'session' })
      }
    }
  }
  const directories = [...(rules.extraWorkspaceRoots?.values() ?? [])].map(root => ({ path: root.path, source: root.source }))
  return { rules: out, directories }
}

const SERVER_STATES: Record<string, NonNullable<ModEngineStateValues['servers']>[number]['state']> = {
  connecting: 'pending',
  connected: 'connected',
  failed: 'failed',
  'needs-auth': 'needs-auth',
  closed: 'disabled',
}

export function serversOf(input: NonNullable<ModEngineFactsInput['servers']>): NonNullable<ModEngineStateValues['servers']> {
  return input.list().map(link => {
    const origin = mcpServerOrigin(link, input.origins)
    return {
      name: link.name,
      scope: origin.kind === 'settings' ? 'user' : origin.kind,
      state: SERVER_STATES[link.status] ?? 'failed',
    }
  })
}

/** Where a plugin comes from, in the declaration's words. */
export function pluginScopeOf(source: string | undefined): string {
  if (source === undefined) return 'builtin'
  if (source.startsWith('dev:')) return 'session'
  if (source.startsWith('project:')) return 'project'
  return 'user'
}

const FAILED_STATES = new Set<ModState['state']>(['refused', 'failed', 'crashed', 'dead'])

export function pluginsOf(input: Pick<ModEngineFactsInput, 'plugins' | 'statuses'>): NonNullable<ModEngineStateValues['plugins']> {
  const statuses = input.statuses()
  const failed = new Set(statuses.filter(status => FAILED_STATES.has(status.state)).map(status => status.plugin))
  const listed = input.plugins()
  const names = new Set(listed.map(plugin => plugin.name))
  // A built-in mod is selected from the registry, not from the plugin list.
  const builtins = [...new Set(statuses.map(status => status.plugin))].filter(name => !names.has(name))
  return [
    ...listed.map(plugin => ({ name: plugin.name, source: plugin.source })),
    ...builtins.map(name => ({ name, source: undefined })),
  ].map(plugin => ({
    name: plugin.name,
    scope: pluginScopeOf(plugin.source),
    state: failed.has(plugin.name) ? ('failed' as const) : ('enabled' as const),
  }))
}

export function createModEngineFacts(input: ModEngineFactsInput): ModEngineStateHost {
  return {
    read(key: EngineStateKey): unknown {
      switch (key) {
        case 'mode':
          return String(input.permissionRules().mode)
        case 'rules':
          return rulesOf(input.permissionRules())
        case 'servers':
          return input.servers ? serversOf(input.servers) : undefined
        case 'plugins':
          return pluginsOf(input)
        case 'focus':
          return undefined
      }
    },
    watch: input.watch,
  }
}
