/**
 * The permission gate and the write guard (F-45 G20, G22, G24, G4): which
 * asks acceptEdits runs without, guarded, while the guard is available.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import { buildNativeHooks } from '../../nativeFeatures'
import { WINDOWS_NATIVE_BACKEND } from '../../permissions/confinementBackend'
import { decideConfinement } from '../../permissions/confinementPolicy'
import { isHostedToolReadOnly } from '../../permissions/hostedToolReadOnly'
import { shellToolSelfVerdict } from '../../permissions/shellDirectoryGuard'
import type { WorkingState } from '../../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../../runtime/testing/noopAdapters'
import { wipeSettingsMemos } from '../../settings/settingsStore'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { isGuardAvailable } from '../../shellGuard/shellGuardCall'
import type { SandboxScope } from '../../shellSandbox/shellCallConfinement'
import {
  decideToolPermission,
  guardAutoRun,
  type ToolPermissionVerdict,
} from '../../toolkit/run/toolPermissionGate'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import { declareTool, type ToolContract } from '../../toolkit/toolContract'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

const PROJ = 'D:\\work\\project'
const SESSION = 'sess-guard-gate'
const HOME = '/home/u'
const SETTINGS = `${HOME}/.velloc/settings.json`
const ENV = { TEMP: 'C:\\Users\\max\\AppData\\Local\\Temp', USERPROFILE: 'C:\\Users\\max' }

type ShellName = 'Bash' | 'PowerShell'

function shellTool(name: ShellName): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: { command: { type: 'string' } } },
    description: async () => 'runs',
    selfVerdict: (input: Record<string, unknown>, context: ToolCallContext) => shellToolSelfVerdict(name, input, context),
    readsOnly: (input: Record<string, unknown>) => isHostedToolReadOnly(name, false, input),
    call: async () => ({ data: 'ran' }),
  }) as unknown as ToolContract
}

/** The user settings file: its text, `missing`, or `broken` for a read that fails. */
let settingsFile: string | 'missing' | 'broken' = 'missing'

const fs = {
  async readFile(path: string) {
    if (path.replace(/\\/g, '/') !== SETTINGS || settingsFile === 'missing') {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    if (settingsFile === 'broken') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    return settingsFile
  },
} as unknown as RuntimeFs

type Lists = { allow?: string[]; deny?: string[]; ask?: string[] }

function contextFor(tool: ToolContract, mode: string, lists: Lists = {}): ToolCallContext {
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode,
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow: lists.allow ?? [], deny: lists.deny ?? [], ask: lists.ask ?? [] },
    },
  } as WorkingState
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: SESSION,
  })
  context.readAppState = () => appState
  Object.assign(context.options, { homeDir: HOME, fsOperations: fs })
  return Object.assign(context, { nativeHooks: buildNativeHooks() })
}

type Call = { command?: string; mode?: string; name?: ShellName; options?: Record<string, unknown> } & Lists

function decide(call: Call = {}): Promise<ToolPermissionVerdict> {
  const tool = shellTool(call.name ?? 'PowerShell')
  const context = contextFor(tool, call.mode ?? 'acceptEdits', call)
  Object.assign(context.options, call.options)
  return decideToolPermission(tool, { command: call.command ?? 'npm test' }, context)
}

const GUARD_HOST = [EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE]

beforeEach(() => {
  wipeSettingsMemos()
  settingsFile = 'missing'
  setHostPrimitives(GUARD_HOST)
  configureGuardEnvironment(() => ENV)
})

afterEach(() => {
  wipeSettingsMemos()
  setHostPrimitives(undefined)
  configureGuardEnvironment(null)
})

describe('the auto-run in acceptEdits while the guard is available', () => {
  it.each([['npm test'], ['npm install left-pad'], ['node -e "require(\'fs\').writeFileSync(\'a.txt\', \'\')"']])(
    'runs %s without an ask, admitted as guarded',
    async command => {
      const verdict = await decide({ command })
      expect(verdict).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
      if (verdict.decision === 'allow') expect(verdict.updatedInput).toMatchObject({ command })
    },
  )

  it('runs a shell the sandbox could not confine', async () => {
    expect(await decide({ name: 'Bash' })).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
  })

  it('keeps what acceptEdits already ran, an allow rule and a read-only line as they were', async () => {
    expect(await decide({ command: 'mkdir build' })).toMatchObject({ decision: 'allow', admission: 'acceptEditsWrite' })
    expect(await decide({ allow: ['PowerShell(npm test)'] })).toMatchObject({ decision: 'allow', admission: 'allowRule' })
    expect(await decide({ command: 'Get-ChildItem' })).not.toHaveProperty('admission')
  })

  it('leaves a deny rule a refusal and an ask rule an ask', async () => {
    expect(await decide({ deny: ['PowerShell(npm test)'] })).toMatchObject({ decision: 'deny' })
    expect(await decide({ ask: ['PowerShell(npm test)'] })).toMatchObject({ decision: 'ask', resume: { stage: 'rule' } })
  })

  it.each([['default'], ['plan'], ['dontAsk']])('changes nothing in %s mode', async mode => {
    const verdict = await decide({ mode })
    expect(verdict.decision).not.toBe('allow')
    setHostPrimitives(undefined)
    expect(await decide({ mode })).toEqual(verdict)
  })

  it('takes a written switch that is on', async () => {
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: true } })
    expect(await decide()).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
  })
})

describe('the ask stands where the guard is unavailable', () => {
  const asks = async (call: Call = {}) => expect(await decide(call)).toMatchObject({ decision: 'ask', resume: { stage: 'self' } })

  it('with the switch off in the user settings', async () => {
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
    await asks()
  })

  it('with a user settings file that cannot be read, or no home to read it in', async () => {
    settingsFile = 'broken'
    await asks()
    wipeSettingsMemos()
    settingsFile = 'missing'
    await asks({ options: { homeDir: undefined } })
  })

  it('with no published environment', async () => {
    configureGuardEnvironment(null)
    await asks()
    configureGuardEnvironment(() => ({}))
    await asks()
  })

  it('where the call could not be guarded: no session id, or no usable project root', async () => {
    for (const options of [{ sessionId: '' }, { projectRoot: undefined }, { projectRoot: 'relative\\project' }]) {
      const verdict = await decide({ options })
      expect(verdict.decision, JSON.stringify(options)).not.toBe('allow')
    }
  })

  it('on a host that lists neither guard primitive, or only one', async () => {
    for (const primitives of [[], [EXEC_GUARD_PRIMITIVE], [SPAWN_GUARD_PRIMITIVE], [EXEC_CONFINEMENT_PRIMITIVE]]) {
      setHostPrimitives(primitives)
      await asks()
    }
  })
})

describe('guardAutoRun', () => {
  const tool = shellTool('PowerShell')
  const INPUT = { command: 'npm test' }
  type Ask = Extract<ToolPermissionVerdict, { decision: 'ask' }>
  const ask = (over: Partial<Ask> = {}, causes?: string[]): Ask =>
    ({
      decision: 'ask',
      requestedInput: INPUT,
      metadata: causes ? { causes: causes.map(kind => ({ kind })) } : {},
      safety: false,
      resume: { stage: 'self', ruleSet: {} },
      reason: 'asks',
      ...over,
    }) as Ask
  const off: SandboxScope = { enabled: false, backend: undefined, hostConfines: false, standing: () => 'unknown' }
  const inEffect: SandboxScope = {
    enabled: true,
    backend: WINDOWS_NATIVE_BACKEND,
    hostConfines: true,
    standing: () => 'ready',
  }
  const seen: boolean[] = []
  const available = async (_context: unknown, sandboxInEffect: boolean) => {
    seen.push(sandboxInEffect)
    return !sandboxInEffect
  }
  const run = (verdict: ToolPermissionVerdict, mode = 'acceptEdits', view = off) =>
    guardAutoRun(tool, contextFor(tool, mode), verdict, view, available as typeof isGuardAvailable)
  const hook = { resume: { stage: 'hook', ruleSet: {} } } as Partial<Ask>

  beforeEach(() => {
    seen.length = 0
  })

  it('admits the shell tool\'s own ask as guarded, with the input the ask carried', async () => {
    expect(await run(ask())).toEqual({
      decision: 'allow',
      updatedInput: INPUT,
      permissionResult: { behavior: 'allow', updatedInput: INPUT },
      admission: 'guardAutoRun',
    })
    expect(seen).toEqual([false])
  })

  it('asks the guard whether the sandbox is in effect, and leaves the ask when it is', async () => {
    const verdict = ask()
    expect(await run(verdict, 'acceptEdits', inEffect)).toBe(verdict)
    expect(seen).toEqual([true])
  })

  it.each([[['nested-line']], [['runtime-paths']], [['writes-after-cd']]])(
    'admits a path-check ask whose only findings are %j',
    async causes => {
      expect(await run(ask(hook, causes))).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
    },
  )

  it.each([[['outside-paths']], [['relative-read-after-cd']], [['rule']]])('leaves a path-check ask that names %j', async causes => {
    const verdict = ask(hook, causes)
    expect(await run(verdict)).toBe(verdict)
  })

  it('leaves a safety ask, an ask only the person can allow, an extension\'s ask and an ask rule\'s ask', async () => {
    for (const over of [
      { safety: true },
      { userOnly: true },
      { plugin: 'some-plugin' },
      { resume: { stage: 'rule', ruleSet: {} } },
    ] as Array<Partial<Ask>>) {
      const verdict = ask(over)
      expect(await run(verdict), JSON.stringify(over)).toBe(verdict)
    }
    expect(seen).toEqual([])
  })

  it('leaves an ask in any other mode', async () => {
    const verdict = ask()
    expect(await run(verdict, 'default')).toBe(verdict)
  })
})

describe('a guarded auto-run once the sandbox is in effect', () => {
  it('is confined, as a write acceptEdits ran; with the sandbox not in effect it is not', () => {
    const query = { mode: 'acceptEdits', admission: 'guardAutoRun', shell: 'powershell', backend: WINDOWS_NATIVE_BACKEND } as const
    expect(decideConfinement({ ...query, inEffect: true })).toEqual({ kind: 'run', level: 'workspace-write' })
    expect(decideConfinement({ ...query, inEffect: false })).toEqual({ kind: 'run', level: 'none' })
    expect(decideConfinement({ ...query, mode: 'bypassPermissions', inEffect: true })).toEqual({ kind: 'run', level: 'none' })
  })
})
