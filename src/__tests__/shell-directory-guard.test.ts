/**
 * The shell path check (F-13), raised through `decideToolPermission` and the
 * pure `cd` handling on the built-in native hook registry.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeConfig } from '../runtime/interfaces/RuntimeConfig'
import {
  _resetBashCwdInterceptorForTests,
  interceptBashCd,
} from '../toolkit/builtin/glic/bashCwdInterceptor'
import { formatRuleText, readFolderRule } from '../permissions/ruleText'
import { newProbeMemo } from '../permissions/gitRepositoryProbe'
import { shellPathsStayInside } from '../permissions/shellDirectoryGuard'
import type { WorkingState } from '../runtime/RuntimeTypes'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { decideToolPermission } from '../toolkit/run/toolPermissionGate'
import { buildNativeHooks } from '../nativeFeatures'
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
  rules: { mode?: string; suppressAsks?: boolean; allow?: string[]; deny?: string[]; extra?: boolean } = {},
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
      ruleLists: { allow: rules.allow ?? [], deny: rules.deny ?? [], ask: [] },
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

  it('asks for a read on another drive and offers to allow reading the folder', async () => {
    const verdict = await decide('find /e/shared/data -name x')
    expect(verdict.decision).toBe('ask')
    if (verdict.decision !== 'ask') return
    expect(verdict.metadata).toMatchObject({ reason: 'outside-read', directory: 'E:\\shared\\data' })
    expect(verdict.metadata?.suggestions).toBeUndefined()
    const file = await decide('cat E:/notes/a.txt')
    expect(file).toMatchObject({ decision: 'ask', metadata: { reason: 'outside-read', directory: 'E:\\notes' } })
  })

  it('asks for a write on another drive and offers to add the folder', async () => {
    const verdict = await decide('touch E:/data/a.txt')
    expect(verdict).toMatchObject({
      decision: 'ask',
      metadata: {
        reason: 'outside-workspace',
        directory: 'E:\\data',
        suggestions: [{ type: 'addDirectories', directories: ['E:\\data'] }],
      },
    })
  })

  it('lets a granted read folder pass reads only', async () => {
    const allow = [readFolderRule('E:\\notes')]
    expect(allow).toEqual(['Read(E:/notes/**)'])
    expect(await decide('cat E:/notes/a.txt', { allow })).toMatchObject({ decision: 'allow' })
    expect(await decide('ls E:/notes', { allow })).toMatchObject({ decision: 'allow' })
    expect((await decide('rm E:/notes/a.txt', { allow })).decision).toBe('ask')
  })

  it('follows a cd out of the project before a relative find', async () => {
    expect((await decide('cd D:/other && find . -name x')).decision).toBe('ask')
  })

  it('asks for a bash -c line whatever it holds', async () => {
    expect((await decide('bash -c "find / -name x"')).decision).toBe('ask')
    expect((await decide('bash -c "find . -name x"')).decision).toBe('ask')
  })

  it("allows the agent's own readable state, as file reads do", async () => {
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    Object.assign(context.options, { homeDir: 'C:\\Users\\me' })
    const tasks = 'C:\\Users\\me\\.velloc\\projects\\proj\\sess\\tasks'
    expect(await decideToolPermission(tool, { command: `ls '${tasks}'` }, context)).toMatchObject({
      decision: 'allow',
    })
    const skills = 'C:\\Users\\me\\.velloc\\skills\\demo'
    expect(await decideToolPermission(tool, { command: `cd '${skills}' && ls scripts` }, context)).toMatchObject({
      decision: 'allow',
    })
    expect((await decideToolPermission(tool, { command: "ls 'C:\\Users\\me\\Documents'" }, context)).decision).toBe('ask')
  })

  it('allows an added working directory', async () => {
    expect(await decide('find /e/shared/data -name x', { extra: true })).toMatchObject({
      decision: 'allow',
    })
  })

  it('denies a path a Read or Edit deny rule covers, in every mode', async () => {
    const deny = ['Read(E:/secret/**)', 'Edit(F:/locked/**)']
    for (const rules of [{ deny }, { deny, mode: 'bypassPermissions' }, { deny, suppressAsks: true }]) {
      const listed = await decide('ls E:/secret', rules)
      expect(listed).toMatchObject({ decision: 'deny', rule: 'Read(E:/secret/**)' })
      if (listed.decision === 'deny') expect(listed.message).toContain('Read(E:/secret/**)')
      expect(await decide('rm F:/locked/a.txt', rules)).toMatchObject({ decision: 'deny' })
    }
    expect(await decide('cat F:/locked/a.txt', { deny, mode: 'bypassPermissions' })).toMatchObject({
      decision: 'allow',
    })
  })

  it('asks for a directory change followed by a write, unless the line opens with a plain cd', async () => {
    const verdict = await decide('cd src && rm x')
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') expect(verdict.message).toContain('changes directory and then writes')
    expect(await decide('cd ./src && rm x')).toMatchObject({ decision: 'allow' })
    expect(await decide('cd D:/work/project/src && mkdir y')).toMatchObject({ decision: 'allow' })
    expect(await decide('cd src && rm x', { mode: 'bypassPermissions' })).toMatchObject({ decision: 'allow' })
    expect(await decide('cd src && ls')).toMatchObject({ decision: 'allow' })
  })

  it('allows a plain cd joined by ; or || when the later writes stay inside from both directories', async () => {
    expect(await decide('cd ./src; rm x')).toMatchObject({ decision: 'allow' })
    expect(await decide('cd ./src || rm x')).toMatchObject({ decision: 'allow' })
    expect(
      await decide('cd /d/work/project && node scripts/ci-run.ts --verify > logs/run.log 2>&1; echo exit $?'),
    ).toMatchObject({ decision: 'allow' })
    const verdict = await decide('cd D:/work/project/a/b; rm ../../x')
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') expect(verdict.message).toContain('changes directory and then writes')
    expect((await decide('cd src; rm x')).decision).toBe('ask')
    expect((await decide('cd ./src; cd ../lib && rm x')).decision).toBe('ask')
  })

  it('checks deny rules and outside reads on the rest read from the starting directory', async () => {
    const deny = ['Edit(D:/work/project/locked/**)']
    expect((await decide('cd ./sub; rm locked/x', { deny })).decision).toBe('deny')
    expect(await decide('cd ./sub && rm locked/x', { deny })).toMatchObject({ decision: 'allow' })
    const verdict = await decide('cd ./a/b; cat ../../x')
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') expect(verdict.message).toContain('outside the allowed working directories')
  })

  it('checks the commands no allow rule covers on a line allowed one command at a time', async () => {
    const allow = ['Bash(node tool.js:*)']
    expect(await decide('node tool.js --out E:/shared/data/x > E:/elsewhere/log', { allow })).toMatchObject({
      decision: 'allow',
    })
    expect(await decide('cd ./src && node tool.js --x > E:/elsewhere/log; echo $?', { allow })).toMatchObject({
      decision: 'allow',
    })
    const verdict = await decide('node tool.js --x; rm E:/elsewhere/x', { allow })
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') {
      expect(verdict.message).toContain('outside the allowed working directories')
      expect(verdict.metadata?.suggestedRules).toEqual(['Bash(node:*)', 'Bash(rm:*)'])
    }
  })

  it('does not let an exact rule for one command vouch for the rest of the line', async () => {
    const allow = ['Bash(rm E:/elsewhere/x)']
    expect(await decide('rm E:/elsewhere/x', { allow })).toMatchObject({ decision: 'allow' })
    const verdict = await decide('rm E:/elsewhere/x; cat C:/Users/me/.ssh/id_rsa', { allow })
    expect(verdict.decision).toBe('ask')
    if (verdict.decision === 'ask') expect(verdict.message).toContain('C:\\Users\\me\\.ssh\\id_rsa')
  })

  it('asks for a relative read after a cd while a Read deny rule applies', async () => {
    const deny = ['Read(F:/private/**)']
    expect((await decide('cd src && cat a.txt', { deny })).decision).toBe('ask')
    expect(await decide('cd ./src && cat a.txt', { deny })).toMatchObject({ decision: 'allow' })
    expect(await decide('cd src && cat a.txt')).toMatchObject({ decision: 'allow' })
  })

  it('asks for a nested command line; only bypass or an exact allow rule runs it', async () => {
    for (const line of ['bash -c "ls"', 'cmd /c dir', 'python -c "print(1)"']) {
      const verdict = await decide(line)
      expect(verdict.decision, line).toBe('ask')
      if (verdict.decision === 'ask') expect(verdict.message).toContain('nested command line')
    }
    expect(await decide('bash -c "ls"', { mode: 'bypassPermissions' })).toMatchObject({ decision: 'allow' })
    expect(await decide('bash -c "ls"', { allow: ['Bash(bash -c "ls")'] })).toMatchObject({ decision: 'allow' })
    expect((await decide('bash -c "ls"', { allow: ['Bash(bash *)'] })).decision).toBe('ask')
    expect(await decide('python script.py -c cfg')).toMatchObject({ decision: 'allow' })
  })

  describe('what "Always allow" offers on a path-check ask', () => {
    /** The rules the ask offers to keep; null when it offers none. */
    const offeredOf = (verdict: Awaited<ReturnType<typeof decide>>): string[] | null => {
      expect(verdict.decision).toBe('ask')
      if (verdict.decision !== 'ask') return []
      const rule = verdict.metadata?.suggestedRule
      if (verdict.metadata?.allowRulesOffered === false || !rule) return null
      return verdict.metadata?.suggestedRules ?? [rule]
    }
    const exactRule = (line: string) => formatRuleText({ toolName: 'Bash', ruleContent: line })

    it('offers no rule for a nested line, with a prefix rule kept or none', async () => {
      const line = 'cd D:/work/project/sub && node -e "console.log(1)" | head -5'
      expect(offeredOf(await decide(line, { allow: ['Bash(node:*)'] }))).toBeNull()
      for (const one of ['python -c "print(1)"', 'node -e "1"', 'node -e "2*3"']) {
        expect(offeredOf(await decide(one)), one).toBeNull()
        expect(offeredOf(await decide(one, { allow: ['Bash(node:*)', 'Bash(python:*)'] })), one).toBeNull()
      }
    })

    it('still runs a nested line on an exact rule already kept, beside a prefix rule that matches first', async () => {
      const line = 'node -e "1"'
      const allow = ['Bash(node:*)']
      expect(await decide(line, { allow: [...allow, exactRule(line)] })).toMatchObject({ decision: 'allow' })
      const piped = 'cd D:/work/project/sub && node -e "console.log(1)" | head -5'
      expect(await decide(piped, { allow: [...allow, exactRule(piped)] })).toMatchObject({ decision: 'allow' })
      expect((await decide('node -e "2"', { allow: [...allow, exactRule(line)] })).decision).toBe('ask')
      expect((await decide(line, { allow: [...allow, `PowerShell(${line})`] })).decision).toBe('ask')
    })

    it('keeps the per-command rules when they let the line run', async () => {
      const allow = ['Bash(node tool.js:*)']
      const line = 'node tool.js --x; rm E:/elsewhere/x'
      const offered = offeredOf(await decide(line, { allow }))
      expect(offered).toEqual(['Bash(node:*)', 'Bash(rm:*)'])
      expect(await decide(line, { allow: [...allow, ...offered!] })).toMatchObject({ decision: 'allow' })
    })

    it('offers no rule when the per-command rules would leave the line asking', async () => {
      // The read-only `cat` gets no rule of its own, so `node:*` alone would leave its outside read asking.
      const line = 'cat E:/elsewhere/a.txt && node tool.js'
      expect((await decide(line, { allow: ['Bash(node:*)'] })).decision).toBe('ask')
      expect(offeredOf(await decide(line))).toBeNull()
    })

    it('offers no rule on a safety ask', async () => {
      expect(offeredOf(await decide('rm -rf /c', { allow: ['Bash(rm:*)'] }))).toBeNull()
    })
  })

  it('denies a walk over a folder that holds a denied path, and a glob a pattern rule covers', async () => {
    expect(await decide('grep -r KEY .', { deny: ['Read(./secrets/**)'] })).toMatchObject({ decision: 'deny' })
    expect(await decide('find .', { deny: ['Read(D:/work/project/secrets/**)'] })).toMatchObject({ decision: 'deny' })
    expect(await decide('cat .env*', { deny: ['Read(**/.env*)'] })).toMatchObject({ decision: 'deny' })
    expect(await decide('cat E:/secret/k*', { deny: ['Read(E:/secret/**)'] })).toMatchObject({ decision: 'deny' })
    expect(await decide('ls src', { deny: ['Read(D:/work/project/secrets/**)'] })).toMatchObject({ decision: 'allow' })
  })

  it('does not deny a cd or a listing over a deny rule, but denies a tree walk that may reach it', async () => {
    for (const deny of [['Read(.env)'], ['Read(**/*.pem)'], ['Read(D:/work/project/secrets/**)']]) {
      expect(await decide('cd src && npm test', { deny }), deny[0]).toMatchObject({ decision: 'allow' })
      expect(await decide('ls', { deny }), deny[0]).toMatchObject({ decision: 'allow' })
      expect(await decide('grep -rn API_KEY .', { deny }), deny[0]).toMatchObject({ decision: 'deny' })
    }
    expect(await decide('cat .env', { deny: ['Read(.env)'] })).toMatchObject({ decision: 'deny' })
  })

  it('denies a redirect into a path an Edit deny rule covers, in bypass mode too', async () => {
    const deny = ['Edit(F:/locked/**)', 'Read(E:/secret/**)']
    for (const mode of [undefined, 'bypassPermissions']) {
      expect(await decide('echo x > F:/locked/a.txt', { deny, mode })).toMatchObject({ decision: 'deny' })
      expect(await decide('sort < E:/secret/key', { deny, mode })).toMatchObject({ decision: 'deny' })
    }
  })

  it('asks before a PowerShell removal of the home directory, in bypass mode too', async () => {
    const verdict = await decide('Remove-Item -Recurse -Force $env:USERPROFILE', { mode: 'bypassPermissions' }, 'PowerShell')
    expect(verdict.decision).toBe('ask')
  })

  it('keeps a root removal a safety ask over an ask rule', async () => {
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    context.readAppState().permissionRules.ruleLists!.ask = ['Bash(rm *)']
    expect(await decideToolPermission(tool, { command: 'rm -rf /c' }, context)).toMatchObject({
      decision: 'ask',
      safety: true,
    })
  })

  it('asks for a removal of a root in every mode, as a safety ask', async () => {
    for (const rules of [{}, { mode: 'bypassPermissions' }, { allow: ['Bash(rm -rf /c)'] }]) {
      expect(await decide('rm -rf /c', rules)).toMatchObject({ decision: 'ask', safety: true })
    }
    expect(await decide('rm -rf build')).toMatchObject({ decision: 'allow' })
  })

  it('asks for a write target with a wildcard outside the project only', async () => {
    expect(await decide('rm *.log')).toMatchObject({ decision: 'ask' })
    expect(await decide('cat *.log')).toMatchObject({ decision: 'allow' })
  })

  it('names what the path check found as the causes of its ask', async () => {
    const causesOf = async (command: string, rules?: Parameters<typeof contextFor>[1]) => {
      const verdict = await decide(command, rules)
      return verdict.decision === 'ask' ? verdict.metadata?.causes : 'not an ask'
    }
    expect(await causesOf('bash -c "ls"')).toEqual([{ kind: 'nested-line', lines: [expect.any(String)] }])
    expect(await causesOf('find /e/shared/data -name x')).toEqual([
      { kind: 'outside-paths', paths: [expect.stringContaining('shared')] },
    ])
    expect(await causesOf('cd "$TARGET" && find .')).toEqual([{ kind: 'runtime-paths', names: ['$TARGET', '.'] }])
    expect(await causesOf('cd src && rm x')).toContainEqual({ kind: 'writes-after-cd' })
    expect(await causesOf('cd src && cat a.txt', { deny: ['Read(F:/private/**)'] })).toEqual([
      { kind: 'relative-read-after-cd' },
    ])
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

  it('denies the ask of a session that cannot show prompts, saying why', async () => {
    const { autoRejectMessage } = await import('../permissions/denialMessages')
    const text = autoRejectMessage('Bash')
    expect(text).toContain('Permission to use Bash has been denied.')
    expect(text).toContain('no approval prompt can be shown here, so it did not run')
    expect(text).toContain('do not retry it in this session')
    expect(text).toContain('Do not claim it succeeded')
    expect(text).toContain('tell the user')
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

  it('asks for a network path, even under an added working directory', async () => {
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    context.readAppState().permissionRules.extraWorkspaceRoots?.set('\\\\server\\share', {
      path: '\\\\server\\share',
      source: 'session',
    } as never)
    expect(await decideToolPermission(tool, { command: 'ls //server/share/docs' }, context)).toMatchObject({
      decision: 'ask',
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

describe('shell working directory after a pure cd', () => {
  afterEach(() => _resetBashCwdInterceptorForTests())

  const runtimeConfig = { getEnv: () => undefined } as unknown as RuntimeConfig

  async function cd(target: string, rules?: Parameters<typeof contextFor>[1]) {
    const applied: string[] = []
    const tool = shellTool('Bash')
    const context = contextFor(tool, rules, {
      platformCapabilities: {
        session: {
          onStop: async () => ({ ok: true as const, stopped: false }),
          setAgentLoopSettings: async (params: { cwd?: string }) => {
            applied.push(params.cwd!)
            return { ok: true as const, appliedCwd: params.cwd }
          },
        },
      } as unknown as ToolCallContext['platformCapabilities'],
    })
    const result = await interceptBashCd({ command: `cd ${target}` }, context, runtimeConfig)
    return { result, applied }
  }

  it('keeps a cd inside the working directories', async () => {
    const { result, applied } = await cd('src')
    expect(applied).toEqual(['D:\\work\\project\\src'])
    expect(result).toMatchObject({ kind: 'cd', resultText: 'Changed working directory to D:\\work\\project\\src' })
  })

  it('sets a cd outside back to the starting directory and says so, in every mode', async () => {
    for (const rules of [{}, { mode: 'bypassPermissions' }]) {
      const { result, applied } = await cd('E:/other', rules)
      expect(applied).toEqual([PROJ])
      expect(result.kind).toBe('cd')
      if (result.kind !== 'cd') return
      expect(result.appliedCwd).toBe(PROJ)
      expect(result.resultText).toContain('outside the allowed working directories')
      expect(result.resultText).toContain(`Shell working directory was reset to ${PROJ}`)
    }
  })

  it('keeps a cd into a folder granted for reading', async () => {
    const { applied } = await cd('E:/notes', { allow: [readFolderRule('E:\\notes')] })
    expect(applied).toEqual(['E:/notes'])
  })

  it('keeps a cd into an added working directory', async () => {
    const { applied } = await cd('E:/shared/data/sub', { extra: true })
    expect(applied).toEqual(['E:/shared/data/sub'])
  })
})

describe('shell directory guard with links resolved', () => {
  /** A host fs whose `realpath` follows `links` (prefix → target) when asked to resolve links. */
  function linkFs(links: Record<string, string>, throwsFor: string[] = []) {
    return {
      realpath: async (raw: string, opts?: { resolveLinks?: boolean }) => {
        const p = raw.replace(/\\/g, '/')
        if (throwsFor.includes(p)) throw new Error('Failed to resolve links')
        if (!opts?.resolveLinks) return p
        for (const [link, target] of Object.entries(links)) {
          const lower = p.toLowerCase()
          if (lower === link.toLowerCase() || lower.startsWith(`${link.toLowerCase()}/`)) return target + p.slice(link.length)
        }
        return p
      },
    }
  }

  async function decideWithFs(command: string, fs: ReturnType<typeof linkFs>) {
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    context.options.fsOperations = fs as unknown as NonNullable<ToolCallContext['options']['fsOperations']>
    return decideToolPermission(tool, { command }, context)
  }

  it('asks for a write through a link in the project that leads outside it', async () => {
    const verdict = await decideWithFs('touch link/a.txt', linkFs({ 'D:/work/project/link': 'E:/outside' }))
    expect(verdict).toMatchObject({ decision: 'ask', metadata: { reason: 'outside-workspace' } })
  })

  it('allows a write in a project that itself sits behind a junction', async () => {
    const verdict = await decideWithFs('touch src/a.txt', linkFs({ 'D:/work/project': 'F:/real/project' }))
    expect(verdict).toMatchObject({ decision: 'allow' })
  })

  it('asks for a write the host cannot resolve, and lets a read of it pass', async () => {
    const fs = linkFs({}, ['D:/work/project/src/a.txt'])
    expect(await decideWithFs('touch src/a.txt', fs)).toMatchObject({ decision: 'ask' })
    expect(await decideWithFs('cat src/a.txt', fs)).toMatchObject({ decision: 'allow' })
  })
})

describe('shell paths with one probe memo', () => {
  it('asks each folder for its git repository once across two runs', async () => {
    const asked = new Map<string, number>()
    const dirStat = {
      size: 0,
      isFile: () => false,
      isDirectory: () => true,
      isSymbolicLink: () => false,
      isFIFO: () => false,
      isSocket: () => false,
      isCharacterDevice: () => false,
      isBlockDevice: () => false,
    }
    const fs = {
      realpath: async (path: string) => path,
      stat: async (path: string) => {
        const key = path.replace(/\\/g, '/')
        asked.set(key, (asked.get(key) ?? 0) + 1)
        if (key === 'D:/work/project/.git') return dirStat
        throw Object.assign(new Error('missing'), { name: 'NotFoundError' })
      },
    }
    const tool = shellTool('Bash')
    const context = contextFor(tool)
    context.options.fsOperations = fs as unknown as NonNullable<ToolCallContext['options']['fsOperations']>
    const memo = newProbeMemo()
    const first = await shellPathsStayInside('cd sub && find . -name x', 'bash', context, undefined, true, memo)
    const second = await shellPathsStayInside('cd sub && find . -name x', 'bash', context, undefined, true, memo)
    expect([first, second]).toEqual([true, true])
    expect(asked.get('D:/work/project/.git')).toBe(1)
    // Two walked reaches per run, so a rejected folder is asked once each.
    expect(asked.get('D:/work/project/HEAD')).toBe(4)
  })
})
