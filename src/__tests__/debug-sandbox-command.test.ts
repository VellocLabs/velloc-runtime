import { afterEach, describe, expect, it, vi } from 'vitest'
import { BrowserRuntimeConfig } from '../config/BrowserRuntimeConfig'
import type { BrowserHostBridge } from '../browser/bridge/BrowserHostBridge'
import type { Message } from '../runtime/RuntimeTypes'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { processUserInput } from '../input/submitUserInput'
import { parseDebugSandboxSubcommand } from '../input/debugSandboxCommand'
import type { ConfinementChoice } from '../shellSandbox/confinementShape'
import { configureShellSandboxService } from '../shellSandbox/shellSandboxHolder'
import { ShellSandboxService } from '../shellSandbox/ShellSandboxService'

const NO_CHANGE = { reason: '', systemError: 0, changed: false, objectsDone: 0, objectsFailed: 0, failedObjects: [] }
const runtimeConfig = new BrowserRuntimeConfig()

function context(): ToolCallContext {
  const ctx = createNoopToolUseContext({
    tools: [],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState: createEmptyAppState(),
    setAppState: () => {},
    sessionId: 'sess',
    cwd: '/w',
    projectRoot: '/proj/root',
    commands: [],
  })
  ctx.messages = []
  return ctx
}

function run(input: string) {
  return processUserInput(
    { input, context: context() },
    {
      hostBridge: {} as unknown as BrowserHostBridge,
      runtimeConfig,
      supportedSlashCommands: ['help'],
      settingsHomeDir: '/home/u',
    },
  )
}

function reportOf(out: { messages: Message[] }): string {
  return (out.messages[1] as unknown as { message: string }).message
}

/** A loaded service with the setting `enabled`, recording what it saves and asks of the host. */
async function install(enabled: boolean) {
  const saved: boolean[] = []
  const choices: ConfinementChoice[] = []
  const revoke = vi.fn(async () => ({ ...NO_CHANGE, ready: false }))
  const prepare = vi.fn(async () => ({ ...NO_CHANGE, ready: true }))
  const service = new ShellSandboxService({
    host: {
      backend: async () => ({
        id: 'test-backend',
        available: true,
        unavailableReason: '',
        levels: ['workspace-write'],
        unsupportedShells: [],
        enforcement: 'partial',
        confines: { writes: true, reads: false, network: false },
        preparation: 'persistent',
        gaps: [],
        denialSignatures: [],
        modelNotes: [],
        tempVariables: [],
        shapes: ['fence', 'relaxed', 'strict'],
        defaultShape: 'fence',
        options: ['deny-local-low'],
      }) as never,
      readiness: async () => ({ prepared: false }),
      revoke,
      prepare,
      cancelPrepare: async () => {},
    },
    readEnabled: async () => enabled,
    writeEnabled: async next => { saved.push(next) },
    readChoice: async () => ({ shape: 'fence', options: ['deny-local-low'] }),
    writeChoice: async choice => { choices.push(choice) },
  })
  await service.load()
  configureShellSandboxService(service)
  return { service, saved, choices, revoke, prepare }
}

afterEach(() => configureShellSandboxService(null))

describe('/debug sandbox', () => {
  it('parses its subcommands and leaves anything else to the debug skill', () => {
    expect(parseDebugSandboxSubcommand('')).toEqual({ kind: 'status' })
    expect(parseDebugSandboxSubcommand(' off ')).toEqual({ kind: 'set', enabled: false })
    expect(parseDebugSandboxSubcommand('revoke "C:\\my project"')).toEqual({ kind: 'revoke', folder: 'C:\\my project' })
    expect(parseDebugSandboxSubcommand('prepare D:\\w')).toEqual({ kind: 'prepare', folder: 'D:\\w' })
    expect(parseDebugSandboxSubcommand('shape strict')).toEqual({ kind: 'shape', shape: 'strict' })
    expect(parseDebugSandboxSubcommand('option deny-local-low off')).toEqual({ kind: 'option', option: 'deny-local-low', on: false })
    expect(parseDebugSandboxSubcommand('is broken again')).toBeUndefined()
    expect(parseDebugSandboxSubcommand('revoke ""')).toBeUndefined()
  })

  it('reports the switch, the shape and the folders this run knows', async () => {
    const { service } = await install(false)
    service.revoke('C:\\p')
    const out = await run('/debug sandbox')
    expect(out.shouldQuery).toBe(false)
    const report = reportOf(out)
    expect(report).toContain('**Switch:** off')
    expect(report).toContain('**Shape:** fence (options: deny-local-low)')
    expect(report).toContain('`C:\\p`')
  })

  it('switches the sandbox on and off through the service, which saves the setting', async () => {
    const { service, saved } = await install(false)
    expect(reportOf(await run('/debug sandbox on'))).toContain('switched on')
    expect(service.isEnabled()).toBe(true)
    expect(reportOf(await run('/debug sandbox off'))).toContain('switched off')
    expect(service.isEnabled()).toBe(false)
    expect(saved).toEqual([true, false])
  })

  it('revokes and prepares any folder it is given, listed or not', async () => {
    const { revoke, prepare } = await install(false)
    expect(reportOf(await run('/debug sandbox revoke C:\\Users\\u\\.local\\bin'))).toContain('Revoking')
    await vi.waitFor(() => expect(revoke).toHaveBeenCalled())
    expect(JSON.stringify(revoke.mock.calls[0])).toContain('.local')
    expect(reportOf(await run('/debug sandbox prepare D:\\w'))).toContain('Preparing')
    await vi.waitFor(() => expect(prepare).toHaveBeenCalled())
  })

  it('changes the shape and an option, keeping the other half of the choice', async () => {
    const { choices } = await install(true)
    await run('/debug sandbox shape strict')
    await run('/debug sandbox option deny-local-low off')
    expect(choices).toEqual([
      { shape: 'strict', options: ['deny-local-low'] },
      { shape: 'strict', options: [] },
    ])
    expect(reportOf(await run('/debug sandbox shape wide'))).toContain('Unknown shape')
    expect(choices).toHaveLength(2)
  })

  it('refuses a folder that is not an absolute path, and asks the host nothing', async () => {
    const { revoke, prepare } = await install(false)
    expect(reportOf(await run('/debug sandbox revoke src'))).toContain('is not an absolute folder path')
    expect(reportOf(await run('/debug sandbox prepare .'))).toContain('is not an absolute folder path')
    expect(reportOf(await run('/debug sandbox revoke \\\\server\\share\\p'))).toContain('Revoking')
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(1))
    expect(prepare).not.toHaveBeenCalled()
  })

  it('says so when the runtime has no sandbox', async () => {
    expect(reportOf(await run('/debug sandbox on'))).toContain('unavailable')
  })

  it('shows the switch in /debug status', async () => {
    await install(true)
    expect(reportOf(await run('/debug status'))).toContain('**shell sandbox:** ON')
  })
})
