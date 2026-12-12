/**
 * The shell's own default verdict (F-13): pure, then raised through
 * `decideToolPermission` with the path check folded into its ask.
 */
import { describe, expect, it } from 'vitest'
import { sedScriptStaysPut, shellDefaultVerdict } from '../permissions/shellDefaultVerdict'
import { shellToolSelfVerdict } from '../permissions/shellDirectoryGuard'
import { isReadOnlyShellCommand } from '../permissions/readOnlyShellCommand'
import { readShellLine } from '../permissions/shellPathReach'
import { isHostedToolReadOnly } from '../permissions/hostedToolReadOnly'
import { tokenizePowerShell } from '../utils/shellWords'
import type { WorkingState } from '../runtime/RuntimeTypes'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { decideToolPermission } from '../toolkit/run/toolPermissionGate'
import { buildNativeHooks } from '../nativeFeatures'
import { unconfiguredFs } from '../utils/fs/runtimeFs'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'

type Dialect = 'bash' | 'powershell'

async function verdict(
  command: string,
  dialect: Dialect = 'bash',
  mode = 'default',
  inside = true,
  insideWorkingDirs = inside,
) {
  let asked = 0
  let askedWorkingDirs = 0
  const result = await shellDefaultVerdict({
    command,
    dialect,
    mode,
    pathsStayInside: async () => {
      asked++
      return inside
    },
    pathsInsideWorkingDirs: async () => {
      askedWorkingDirs++
      return insideWorkingDirs
    },
  })
  return { ...result, asked, askedWorkingDirs }
}

describe('shellDefaultVerdict', () => {
  it('allows read-only lines and plain directory changes, in every mode it is asked', async () => {
    for (const mode of ['default', 'acceptEdits', 'plan']) {
      expect(await verdict('ls -la', 'bash', mode)).toMatchObject({ behavior: 'allow' })
      expect(await verdict('git status && git diff', 'bash', mode)).toMatchObject({ behavior: 'allow' })
      expect(await verdict('cd src && ls', 'bash', mode)).toMatchObject({ behavior: 'allow' })
      expect(await verdict('Get-ChildItem | Select-Object -First 3', 'powershell', mode)).toMatchObject({ behavior: 'allow' })
    }
  })

  it('asks for every other command in the default mode, naming it', async () => {
    for (const command of ['npm test', 'mkdir build', 'git add .', 'tsc', 'ls && touch x']) {
      const result = await verdict(command)
      expect(result).toMatchObject({ behavior: 'ask' })
      if (result.behavior === 'ask') expect(result.reason).toContain('not read-only')
    }
    expect((await verdict('mkdir build')).asked).toBe(0)
  })

  it('asks for a line it cannot split, more than one directory change, or git after a change', async () => {
    expect(await verdict('(cd a && ls)')).toMatchObject({ behavior: 'ask', reason: expect.stringContaining('does not split') })
    expect(await verdict('echo $(whoami)')).toMatchObject({ behavior: 'ask' })
    expect(await verdict('cd a && cd b && ls')).toMatchObject({ behavior: 'ask', reason: 'changes directory more than once' })
    expect(await verdict('cd sub && git status')).toMatchObject({ behavior: 'ask', reason: expect.stringContaining('git after') })
    expect(await verdict('cd . && git status')).toMatchObject({ behavior: 'allow' })
    expect(await verdict('git -C sub status')).toMatchObject({ behavior: 'ask' })
  })

  it('asks for a script file in default and acceptEdits mode', async () => {
    for (const mode of ['default', 'acceptEdits']) {
      for (const command of ['node build.js', 'python x.py', 'bash x.sh', './run', '. ./env.sh']) {
        expect(await verdict(command, 'bash', mode)).toMatchObject({ behavior: 'ask', reason: expect.stringContaining('runs a script') })
      }
      expect(await verdict('.\\deploy.ps1', 'powershell', mode)).toMatchObject({ behavior: 'ask' })
    }
  })

  it('names inline code by its flag, not as a script file', async () => {
    expect(await verdict('bash -c "ls"')).toMatchObject({ behavior: 'ask', reason: 'runs a script: bash -c' })
    expect(await verdict('node -e "1"')).toMatchObject({ behavior: 'ask', reason: 'runs a script: node -e' })
    expect(await verdict('pwsh -Command Get-Date', 'powershell')).toMatchObject({ behavior: 'ask', reason: 'runs a script: pwsh -Command' })
  })

  it('allows a write command in acceptEdits only when its paths stay inside', async () => {
    expect(await verdict('mkdir -p build/out', 'bash', 'acceptEdits')).toMatchObject({ behavior: 'allow', asked: 1 })
    expect(await verdict('mkdir build && cp a.txt build/', 'bash', 'acceptEdits')).toMatchObject({ behavior: 'allow' })
    expect(await verdict('rm -rf dist', 'bash', 'acceptEdits')).toMatchObject({ behavior: 'allow' })
    expect(await verdict("sed -i 's/a/b/g' x.txt", 'bash', 'acceptEdits')).toMatchObject({ behavior: 'allow' })
    expect(await verdict('Remove-Item dist -Recurse', 'powershell', 'acceptEdits')).toMatchObject({ behavior: 'allow' })
    expect(await verdict('cp a.txt ../x', 'bash', 'acceptEdits', false)).toMatchObject({ behavior: 'ask' })
  })

  it('keeps mv and cp with an option, wrappers and other commands asking in acceptEdits', async () => {
    for (const command of ['cp -t out a.txt', 'mv -S .bak a b', 'cp -r a b', 'timeout 5 rm x', 'FOO=1 rm x', 'npm install', 'echo x > f']) {
      expect(await verdict(command, 'bash', 'acceptEdits')).toMatchObject({ behavior: 'ask' })
    }
    expect(await verdict('Copy-Item a b', 'powershell', 'acceptEdits')).toMatchObject({ behavior: 'ask' })
  })

  it('asks for a sed that writes, runs or reads other files', async () => {
    for (const command of ["sed -i 's/a/b/w out' x", "sed 's/a/b/e' x", "sed -i '1r other' x", "sed -f script.sed x", "sed -i 'w copy' x"]) {
      expect(await verdict(command, 'bash', 'acceptEdits')).toMatchObject({ behavior: 'ask', reason: expect.stringContaining('sed') })
    }
  })

  it('asks for the PowerShell forms the tokenizer now reports', async () => {
    const cases: Array<[string, string]> = [
      ['#Requires -RunAsAdministrator', 'directive'],
      ['Get-ChildItem #requires -Version 7', 'directive'],
      ['& ./tool.exe', '&'],
      ['Get-Process &', '&'],
      ['using namespace System.IO', 'using'],
      ['Start-Job { Get-Date }', 'does not split'],
      ['Get-ChildItem HKCU:\\Software', 'outside the file system'],
      ['Remove-Item Env:FOO', 'outside the file system'],
    ]
    for (const [command, reason] of cases) {
      const result = await verdict(command, 'powershell', 'acceptEdits')
      expect(result, command).toMatchObject({ behavior: 'ask' })
      if (result.behavior === 'ask') expect(result.reason, command).toContain(reason)
    }
  })

  it('lets the memory tidy history search through', async () => {
    const line = 'grep -rn "build failed" C:/Users/u/.velloc/projects/p/ --include="*.jsonl" | tail -50'
    expect(await verdict(line)).toMatchObject({ behavior: 'allow' })
  })
})

describe('sed script scan', () => {
  it('passes substitutions, prints and deletes', () => {
    for (const script of ['s/a/b/g', 's|x|y|; s/c/d/2', '1d', '$!N', '/re/,/end/d', '/x/ a text', 's/;/,/g']) {
      expect(sedScriptStaysPut(script), script).toBe(true)
    }
  })
  it('refuses commands and flags that reach other files', () => {
    for (const script of ['w out', 's/a/b/w out', 's/a/b/e', 'e date', '1r file', 'R file', 'W out', 'k', 's/a/b']) {
      expect(sedScriptStaysPut(script), script).toBe(false)
    }
  })
})

describe('PowerShell tokenizer additions', () => {
  it('reports #requires and turns a lone & into an operator, but keeps 2>&1', () => {
    expect(tokenizePowerShell('#Requires -Version 7').directives).toEqual(['#requires'])
    expect(tokenizePowerShell('# just a note').directives).toBeUndefined()
    expect(tokenizePowerShell('& ./x.ps1').tokens[0]).toMatchObject({ kind: 'op', text: '&' })
    const merged = tokenizePowerShell('git status 2>&1').tokens
    expect(merged.some(t => t.kind === 'op' && t.text === '&')).toBe(false)
    expect(isReadOnlyShellCommand('Get-ChildItem #requires -RunAsAdministrator', 'powershell')).toBe(false)
  })

  it('counts a PowerShell write fed by the pipeline as an unknown target', () => {
    const reading = readShellLine('Get-ChildItem *.log | Remove-Item', 'powershell', { cwd: 'D:\\p', hostCwd: 'D:\\p' })
    expect(reading.reach.some(r => r.path === null && r.op === 'change')).toBe(true)
    const named = readShellLine('Get-Content a.txt | Set-Content b.txt', 'powershell', { cwd: 'D:\\p', hostCwd: 'D:\\p' })
    expect(named.reach.every(r => r.path !== null)).toBe(true)
  })
})

// --- through the gate ------------------------------------------------------

const PROJ = 'D:\\work\\project'

function shellTool(name: 'Bash' | 'PowerShell'): ToolContract {
  return declareTool({
    name,
    argsSchema: { type: 'object' as const, properties: { command: { type: 'string' } } },
    description: async () => 'runs',
    selfVerdict: (input: Record<string, unknown>, context: ToolCallContext) => shellToolSelfVerdict(name, input, context),
    readsOnly: (input: Record<string, unknown>) => isHostedToolReadOnly(name, false, input),
    call: async () => ({ data: 'ran' }),
  }) as unknown as ToolContract
}

function contextFor(tool: ToolContract, mode: string, allow: string[] = []): ToolCallContext {
  const base = createEmptyAppState()
  const appState: WorkingState = {
    ...base,
    permissionRules: {
      ...base.permissionRules,
      mode,
      extraWorkspaceRoots: new Map(),
      ruleLists: { allow, deny: [], ask: [] },
    },
  } as WorkingState
  const context = createNoopToolUseContext({
    tools: [tool],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    cwd: PROJ,
    projectRoot: PROJ,
    sessionId: 'sess-shell-default',
  })
  context.readAppState = () => appState
  return Object.assign(context, { nativeHooks: buildNativeHooks() })
}

async function decide(command: string, mode = 'default', allow: string[] = [], name: 'Bash' | 'PowerShell' = 'Bash') {
  const tool = shellTool(name)
  return decideToolPermission(tool, { command }, contextFor(tool, mode, allow))
}

describe('the shell default through the gate', () => {
  it('asks for a command that is not read-only in the default mode; an allow rule settles it', async () => {
    expect(await decide('npm test')).toMatchObject({ decision: 'ask', message: expect.stringContaining('npm test') })
    expect(await decide('npm test', 'default', ['Bash(npm test)'])).toMatchObject({ decision: 'allow' })
    expect(await decide('git log --oneline')).toMatchObject({ decision: 'allow' })
  })

  it('offers the switch to acceptEdits on a line of edits, and acceptEdits allows it', async () => {
    const asked = await decide('mkdir build')
    expect(asked).toMatchObject({ decision: 'ask' })
    if (asked.decision === 'ask') expect(asked.metadata?.suggestions).toContainEqual({ type: 'setMode', mode: 'acceptEdits' })
    expect(await decide('mkdir build', 'acceptEdits')).toMatchObject({ decision: 'allow' })
    const tests = await decide('npm test')
    if (tests.decision === 'ask') expect(tests.metadata?.suggestions).toBeUndefined()
  })

  it('offers the mode switch only where acceptEdits would allow the line', async () => {
    const offered = async (command: string) => {
      const verdict = await decide(command)
      expect(verdict, command).toMatchObject({ decision: 'ask' })
      return verdict.decision === 'ask' && (verdict.metadata?.suggestions ?? []).some(s => s.type === 'setMode')
    }
    expect(await offered('mkdir a && cp b a/')).toBe(true)
    expect(await offered('npm test && mkdir a')).toBe(false)
    expect(await offered('cp -r a b')).toBe(false)
    expect(await offered('cd a && cd b && mkdir x')).toBe(false)
    expect(await offered("sed -i 's/a/b/w log' f.txt")).toBe(false)
  })

  it('offers no mode switch when a path finding would still ask in acceptEdits', async () => {
    const outside = await decide('cp a.txt E:/data/a.txt')
    expect(outside).toMatchObject({ decision: 'ask', metadata: { directory: 'E:\\data' } })
    if (outside.decision === 'ask') {
      expect(outside.metadata?.suggestions).toContainEqual({ type: 'addDirectories', directories: ['E:\\data'] })
      expect(outside.metadata?.suggestions).not.toContainEqual({ type: 'setMode', mode: 'acceptEdits' })
    }
  })

  it('folds the path findings and the folder offer into the default ask', async () => {
    const outside = await decide('cp a.txt E:/data/a.txt', 'acceptEdits')
    expect(outside).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'outside-workspace', directory: 'E:\\data' },
    })
    if (outside.decision === 'ask') {
      expect(outside.message).toContain('outside the allowed working directories')
      expect(outside.metadata?.suggestions).toContainEqual({ type: 'addDirectories', directories: ['E:\\data'] })
    }
  })

  it('asks for a PowerShell removal fed by the pipeline in acceptEdits', async () => {
    const verdict = await decide('Get-ChildItem *.log | Remove-Item', 'acceptEdits', [], 'PowerShell')
    expect(verdict).toMatchObject({ decision: 'ask' })
    if (verdict.decision === 'ask') expect(verdict.message).toContain('only known at run time')
  })

  it('refuses a call with no command as invalid input instead of asking', async () => {
    for (const name of ['Bash', 'PowerShell'] as const) {
      const tool = shellTool(name)
      for (const [label, input] of [['empty args', {}], ['blank command', { command: '  ' }]] as const) {
        const verdict = await decideToolPermission(tool, input, contextFor(tool, 'default'))
        expect(verdict, `${name} ${label}`).toMatchObject({
          decision: 'deny',
          message: 'Permission denied: Invalid input: Missing required field "command"',
        })
      }
    }
  })

  it('denies under dontAsk, allows under bypass, and refuses writes in plan mode', async () => {
    expect(await decide('npm test', 'bypassPermissions')).toMatchObject({ decision: 'allow' })
    expect(await decide('mkdir x', 'plan')).toMatchObject({ decision: 'deny' })
    expect(await decide('ls', 'plan')).toMatchObject({ decision: 'allow' })
    // dontAsk turns the ask into a refusal where the ask is settled; the verdict itself asks.
    expect(await decide('npm test', 'dontAsk')).toMatchObject({ decision: 'ask' })
  })
})

describe('git after a directory change', () => {
  it('marks only that ask as one that offers no rule', async () => {
    expect(await verdict('cd sub && git status')).toMatchObject({ behavior: 'ask', repositoryConfig: true })
    expect(await verdict('cd a && cd b && ls')).not.toHaveProperty('repositoryConfig')
    expect(await verdict('git -C sub status')).not.toHaveProperty('repositoryConfig')
    expect(await verdict('npm test')).not.toHaveProperty('repositoryConfig')
  })

  it('goes on in acceptEdits when every path is inside the working directories', async () => {
    const inside = await verdict('cd sub && git status', 'bash', 'acceptEdits', true, true)
    expect(inside).toMatchObject({ behavior: 'allow', askedWorkingDirs: 1 })
    // The later steps still decide: a git command that is not read-only asks.
    expect(await verdict('cd sub && git commit -m x', 'bash', 'acceptEdits', true, true)).toMatchObject({
      behavior: 'ask',
      reason: expect.stringContaining('not read-only'),
    })
    expect(await verdict('cd sub && git status', 'bash', 'acceptEdits', true, false)).toMatchObject({
      behavior: 'ask',
      repositoryConfig: true,
    })
    const plain = await verdict('cd sub && git status', 'bash', 'default', true, true)
    expect(plain).toMatchObject({ behavior: 'ask', repositoryConfig: true, askedWorkingDirs: 0 })
    expect(await verdict('cd a && cd b && git status', 'bash', 'acceptEdits', true, true)).toMatchObject({
      behavior: 'ask',
      reason: 'changes directory more than once',
    })
  })

  it('allows a read-only git after a change inside the working directories in acceptEdits, through the gate', async () => {
    expect(await decide('cd sub && git diff -- a.txt | cat', 'acceptEdits')).toMatchObject({ decision: 'allow' })
    expect(await decide('cd D:/work/project/sub && git status', 'acceptEdits')).toMatchObject({ decision: 'allow' })
  })

  it('still asks in acceptEdits when the folder entered is laid out as a repository', async () => {
    const tool = shellTool('Bash')
    const context = contextFor(tool, 'acceptEdits')
    const layout = new Set(['d:/work/project/sub/head', 'd:/work/project/sub/objects'])
    const stat = async (path: string) => {
      const key = path.replace(/\\/g, '/').toLowerCase()
      const base = await unconfiguredFs.stat(path)
      return { ...base, isFile: () => key.endsWith('/head') && layout.has(key), isDirectory: () => key.endsWith('/objects') && layout.has(key) }
    }
    Object.assign(context.options, { fsOperations: { ...unconfiguredFs, stat } })
    expect(await decideToolPermission(tool, { command: 'cd sub && git status' }, context)).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config', allowRulesOffered: false },
    })
    expect(await decideToolPermission(tool, { command: 'cd other && git status' }, context)).toMatchObject({
      decision: 'allow',
    })
  })

  it('still asks in acceptEdits for a change outside, one let in only by a read rule, or a write after it', async () => {
    expect(await decide('cd E:/data && git status', 'acceptEdits')).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config', allowRulesOffered: false },
    })
    expect(await decide('cd E:/data && git status', 'acceptEdits', ['Read(E:/data/**)'])).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config', allowRulesOffered: false },
    })
    expect(await decide('cd sub && git status > out.txt', 'acceptEdits')).toMatchObject({ decision: 'ask' })
  })

  it('asks through the gate with the reason and no rule to keep in the default mode', async () => {
    expect(await decide('cd sub && git diff -- a.txt | cat')).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config', allowRulesOffered: false },
    })
    // A folder offer folded in keeps the reason the dialog explains.
    expect(await decide('cd E:/data && git status')).toMatchObject({
      decision: 'ask',
      metadata: { reason: 'repository-config', allowRulesOffered: false },
    })
    const plain = await decide('npm test')
    if (plain.decision !== 'ask') throw new Error(`expected an ask, got ${plain.decision}`)
    expect(plain.metadata?.allowRulesOffered).toBeUndefined()
    expect(plain.metadata?.reason).toBeUndefined()
  })
})
