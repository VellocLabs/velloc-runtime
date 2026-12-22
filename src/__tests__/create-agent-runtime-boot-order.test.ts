/**
 * Boot-order pins for `createBrowserRuntime` (createAgentRuntime.ts), structural because no unit test builds a
 * real runtime: `seedAppStateFromSettings` runs before `loadLocalPromptCommands`, which gets the seeded
 * `appState`; the engine's `sessionStoragePath` reads the caught `settingsHomeDir`, not `settingsHome()` (throws); the snapshot recorder exists before `onUiReady` (F-32).
 */
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  resolve(__dirname, '../browser/runtime/createAgentRuntime.ts'),
  'utf-8',
)

describe('createBrowserRuntime boot order', () => {
  it("an app's agent run (F-40) builds no app surface and keeps only the app-run tools of its scoped set", () => {
    const readAt = source.indexOf("const appAgentRun = (options as { appAgentRun?: string }).appAgentRun")
    const surfaceAt = source.indexOf('const appSurfaceModule = appSession && options.isSubAgent !== true && !appAgentRun ?')
    expect(readAt).toBeGreaterThan(-1)
    expect(surfaceAt).toBeGreaterThan(readAt)
    const scopedAt = source.indexOf('const scopedTools = subAgentScope.forkExactTools')
    const narrowingAt = source.indexOf("const appRunNarrowing = appAgentRun ? (await import('../../mods/app/appRunTools')).appRunTools : undefined")
    const toolsAt = source.indexOf('const tools = appRunNarrowing ? appRunNarrowing(scopedTools) : scopedTools')
    expect(scopedAt).toBeGreaterThan(-1)
    expect(narrowingAt).toBeGreaterThan(scopedAt)
    expect(toolsAt).toBeGreaterThan(narrowingAt)
    const poolAt = source.indexOf('await openSessionMcpPool({')
    expect(poolAt).toBeGreaterThan(readAt)
    expect(source.slice(poolAt, source.indexOf('})', poolAt))).toContain('appAgentRun,')
    const pool = readFileSync(resolve(__dirname, '../browser/runtime/sessionMcpPool.ts'), 'utf-8')
    expect(pool).toContain("const mcpScope = appAgentRun\n    ? (await import('../../mods/app/appRunTools')).appRunMcpScope(templateType)")
  })
  it('binds review argv streams to the direct host event transport before launching', () => {
    expect(source).toContain('reviewRuntime: buildSessionReviewRuntime({ coreState, resolvedOptions, options }),')
    const review = readFileSync(resolve(__dirname, '../browser/runtime/sessionReviewRuntime.ts'), 'utf-8')
    const start = review.indexOf('return { sessionLevel:')
    expect(start).toBeGreaterThan(-1)
    const end = review.indexOf('httpRequest:', start)
    expect(end).toBeGreaterThan(start)
    const spawner = review.slice(start, end)
    const hostAt = spawner.indexOf('getMcpHost()')
    const transportAt = spawner.indexOf('transport: host.transport')
    const launchAt = spawner.indexOf('primitives.shell.spawnArgvStream(spec, handlers)')
    expect(hostAt).toBeGreaterThan(-1)
    expect(transportAt).toBeGreaterThan(hostAt)
    expect(launchAt).toBeGreaterThan(transportAt)
    expect(spawner).toContain('createNativePrimitives(')
    expect(spawner).not.toContain('return coreState.hostBridge.primitives.shell.spawnArgvStream')
  })
  it('seeds appState from settings.json before the boot-time loadLocalPromptCommands, and passes it', () => {
    const seedAt = source.indexOf('await seedAppStateFromSettings(')
    const loadAt = source.indexOf('await loadLocalPromptCommands({')
    expect(seedAt).toBeGreaterThan(-1)
    expect(loadAt).toBeGreaterThan(-1)
    expect(seedAt).toBeLessThan(loadAt)

    // The boot-time call's argument object: from `loadLocalPromptCommands({`
    // to its closing `}))`.
    const callEnd = source.indexOf('}))', loadAt)
    const bootCall = source.slice(loadAt, callEnd)
    expect(bootCall).toMatch(/^\s*appState,\s*$/m)
    expect(bootCall).not.toContain('createInitialBrowserAppState()')
  })

  it("the engine's sessionStoragePath is derived from the caught settingsHomeDir, never a bare settingsHome()", () => {
    const at = source.indexOf('sessionStoragePath: settingsHomeDir')
    expect(at).toBeGreaterThan(-1)
    expect(source).not.toMatch(/sessionStoragePath:\s*settingsHome\(\)/)
    expect(source).not.toContain('projectsHome(settingsHome())')
  })

  it('offers a settings server that connects before the engine exists once the engine is built', () => {
    const guardAt = source.indexOf('if (!mcpEngineReady) return')
    const listenerAt = source.indexOf('mcpPool.onServersAuthorized(offerLaunchedMcpServer)')
    const engineAt = source.indexOf('const engine = new ConversationEngine({')
    const readyAt = source.indexOf('mcpEngineReady = true')
    const catchUpAt = source.indexOf('if (mcpLease) offerLaunchedMcpServer()', readyAt)
    expect(guardAt).toBeGreaterThan(-1)
    expect(listenerAt).toBeGreaterThan(guardAt)
    expect(engineAt).toBeGreaterThan(listenerAt)
    expect(readyAt).toBeGreaterThan(engineAt)
    expect(catchUpAt).toBeGreaterThan(readyAt)
  })

  it('builds the file-snapshot recorder before onUiReady and hands it over, ahead of plugin discovery', () => {
    const recorderAt = source.indexOf('new FileSnapshotRecorder(')
    const uiReadyAt = source.indexOf('options.onUiReady({')
    const pluginsAt = source.indexOf('await loadEffectiveEnabledPlugins(')
    expect(recorderAt).toBeGreaterThan(-1)
    expect(uiReadyAt).toBeGreaterThan(recorderAt)
    expect(pluginsAt).toBeGreaterThan(uiReadyAt)
    const uiReadyCall = source.slice(uiReadyAt, source.indexOf('})', uiReadyAt))
    expect(uiReadyCall).toMatch(/^\s*fileSnapshotRecorder,\s*$/m)
  })
})
