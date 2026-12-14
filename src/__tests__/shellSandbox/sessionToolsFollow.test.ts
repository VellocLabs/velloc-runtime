/**
 * A session's shell tools follow its project's sandbox view (F-44): when the
 * sandbox comes into effect, or stops being in effect, after the session's
 * run-time was built, the next turn lists the shell tools a build would give
 * it now; the turn in flight keeps the list it opened with.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { BridgeWorkspacePrepareResult } from '../../browser/bridge/protocol/confinement'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import type { BrowserHostManifest, HostedToolDefinition } from '../../browser/bridge/protocol/manifest'
import { resetCatalogFigures } from '../../config/nexusModelConfig/catalogFigures'
import { ConversationEngine } from '../../engine/conversationEngine'
import { assembleTurnDependencies } from '../../engine/turn/turnDependencies'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import type { Message, WorkingState } from '../../runtime/RuntimeTypes'
import {
  DefaultRuntimeConfig,
  MemoryConversationStore,
  NoopPlatformCapabilities,
  NoopPromptContextProvider,
  NoopSystemInitEmitter,
  NoopUserInputPipeline,
  createEmptyAppState,
  createMemoryFileStateCache,
} from '../../runtime/testing/noopAdapters'
import { MSG_TYPE_ASSISTANT, ROLE_ASSISTANT } from '../../runtime/VercelModelConstants'
import { shellSandboxAtBuild } from '../../shellSandbox/shellSandboxAtBuild'
import { followSandboxInSessionTools, followShellSandboxView } from '../../shellSandbox/shellSandboxFollow'
import { configureShellSandboxService } from '../../shellSandbox/shellSandboxHolder'
import { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'
import type { ShellSandboxToolView } from '../../toolkit/builtin/host/shellSandboxTools'
import type { ToolContract, ToolContractList } from '../../toolkit/toolContract'
import { getToolsForHostManifest, withSandboxToolsReplaced } from '../../toolkit/toolRegistry'
import { installBuiltinCatalogFigures } from '../_helpers/builtinCatalogFigures'

beforeAll(installBuiltinCatalogFigures)
afterAll(resetCatalogFigures)

const ROOT = 'D:\\work\\project'
const SESSION = 'sess-follow'

const hosted = (name: string, strict = false): HostedToolDefinition => ({
  type: 'function',
  name,
  description: `${name} runs things.`,
  parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  ...(strict
    ? {
        parametersStrict: {
          type: 'object',
          properties: { command: { type: 'string' } },
          required: ['command'],
          additionalProperties: false,
        },
      }
    : {}),
})

const MANIFEST = {
  hostedTools: [hosted('Bash'), hosted('PowerShell', true), hosted('Read')],
  toolNames: [],
} as unknown as BrowserHostManifest

const build = (view: ShellSandboxToolView | undefined): ToolContractList =>
  getToolsForHostManifest(MANIFEST, { shellSandbox: view })

const result = (over: Partial<BridgeWorkspacePrepareResult>): BridgeWorkspacePrepareResult => ({
  ready: true,
  reason: '',
  systemError: 0,
  changed: true,
  objectsDone: 0,
  objectsFailed: 0,
  failedObjects: [],
  ...over,
})

/** A service whose preparations each wait for the test to answer them. */
function install(enabled: boolean) {
  let setting = enabled
  const answers: Array<(answer: BridgeWorkspacePrepareResult) => void> = []
  const service = new ShellSandboxService({
    host: {
      backend: async () =>
        ({
          id: 'test-backend',
          available: true,
          unavailableReason: '',
          levels: ['workspace-write'],
          unsupportedShells: ['bash'],
          enforcement: 'partial',
          confines: { writes: true, reads: false, network: false },
          preparation: 'persistent',
          gaps: [],
          denialSignatures: [],
          modelNotes: [],
          tempVariables: [],
        }) as never,
      readiness: async () => ({ prepared: false }),
      prepare: () => new Promise<BridgeWorkspacePrepareResult>(resolve => answers.push(resolve)),
      revoke: async () => result({}),
      cancelPrepare: async () => {},
    },
    readEnabled: async () => setting,
    writeEnabled: async next => {
      setting = next
    },
    delay: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 30))),
  })
  configureShellSandboxService(service)
  setHostPrimitives([EXEC_CONFINEMENT_PRIMITIVE])
  /** Answers the preparation the host was asked for, once it was, and lets the service take the answer in. */
  const answer = async (over: Partial<BridgeWorkspacePrepareResult>): Promise<void> => {
    for (let tick = 0; tick < 50 && answers.length === 0; tick++) await settle()
    const next = answers.shift()
    if (!next) throw new Error('no preparation was asked for')
    next(result(over))
    await settle()
  }
  return { service, answer }
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

/** The scopes of the run-times a test built; ended after it. */
const scopes: AbortController[] = []

function newScope(): AbortSignal {
  const scope = new AbortController()
  scopes.push(scope)
  return scope.signal
}

afterEach(() => {
  for (const scope of scopes.splice(0)) scope.abort()
  configureShellSandboxService(null)
  setHostPrimitives(undefined)
})

/** The host tools a request listed, and whether PowerShell carried both escalation arguments. */
type Seen = { names: string[]; escalation: boolean }

const seenOf = (tools: readonly ToolContract[]): Seen => {
  const properties =
    (tools.find(tool => tool.name === 'PowerShell') as { argsSchema?: { properties?: object } } | undefined)?.argsSchema
      ?.properties ?? {}
  return {
    names: tools.map(tool => tool.name).filter(name => ['Bash', 'PowerShell', 'Read'].includes(name)),
    escalation: 'unconfined' in properties && 'unconfined_reason' in properties,
  }
}

/** An engine whose model records the tools each request was sent; `during` runs inside each request. */
function engineWith(tools: readonly ToolContract[], during: (request: number) => Promise<void> = async () => {}) {
  const runtimeConfig = new DefaultRuntimeConfig()
  let appState: WorkingState = createEmptyAppState()
  const requests: Seen[] = []
  const engine = new ConversationEngine({
    cwd: ROOT,
    projectRoot: ROOT,
    tools: [...tools],
    commands: [],
    mcpClients: [],
    agents: [],
    decidePermission: async () => ({ behavior: 'allow' }),
    readAppState: () => appState,
    writeAppState: updater => {
      appState = updater(appState)
    },
    fileReadSeed: createMemoryFileStateCache(),
    platformCapabilities: new NoopPlatformCapabilities(),
    queryRuntimeDeps: assembleTurnDependencies(runtimeConfig, {
      callModel: async function* (params: { callContext: { options: { tools: readonly ToolContract[] } } }) {
        // Every list of these sessions holds Read; a request without it is a side request (a
        // title, a summary), not one of the turn's.
        if (params.callContext.options.tools.some(tool => tool.name === 'Read')) {
          requests.push(seenOf(params.callContext.options.tools))
          await during(requests.length)
        }
        yield {
          type: MSG_TYPE_ASSISTANT,
          uuid: `assistant-${requests.length}`,
          message: { role: ROLE_ASSISTANT, content: [{ type: 'text', text: 'ok' }] },
        } as Message
      } as never,
    }),
    promptContextProvider: new NoopPromptContextProvider(),
    conversationStore: new MemoryConversationStore(SESSION),
    userInputPipeline: new NoopUserInputPipeline(runtimeConfig, true),
    systemInitEmitter: new NoopSystemInitEmitter(),
    runtimeConfig,
  })
  const turn = async (): Promise<void> => {
    for await (const _ of engine.submitTurn('go', { uuid: `u-${requests.length}` } as never)) {
      // drained
    }
  }
  return { engine, requests, turn }
}

/** A session built now for the test project, following its sandbox view. */
async function session(
  narrow: (list: ToolContractList) => readonly ToolContract[] = list => [...list],
  during?: (request: number) => Promise<void>,
) {
  const scope = new AbortController()
  scopes.push(scope)
  const built = await shellSandboxAtBuild(ROOT, SESSION, scope.signal)
  const rig = engineWith(narrow(build(built)), during)
  followSandboxInSessionTools({ session: rig.engine, projectRoot: ROOT, built, build, narrow, scope: scope.signal })
  return { ...rig, built, scope }
}

const SANDBOX_OFF: Seen = { names: ['Bash', 'PowerShell', 'Read'], escalation: false }
const SANDBOX_ON: Seen = { names: ['PowerShell', 'Read'], escalation: true }

describe('a session built with the sandbox not in effect', () => {
  it('lists the sandboxed shell tools from the turn after the project became ready, not during the turn in flight', async () => {
    const { service, answer } = install(false)
    await service.load()
    let midTurn: { standing: string; listed: Seen } | undefined
    const { requests, turn, engine, built } = await session(undefined, async request => {
      if (request !== 2) return
      await service.setEnabled(true)
      await answer({ ready: true })
      midTurn = { standing: service.standing(ROOT), listed: seenOf(engine.toolContracts()) }
    })
    expect(built).toBeUndefined()

    await turn()
    await turn()
    // The turn in flight kept the list it opened with; the change is listed once it ended.
    expect(midTurn).toEqual({ standing: 'ready', listed: SANDBOX_OFF })
    expect(seenOf(engine.toolContracts())).toEqual(SANDBOX_ON)
    await turn()

    expect(requests).toEqual([SANDBOX_OFF, SANDBOX_OFF, SANDBOX_ON])
  })

  it('keeps every other tool in its place, and the shell tools in theirs', async () => {
    const { service, answer } = install(false)
    await service.load()
    const { engine } = await session()
    const before = engine.toolContracts().map(tool => tool.name)
    await service.setEnabled(true)
    await answer({ ready: true })
    expect(before).toEqual(expect.arrayContaining(['Bash', 'PowerShell', 'SuperShell']))
    expect(engine.toolContracts().map(tool => tool.name)).toEqual(
      before.filter(name => name !== 'Bash' && name !== 'SuperShell'),
    )
    await service.setEnabled(false)
    await settle()
    expect(engine.toolContracts().map(tool => tool.name)).toEqual(before)
  })
})

describe('a session built with the sandbox in effect', () => {
  it('gets Bash back, without the escalation arguments, once the project\'s preparation fails after the build', async () => {
    const { service, answer } = install(true)
    await service.load()
    const { requests, turn, built } = await session()
    // The build waited its while and the preparation still runs.
    expect(built).toMatchObject({ inEffect: true })
    expect(service.standing(ROOT)).toBe('preparing')

    await turn()
    await answer({ ready: false, reason: 'too-wide' })
    expect(service.standing(ROOT)).toBe('failed')
    await turn()

    expect(requests).toEqual([SANDBOX_ON, SANDBOX_OFF])
  })

  it.each([
    ['the setting is turned off', (service: ShellSandboxService) => service.setEnabled(false)],
    ['the person revokes the project', async (service: ShellSandboxService) => service.revoke(ROOT)],
  ])('gets the shell tools of the setting off once %s', async (_case, change) => {
    const { service, answer } = install(true)
    await service.load()
    const { requests, turn } = await session()
    await answer({ ready: true })
    await turn()
    await change(service)
    await settle()
    await turn()
    expect(requests).toEqual([SANDBOX_ON, SANDBOX_OFF])
  })

  it('gives back only the tools its own narrowing lets through', async () => {
    const { service, answer } = install(true)
    await service.load()
    const withoutBash = (list: ToolContractList) => list.filter(tool => tool.name !== 'Bash')
    const { requests, turn } = await session(withoutBash)
    await answer({ ready: false, reason: 'too-wide' })
    await turn()
    expect(requests).toEqual([{ names: ['PowerShell', 'Read'], escalation: false }])
  })

  it('stops following when the run-time\'s scope ends', async () => {
    const { service, answer } = install(true)
    await service.load()
    const { requests, turn, scope } = await session()
    scope.abort()
    await answer({ ready: false, reason: 'too-wide' })
    await turn()
    expect(requests).toEqual([SANDBOX_ON])
  })
})

describe('followShellSandboxView', () => {
  it('hears a change once, and not the progress of a preparation', async () => {
    const { service, answer } = install(true)
    await service.load()
    await shellSandboxAtBuild(ROOT, SESSION)
    const heard: Array<ShellSandboxToolView | undefined> = []
    followShellSandboxView(ROOT, { inEffect: true, backend: service.backendDescription() }, view => heard.push(view), newScope())
    await answer({ ready: true })
    expect(heard).toEqual([])
    service.revoke(ROOT)
    await settle()
    expect(heard).toEqual([undefined])
  })

  it('follows a service installed after the build', async () => {
    configureShellSandboxService(null)
    const heard: Array<ShellSandboxToolView | undefined> = []
    followShellSandboxView(ROOT, undefined, view => heard.push(view), newScope())
    const { service } = install(true)
    await service.load()
    service.projectOpened(ROOT, SESSION)
    expect(heard).toEqual([expect.objectContaining({ inEffect: true })])
  })
})

describe('withSandboxToolsReplaced', () => {
  it('puts a returning tool at its place in the build and leaves the others where they are', () => {
    const named = (...names: string[]) => names.map(name => ({ name }))
    const order = named('Bash', 'PowerShell', 'Read', 'SuperShell', 'Glob')
    expect(
      withSandboxToolsReplaced(named('PowerShell', 'Read', 'Glob', 'mcp__x'), named('Bash', 'PowerShell', 'SuperShell'), order).map(
        tool => tool.name,
      ),
    ).toEqual(['Bash', 'PowerShell', 'Read', 'SuperShell', 'Glob', 'mcp__x'])
    expect(
      withSandboxToolsReplaced(named('Bash', 'PowerShell', 'Read', 'SuperShell', 'Glob'), named('PowerShell'), order).map(
        tool => tool.name,
      ),
    ).toEqual(['PowerShell', 'Read', 'Glob'])
  })
})
