/**
 * The write guard's escalation ask (F-45 G27): the refused paths it shows,
 * the folder it offers, when the gate asks, and how an answered ask runs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE } from '../../browser/bridge/protocol/shellGuard'
import type { HostedToolDefinition } from '../../browser/bridge/protocol/manifest'
import { applyPermissionUpdate } from '../../permissions/ruleUpdates'
import type { WorkingState } from '../../runtime/RuntimeTypes'
import { createEmptyAppState, createNoopToolUseContext, NoopPlatformCapabilities } from '../../runtime/testing/noopAdapters'
import {
  forgetGuardRefusalsForTesting,
  guardFolderOf,
  guardFoldersSettingsPatch,
  recalledGuardRefusals,
  rememberGuardRefusals,
  withGuardFolders,
} from '../../shellGuard/guardEscalation'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { guardEscalation, resumeAdmission } from '../../shellGuard/guardEscalationGate'
import type { SandboxScope } from '../../shellSandbox/shellCallConfinement'
import { GUARD_DESCRIPTION, hostToolsUnderGuard } from '../../toolkit/builtin/host/shellGuardTools'
import type { ToolPermissionVerdict } from '../../toolkit/run/toolPermissionGate'
import type { ToolCallContext } from '../../toolkit/toolCallContext'
import type { ToolContract } from '../../toolkit/toolContract'

const SESSION = 'sess-escalation'
const PROJ = 'D:\\work\\project'
const COMMAND = 'npm config set prefix C:\\tools\\npm'
const REFUSED = ['C:\\tools\\npm\\etc\\npmrc', 'C:\\tools\\npm\\bin']
const NO_SANDBOX: SandboxScope = { enabled: false } as SandboxScope

const escalatingTool = { name: 'PowerShell', argsSchema: { type: 'object', properties: { command: {}, unconfined: {}, unconfined_reason: {} } } } as unknown as ToolContract
const plainTool = { name: 'PowerShell', argsSchema: { type: 'object', properties: { command: {} } } } as unknown as ToolContract

function contextFor(mode = 'acceptEdits', guardFolders?: string[]): ToolCallContext {
  const base = createEmptyAppState()
  let state: WorkingState = {
    ...base,
    permissionRules: { ...base.permissionRules, mode, extraWorkspaceRoots: new Map(), ...(guardFolders ? { guardFolders } : {}) },
  } as WorkingState
  const context = createNoopToolUseContext({
    tools: [],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState: state,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: SESSION,
  })
  context.readAppState = () => state
  context.writeAppState = (update: (prev: WorkingState) => WorkingState) => {
    state = update(state)
  }
  return context
}

const allowed = (admission: string): ToolPermissionVerdict =>
  ({ decision: 'allow', updatedInput: { command: COMMAND }, permissionResult: undefined, admission }) as ToolPermissionVerdict

const asking = { command: COMMAND, unconfined: true, unconfined_reason: 'npm keeps its prefix there.' }

const HOME = 'C:\\Users\\max'
const ENV = { USERPROFILE: HOME, LOCALAPPDATA: `${HOME}\\AppData\\Local`, APPDATA: `${HOME}\\AppData\\Roaming`, SystemRoot: 'C:\\Windows' }

beforeEach(() => {
  forgetGuardRefusalsForTesting()
  configureGuardEnvironment(() => ENV)
})
afterEach(() => {
  forgetGuardRefusalsForTesting()
  configureGuardEnvironment(null)
})

describe('the refused paths the ask shows', () => {
  it('keeps the last run of each command per session, forgetting one that refused nothing', () => {
    rememberGuardRefusals(SESSION, COMMAND, { count: 2, paths: REFUSED })
    expect(recalledGuardRefusals(SESSION, COMMAND)).toEqual(REFUSED)
    expect(recalledGuardRefusals('other', COMMAND)).toBeUndefined()
    rememberGuardRefusals(SESSION, COMMAND, null)
    expect(recalledGuardRefusals(SESSION, COMMAND)).toBeUndefined()
  })
})

describe('the folder an allow choice adds', () => {
  it('is the folder holding the refused path', () => {
    expect(guardFolderOf('C:\\tools\\npm\\etc\\npmrc')).toBe('C:\\tools\\npm\\etc')
    expect(guardFolderOf('C:/tools/npm/bin/')).toBe('C:\\tools\\npm')
    expect(guardFolderOf('\\\\srv\\share\\dir\\f.txt')).toBe('\\\\srv\\share\\dir')
  })

  it('is never a drive or share root', () => {
    expect(guardFolderOf('C:\\boot.ini')).toBeUndefined()
    expect(guardFolderOf('\\\\srv\\share\\f.txt')).toBeUndefined()
    expect(guardFolderOf('relative\\f.txt')).toBeUndefined()
  })

  it('is added once, by folder, in the session and in the settings section', () => {
    expect(withGuardFolders(['C:\\A'], ['c:/a/', 'C:\\B', 'not a path'])).toEqual(['C:\\A', 'C:\\B'])
    expect(withGuardFolders([], ['C:\\', 'D:', '\\\\srv\\share', 'C:\\ok'])).toEqual(['C:\\ok'])
    expect(guardFoldersSettingsPatch({ enabled: false }, ['C:\\B'])).toEqual({ enabled: false, allowWrite: ['C:\\B'] })
    const rules = applyPermissionUpdate(contextFor().readAppState().permissionRules, {
      type: 'addGuardFolders',
      folders: ['C:\\B', 'c:\\b'],
      destination: 'session',
    })
    expect(rules.guardFolders).toEqual(['C:\\B'])
  })
})

describe('the gate', () => {
  it('asks for a guarded call that carries the arguments, with the runtime’s record of the refusals', () => {
    rememberGuardRefusals(SESSION, COMMAND, { count: 2, paths: REFUSED })
    const verdict = guardEscalation(escalatingTool, asking, contextFor(), allowed('guardAutoRun'), false, NO_SANDBOX)
    expect(verdict).toMatchObject({
      decision: 'ask',
      metadata: {
        reason: 'guardOverride',
        allowRulesOffered: false,
        guard: { unconfinedReason: 'npm keeps its prefix there.', refused: REFUSED, folder: 'C:\\tools\\npm\\etc' },
      },
      resume: { stage: 'guard', guardFolder: 'C:\\tools\\npm\\etc' },
    })
  })

  it('asks without a folder when it has no record of the command', () => {
    const verdict = guardEscalation(escalatingTool, asking, contextFor(), allowed('acceptEditsWrite'), false, NO_SANDBOX)
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') {
      expect(verdict.metadata?.guard).toEqual({ unconfinedReason: 'npm keeps its prefix there.' })
      expect(verdict.resume).not.toHaveProperty('guardFolder')
    }
  })

  it('offers no folder the session already allows, so every allowed answer runs as asked', () => {
    rememberGuardRefusals(SESSION, COMMAND, { count: 2, paths: REFUSED })
    const verdict = guardEscalation(escalatingTool, asking, contextFor('acceptEdits', ['c:/tools/npm/etc']), allowed('guardAutoRun'), false, NO_SANDBOX)
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') {
      expect(verdict.metadata?.guard).not.toHaveProperty('folder')
      expect(verdict.resume).not.toHaveProperty('guardFolder')
    }
  })

  it('offers no folder that is too wide: the user profile, a folder of credentials, a system folder', () => {
    for (const path of [`${HOME}\\notes.txt`, `${HOME}\\.ssh\\config`, `${HOME}\\AppData\\Roaming\\x.ini`, 'C:\\Windows\\win.ini', 'C:\\Users\\x.txt']) {
      rememberGuardRefusals(SESSION, COMMAND, { count: 1, paths: [path] })
      const verdict = guardEscalation(escalatingTool, asking, contextFor(), allowed('guardAutoRun'), false, NO_SANDBOX)
      expect(verdict.decision, path).toBe('ask')
      if (verdict.decision === 'ask') {
        expect(verdict.metadata?.guard, path).toEqual({ unconfinedReason: 'npm keeps its prefix there.', refused: [path] })
        expect(verdict.resume, path).not.toHaveProperty('guardFolder')
      }
    }
  })

  it('still offers a folder of work under the user profile', () => {
    rememberGuardRefusals(SESSION, COMMAND, { count: 1, paths: [`${HOME}\\outside\\report.txt`] })
    const verdict = guardEscalation(escalatingTool, asking, contextFor(), allowed('guardAutoRun'), false, NO_SANDBOX)
    expect(verdict).toMatchObject({ decision: 'ask', resume: { stage: 'guard', guardFolder: `${HOME}\\outside` } })
  })

  it('does not ask for a call that runs unguarded anyway, or once the person answered', () => {
    expect(guardEscalation(escalatingTool, asking, contextFor(), allowed('allowRule'), false, NO_SANDBOX)).toMatchObject({ decision: 'allow' })
    expect(guardEscalation(escalatingTool, asking, contextFor('bypassPermissions'), allowed('guardAutoRun'), false, NO_SANDBOX)).toMatchObject({ decision: 'allow' })
    expect(guardEscalation(escalatingTool, asking, contextFor(), allowed('guardAutoRun'), true, NO_SANDBOX)).toMatchObject({ decision: 'allow' })
  })

  it('refuses a malformed request and never lifts a deny', () => {
    const bad = guardEscalation(escalatingTool, { command: COMMAND, unconfined: true }, contextFor(), allowed('guardAutoRun'), false, NO_SANDBOX)
    expect(bad).toMatchObject({ decision: 'deny' })
    const deny = { decision: 'deny', message: 'no' } as ToolPermissionVerdict
    expect(guardEscalation(escalatingTool, asking, contextFor(), deny, false, NO_SANDBOX)).toBe(deny)
  })

  it('leaves a tool without the arguments alone', () => {
    const verdict = allowed('guardAutoRun')
    expect(guardEscalation(plainTool, asking, contextFor(), verdict, false, NO_SANDBOX)).toBe(verdict)
  })
})

describe('how an answered ask runs', () => {
  const after = (guardFolder?: string, before?: string[]) => ({
    stage: 'guard' as const,
    ruleSet: { ...contextFor().readAppState().permissionRules, ...(before ? { guardFolders: before } : {}) },
    askedInput: { command: COMMAND },
    ...(guardFolder ? { guardFolder } : {}),
  })

  it('runs guarded once the answer added the folder', () => {
    expect(resumeAdmission(after('C:\\tools\\npm\\etc'), contextFor('acceptEdits', ['c:\\tools\\npm\\etc']))).toBe('guardAutoRun')
  })

  it('runs once unguarded when the answer added nothing', () => {
    expect(resumeAdmission(after('C:\\tools\\npm\\etc'), contextFor())).toBe('personApproved')
    expect(resumeAdmission(after('C:\\x', ['C:\\x']), contextFor('acceptEdits', ['C:\\x']))).toBe('personApproved')
    expect(resumeAdmission({ ...after(), stage: 'self' }, contextFor())).toBe('personApproved')
  })
})

describe('the shell tools the model sees', () => {
  const shell: HostedToolDefinition = {
    name: 'PowerShell',
    description: 'Runs PowerShell.',
    parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  } as unknown as HostedToolDefinition
  const other = { ...shell, name: 'Read' } as HostedToolDefinition

  it('carry the escalation arguments and the guard paragraph where the host guards', () => {
    const [ps, read] = hostToolsUnderGuard([shell, other], [EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE], undefined)
    expect(Object.keys(ps!.parameters.properties ?? {})).toEqual(['command', 'unconfined', 'unconfined_reason'])
    expect(ps!.description).toContain(GUARD_DESCRIPTION)
    expect(read).toBe(other)
  })

  it('stay as they came on a host without the guard or with the sandbox in effect', () => {
    const list = [shell]
    expect(hostToolsUnderGuard(list, [EXEC_GUARD_PRIMITIVE], undefined)).toBe(list)
    expect(hostToolsUnderGuard(list, [EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE], undefined, false)).toBe(list)
    expect(hostToolsUnderGuard(list, [EXEC_GUARD_PRIMITIVE, SPAWN_GUARD_PRIMITIVE], { inEffect: true, backend: undefined })).toBe(list)
  })
})
