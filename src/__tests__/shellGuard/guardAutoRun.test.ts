/**
 * The permission gate and the write guard (F-45 G20, G22, G24, G4): which
 * asks acceptEdits runs without, guarded, while the guard is available,
 * the git-after-cd ask (F-13) among them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { UnreadSettingsFile } from '../../settings/settingsReadFailure'
import { unreadPermissionSettings } from '../../permissions/seedPermissionContext'
import { EXEC_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import { setHostPrimitives } from '../../models/drivers/hostPrimitives'
import { buildNativeHooks } from '../../nativeFeatures'
import { WINDOWS_NATIVE_BACKEND } from '../../permissions/confinementBackend'
import { decideConfinement } from '../../permissions/confinementPolicy'
import { isHostedToolReadOnly } from '../../permissions/hostedToolReadOnly'
import { REPOSITORY_CONFIG_REASON } from '../../permissions/shellDefaultVerdict'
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

type Lists = {
  allow?: string[]
  deny?: string[]
  ask?: string[]
  fences?: { blockReadsOutside?: true; blockWritesOutside?: true }
  unread?: UnreadSettingsFile[]
}

function contextFor(tool: ToolContract, mode: string, lists: Lists = {}): ToolCallContext {
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode,
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow: lists.allow ?? [], deny: lists.deny ?? [], ask: lists.ask ?? [] },
      ...lists.fences,
      ...(lists.unread ? { unreadSettings: lists.unread } : {}),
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

  it.each([
    [['nested-line']],
    [['runtime-paths']],
    [['writes-after-cd']],
    [['outside-paths']],
    [['nested-line', 'outside-paths']],
    [['relative-read-after-cd']],
    [['runtime-paths', 'relative-read-after-cd']],
  ])(
    'admits a path-check ask whose only findings are %j',
    async causes => {
      expect(await run(ask(hook, causes))).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
    },
  )

  it.each([[['rule']], [['outside-paths', 'rule']]])('leaves a path-check ask that names %j', async causes => {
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

  describe('the ask for a git run after a directory change', () => {
    const repo = (over: Partial<Ask> = {}, causes?: string[]): Ask => {
      const base = ask(over, causes)
      return { ...base, metadata: { ...base.metadata, reason: REPOSITORY_CONFIG_REASON, allowRulesOffered: false } }
    }

    it('is admitted as guarded on its own or with findings the guard settles', async () => {
      for (const verdict of [repo(), repo(hook, ['nested-line']), repo(hook, ['nested-line', 'writes-after-cd', 'runtime-paths', 'outside-paths'])]) {
        expect(await run(verdict)).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
      }
    })

    it('stands with a finding the guard does not settle', async () => {
      for (const causes of [['rule'], ['nested-line', 'rule']]) {
        const verdict = repo(hook, causes)
        expect(await run(verdict), JSON.stringify(causes)).toBe(verdict)
      }
    })

    it('stands as a safety ask, an ask only the person can allow, an extension\'s ask or an ask rule\'s ask', async () => {
      for (const over of [
        { safety: true },
        { userOnly: true },
        { plugin: 'some-plugin' },
        { resume: { stage: 'rule', ruleSet: {} } },
      ] as Array<Partial<Ask>>) {
        const verdict = repo(over)
        expect(await run(verdict), JSON.stringify(over)).toBe(verdict)
      }
    })

    it('stands where the guard is not available, and in any other mode', async () => {
      const verdict = repo()
      expect(await run(verdict, 'acceptEdits', inEffect)).toBe(verdict)
      expect(await run(verdict, 'default')).toBe(verdict)
    })
  })

  it('admits a fence\'s ask, and no other safety ask', async () => {
    expect(await run(ask({ safety: true, fenceAsk: true, ...hook }))).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
    const other = ask({ safety: true, ...hook }, ['outside-paths'])
    expect(await run(other)).toBe(other)
    const inDefault = ask({ safety: true, fenceAsk: true, ...hook })
    expect(await run(inDefault, 'default')).toBe(inDefault)
  })

  it('leaves an ask in any other mode', async () => {
    const verdict = ask()
    expect(await run(verdict, 'default')).toBe(verdict)
  })
})

describe('git after a directory change, in acceptEdits while the guard is available', () => {
  const bash = (command: string, over: Call = {}) => decide({ name: 'Bash', command, ...over })

  const READ_DATA = { allow: ['Read(E:/data/**)'] }

  it('runs guarded without an ask, into a folder only a read rule lets in or one known at run time', async () => {
    expect(await bash('cd E:/data && git status', READ_DATA)).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
    expect(await bash('cd "$dir" && git status')).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
    expect(await decide({ command: 'cd $env:USERPROFILE\\outside; git log --oneline -3' })).toMatchObject({
      decision: 'allow',
      admission: 'guardAutoRun',
    })
  })

  it('runs guarded with a nested line and a write after the change beside it', async () => {
    const command = 'cd "$dir" && python -c "print(1)"; git -C sub log --oneline -3 > log.txt'
    expect(await bash(command)).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
  })

  it('runs guarded for a change into a folder outside the working directories', async () => {
    expect(await bash('cd E:/data && git status')).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
  })

  it('still asks with the guard switched off, or on a host without it', async () => {
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
    expect(await bash('cd E:/data && git status', READ_DATA)).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config', allowRulesOffered: false },
    })
    wipeSettingsMemos()
    settingsFile = 'missing'
    setHostPrimitives([])
    expect(await bash('cd E:/data && git status', READ_DATA)).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config' },
    })
  })

  it('still asks in the default mode', async () => {
    expect(await bash('cd E:/data && git status', { ...READ_DATA, mode: 'default' })).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config' },
    })
  })

  it('runs guarded beside a write outside the working directories, which the guard refuses', async () => {
    expect(await bash('cd E:/data && git status > E:/data/out.txt', READ_DATA)).toMatchObject({
      decision: 'allow',
      admission: 'guardAutoRun',
    })
  })

  it('still asks on an ask rule', async () => {
    expect(await bash('cd E:/data && git status', { ...READ_DATA, ask: ['Bash(cd:*)'] })).toMatchObject({
      decision: 'ask',
      resume: { stage: 'rule' },
    })
  })
})

describe('the path check\'s asks in acceptEdits while the guard is available', () => {
  const bash = (command: string, over: Call = {}) => decide({ name: 'Bash', command, ...over })
  const guarded = { decision: 'allow', admission: 'guardAutoRun' }

  it('runs a write or a removal outside the working directories guarded', async () => {
    expect(await bash('cp a.txt E:/data/a.txt')).toMatchObject(guarded)
    expect(await bash('rm -rf E:/data/build')).toMatchObject(guarded)
    expect(await decide({ command: 'Set-Content -Path E:\\data\\x.txt -Value 1' })).toMatchObject(guarded)
  })

  it('runs a read outside the working directories guarded', async () => {
    expect(await bash('cat E:/data/notes.txt | grep x')).toMatchObject(guarded)
    expect(await decide({ command: 'Get-Content E:\\data\\notes.txt' })).toMatchObject(guarded)
  })

  it('runs the write fence\'s asks guarded while the read fence is off', async () => {
    const fences = { blockWritesOutside: true } as const
    expect(await bash('bash -c "echo hi"', { fences })).toMatchObject(guarded)
    expect(await bash('cat "$file"', { fences })).toMatchObject(guarded)
    expect(await bash('cd "$dir" && touch x.txt', { fences })).toMatchObject(guarded)
  })

  it('still asks on an ask rule under the write fence', async () => {
    const fences = { blockWritesOutside: true } as const
    expect(await bash('bash -c "echo hi"', { fences, ask: ['Bash(bash:*)'] })).toMatchObject({ decision: 'ask' })
  })

  it('runs the read fence\'s asks guarded, alone or beside the write fence', async () => {
    for (const fences of [{ blockReadsOutside: true }, { blockReadsOutside: true, blockWritesOutside: true }] as const) {
      expect(await bash('cat "$file"', { fences }), JSON.stringify(fences)).toMatchObject(guarded)
      expect(await bash('bash -c "cat x"', { fences }), JSON.stringify(fences)).toMatchObject(guarded)
    }
  })

  it('still refuses a named read outside the read fence', async () => {
    expect(await bash('cat E:/data/notes.txt', { fences: { blockReadsOutside: true } })).toMatchObject({ decision: 'deny' })
  })

  it('still asks the read fence\'s asks with the guard switched off, or on an ask rule', async () => {
    const fences = { blockReadsOutside: true } as const
    expect(await bash('cat "$file"', { fences, ask: ['Bash(cat:*)'] })).toMatchObject({ decision: 'ask' })
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
    expect(await bash('cat "$file"', { fences })).toMatchObject({ decision: 'ask', safety: true })
  })

  it('still asks to remove a filesystem root or the home directory', async () => {
    for (const command of ['rm -rf /', 'rm -rf ~', 'rm -rf $HOME']) {
      expect(await bash(command), command).toMatchObject({ decision: 'ask', safety: true })
    }
    expect(await decide({ command: 'Remove-Item -Recurse -Force C:\\' })).toMatchObject({ decision: 'ask', safety: true })
  })

  it('runs a relative read after a directory change under a Read deny rule guarded', async () => {
    expect(await bash('cd "$dir" && cat notes.txt', { deny: ['Read(**/.env)'] })).toMatchObject(guarded)
  })

  it('still asks for that read with the guard switched off', async () => {
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
    const verdict = await bash('cd "$dir" && cat notes.txt', { deny: ['Read(**/.env)'] })
    expect(verdict).toMatchObject({ decision: 'ask' })
    if (verdict.decision === 'ask') expect(verdict.metadata?.causes?.map(c => c.kind)).toContain('relative-read-after-cd')
  })

  it('still asks on an ask rule, and in the default mode', async () => {
    expect(await bash('cp a.txt E:/data/a.txt', { ask: ['Bash(cp:*)'] })).toMatchObject({ decision: 'ask', resume: { stage: 'rule' } })
    expect(await bash('cp a.txt E:/data/a.txt', { mode: 'default' })).toMatchObject({ decision: 'ask' })
  })

  it('still asks with the guard switched off', async () => {
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
    expect(await bash('cp a.txt E:/data/a.txt')).toMatchObject({ decision: 'ask' })
    expect(await bash('bash -c "echo hi"', { fences: { blockWritesOutside: true } })).toMatchObject({ decision: 'ask', safety: true })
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

describe('an unread settings file in acceptEdits while the guard is available (F-45 G20)', () => {
  const PROJECT_FILE: UnreadSettingsFile = { path: 'D:\\work\\project\\.velloc\\settings.json', reason: 'malformed' }
  const USER_FILE: UnreadSettingsFile = { path: 'C:\\Users\\max\\.velloc\\settings.json', reason: 'malformed', user: true }
  const userOnlyAsk = { decision: 'ask', safety: true, userOnly: true }

  it('runs a shell call guarded when the unread file is the project, local or managed one', async () => {
    expect(await decide({ unread: [PROJECT_FILE] })).toMatchObject({ decision: 'allow', admission: 'guardAutoRun' })
    expect(await decide({ name: 'Bash', command: 'touch a.txt', unread: [PROJECT_FILE] })).toMatchObject({ decision: 'allow' })
  })

  it('still asks when the user settings file is among the unread', async () => {
    expect(await decide({ unread: [PROJECT_FILE, USER_FILE] })).toMatchObject(userOnlyAsk)
  })

  it('still asks with the guard switched off, on a host without it, or in the default mode', async () => {
    settingsFile = JSON.stringify({ version: 1, shellGuard: { enabled: false } })
    expect(await decide({ unread: [PROJECT_FILE] })).toMatchObject(userOnlyAsk)
    wipeSettingsMemos()
    settingsFile = 'missing'
    setHostPrimitives([])
    expect(await decide({ unread: [PROJECT_FILE] })).toMatchObject(userOnlyAsk)
    setHostPrimitives(GUARD_HOST)
    expect(await decide({ mode: 'default', unread: [PROJECT_FILE] })).toMatchObject(userOnlyAsk)
  })

  it('marks the file the user settings source names as the user one', () => {
    const failure = (path: string) => ({ kind: 'permanent' as const, path, reason: 'malformed' as const, detail: 'x' })
    expect(
      unreadPermissionSettings([
        { source: 'projectSettings', permissions: undefined, unread: failure('/p/s.json') },
        { source: 'userSettings', permissions: undefined, unread: failure('/u/s.json') },
        { source: 'localSettings', permissions: undefined, unread: failure('/u/s.json') },
      ]),
    ).toEqual([
      { path: '/p/s.json', reason: 'malformed' },
      { path: '/u/s.json', reason: 'malformed', user: true },
    ])
  })
})
