/**
 * The read and write fences and "managed rules only" (F-13): seeded from
 * settings, enforced by the file tools and the shell path check in every
 * mode, and honoured when rules are added at runtime.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { forgetHostFactsForTesting, rememberHostFacts } from '../browser/bridge/hostFacts'
import { createInitialBrowserAppState } from '../browser/runtime/AgentRuntimeState'
import { buildNativeHooks } from '../nativeFeatures'
import { vetFileRead, vetFileWrite, type FilePermissionContext } from '../permissions/filesystemPermission'
import { applyPermissionUpdate } from '../permissions/ruleUpdates'
import {
  applyPermissionRulesBySource,
  type PermissionSettingsBySource,
} from '../permissions/seedPermissionContext'
import type {
  ModelReplyRow,
  PendingApproval,
  ToolUseConfirmResolution,
  WorkingState,
} from '../runtime/RuntimeTypes'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { loadPermissionSettingsBySource, wipeSettingsMemos } from '../settings/settingsStore'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import { decideToolPermission, requestQueuedToolUseConfirm } from '../toolkit/run/toolPermissionGate'
import type { RuntimeFs } from '../utils/fs/runtimeFs'

const PROJ = 'D:/work/proj'
const MANAGED = 'C:/ProgramData/Velloc'

afterEach(() => {
  wipeSettingsMemos()
  forgetHostFactsForTesting()
})

const seed = (perSource: PermissionSettingsBySource) =>
  applyPermissionRulesBySource(createInitialBrowserAppState().permissionRules, perSource)

describe('seeding the fences', () => {
  it('any source turns a fence on, and none turns it off', () => {
    const rules = seed([
      { source: 'userSettings', permissions: { allow: ['Read'] } },
      { source: 'projectSettings', permissions: { blockWritesOutsideWorkingDirectories: true } },
      { source: 'localSettings', permissions: { deny: ['WebFetch'] } },
    ])
    expect(rules.blockWritesOutside).toBe(true)
    expect(rules.blockReadsOutside).toBeUndefined()
  })

  it('a source that could not be read counts as both fences on', () => {
    const rules = seed([
      { source: 'userSettings', permissions: undefined, unread: { kind: 'permanent', path: '/u/s.json', reason: 'access', detail: 'EACCES' } },
    ])
    expect(rules.blockReadsOutside).toBe(true)
    expect(rules.blockWritesOutside).toBe(true)
  })

  it('no fence key, no fence', () => {
    const rules = seed([{ source: 'userSettings', permissions: { allow: ['Read'] } }])
    expect(rules.blockReadsOutside).toBeUndefined()
    expect(rules.blockWritesOutside).toBeUndefined()
  })
})

describe('managed rules only', () => {
  it('keeps the managed allow rules and drops every other, a session grant included', () => {
    const start = {
      ...createInitialBrowserAppState().permissionRules,
      allowRuleBook: { session: ['Bash(ls)'] },
    }
    const rules = applyPermissionRulesBySource(start, [
      { source: 'userSettings', permissions: { allow: ['Read'], deny: ['Bash(rm:*)'] } },
      { source: 'policySettings', permissions: { allow: ['Grep'] }, managedRulesOnly: true },
    ])
    expect(rules.managedRulesOnly).toBe(true)
    expect(rules.allowRuleBook).toEqual({ policySettings: ['Grep'] })
    expect(rules.ruleLists?.allow).toEqual(['Grep'])
    expect(rules.denyRuleBook).toEqual({ userSettings: ['Bash(rm:*)'] })
  })

  it('is heeded from the managed layer alone', () => {
    const rules = seed([{ source: 'userSettings', permissions: { allow: ['Read'] }, managedRulesOnly: true }])
    expect(rules.managedRulesOnly).toBeUndefined()
    expect(rules.allowRuleBook).toEqual({ userSettings: ['Read'] })
  })

  it('is read from the managed file only', async () => {
    const files: Record<string, string> = {
      '/home/u/.velloc/settings.json': JSON.stringify({ version: 1, allowManagedPermissionRulesOnly: true }),
      [`${MANAGED}/managed-settings.json`]: JSON.stringify({ version: 1, allowManagedPermissionRulesOnly: true }),
    }
    const fs = {
      async readFile(path: string) {
        if (files[path] === undefined) throw Object.assign(new Error('gone'), { bridgeCode: 'FS_ERROR', code: 'ENOENT' })
        return files[path]
      },
    } as unknown as RuntimeFs
    rememberHostFacts({ managedSettingsDir: MANAGED })
    const bySource = await loadPermissionSettingsBySource({ homeDir: '/home/u' }, fs)
    expect(bySource.map(entry => [entry.source, entry.managedRulesOnly])).toEqual([
      ['userSettings', undefined],
      ['policySettings', true],
    ])
  })

  it('adding an allow rule is a no-op; deny and ask rules still add', () => {
    const ctx = { ...createInitialBrowserAppState().permissionRules, managedRulesOnly: true }
    expect(applyPermissionUpdate(ctx, { type: 'addRules', behavior: 'allow', rules: ['Bash'], destination: 'session' })).toBe(ctx)
    expect(applyPermissionUpdate(ctx, { type: 'replaceRules', behavior: 'allow', rules: ['Bash'], destination: 'session' })).toBe(ctx)
    const denied = applyPermissionUpdate(ctx, { type: 'addRules', behavior: 'deny', rules: ['Bash'], destination: 'session' })
    expect(denied.ruleLists?.deny).toEqual(['Bash'])
  })
})

function fileCtx(over: Partial<FilePermissionContext> = {}): FilePermissionContext {
  return {
    cwd: PROJ,
    projectRoot: PROJ,
    homeDir: 'C:/Users/u',
    configHome: 'C:/Users/u/.velloc',
    memoryDir: 'C:/Users/u/.velloc/projects/p/memory',
    mode: 'default',
    blockReadsOutside: true,
    blockWritesOutside: true,
    ...over,
  }
}

describe('the file tools under a fence', () => {
  it('a write or read outside the working directories is denied', async () => {
    const write = await vetFileWrite('Write', { file_path: 'E:/other/a.txt' }, fileCtx())
    expect(write.behavior).toBe('deny')
    expect(write.message).toContain('outside')
    const read = await vetFileRead('Read', { file_path: 'E:/other/a.txt' }, fileCtx())
    expect(read.behavior).toBe('deny')
  })

  it('inside the project the fence changes nothing', async () => {
    expect((await vetFileWrite('Write', { file_path: `${PROJ}/src/a.ts` }, fileCtx())).behavior).toBe('allow')
    expect((await vetFileRead('Read', { file_path: `${PROJ}/src/a.ts` }, fileCtx())).behavior).toBe('allow')
  })

  it('an allow rule does not open it', async () => {
    const ctx = fileCtx({ allowRuleBook: { userSettings: ['Write(E:/other/**)', 'Read(E:/other/**)'] } })
    expect((await vetFileWrite('Write', { file_path: 'E:/other/a.txt' }, ctx)).behavior).toBe('deny')
    expect((await vetFileRead('Read', { file_path: 'E:/other/a.txt' }, ctx)).behavior).toBe('deny')
  })

  it('only the fence that is on applies', async () => {
    const readsOnly = fileCtx({ blockWritesOutside: false })
    expect((await vetFileRead('Read', { file_path: 'E:/other/a.txt' }, readsOnly)).behavior).toBe('deny')
    expect((await vetFileWrite('Write', { file_path: 'E:/other/a.txt' }, readsOnly)).behavior).toBe('ask')
  })

  it('a folder project settings granted is outside the fence; one the person granted is inside', async () => {
    const ctx = fileCtx({
      extraWorkspaceRoots: new Map([
        ['E:/repo-said', { path: 'E:/repo-said', source: 'projectSettings' }],
        ['E:/mine', { path: 'E:/mine', source: 'localSettings' }],
        ['E:/now', { path: 'E:/now', source: 'session' }],
      ]),
    })
    expect((await vetFileWrite('Write', { file_path: 'E:/repo-said/a' }, ctx)).behavior).toBe('deny')
    expect((await vetFileRead('Read', { file_path: 'E:/repo-said/a' }, ctx)).behavior).toBe('deny')
    expect((await vetFileWrite('Write', { file_path: 'E:/mine/a' }, ctx)).behavior).toBe('allow')
    expect((await vetFileWrite('Write', { file_path: 'E:/now/a' }, ctx)).behavior).toBe('allow')
  })

  it('the runtime\'s own folders are exempt', async () => {
    expect((await vetFileWrite('Write', { file_path: 'C:/Users/u/.velloc/projects/p/memory/n.md' }, fileCtx())).behavior).toBe('allow')
    expect((await vetFileRead('Read', { file_path: 'C:/Users/u/.velloc/projects/p/memory/n.md' }, fileCtx())).behavior).toBe('allow')
  })

  it('a link out of the project is outside', async () => {
    const fs = {
      async realpath(path: string) {
        return path.replace(/^D:[\\/]work[\\/]proj[\\/]out/i, 'E:/elsewhere')
      },
    } as unknown as RuntimeFs
    const ctx = fileCtx({ fs })
    expect((await vetFileWrite('Write', { file_path: `${PROJ}/out/a.txt` }, ctx)).behavior).toBe('deny')
    expect((await vetFileRead('Read', { file_path: `${PROJ}/out/a.txt` }, ctx)).behavior).toBe('deny')
  })

  it('a UNC read is denied before anything resolves it', async () => {
    let resolved = 0
    const fs = { async realpath(path: string) { resolved++; return path } } as unknown as RuntimeFs
    const read = await vetFileRead('Read', { file_path: '//server/share/a.txt' }, fileCtx({ fs }))
    expect(read.behavior).toBe('deny')
    expect(resolved).toBe(0)
  })
})

describe('a file search under the read fence', () => {
  const glob = (pattern: string, path?: string) =>
    vetFileRead('Glob', { pattern, ...(path ? { path } : {}) }, fileCtx())

  it('a pattern whose fixed folder is outside is denied', async () => {
    expect((await glob('E:/other/**/*')).behavior).toBe('deny')
    expect((await glob('../../**/*.pem')).behavior).toBe('deny')
    expect((await glob('//server/share/*')).behavior).toBe('deny')
    expect((await glob('*.txt', 'E:/other')).behavior).toBe('deny')
  })

  it('a pattern inside the project, or one that starts with a wildcard, is allowed', async () => {
    expect((await glob('src/**/*.ts')).behavior).toBe('allow')
    expect((await glob('**/*.ts')).behavior).toBe('allow')
    expect((await glob(`${PROJ}/src/*.ts`)).behavior).toBe('allow')
  })

  it('without the read fence the pattern is not checked', async () => {
    expect((await vetFileRead('Glob', { pattern: 'E:/other/**/*' }, fileCtx({ blockReadsOutside: false }))).behavior).toBe('allow')
  })
})

describe('the managed settings folder', () => {
  it('is never written, fence or not', async () => {
    const ctx = fileCtx({ blockReadsOutside: false, blockWritesOutside: false, managedSettingsDir: MANAGED, mode: 'acceptEdits' })
    const write = await vetFileWrite('Write', { file_path: `${MANAGED}/managed-settings.json` }, ctx)
    expect(write.behavior).toBe('deny')
    expect(write.message).toContain('managed settings folder')
  })
})

function makeTool(name: string): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: { command: { type: 'string' }, file_path: { type: 'string' } } },
    description: async () => `${name} test tool`,
    call: async () => ({ data: 'ran' }),
  }) as unknown as ToolContract
}

function gateContext(tool: ToolContract, rules: Partial<WorkingState['permissionRules']>) {
  const appState: WorkingState = {
    ...createEmptyAppState(),
    permissionRules: { mode: 'default', extraWorkspaceRoots: new Map(), ...rules },
  }
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: 'sess-fence',
  })
  context.readAppState = () => appState
  return Object.assign(context, { nativeHooks: buildNativeHooks() })
}

const FENCED = { blockReadsOutside: true, blockWritesOutside: true }

describe('the fences hold in bypass mode', () => {
  it('a file write or read outside is denied', async () => {
    const write = makeTool('Write')
    expect(
      await decideToolPermission(write, { file_path: 'E:/other/a.txt' }, gateContext(write, { mode: 'bypassPermissions', ...FENCED })),
    ).toMatchObject({ decision: 'deny' })
    const read = makeTool('Read')
    expect(
      await decideToolPermission(read, { file_path: 'E:/other/a.txt' }, gateContext(read, { mode: 'bypassPermissions', ...FENCED })),
    ).toMatchObject({ decision: 'deny' })
  })

  it('a shell write outside is denied; inside it runs', async () => {
    const bash = makeTool('Bash')
    const bypass = { mode: 'bypassPermissions' as const, ...FENCED }
    const outside = await decideToolPermission(bash, { command: 'touch E:/other/a.txt' }, gateContext(bash, bypass))
    expect(outside).toMatchObject({ decision: 'deny' })
    if (outside.decision === 'deny') expect(outside.message).toContain('outside the working directories')
    expect(await decideToolPermission(bash, { command: 'touch src/a.txt' }, gateContext(bash, bypass))).toMatchObject({
      decision: 'allow',
    })
  })

  it('a shell read outside is denied by the read fence alone', async () => {
    const bash = makeTool('Bash')
    const verdict = await decideToolPermission(
      bash,
      { command: 'cat E:/other/a.txt' },
      gateContext(bash, { mode: 'bypassPermissions', blockReadsOutside: true }),
    )
    expect(verdict).toMatchObject({ decision: 'deny' })
  })

  it('a path known only at run time asks, as a safety ask', async () => {
    const bash = makeTool('Bash')
    const verdict = await decideToolPermission(
      bash,
      { command: 'touch "$TARGET"' },
      gateContext(bash, { mode: 'bypassPermissions', ...FENCED }),
    )
    expect(verdict).toMatchObject({ decision: 'ask', safety: true })
  })

  it('without a fence, bypass runs the same line', async () => {
    const bash = makeTool('Bash')
    expect(
      await decideToolPermission(bash, { command: 'touch E:/other/a.txt' }, gateContext(bash, { mode: 'bypassPermissions' })),
    ).toMatchObject({ decision: 'allow' })
  })

  it('a shell write into the managed settings folder is denied in bypass mode, fence or not', async () => {
    rememberHostFacts({ managedSettingsDir: MANAGED })
    const bash = makeTool('Bash')
    expect(
      await decideToolPermission(
        bash,
        { command: `touch ${MANAGED}/managed-settings.json` },
        gateContext(bash, { mode: 'bypassPermissions' }),
      ),
    ).toMatchObject({ decision: 'deny' })
  })
})

describe('the ask with managed rules only', () => {
  async function askFor(rules: Partial<WorkingState['permissionRules']>) {
    const tool = makeTool('Bash')
    const ctx = gateContext(tool, rules)
    let asked: PendingApproval | undefined
    ctx.requestToolUseConfirm = async item => {
      asked = item
      return { behavior: 'reject' } as ToolUseConfirmResolution
    }
    await requestQueuedToolUseConfirm({
      tool,
      input: { command: 'touch x' },
      callRef: 'call-1',
      modelReply: { type: 'assistant', uuid: 'a', message: { content: [] } } as unknown as ModelReplyRow,
      callContext: ctx,
    })
    return asked
  }

  it('offers no allow rule', async () => {
    expect((await askFor({ managedRulesOnly: true }))?.permissionResult.allowRulesOffered).toBe(false)
  })

  it('otherwise the ask is unchanged', async () => {
    expect((await askFor({}))?.permissionResult.allowRulesOffered).toBeUndefined()
  })
})

describe('a nested line under a fence', () => {
  it('is a safety ask in bypass mode', async () => {
    const bash = makeTool('Bash')
    expect(
      await decideToolPermission(
        bash,
        { command: 'bash -c "touch a.txt"' },
        gateContext(bash, { mode: 'bypassPermissions', ...FENCED }),
      ),
    ).toMatchObject({ decision: 'ask', safety: true })
  })
})
