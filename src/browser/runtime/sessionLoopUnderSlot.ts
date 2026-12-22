import type { ConversationEngine } from '../../engine/conversationEngine'
import { modToolsInScope, type SessionMcpScope } from '../../mcp/sessionMcpScope'
import {
  registerAgentCallRunner,
  modSlotToolsFor,
  onModSlotToolsChanged,
  undoWhenScopeEnds,
  type AgentLoopMods,
} from '../../mods/modSlotRegistry'
import { keepDisposedModTools, type ModRegisteredTool } from '../../mods/modRegisteredTools'
import type { CreateBrowserRuntimeOptions } from './createAgentRuntimeOptions'
import { applySubAgentToolScope } from './sessionToolScope'

/** After the engine exists: a loop under a mod slot takes the slot's agent calls and registered tools (F-25). */
export function wireLoopUnderSlot({
  engine,
  agentLoopMods,
  allowsMcp,
  mcpScope,
  resolvedSessionId,
  subAgentScope,
  options,
}: {
  engine: Pick<ConversationEngine, 'modTools' | 'inheritModTools'>
  agentLoopMods: AgentLoopMods | undefined
  allowsMcp: boolean
  mcpScope: SessionMcpScope | undefined
  resolvedSessionId: string
  subAgentScope: {
    subAgentAllowTools?: string[]
    subAgentDisallowTools?: string[]
    isSubAgent?: boolean
    forkExactTools?: boolean
  }
  options: Pick<CreateBrowserRuntimeOptions, 'runtimeScopeSignal'>
}): void {
  // A loop under a slot answers the slot's `$.agent.call` made as it, on
  // its own tool path.
  if (agentLoopMods) {
    undoWhenScopeEnds(
      registerAgentCallRunner(agentLoopMods.agentId, resolvedSessionId, async (args, raise) =>
        engine.modTools.callAsAgent
          ? engine.modTools.callAsAgent(args, raise)
          : { deny: 'this agent makes no tool call for a plugin' },
      ),
      options.runtimeScopeSignal,
    )
  }
  // A loop under a slot lists the tools the slot's mods registered, scoped
  // as its own tools are (none for a type that takes no MCP tools, its
  // owner's for a plugin-scoped type); its call of one is the slot's
  // `tool.call` (F-25).
  if (agentLoopMods && allowsMcp) {
    let held: readonly ModRegisteredTool[] = []
    const inheritSlotTools = () => {
      // A tool whose registration was disposed stays with a loop that had it.
      held = keepDisposedModTools(held, modSlotToolsFor(resolvedSessionId))
      const registered = modToolsInScope(held, mcpScope)
      engine.inheritModTools(
        subAgentScope.forkExactTools
          ? registered
          : applySubAgentToolScope(
              registered,
              subAgentScope.subAgentAllowTools,
              subAgentScope.subAgentDisallowTools,
              subAgentScope.isSubAgent === true,
            ),
      )
    }
    inheritSlotTools()
    undoWhenScopeEnds(onModSlotToolsChanged(inheritSlotTools), options.runtimeScopeSignal)
  }
}
