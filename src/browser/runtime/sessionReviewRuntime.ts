import type { ReviewRuntimeDependencies } from '../../codeReview/runtime'
import { getMcpHost } from '../../mcp/mcpHost'
import { createNativePrimitives } from '../bridge/nativePrimitives'
import type { BrowserRuntimeCoreState, BrowserRuntimeOptions } from './AgentRuntimeState'
import type { CreateBrowserRuntimeOptions } from './createAgentRuntimeOptions'

/**
 * The engine's code-review dependencies: argv spawns through the MCP host's transport when one is
 * registered, the bridge's HTTP and secrets, and atomic writes through the bridge `fs`.
 */
export function buildSessionReviewRuntime({
  coreState,
  resolvedOptions,
  options,
}: {
  coreState: Pick<BrowserRuntimeCoreState, 'options' | 'runtimeConfig' | 'hostBridge' | 'promptContextProvider'>
  resolvedOptions: Pick<BrowserRuntimeOptions, 'hostManifest'>
  options: Pick<CreateBrowserRuntimeOptions, 'bridgeTransport'>
}): ReviewRuntimeDependencies {
  return { sessionLevel: () => coreState.options.userSpecifiedThinkingTier, spawnArgv: (spec, handlers) => {
      const host = getMcpHost()
      const primitives = host ? createNativePrimitives({ transport: host.transport,
        createRequestId: () => coreState.runtimeConfig.createUUID(), manifest: host.manifest ?? resolvedOptions.hostManifest,
      }) : coreState.hostBridge.primitives
      return primitives.shell.spawnArgvStream(spec, handlers)
    }, httpRequest: coreState.hostBridge.network.httpRequest,
      platformSecret: async origin => {
        const secrets = await coreState.hostBridge.primitives.secrets.listNames('mcp')
        const matching = secrets.filter(secret => secret.origin === origin)
        return matching.length === 1 ? { name: matching[0]!.name, origin } : undefined
      },
      atomicWrite: async (path, content) => {
        const response = await options.bridgeTransport.request({ id: crypto.randomUUID(), route: { namespace: 'nexus', capability: 'fs', action: 'writeFile' }, payload: { path, content: new TextEncoder().encode(content), atomic: true } })
        if (!response.ok) throw new Error(response.error.code)
      }, promptContextProvider: coreState.promptContextProvider }
}
