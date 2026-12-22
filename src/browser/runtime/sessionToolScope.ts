import {
  getToolsForHostManifestOrPreset,
  type HostManifestToolOptions,
} from '../../toolkit/toolRegistry'
import { isToolGroup } from '../../toolkit/builtin/toolGroups'
import { withTeammateSharedTaskTools } from '../../toolkit/builtin/team/teammateTaskTools'
import { filterSubAgentTools } from '../../agents/subAgentToolScope'
import {
  applyTemplateToolAllowlist,
  type getTemplate,
  type resolveDeferrableSkills,
} from '../../prompting/templateRegistry'
import type { BrowserRuntimeOptions } from './AgentRuntimeState'

/**
 * Apply a sub-agent's tool scope to the fully-built tool set via `filterSubAgentTools`, which also strips
 * the plan tools. For the MAIN session (`isSubAgent` false) a strict no-op: it owns plan mode.
 */
export function applySubAgentToolScope<T extends { name: string; aliases?: string[] }>(
  tools: T[],
  allow: string[] | undefined,
  disallow: string[] | undefined,
  isSubAgent: boolean,
): T[] {
  if (!isSubAgent) {
    return tools
  }
  return filterSubAgentTools(tools, allow, disallow)
}

/**
 * The session's base tools: the host's tool list, narrowed by the template `tools:` allowlist, plus a
 * teammate's shared task tools. Called synchronously after the deferrable-skill registration.
 */
export function resolveSessionBaseTools({
  resolvedOptions,
  effectiveToolPreset,
  runtimeConfig,
  shellSandbox,
  shellGuardEnabled,
  deferrableSkills,
  sessionTemplate,
}: {
  resolvedOptions: Pick<BrowserRuntimeOptions, 'hostManifest'>
  effectiveToolPreset: Parameters<typeof getToolsForHostManifestOrPreset>[1]
  runtimeConfig: HostManifestToolOptions['runtimeConfig']
  shellSandbox: HostManifestToolOptions['shellSandbox']
  shellGuardEnabled: HostManifestToolOptions['shellGuardEnabled']
  deferrableSkills: ReturnType<typeof resolveDeferrableSkills>
  sessionTemplate: ReturnType<typeof getTemplate>
}) {
  const discoveredTools = getToolsForHostManifestOrPreset(
    resolvedOptions.hostManifest,
    effectiveToolPreset,
    { runtimeConfig, shellSandbox, shellGuardEnabled },
  )
  // The template `tools:` allowlist narrows to the eager-visible tools (absent ⇒ full set). Also
  // kept: tools of deferred skills, of deferred groups, and of skills loaded via `tools:`; the
  // deferral gate hides deferred and sealed ones. Same resolved unit set as the registry.
  const deferrableSkillNames = new Set(deferrableSkills.map(s => s.name))
  const deferredGroupToolNames = new Set<string>()
  for (const unit of deferrableSkills) {
    if (unit.toolNames) for (const t of unit.toolNames) deferredGroupToolNames.add(t)
  }
  const loadedSkillNames = new Set(
    (sessionTemplate?.config.tools ?? []).filter(n => !isToolGroup(n)),
  )
  const keptSkillNames = new Set([...deferrableSkillNames, ...loadedSkillNames])
  const keptPastAllowlist = (tool: (typeof discoveredTools)[number]): boolean =>
    (typeof tool.skill === 'string' && keptSkillNames.has(tool.skill)) ||
    deferredGroupToolNames.has(tool.name)
  const allowlistedTools = applyTemplateToolAllowlist(discoveredTools, sessionTemplate?.config, keptPastAllowlist)
  // A TEAMMATE takes part in the team's shared task list whatever its type —
  // an untrusted child runs `safe_code`, whose allowlist (no `agent-teams`)
  // would drop TaskCreate / TaskUpdate / TaskList, and with them the one
  // coordination surface every teammate has (claim, complete, check for
  // the next). These three are registry operations: no filesystem, no
  // execution, no network, so they widen nothing the boundary closes. What
  // is NOT added is SendMessage / Shutdown / SpawnTeammate — the untrusted
  // child's only channel upward stays the end-of-turn report (F-20).
  const isTeammateRuntime =
    (resolvedOptions as { isTeammate?: boolean }).isTeammate === true
  const baseTools = isTeammateRuntime
    ? withTeammateSharedTaskTools(allowlistedTools, discoveredTools)
    : allowlistedTools
  return { discoveredTools, keptPastAllowlist, baseTools }
}
