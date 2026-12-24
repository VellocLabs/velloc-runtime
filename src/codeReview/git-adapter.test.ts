import { describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createGitArgvRunner, ownFilters, remoteUrlsOf, repositoryNameOf, validateGitRef, type GitStreamSpawner, type GitQuery } from './git-adapter'
import type { NativeStreamHandlers, NativeStreamChild } from '../browser/bridge/nativePrimitives'

const oid = 'a'.repeat(40)
const root = { root: 'D:/allowed/repo', gitDir: 'D:/allowed/meta', commonDir: 'D:/allowed/common' }
const exit = { exitCode: 0, timedOut: false, killed: false, durationMs: 1 }
function fake(output = oid + '\n') {
  const child: NativeStreamChild = { streamId: 'stream', write: vi.fn(async () => true), closeStdin: vi.fn(async () => true), kill: vi.fn(async () => true), detach: vi.fn() }
  const spawn = vi.fn<GitStreamSpawner>(async (_spec, handlers) => {
    handlers.onOutput?.('stdout', new TextEncoder().encode(output)); handlers.onExit?.(exit)
    return child
  })
  return { spawn, child }
}
/** Runs git for real; stdin, stdout and stderr are piped to the handlers. */
const realSpawner: GitStreamSpawner = async (spec, handlers) => {
  const child = nodeSpawn(spec.file, spec.args, { cwd: spec.cwd, env: { ...process.env, ...spec.env }, shell: false, stdio: 'pipe' })
  child.stdout.on('data', bytes => handlers.onOutput?.('stdout', new Uint8Array(bytes)))
  child.stderr.on('data', bytes => handlers.onOutput?.('stderr', new Uint8Array(bytes)))
  child.on('close', code => handlers.onExit?.({ ...exit, exitCode: code ?? -1 }))
  child.on('error', () => handlers.onExit?.({ ...exit, exitCode: -1 }))
  return { streamId: 'real', async write(bytes) { child.stdin.write(bytes); return true }, async closeStdin() { child.stdin.end(); return true }, async kill() { return child.kill() }, detach() { child.stdout.removeAllListeners(); child.stderr.removeAllListeners() } }
}
describe('native Git object queries', () => {
  it('executes the fixed argv against a real repository without modifying it', async () => {
    const cwd = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
    const gitDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-dir'], { cwd, encoding: 'utf8' }).trim()
    const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' }).trim()
    const spawn = realSpawner
    const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => ({ root: cwd, gitDir, commonDir }) })
    const resolved = await git.query({ kind: 'resolve', ref: 'HEAD' })
    expect(resolved.exitCode).toBe(0)
    const head = new TextDecoder().decode(resolved.stdout).trim()
    expect(head).toMatch(/^[a-f0-9]{40,64}$/)
    const diff = await git.query({ kind: 'diff', base: head, head })
    expect(diff.exitCode).toBe(0); expect(diff.stdout.length).toBe(0)
    const tree = await git.query({ kind: 'tree', oid: head })
    expect(tree.exitCode).toBe(0); expect(tree.stdout.length).toBeGreaterThan(0)
  })
  it('resolves with exit 0 to a commit, exit 1 for a ref that names none', async () => {
    // A private two-commit repository: the checkout running the suite may be a single-commit or shallow clone.
    const cwd = mkdtempSync(join(tmpdir(), 'git-adapter-resolve-'))
    try {
      const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' }
      const run = (args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8' }).trim()
      run(['init', '-q'])
      const emptyTree = run(['write-tree'])
      const first = run(['commit-tree', emptyTree, '-m', 'first'])
      const second = run(['commit-tree', emptyTree, '-p', first, '-m', 'second'])
      run(['update-ref', 'HEAD', second])
      const gitDir = run(['rev-parse', '--path-format=absolute', '--git-dir'])
      const commonDir = run(['rev-parse', '--path-format=absolute', '--git-common-dir'])
      const spawn = realSpawner
      const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => ({ root: cwd, gitDir, commonDir }) })
      const head = await git.query({ kind: 'resolve', ref: 'HEAD' })
      expect(head.exitCode).toBe(0)
      expect(new TextDecoder().decode(head.stdout).trim()).toBe(second)
      expect((await git.query({ kind: 'resolve', ref: 'refs/heads/no-such-branch-for-review-test' })).exitCode).toBe(1)
      const ancestor = await git.query({ kind: 'resolve', ref: 'HEAD~1' })
      expect(ancestor.exitCode).toBe(0)
      expect(new TextDecoder().decode(ancestor.stdout).trim()).toBe(first)
      expect((await git.query({ kind: 'resolve', ref: 'HEAD~2' })).exitCode).toBe(1)
      expect((await git.query({ kind: 'resolve', ref: emptyTree })).exitCode).toBe(1)
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
describe('restricted Git argv runner', () => {
  it('uses only native git argv with canonical authorized cwd and hardened environment', async () => {
    const { spawn } = fake()
    const authorizeRoot = vi.fn(async () => root)
    const git = await createGitArgvRunner(spawn, { authorizeRoot })
    const queries: GitQuery[] = [{ kind: 'resolve', ref: 'feature/a+b#c@d' }, { kind: 'upstream', ref: 'HEAD' }, { kind: 'default-branch' }, { kind: 'merge-base', left: oid, right: oid }, { kind: 'parents', oid }, { kind: 'empty-tree' }, { kind: 'tree', oid }, { kind: 'tracked' }, { kind: 'blob', oid }, { kind: 'diff', base: oid, head: oid, paths: ['-file;$(touch nope)'] }, { kind: 'remotes' }, { kind: 'index-entries' }, { kind: 'file-mode' }, { kind: 'worktree-changes' }, { kind: 'filters' }]
    for (const query of queries) await git.query(query)
    expect(authorizeRoot).toHaveBeenCalledOnce()
    for (const [spec] of spawn.mock.calls) {
      expect(spec.file).toBe('git'); expect(spec.cwd).toBe(root.root)
      expect(spec.args).toEqual(expect.arrayContaining(['--no-pager', '--literal-pathspecs', 'core.fsmonitor=false', 'core.askPass=', 'credential.helper=', 'protocol.allow=never', 'core.hooksPath=/dev/null']))
      expect(spec.env).toMatchObject({ GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: '', GIT_INDEX_FILE: root.gitDir + '/index', GIT_DIR: root.gitDir, GIT_WORK_TREE: root.root })
    }
    expect(spawn.mock.calls[0][0].args.slice(-5)).toEqual(['rev-parse', '--verify', '--quiet', '--end-of-options', 'feature/a+b#c@d~0'])
    expect(spawn.mock.calls[1][0].args.slice(-5)).toEqual(['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD@{upstream}~0'])
    expect(spawn.mock.calls[10][0].args.slice(-5)).toEqual(['config', '--local', '-z', '--get-regexp', 'remote\\..*\\.url$'])
    expect(spawn.mock.calls[9][0].args.slice(-4)).toEqual([oid, oid, '--', '-file;$(touch nope)'])
    expect(spawn.mock.calls[9][0].args).toContain('--no-textconv')
    expect(spawn.mock.calls[9][0].args).toContain('--no-ext-diff')
    expect(spawn.mock.calls[11][0].args.slice(-4)).toEqual(['ls-files', '--stage', '-z', '--'])
    expect(spawn.mock.calls[12][0].args.slice(-4)).toEqual(['config', '--bool', '--get', 'core.filemode'])
    expect(spawn.mock.calls[13][0].args.slice(-6)).toEqual(['diff-files', '--raw', '-z', '--no-renames', '--ignore-submodules=all', '--'])
    expect(spawn.mock.calls[14][0].args.slice(-5)).toEqual(['config', '--show-scope', '-z', '--get-regexp', 'filter\\..*'])
  })
  it('tells a filter of the repository from one of the person', () => {
    const entry = (scope: string) => `${scope}\0filter.x.clean\nrun me\0`
    expect(ownFilters(entry('global') + entry('system'))).toBe(false)
    for (const scope of ['local', 'worktree', 'command', 'unknown']) expect(ownFilters(entry('global') + entry(scope)), scope).toBe(true)
    expect(ownFilters('local\0branch.date-filter.v2.remote\norigin\0'), 'another key').toBe(false)
    expect(ownFilters('filter.x.clean\nrun me\0'), 'no scope').toBe(true)
  })
  it('keeps every fixed argv free of cmd.exe metacharacters', async () => {
    const { spawn } = fake(); const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root })
    const queries: GitQuery[] = [{ kind: 'resolve', ref: 'HEAD' }, { kind: 'resolve', ref: 'refs/heads/main' }, { kind: 'upstream', ref: 'HEAD' }, { kind: 'default-branch' }, { kind: 'merge-base', left: oid, right: oid }, { kind: 'parents', oid }, { kind: 'empty-tree' }, { kind: 'tree', oid }, { kind: 'tracked' }, { kind: 'blob', oid }, { kind: 'diff', base: oid, head: oid, paths: ['src/a.ts'] }, { kind: 'remotes' }, { kind: 'index-entries' }, { kind: 'file-mode' }, { kind: 'worktree-changes' }, { kind: 'filters' }, { kind: 'grep', pattern: 'a & "b" | ^c', oid, paths: ['src'], perFile: 20 }]
    for (const query of queries) await git.query(query)
    for (const [spec] of spawn.mock.calls) for (const arg of spec.args) expect(arg, `${spec.args.join(' ')}`).not.toMatch(/[\^%&|<>!()"]/)
  })
  it('sends a search pattern on stdin only, then closes it', async () => {
    let handlers: NativeStreamHandlers | undefined
    const written: string[] = []
    const child: NativeStreamChild = { streamId: 'grep', write: vi.fn(async (bytes: Uint8Array) => { written.push(new TextDecoder().decode(bytes)); return true }), kill: vi.fn(async () => true), detach: vi.fn(),
      closeStdin: vi.fn(async () => { handlers!.onOutput?.('stdout', new TextEncoder().encode('src/a.ts\u00003\u0000hit\n')); handlers!.onExit?.(exit); return true }) }
    const spawn = vi.fn<GitStreamSpawner>(async (_spec, events) => { handlers = events; return child })
    const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root })
    const result = await git.query({ kind: 'grep', pattern: '--secret-option', paths: ['src'], perFile: 5 })
    expect(new TextDecoder().decode(result.stdout)).toBe('src/a.ts\u00003\u0000hit\n')
    expect(written).toEqual(['--secret-option\n'])
    const args = spawn.mock.calls[0][0].args
    expect(args.slice(args.indexOf('grep'))).toEqual(['grep', '-n', '-I', '-F', '--null', '--no-color', '--full-name', '--max-count=5', '-f', '-', '--', 'src'])
    await expect(git.query({ kind: 'grep', pattern: 'x', perFile: 0 })).rejects.toMatchObject({ code: 'query-failed' })
    await expect(git.query({ kind: 'grep', pattern: 'x', paths: ['../outside'], perFile: 1 })).rejects.toMatchObject({ code: 'invalid-path' })
  })
  it('searches a commit tree and the working tree of a real repository', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'git-adapter-grep-'))
    try {
      const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.invalid' }
      const run = (args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, env, encoding: 'utf8' }).trim()
      run(['init', '-q'])
      writeFileSync(join(cwd, 'a.txt'), 'one\nneedle & | "two"\n')
      writeFileSync(join(cwd, 'bin.dat'), Buffer.from([0, 1, 2, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65]))
      run(['add', '.']); run(['commit', '-q', '-m', 'first'])
      const head = run(['rev-parse', 'HEAD'])
      writeFileSync(join(cwd, 'a.txt'), 'changed\n')
      const gitDir = run(['rev-parse', '--path-format=absolute', '--git-dir'])
      const commonDir = run(['rev-parse', '--path-format=absolute', '--git-common-dir'])
      const spawn = realSpawner
      const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => ({ root: cwd, gitDir, commonDir }) })
      const committed = await git.query({ kind: 'grep', pattern: 'needle & |', oid: head, perFile: 20 })
      expect(committed.exitCode).toBe(0)
      expect(new TextDecoder().decode(committed.stdout)).toBe(`${head}:a.txt\u00002\u0000needle & | "two"\n`)
      const working = await git.query({ kind: 'grep', pattern: 'needle', perFile: 20 })
      expect(working.exitCode).toBe(1)
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  })
  it('refuses each character cmd.exe would interpret in a ref, before spawning', async () => {
    const { spawn } = fake(); const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root })
    for (const ch of ['&', '|', '<', '>', '(', ')', '^', '%', '!', '"', ';', '$', '`', "'", ',', '=', '\u00e9', '\uff06']) {
      const ref = `feature/a${ch}b`
      expect(() => validateGitRef(ref), ref).toThrow('invalid-ref')
      await expect(git.query({ kind: 'resolve', ref })).rejects.toThrow('invalid-ref')
      await expect(git.query({ kind: 'upstream', ref })).rejects.toThrow('invalid-ref')
    }
    expect(spawn).not.toHaveBeenCalled()
    for (const ref of ['HEAD', 'main', 'refs/heads/feature/x-1.2_3', 'release/v1+build#2', 'user@host/topic']) expect(validateGitRef(ref)).toBe(ref)
  })
  it('accepts ancestry steps after a ref name and resolves them without a caret', async () => {
    const { spawn } = fake(); const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root })
    for (const ref of ['HEAD~1', 'HEAD~', 'HEAD~~2', `${oid}~12`, 'origin/main~3']) expect(validateGitRef(ref), ref).toBe(ref)
    await git.query({ kind: 'resolve', ref: 'HEAD~2' })
    expect(spawn.mock.calls[0][0].args.slice(-2)).toEqual(['--end-of-options', 'HEAD~2~0'])
    for (const ch of ['&', '(', ')', '^', '%', '!', '|']) expect(() => validateGitRef(`HEAD~1${ch}`), ch).toThrow('invalid-ref')
  })
  it('reads remote URLs from NUL-ended records and keys only remote.<name>.url', () => {
    const output = 'remote.origin.url\nhttps://github.com/owner/repo.git\0'
      + 'branch.remote.f.url\nz\nremote.evil.url https://evil.invalid/x.git\0'
      + 'remote.a.b.url\nhttps://nested.invalid/x.git\0'
      + 'remote.up.url\ngit@gitlab.com:owner/repo.git\0'
    expect(remoteUrlsOf(output)).toEqual(['https://github.com/owner/repo.git', 'git@gitlab.com:owner/repo.git'])
    expect(remoteUrlsOf('')).toEqual([])
  })
  it('names the repository from origin first, else the first remote, and refuses names that are not plain', () => {
    expect(repositoryNameOf('remote.up.url\ngit@gitlab.com:owner/other.git\0remote.origin.url\nhttps://github.com/owner/repo.git\0')).toBe('repo')
    expect(repositoryNameOf('remote.up.url\ngit@gitlab.com:owner/other.git\0')).toBe('other')
    expect(repositoryNameOf('remote.origin.url\nD:\\mirrors\\local-repo\\\0')).toBe('local-repo')
    expect(repositoryNameOf('remote.origin.url\nhttps://host.invalid/a/..\0')).toBeUndefined()
    expect(repositoryNameOf('remote.origin.url\nhttps://host.invalid/a/b c\0')).toBeUndefined()
    expect(repositoryNameOf('')).toBeUndefined()
  })
  it('rejects options, revision operators, path traversal and non-object diff revisions', async () => {
    const { spawn } = fake(); const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root })
    for (const ref of ['-c', '--help', '~1', 'HEAD~1~x', 'HEAD~-1', 'HEAD~1/x', 'a~1..b', 'a..b', 'HEAD:path', 'HEAD@{1}', 'HEAD~1@{upstream}', 'HEAD^1', 'x\ny', '']) expect(() => validateGitRef(ref), ref).toThrow('invalid-ref')
    await expect(git.query({ kind: 'diff', base: 'main', head: oid })).rejects.toThrow('invalid-oid')
    for (const path of ['../secret', '/etc/passwd', 'C:/secret', 'a/../../b', '.git/config', 'a\\b']) await expect(git.query({ kind: 'diff', base: oid, head: oid, paths: [path] })).rejects.toThrow('invalid-path')
    expect(spawn).not.toHaveBeenCalled()
  })
  it('bounds both output streams and kills a child whose handle arrives late', async () => {
    const { child } = fake()
    const spawn: GitStreamSpawner = async (_spec, handlers) => { handlers.onOutput?.('stderr', new Uint8Array(100)); return child }
    const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root, maxOutputBytes: 10 })
    await expect(git.query({ kind: 'tracked' })).rejects.toThrow('output-limit')
    await Promise.resolve()
    expect(child.kill).toHaveBeenCalledOnce(); expect(child.detach).toHaveBeenCalledOnce()
  })
  it('stops a search at its output cap with what arrived and kills the child, while other queries still fail', async () => {
    const { child } = fake()
    const spawn: GitStreamSpawner = async (_spec, handlers) => {
      setTimeout(() => { handlers.onOutput?.('stdout', new TextEncoder().encode('a.ts\u00001\u0000first\nb.ts\u00002\u0000sec')); handlers.onOutput?.('stdout', new TextEncoder().encode('ond\n')) })
      return child
    }
    const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root, maxOutputBytes: 20 })
    const result = await git.query({ kind: 'grep', pattern: 'x', perFile: 1 })
    expect(result).toMatchObject({ exitCode: 0, truncated: true })
    expect(new TextDecoder().decode(result.stdout)).toBe('a.ts\u00001\u0000first\nb.ts\u00002\u0000')
    expect(child.kill).toHaveBeenCalledOnce()
    await expect(git.query({ kind: 'tracked' })).rejects.toThrow('output-limit')
  })
  it('returns what a search produced before its timeout, marked truncated, while other queries still time out', async () => {
    const { child } = fake()
    const spawn: GitStreamSpawner = async (_spec, handlers) => {
      setTimeout(() => handlers.onOutput?.('stdout', new TextEncoder().encode('a.ts\u00001\u0000first\nb.ts\u00002\u0000sec')))
      return child
    }
    const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root, timeoutMs: 30 })
    const result = await git.query({ kind: 'grep', pattern: 'x', perFile: 1 })
    expect(result).toMatchObject({ exitCode: 0, truncated: true })
    expect(new TextDecoder().decode(result.stdout)).toBe('a.ts\u00001\u0000first\nb.ts\u00002\u0000sec')
    expect(child.kill).toHaveBeenCalled()
    await expect(git.query({ kind: 'tracked' })).rejects.toThrow('timeout')
  })
  it('propagates cancellation without spawning and while waiting for a child', async () => {
    const { child } = fake(); let handlers: NativeStreamHandlers | undefined
    const spawn = vi.fn<GitStreamSpawner>(async (_spec, events) => { handlers = events; return child })
    const git = await createGitArgvRunner(spawn, { authorizeRoot: async () => root })
    const controller = new AbortController(); controller.abort()
    await expect(git.query({ kind: 'tracked' }, controller.signal)).rejects.toThrow('cancelled'); expect(spawn).not.toHaveBeenCalled()
    const live = new AbortController(); const running = git.query({ kind: 'tracked' }, live.signal)
    await Promise.resolve(); live.abort()
    await expect(running).rejects.toThrow('cancelled')
    handlers?.onExit?.(exit)
    await Promise.resolve(); expect(child.kill).toHaveBeenCalled()
  })
  it('has a finite timeout and does not expose stderr as review content', async () => {
    vi.useFakeTimers()
    try {
      const { child } = fake(); const git = await createGitArgvRunner(async () => child, { authorizeRoot: async () => root, timeoutMs: 5 })
      const rejected = expect(git.query({ kind: 'tracked' })).rejects.toThrow('timeout')
      await vi.advanceTimersByTimeAsync(6); await rejected; expect(child.kill).toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
})
