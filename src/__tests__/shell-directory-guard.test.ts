/**
 * The shell directory guard (F-13), raised through `decideToolPermission` on the
 * built-in native hook registry: inside the allowed directories the engine's
 * verdict stands; outside, an interactive session asks, bypass allows, and a
 * session that cannot ask is denied.
 */
import { describe, expect, it } from 'vitest'
import type { WorkingState } from '../runtime/RuntimeTypes'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { decideToolPermission } from '../toolkit/run/toolPermissionGate'
import { buildNativeHooks } from '../nativeFeatures'
import { projectHomeFor } from '../utils/conversationStoragePaths'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

const PROJ = 'D:\\work\\project'
const EXTRA = 'E:\\shared\\data'

function shellTool(name: 'Bash' | 'PowerShell'): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: { command: { type: 'string' }, cwd: { type: 'string' } } },
    description: async () => 'runs',
    call: async () => ({ data: 'ran' }),
  }) as unknown as ToolContract
}

function contextFor(
  tool: ToolContract,
  rules: { mode?: string; suppressAsks?: boolean; allow?: string[]; extra?: boolean } = {},
  extra: Partial<ToolCallContext> = {},
): ToolCallContext {
  const base = createEmptyAppState()
  const extraWorkspaceRoots = new Map<string, { path: string; source: string }>()
  if (rules.extra) extraWorkspaceRoots.set(EXTRA, { path: EXTRA, source: 'session' })
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode: rules.mode ?? 'default',
      suppressAsks: rules.suppressAsks,
      extraWorkspaceRoots,
      ruleLists: { allow: rules.allow ?? [], deny: [], ask: [] },
    },
  } as WorkingState
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: 'sess-shell-dir',
  })
  context.readAppState = () => appState
  return Object.assign(context, { nativeHooks: buildNativeHooks() }, extra)
}

async function decide(
  command: string,
  rules?: Parameters<typeof contextFor>[1],
  name: 'Bash' | 'PowerShell' = 'Bash',
  extra?: Partial<ToolCallContext>,
) {
  const tool = shellTool(name)
  return decideToolPermission(tool, { command }, contextFor(tool, rules, extra))
}

describe('shell directory guard', () => {
  it('allows a command that stays in the project', async () => {
    expect(await decide('find . -name x')).toMatchObject({ decision: 'allow' })
    expect(await decide('cd src && ls')).toMatchObject({ decision: 'allow' })
    expect(await decide('npm test')).toMatchObject({ decision: 'allow' })
  })

  it('asks for a walk of the whole filesystem, offering no folder grant', async () => {
    const verdict = await decide('cd D:/work/project && find / -name "create_installer*"')
    expect(verdict).toMatchObject({ decision: 'ask', safety: false, resume: { stage: 'hook' } })
    if (verdict.decision !== 'ask') return
    expect(verdict.message).toContain('outside the allowed working directories')
    expect(verdict.metadata?.reason).toBeUndefined()
  })

  it('asks for a directory on another drive and offers to add it', async () => {
    const verdict = await decide('find /e/shared/data -name x')
    expect(verdict.decision).toBe('ask')
    if (verdict.decision !== 'ask') return
    expect(verdict.metadata).toMatchObject({
      reason: 'outside-workspace',
      directory: 'E:\\shared\\data',
      suggestions: [{ type: 'addDirectories', directories: ['E:\\shared\\data'] }],
    })
  })

  it('follows a cd out of the project before a relative find', async () => {
    expect((await decide('cd D:/other && find . -name x')).decision).toBe('ask')
  })

  it('checks a directory inside a bash -c line', async () => {
    expect((await decide('bash -c "find / -name x"')).decision).toBe('ask')
  })

  it("allows this project's session storage but not another project's", async () => {
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    context.options.homeDir = 'C:\\Users\\me'
    const tasks = `${projectHomeFor('C:\\Users\\me', PROJ)}\\sess\\tasks`
    expect(await decideToolPermission(tool, { command: `ls '${tasks}'` }, context)).toMatchObject({
      decision: 'allow',
    })
    const other = 'C:\\Users\\me\\.velloc\\projects\\someone-else'
    expect((await decideToolPermission(tool, { command: `ls '${other}'` }, context)).decision).toBe('ask')
    const foreignWorktrees = 'E:\\repo\\.velloc\\worktrees'
    expect((await decideToolPermission(tool, { command: `find '${foreignWorktrees}'` }, context)).decision).toBe('ask')
  })

  it('allows an added working directory', async () => {
    expect(await decide('find /e/shared/data -name x', { extra: true })).toMatchObject({
      decision: 'allow',
    })
  })

  it('asks for a directory known only at run time', async () => {
    const verdict = await decide('cd "$TARGET" && find .')
    expect(verdict.decision).toBe('ask')
    if (verdict.decision !== 'ask') return
    expect(verdict.message).toContain('only known at run time')
  })

  it('lets bypass mode run it', async () => {
    expect(await decide('find / -name x', { mode: 'bypassPermissions' })).toMatchObject({
      decision: 'allow',
    })
  })

  it('lets an explicit allow rule for the command stand', async () => {
    expect(await decide('find / -name x', { allow: ['Bash(find / -name x)'] })).toMatchObject({
      decision: 'allow',
    })
  })

  it('runs for a sub-agent too, whose session cannot ask', async () => {
    const verdict = await decide('find / -name x', { suppressAsks: true }, 'Bash', {
      agentId: 'agent-1',
    })
    expect(verdict).toMatchObject({ decision: 'ask', safety: false })
  })

  it('checks PowerShell location and listing commands', async () => {
    expect((await decide('Get-ChildItem -Path C:\\ -Recurse', {}, 'PowerShell')).decision).toBe('ask')
    expect((await decide('Set-Location E:\\x; gci', {}, 'PowerShell')).decision).toBe('ask')
    expect(await decide('Get-ChildItem src -Recurse', {}, 'PowerShell')).toMatchObject({
      decision: 'allow',
    })
  })

  it('does not ask again once the person approved', async () => {
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    const first = await decideToolPermission(tool, { command: 'find / -name x' }, context)
    expect(first.decision).toBe('ask')
    if (first.decision !== 'ask') return
    const resumed = await decideToolPermission(tool, { command: 'find / -name x' }, context, {
      ...first.resume,
      askedInput: first.requestedInput,
    })
    expect(resumed).toMatchObject({ decision: 'allow' })
  })

  it('starts from the call\'s own cwd when it has one', async () => {
    const tool = shellTool('Bash')
    const outside = await decideToolPermission(tool, { command: 'find . -name x', cwd: 'E:\\elsewhere' }, contextFor(tool))
    expect(outside.decision).toBe('ask')
    const inside = await decideToolPermission(tool, { command: 'find . -name x', cwd: 'src' }, contextFor(tool))
    expect(inside).toMatchObject({ decision: 'allow' })
  })

  it('allows an added working directory on a network share', async () => {
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    context.readAppState().permissionRules.extraWorkspaceRoots?.set('\\\\server\\share', {
      path: '\\\\server\\share',
      source: 'session',
    } as never)
    expect(await decideToolPermission(tool, { command: 'ls //server/share/docs' }, context)).toMatchObject({
      decision: 'allow',
    })
  })

  it('leaves other tools alone', async () => {
    const tool = declareTool({
      name: 'Other',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async () => 'x',
      call: async () => ({ data: 'ran' }),
    }) as unknown as ToolContract
    expect(
      await decideToolPermission(tool, { command: 'find /' }, contextFor(tool)),
    ).toMatchObject({ decision: 'allow' })
  })
})
