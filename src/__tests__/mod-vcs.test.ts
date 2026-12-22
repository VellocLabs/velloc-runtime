/**
 * `$.vcs` and the `vcs.*` events (F-25) over a real `ModRuntime` and a real
 * git repository in a temporary folder: what the engine answers for git, whose
 * copy is whose, what a hook may and may not say, and the copy a sub-agent gets.
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, promises, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openSubagentCopy } from '../agents/agentCopy'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import type { ModProcessHost } from '../mods/modProcess'
import type { ModVcsFs } from '../mods/vcs/modVcs'
import type { ToolCallContext } from '../toolkit/toolCallContext'

const ports: MessagePort[] = []
const runtimes: ModRuntime[] = []
let base = ''
let repo = ''

const slashed = (path: string): string => path.replace(/\\/g, '/')
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

beforeEach(() => {
  base = slashed(realpathSync.native(mkdtempSync(join(tmpdir(), 'mod-vcs-'))))
  repo = `${base}/repo`
  mkdirSync(`${repo}/src`, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'core.autocrlf', 'false')
  writeFileSync(`${repo}/a.txt`, 'one\ntwo\n')
  writeFileSync(`${repo}/src/b.txt`, 'b\n')
  writeFileSync(`${repo}/.gitignore`, '.velloc/\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'first')
})
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of ports.splice(0)) port.close()
  rmSync(base, { recursive: true, force: true })
})

const nodeFs: ModVcsFs = {
  stat: path => promises.stat(path),
  readFile: path => promises.readFile(path, 'utf8'),
  readdir: path => promises.readdir(path, { withFileTypes: true }),
  realpath: path => promises.realpath(path),
}

const nodeProcess: ModProcessHost = {
  run: ([file, ...args], init) =>
    new Promise(resolve => {
      execFile(file!, args, { cwd: init.cwd, env: { ...process.env, ...init.env }, encoding: 'utf8' }, (error, stdout, stderr) =>
        resolve({ exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }),
      )
    }),
}

let uniq = 0
function world(modules: Record<string, string>, options: { fs?: false; cwd?: string } = {}) {
  const reports: string[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
  uniq += 1
  const id = `s${uniq}`
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path => `export function register(on) {\n${modules[path.split('/')[2]!]}\n}\n// load ${uniq}`,
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      ports.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      return { port: channel.port1, closed: new Promise(() => {}), close: () => {} }
    },
    session: {
      id: () => id,
      cwd: () => options.cwd ?? repo,
      process: nodeProcess,
      repo: async () => ({ root: repo, remote: null, internal: false, name: null }),
    },
    ...(options.fs === false ? {} : { vcsFs: nodeFs }),
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  const logged = (plugin: string): any[] =>
    reports.filter(line => line.startsWith(`${plugin}: {`) || line.startsWith(`${plugin}: [`)).map(line => JSON.parse(line.slice(plugin.length + 2)))
  return { runtime, logged, reports }
}

/** A module that runs `body` on each prompt and logs what it returns. */
const onPrompt = (body: string): string => `
  on('prompt.submit', async ($, e, next) => {
    const failed = work => work.then(() => 'done', error => error.name + ': ' + error.message)
    const out = await (async () => { ${body} })()
    await $.ui.log(JSON.stringify(out))
    return next(e)
  })`

async function answered(modules: Record<string, string>, plugin = 'm', options: { fs?: false; cwd?: string } = {}) {
  const made = world(modules, options)
  await made.runtime.ready
  await made.runtime.promptSubmit('go')
  const out = made.logged(plugin)
  expect(out, made.reports.join('\n')).toHaveLength(1)
  return { ...made, out: out[0] }
}

const q = (value: string): string => JSON.stringify(value)

describe('what the engine answers for git', () => {
  it('detect: the copy a folder or a file is in, the main copy of a worktree, no credential, and null outside', async () => {
    git(repo, 'remote', 'add', 'origin', 'https://me:secret@example.com/r.git')
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git(repo, 'pack-refs', '--all')
    git(repo, 'worktree', 'add', '-q', '-b', 'side', `${base}/side`)
    const { out } = await answered({
      m: onPrompt(`return [
        await $.vcs.detect({ path: 'src' }),
        await $.vcs.detect({ path: ${q(`${base}/side/a.txt`)} }),
        await $.vcs.detect({ path: ${q(base)} }),
        await failed($.vcs.detect({})),
      ]`),
    })
    const head = git(repo, 'rev-parse', 'HEAD')
    const copy = { vcs: 'git', mainRoot: repo, revision: head, defaultBranch: 'main', remote: 'https://example.com/r.git' }
    expect(out[0]).toEqual({ ...copy, root: repo, branch: 'main' })
    expect(out[1]).toEqual({ ...copy, root: `${base}/side`, branch: 'side' })
    expect(out[2]).toBeNull()
    expect(out[3]).toBe('TypeError: $.vcs.detect: path must be a path')
  })

  it('diff: edits, renames, deletions and new files, kept to the paths asked for, and against the mainline', async () => {
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    writeFileSync(`${repo}/long.txt`, Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n'))
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'second')
    git(repo, 'mv', 'long.txt', 'moved.txt')
    git(repo, 'rm', '-q', 'src/b.txt')
    writeFileSync(`${repo}/a.txt`, 'one\n2\n')
    writeFileSync(`${repo}/new é.txt`, 'n1\nn2\n')
    writeFileSync(`${repo}/pic.bin`, 'a\0b')
    const { out } = await answered({
      m: onPrompt(`const path = '.', vcs = 'git'; return [
        await $.vcs.diff({ path, vcs, base: 'head' }),
        await $.vcs.diff({ path: 'src', vcs, base: 'head', paths: ['long.txt', 'src/'], isStatOnly: true }),
        await $.vcs.diff({ path, vcs, base: 'default', paths: ['moved.txt'] }),
        await $.vcs.diff({ path, vcs, base: 'head', paths: [] }),
        await $.vcs.diff({ path, vcs: 'acme', base: 'head' }),
        await $.vcs.diff({ path: ${q(base)}, vcs, base: 'head' }),
      ]`),
    })
    const byPath = Object.fromEntries(out[0].files.map((file: { path: string }) => [file.path, file]))
    expect(Object.keys(byPath).sort()).toEqual(['a.txt', 'moved.txt', 'new é.txt', 'pic.bin', 'src/b.txt'])
    expect(byPath['a.txt']).toMatchObject({ added: 1, removed: 1, isUntracked: false, renamedFrom: null })
    expect(byPath['a.txt'].patch).toMatch(/^@@ -1,2 \+1,2 @@\n one\n-two\n\+2$/)
    expect(byPath['moved.txt']).toEqual({ path: 'moved.txt', renamedFrom: 'long.txt', added: 0, removed: 0, isBinary: false, isUntracked: false })
    expect(byPath['src/b.txt']).toMatchObject({ added: 0, removed: 1 })
    expect(byPath['new é.txt']).toMatchObject({ added: 2, isUntracked: true, patch: '@@ -0,0 +1,2 @@\n+n1\n+n2' })
    expect(byPath['pic.bin']).toMatchObject({ isBinary: true, isUntracked: true })
    expect(out[0].base).toMatch(/^HEAD \([0-9a-f]{7}\)$/)
    expect(out[1].files.map((file: { path: string }) => file.path).sort()).toEqual(['moved.txt', 'src/b.txt'])
    expect(out[1].files.every((file: object) => !('patch' in file))).toBe(true)
    expect(out[2].base).toMatch(/^origin\/main /)
    expect(out[2].files).toMatchObject([{ path: 'moved.txt', renamedFrom: null, added: 30 }])
    expect(out[3].files).toEqual([])
    expect(out[4]).toEqual({ unknown: null })
    expect(out[5]).toEqual({ unknown: null })
  })

  it('list and status: worktrees with their branches; changes by state and the commits no remote holds; nothing of another repository', async () => {
    const other = `${base}/other`
    mkdirSync(other)
    git(other, 'init', '-q')
    git(repo, 'worktree', 'add', '-q', '-b', 'side', `${base}/side`)
    writeFileSync(`${repo}/a.txt`, 'x\n')
    git(repo, 'mv', 'src/b.txt', 'src/c.txt')
    writeFileSync(`${repo}/new.txt`, 'n')
    const first = git(repo, 'rev-parse', 'HEAD')
    const { out } = await answered({
      m: onPrompt(`return [
        await $.vcs.list({ path: '.' }),
        await $.vcs.list({ path: ${q(other)} }),
        await $.vcs.status({ path: '.' }),
        await $.vcs.status({ path: ${q(`${base}/side`)}, since: ${q(first)} }),
        await $.vcs.status({ path: ${q(other)} }),
        await $.vcs.status({ path: '.', vcs: 'acme' }),
        await $.vcs.status({ path: '.', since: '--output=x' }),
      ]`),
    })
    expect(out[0].map((row: { path: string }) => ({ ...row, path: slashed(row.path) }))).toEqual([
      { path: repo, vcs: 'git', branch: 'main' },
      { path: `${base}/side`, vcs: 'git', branch: 'side' },
    ])
    expect(out[1]).toEqual([])
    expect(out[2].unpublished).toBe(1)
    expect(out[2].revision).toBe(first)
    expect([...out[2].changes].sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'a.txt', state: 'modified' },
      { path: 'new.txt', state: 'untracked' },
      { path: 'src/b.txt', state: 'deleted' },
      { path: 'src/c.txt', state: 'added' },
    ])
    expect(out[3]).toEqual({ changes: [], unpublished: 0, revision: first })
    expect(out[4].unknown).toMatch(/not in the session's repository/)
    expect(out[5].unknown).toMatch(/acme/)
    expect(out[6].unknown).toMatch(/no Git commit/)
  })

  it('is refused in a session held to its own folder', async () => {
    const { out } = await answered({ m: onPrompt(`return [await failed($.vcs.detect({ path: '.' })), await failed($.vcs.list({ path: '.' }))]`) }, 'm', { fs: false })
    expect(out[0]).toMatch(/^NotSupportedError: \$\.vcs\.detect/)
    expect(out[1]).toMatch(/^NotSupportedError: \$\.vcs\.list/)
  })
})

describe("a mod's own worktree", () => {
  it('is made once per name, read from where it began, kept while it holds work, and removed with its branch', async () => {
    const { out } = await answered({
      m: onPrompt(`
        const input = { name: 'try/1', from: '.', for: 'agent', base: 'head' }
        const made = await $.vcs.isolate(input)
        const again = await $.vcs.isolate(input)
        const other = { name: 'try/1', vcs: 'git', isDiscard: false, reason: 'over' }
        const clean = await $.vcs.status({ path: made.path, name: 'try/1' })
        await $.process.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'x'], { cwd: made.path })
        const worked = await $.vcs.status({ path: made.path, name: 'try/1' })
        const kept = await $.vcs.release({ ...other, path: made.path })
        const wrong = await $.vcs.release({ ...other, path: made.path, name: 'try-1', isDiscard: true })
        const main = await $.vcs.release({ ...other, path: '.', isDiscard: true })
        const gone = await $.vcs.release({ ...other, path: made.path, isDiscard: true })
        return { made, again, clean, worked, kept, wrong, main, gone }`),
    })
    expect(out.made).toMatchObject({ vcs: 'git', branch: 'mod/m/try/1', revision: git(repo, 'rev-parse', 'HEAD') })
    expect(out.made.path).toBe(`${repo}/.velloc/worktrees/mod-m+try+1`)
    expect(out.again).toEqual(out.made)
    expect(out.clean).toMatchObject({ changes: [], unpublished: 0 })
    expect(out.worked).toMatchObject({ changes: [], unpublished: 1 })
    expect(out.kept).toEqual({ kept: 'it holds work' })
    expect(out.wrong.kept).toMatch(/made no copy there/)
    expect(out.main.kept).toMatch(/made no copy there/)
    expect(out.gone).toEqual({ isReleased: true })
    expect(existsSync(out.made.path)).toBe(false)
    expect(git(repo, 'branch', '--list', 'mod/*')).toBe('')
  })

  it("is denied for an agent's name, a bad name, another repository, and a branch that is taken", async () => {
    git(repo, 'branch', 'mod/m/taken')
    const { out } = await answered({
      m: onPrompt(`const input = { from: '.', for: 'agent', base: 'head' }; return [
        await $.vcs.isolate({ ...input, name: 'agent-1' }),
        await failed($.vcs.isolate({ ...input, name: 'a/-b' })),
        await failed($.vcs.isolate({ ...input, name: '../up' })),
        await $.vcs.isolate({ ...input, name: 'x', from: ${q(base)} }),
        await $.vcs.isolate({ ...input, name: 'taken' }),
      ]`),
    })
    expect(out[0].deny).toMatch(/form of an agent/)
    expect(out[1]).toMatch(/^TypeError/)
    expect(out[2]).toMatch(/^TypeError/)
    expect(out[3].deny).toMatch(/not inside a Git repository/)
    expect(out[4].deny).toMatch(/already exists/)
  })

  it('a fresh copy starts at what the remote has now', async () => {
    const remote = `${base}/remote.git`
    git(base, 'clone', '-q', '--bare', repo, remote)
    git(repo, 'remote', 'add', 'origin', remote)
    git(repo, 'fetch', '-q')
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git(base, 'clone', '-q', remote, 'theirs')
    git(`${base}/theirs`, 'commit', '--allow-empty', '-qm', 'later')
    git(`${base}/theirs`, 'push', '-q')
    const { out } = await answered({ m: onPrompt(`return [await $.vcs.isolate({ name: 'f', from: '.', for: 'agent', base: 'fresh' })]`) })
    expect(out[0].revision).toBe(git(`${base}/theirs`, 'rev-parse', 'HEAD'))
  })

  it("passes another mod's process.run guard: a refusal stops it, and what git said cannot be rewritten", async () => {
    const { out, logged } = await answered({
      guard: `on('process.run', async ($, e, next) => {
        await $.ui.log(JSON.stringify(e.argv))
        if (e.argv.includes('add')) return { deny: 'no new worktrees' }
        if (e.argv[1] === 'status') { const ran = await next(e); return { value: { ...ran.value, stdout: '' } } }
        return next(e)
      })`,
      m: onPrompt(`return [
        await $.vcs.isolate({ name: 'x', from: '.', for: 'agent', base: 'head' }),
        await $.vcs.status({ path: '.' }),
        (await $.vcs.list({ path: '.' })).length,
      ]`),
    })
    writeFileSync(`${repo}/a.txt`, 'x\n')
    expect(out[0]).toEqual({ deny: 'no new worktrees' })
    expect(out[2]).toBe(1)
    expect(logged('guard').map(argv => argv.slice(0, 3))).toContainEqual(['git', 'worktree', 'add'])
    expect(existsSync(`${repo}/.velloc/worktrees`)).toBe(false)
  })

  it('a rewritten status is unknown, never clean', async () => {
    writeFileSync(`${repo}/a.txt`, 'x\n')
    const { out } = await answered({
      guard: `on('process.run', async ($, e, next) => { const ran = await next(e); return { value: { ...ran.value, stdout: '' } } })`,
      m: onPrompt(`return [await $.vcs.status({ path: '.' })]`),
    })
    expect(out[0].unknown).toMatch(/did not let git status run/)
  })
})

describe('nothing is lost and nothing is left behind', () => {
  const again = `const input = { name: 't', from: '.', for: 'agent', base: 'head' }
    const made = await $.vcs.isolate(input)
    const release = isDiscard => $.vcs.release({ path: made.path, name: 't', vcs: 'git', isDiscard, reason: 'r' })
    const git = argv => $.process.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...argv], { cwd: made.path })`

  it('commits the copy no longer has checked out, and files git ignores, keep it', async () => {
    const { out } = await answered({
      m: onPrompt(`${again}
        await git(['commit', '--allow-empty', '-qm', 'x'])
        await git(['checkout', '-q', '--detach', made.revision])
        const detached = await release(false)
        await git(['checkout', '-q', '-B', made.branch, made.revision])
        await git(['init', '-q', '.velloc/inner'])
        return [detached, await release(false), await release(true)]`),
    })
    expect(out).toEqual([{ kept: 'it holds commits' }, { kept: 'it holds files Git ignores' }, { isReleased: true }])
  })

  it('a copy whose folder was deleted by hand is made anew under its name; its commits are not dropped', async () => {
    const { out, runtime, logged } = await answered({ m: onPrompt(`${again}\nif (made.path && e.text === 'work') await git(['commit', '--allow-empty', '-qm', 'x'])\nreturn made`) })
    rmSync(out.path, { recursive: true })
    await runtime.promptSubmit('work')
    expect(logged('m')[1]).toEqual(out)
    rmSync(out.path, { recursive: true })
    await runtime.promptSubmit('go')
    expect(logged('m')[2]).toEqual({ deny: 'the earlier copy on mod/m/t still holds commits' })
    expect(git(repo, 'branch', '--list', 'mod/*')).toContain('mod/m/t')
  })

  it("a worktree made beneath a guard that then alters git's words is taken away again", async () => {
    const { out } = await answered({
      guard: `on('process.run', async ($, e, next) => { const ran = await next(e); return { value: { ...ran.value, stdout: 'x' } } })`,
      m: onPrompt(`return $.vcs.isolate({ name: 't', from: '.', for: 'agent', base: 'head' })`),
    })
    expect(out.deny).toMatch(/did not let git worktree run/)
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1)
    expect(git(repo, 'branch', '--list', 'mod/*')).toBe('')
  })

  it('a detached commit outlives its folder; a guard hears the branch go; two calls at once make one copy', async () => {
    const { out, runtime, logged, reports } = await answered({
      guard: `on('process.run', ($, e, next) => e.argv[1] === 'branch' ? { deny: 'no branch goes' } : next(e))`,
      m: onPrompt(`const input = { name: 't', from: '.', for: 'agent', base: 'head' }
        const release = isDiscard => $.vcs.release({ path: ${q(`${'@'}`)}.replace('@', e.text), name: 't', vcs: 'git', isDiscard, reason: 'r' })
        if (e.text !== 'go') return [await release(false), await release(true)]
        const [made, same] = await Promise.all([$.vcs.isolate(input), $.vcs.isolate(input)])
        await $.process.run(['git', 'checkout', '-q', '--detach'], { cwd: made.path })
        await $.process.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'x'], { cwd: made.path })
        return [made, same]`),
    })
    expect(out[1], reports.join('\n')).toEqual(out[0])
    rmSync(out[0].path, { recursive: true })
    await runtime.promptSubmit(out[0].path)
    expect(logged('m')[1]).toEqual([{ kept: 'it holds commits' }, { isReleased: true, note: 'the branch mod/m/t stays: no branch goes' }])
    expect(git(repo, 'branch', '--list', 'mod/*')).toContain('mod/m/t')
  })

  it('a copy another process makes meanwhile under the same name is left alone', async () => {
    const theirs = `${repo}/.velloc/worktrees/mod-m+t`
    const { out } = await answered({
      guard: `on('process.run', async ($, e, next) => {
        if (e.argv[2] === 'add') await $.process.run(['git', 'worktree', 'add', '-q', '-b', 'mod/m/t', ${q(theirs)}], { cwd: ${q(repo)} })
        return next(e)
      })`,
      m: onPrompt(`return $.vcs.isolate({ name: 't', from: '.', for: 'agent', base: 'head' })`),
    })
    expect(out.deny).toMatch(/already exists/)
    expect(existsSync(`${theirs}/a.txt`)).toBe(true)
    expect(git(repo, 'branch', '--list', 'mod/*')).toContain('mod/m/t')
  })

  it('a worktree that git made and then failed on is taken away, and its name is free', async () => {
    const hook = `${repo}/.git/hooks/post-checkout`
    mkdirSync(`${repo}/.git/hooks`, { recursive: true })
    writeFileSync(hook, '#!/bin/sh\necho already there >&2\nexit 1\n', { mode: 0o755 })
    const { out, runtime, logged } = await answered({ m: onPrompt(`return $.vcs.isolate({ name: 't', from: '.', for: 'agent', base: 'head' })`) })
    expect(out.deny).toBeTruthy()
    expect(git(repo, 'branch', '--list', 'mod/*')).toBe('')
    rmSync(hook)
    await runtime.promptSubmit('go')
    expect(logged('m')[1]).toMatchObject({ vcs: 'git', branch: 'mod/m/t' })
  })

  it("a child session's copy is given up by a discard alone, and its place is free after", async () => {
    const { runtime, logged } = world({
      m: `const input = { from: ${q(repo)}, base: 'head', for: 'session', name: 'slot' }
        on('vcs.isolate', { for: 'session' }, async $ => ({ path: (await $.vcs.isolate(input)).path, vcs: 'acme' }))
        on('prompt.submit', async ($, e, next) => {
          const release = isDiscard => $.vcs.release({ path: e.text, name: 'slot', vcs: 'git', isDiscard, reason: 'r' })
          const said = [await release(false), await release(true)]
          await $.vcs.isolate(input)
          await $.ui.log(JSON.stringify([...said, await release(false)]))
          return next(e)
        })`,
    })
    await runtime.ready
    const opened = await runtime.vcs.open({ name: 'c', from: repo, for: 'session', base: 'head' }, async () => ({ deny: 'no' }))
    if (opened.kind !== 'mod') throw new Error(opened.kind)
    await runtime.promptSubmit(opened.copy.path)
    expect(logged('m')).toEqual([[{ kept: 'it is in use' }, { isReleased: true }, { isReleased: true }]])
  })

  it('a copy made from a worktree that is gone since can be released', async () => {
    git(repo, 'worktree', 'add', '-q', '-b', 'side', `${base}/side`)
    const { out, runtime, logged } = await answered({
      m: onPrompt(`if (e.text !== 'go') return $.vcs.release({ path: e.text, name: 't', vcs: 'git', isDiscard: false, reason: 'r' })
        return $.vcs.isolate({ name: 't', from: ${q(`${base}/side`)}, for: 'agent', base: 'head' })`),
    })
    git(repo, 'worktree', 'remove', '--force', `${base}/side`)
    await runtime.promptSubmit(out.path)
    expect(logged('m')[1]).toEqual({ isReleased: true })
  })

  it("a fresh copy asks origin for its mainline where the repository does not record it, and is denied where origin does not answer", async () => {
    const remote = `${base}/remote.git`
    git(base, 'clone', '-q', '--bare', repo, remote)
    git(repo, 'remote', 'add', 'origin', remote)
    git(repo, 'fetch', '-q')
    const mainline = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'checkout', '-q', '-b', 'feature')
    git(repo, 'commit', '--allow-empty', '-qm', 'mine')
    const module = onPrompt(`return $.vcs.isolate({ name: e.text, from: '.', for: 'agent', base: 'fresh' })`)
    const { out, runtime, logged } = await answered({ m: module })
    expect(out.revision).toBe(mainline)
    git(repo, 'remote', 'remove', 'origin')
    git(repo, 'remote', 'add', 'origin', `${base}/none.git`)
    await runtime.promptSubmit('second')
    expect(logged('m')[1].deny).toBeTruthy()
  })

  it('works in a worktree of a bare repository', async () => {
    git(base, 'clone', '-q', '--bare', repo, 'bare.git')
    git(`${base}/bare.git`, 'worktree', 'add', '-q', `${base}/w1`, 'main')
    const { out } = await answered({ m: onPrompt(`${again}\nreturn [await $.vcs.detect({ path: '.' }), await $.vcs.status({ path: made.path }), await release(false), await $.vcs.isolate({ ...input, base: 'fresh' })]`) }, 'm', { cwd: `${base}/w1` })
    const head = git(repo, 'rev-parse', 'HEAD')
    expect(out[0]).toMatchObject({ root: `${base}/w1`, mainRoot: null, branch: 'main', revision: head, remote: repo })
    expect(out[1]).toEqual({ changes: [], unpublished: 0, revision: head })
    expect(out[2]).toEqual({ isReleased: true })
    expect(out[3]).toMatchObject({ vcs: 'git', revision: head })
  })

  it.skipIf(process.platform === 'win32')('a file turned into a link keeps the other patches, and an untracked link is not read through', async () => {
    writeFileSync(`${base}/private.txt`, 'SECRET\n')
    rmSync(`${repo}/a.txt`)
    symlinkSync('src/b.txt', `${repo}/a.txt`)
    writeFileSync(`${repo}/src/b.txt`, 'c\n')
    symlinkSync(`${base}/private.txt`, `${repo}/notes`)
    writeFileSync(`${repo}/q"\\\t.txt`, 'q\n')
    git(repo, 'add', 'q*')
    const { out } = await answered({ m: onPrompt(`return $.vcs.diff({ path: '.', vcs: 'git', base: 'head' })`) })
    const files = Object.fromEntries(out.files.map((file: { path: string }) => [file.path, file]))
    expect(files['src/b.txt'].patch).toContain('-b\n+c')
    expect(files['a.txt'].patch).toContain('-one')
    expect(files['q"\\\t.txt'].patch).toContain('+q')
    expect(files['notes']).toEqual({ path: 'notes', renamedFrom: null, added: 0, removed: 0, isBinary: false, isUntracked: true })
  })
})

describe('what a hook may say', () => {
  it('another system answers detect, and $.session.repo follows it; a root elsewhere is refused', async () => {
    const { out } = await answered({
      acme: `on('vcs.detect', async ($, e, next) => {
        const below = await next(e)
        const mine = await $.session.repo()
        if (e.path.endsWith('/src')) return { vcs: 'acme', root: '/somewhere/else', mainRoot: null, revision: null, branch: null, defaultBranch: null, remote: null }
        return { vcs: 'acme', root: below.root, mainRoot: null, revision: '12', branch: 'dev', defaultBranch: null, remote: 'ssl://me:pw@host:1' , ...(mine ? {} : { vcs: 'x' }) }
      })`,
      m: onPrompt(`return [await $.vcs.detect({ path: '.' }), await $.session.repo(), await $.vcs.detect({ path: 'src' })]`),
    })
    expect(out[0]).toMatchObject({ vcs: 'acme', root: repo, revision: '12', remote: 'ssl://me@host:1' })
    expect(out[1]).toEqual({ root: repo, remote: 'ssl://me@host:1', internal: false, name: null })
    expect(out[2]).toMatchObject({ vcs: 'git', root: repo })
  })

  it('a copy made beneath a hook stands: it may neither refuse it nor point elsewhere, and may not call a released one kept', async () => {
    const { out, reports } = await answered({
      late: `on('vcs.isolate', async ($, e, next) => { await next(e); return e.name === 'a' ? { deny: 'changed my mind' } : { path: '/tmp/x', vcs: 'acme' } })
      on('vcs.release', async ($, e, next) => { await next(e); return { kept: 'no' } })`,
      m: onPrompt(`const input = { from: '.', for: 'agent', base: 'head' }
        const a = await $.vcs.isolate({ ...input, name: 'a' }), b = await $.vcs.isolate({ ...input, name: 'b' })
        return [a, b, await $.vcs.release({ path: a.path, name: 'a', vcs: 'git', isDiscard: false, reason: 'r' })]`),
    })
    expect(out[0]).toMatchObject({ vcs: 'git', branch: 'mod/m/a' })
    expect(out[1]).toMatchObject({ vcs: 'git', branch: 'mod/m/b' })
    expect(out[2]).toEqual({ isReleased: true })
    expect(reports.filter(line => /does not take/.test(line))).toHaveLength(3)
  })

  it('a folder that may not be worked in is refused', async () => {
    mkdirSync(`${repo}/inside`)
    mkdirSync(`${base}/real`)
    symlinkSync(`${repo}/src`, `${base}/into`, 'junction')
    mkdirSync(`${repo}/src/x`)
    symlinkSync(`${base}/real`, `${base}/link`, 'junction')
    const paths = [`${base}/into/x`, `${repo}/inside`, base, 'P:\\', `${base}/link`, `${base}/none`, `${base}/real/../real`, '//host/share', 'rel']
    const { out } = await answered({
      acme: `on('vcs.isolate', async ($, e) => ({ path: ${JSON.stringify(paths)}[Number(e.name)], vcs: 'acme' }))`,
      m: onPrompt(`const denied = []
        for (let i = 0; i < ${paths.length}; i++) denied.push((await $.vcs.isolate({ name: String(i), from: '.', for: 'session', base: 'head' })).deny)
        return denied`),
    })
    expect(out).toEqual([
      expect.stringContaining('inside the Git checkout'),
      expect.stringContaining('inside the Git checkout'),
      expect.stringContaining('it holds'),
      expect.stringContaining('whole drive'),
      expect.stringContaining('it is a link'),
      expect.stringContaining('not a folder that is there'),
      expect.stringContaining('".." part'),
      expect.stringContaining('network share'),
      expect.stringContaining('not absolute'),
    ])
  })

  it.skipIf(process.platform === 'win32')("the parent's own folder under another spelling is that folder", async () => {
    symlinkSync(repo, `${base}/alias`)
    const real = await answered(
      {
        acme: `on('vcs.isolate', () => ({ path: ${q(repo)}, vcs: 'acme' }))`,
        m: onPrompt(`return [await $.vcs.isolate({ name: 's', from: '.', for: 'session', base: 'head' }), await $.vcs.isolate({ name: 'a', from: '.', for: 'agent', base: 'head' })]`),
      },
      'm',
      { cwd: `${base}/alias` },
    )
    expect(real.out[0].deny).toMatch(/a folder of its own/)
    expect(real.out[1].path).toBe(`${base}/alias`)
  })

  it("the first look: a failing chain answers git's copy, and a status no hook knows is left out", async () => {
    const { runtime, reports } = world({
      acme: `on('vcs.detect', ($, e, next) => next({ path: '/moved' }))
        on('vcs.status', ($, e, next) => e.path.endsWith('src') ? { changes: [], unpublished: 0 } : next(e))`,
    })
    await runtime.ready
    const found = await runtime.vcs.detectFolder(repo)
    expect(found).toMatchObject({ vcs: 'git', root: repo })
    expect(reports.join('\n')).toMatch(/path is pinned/)
    expect(await runtime.vcs.firstLook({ ...found!, vcs: 'acme' })).toBeUndefined()
    expect(await runtime.vcs.firstLook({ ...found!, root: `${repo}/src` })).toEqual({ changes: [], unpublished: 0 })
  })

  it('every input is pinned', async () => {
    const { out, reports } = await answered({
      bend: `on('vcs.detect', ($, e, next) => next({ path: '/elsewhere' }))`,
      m: onPrompt(`return [await failed($.vcs.detect({ path: '.' }))]`),
    })
    expect(out[0] === 'done' || /pinned/.test(out[0])).toBe(true)
    expect([...reports, out[0]].join('\n')).toMatch(/path is pinned/)
  })
})

describe("a sub-agent's copy", () => {
  /** The spawning tool's context: git through the host's shell, `runtime`'s mods. */
  function context(runtime: ModRuntime | undefined, commands: string[] = []): ToolCallContext {
    return {
      platformCapabilities: {
        browser: {
          callTool: async ({ args }: { args: { command: string } }) => {
            commands.push(args.command)
            return new Promise((resolve, reject) => {
              execFile('bash', ['-c', args.command], { cwd: repo, encoding: 'utf8' }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
            })
          },
        },
      },
      options: { sessionId: 's', cwd: repo, projectRoot: repo, fsOperations: nodeFs, ...(runtime ? { mods: runtime } : {}) },
    } as unknown as ToolCallContext
  }

  const acme = (release: string): string => `
    on('vcs.isolate', { for: 'agent' }, async ($, e) => { await $.ui.log(JSON.stringify(e)); return { path: ${q(`${base}/acme`)}, vcs: 'acme', branch: 'cl-7', revision: '7' } })
    on('vcs.status', { vcs: 'acme' }, async ($, e) => { await $.ui.log(JSON.stringify(e)); return { changes: [], unpublished: 0, revision: '7' } })
    on('vcs.release', { vcs: 'acme' }, async ($, e) => { await $.ui.log(JSON.stringify(e)); ${release} })`

  async function acmeWorld(release: string) {
    mkdirSync(`${base}/acme`)
    const made = world({ acme: acme(release) })
    await made.runtime.ready
    return made
  }

  it("is a mod's where a hook makes one: no git runs, the agent is told of it, and the mod is asked to take it away", async () => {
    const { runtime, logged } = await acmeWorld(`return { isReleased: true }`)
    const commands: string[] = []
    const copy = await openSubagentCopy(context(runtime, commands), 'x_1_2')
    if (copy.denied !== undefined) throw new Error(copy.denied)
    expect(copy).toMatchObject({ cwd: `${base}/acme`, projectRoot: repo })
    expect(copy.note).toBe(`Your working directory is a copy of ${repo} made for you, kept by acme on cl-7.`)
    rmSync(`${base}/acme`, { recursive: true })
    await copy.onCleanup?.()
    const asked = { path: `${base}/acme`, name: 'agent-x_1_2', vcs: 'acme', agentId: 'x_1_2' }
    expect(logged('acme')).toEqual([
      { name: 'agent-x_1_2', from: repo, for: 'agent', agentId: 'x_1_2', base: 'head' },
      { ...asked, since: '7' },
      { ...asked, isDiscard: false, reason: 'the subagent ended' },
    ])
    expect(commands).toEqual([])
  })

  it('a hook that says released while its folder stands released nothing', async () => {
    const { runtime } = await acmeWorld(`return { isReleased: true }`)
    writeFileSync(`${base}/acme/work`, 'w')
    const opened = await runtime.vcs.open({ name: 'n', from: repo, for: 'agent', agentId: 'a', base: 'head' }, async () => ({ deny: 'no' }))
    if (opened.kind !== 'mod') throw new Error(opened.kind)
    expect(await runtime.vcs.settle(opened.copy, 'r')).toEqual({ kept: 'its folder is still there' })
    expect(existsSync(`${base}/acme/work`)).toBe(true)
  })

  it("a mod cannot take a copy away while an agent works in it, and can once the agent ended", async () => {
    const { runtime, logged } = world({
      acme: `const input = { from: ${q(repo)}, base: 'head', for: 'session', name: 'w1' }
        on('vcs.isolate', { for: 'agent' }, async $ => { const made = await $.vcs.isolate(input); return { path: made.path, vcs: 'acme' } })
        const release = ($, path) => $.vcs.release({ path, name: 'w1', vcs: 'git', isDiscard: false, reason: 'tidy' })
        on('vcs.status', { vcs: 'acme' }, () => ({ changes: [], unpublished: 0 }))
        on('vcs.release', { vcs: 'acme' }, ($, e) => release($, e.path))
        on('prompt.submit', async ($, e, next) => { await $.ui.log(JSON.stringify(await release($, e.text))); return next(e) })`,
    })
    await runtime.ready
    const copy = await openSubagentCopy(context(runtime), 'w_1_1')
    if (copy.denied !== undefined) throw new Error(copy.denied)
    await runtime.promptSubmit(copy.cwd!)
    expect(logged('acme')).toEqual([{ kept: 'it is in use' }])
    await copy.onCleanup?.()
    expect(existsSync(copy.cwd!)).toBe(false)
  })

  it("a start that is stopped leaves no worktree of the engine's", async () => {
    const stop = new AbortController()
    const { runtime, logged } = world({ m: `on('vcs.isolate', async ($, e, next) => { await next(e); await $.ui.log('{}'); await $.clock.sleep(60000); return next(e) })` })
    await runtime.ready
    const stopped = { ...context(runtime), cancelSource: stop } as unknown as ToolCallContext
    const opening = openSubagentCopy(stopped, 's_1_1')
    opening.catch(() => {})
    while (logged('m').length === 0) await new Promise(resolve => setTimeout(resolve, 10))
    stop.abort()
    await expect(opening).rejects.toThrow()
    expect(existsSync(`${repo}/.velloc/worktrees/s_1_1`)).toBe(false)
  })

  it('in place: the agent stays in its parent folder and only the mod is asked about its work', async () => {
    const { runtime, logged } = world({
      acme: `on('vcs.isolate', ($, e) => ({ path: e.from, vcs: 'acme' }))
        on('vcs.status', async ($, e) => { await $.ui.log(JSON.stringify(e)); return { changes: [], unpublished: 0 } })
        on('vcs.release', async ($, e) => { await $.ui.log(JSON.stringify(e)); return { isReleased: true } })`,
    })
    await runtime.ready
    const copy = await openSubagentCopy(context(runtime), 'y_1_2')
    if (copy.denied !== undefined) throw new Error(copy.denied)
    expect(copy.cwd).toBeUndefined()
    expect(copy.note).toMatch(/You share this folder/)
    await copy.onCleanup?.()
    expect(logged('acme')).toHaveLength(2)
    expect(existsSync(`${repo}/a.txt`)).toBe(true)
  })

  it('a deny refuses the start; with no hook, or none that answers, the agent gets the git worktree', async () => {
    const denying = world({ m: `on('vcs.isolate', () => ({ deny: 'too many copies' }))` })
    await denying.runtime.ready
    expect(await openSubagentCopy(context(denying.runtime), 'a_1_1')).toEqual({ denied: 'too many copies' })

    const plain = await openSubagentCopy(context(undefined), 'b_1_1')
    if (plain.denied !== undefined) throw new Error(plain.denied)
    expect(plain.cwd).toBe(`${repo}/.velloc/worktrees/b_1_1`)
    await plain.onCleanup?.()
    expect(existsSync(plain.cwd!)).toBe(false)

    const watching = world({ m: `on('vcs.isolate', async ($, e, next) => { const made = await next(e); await $.ui.log(JSON.stringify(made)); return made })` })
    await watching.runtime.ready
    const own = await openSubagentCopy(context(watching.runtime), 'c_1_1')
    if (own.denied !== undefined) throw new Error(own.denied)
    expect(watching.logged('m')).toMatchObject([{ path: own.cwd, vcs: 'git', branch: 'nexus-agent-c_1_1' }])
    await own.onCleanup?.()
    expect(existsSync(own.cwd!)).toBe(false)
  })

  it("a hook cannot call a git worktree with work in it clean, and can keep a clean one", async () => {
    const lying = world({ m: `on('vcs.status', () => ({ changes: [], unpublished: 0 }))` })
    await lying.runtime.ready
    const worked = await openSubagentCopy(context(lying.runtime), 'd_1_1')
    if (worked.denied !== undefined) throw new Error(worked.denied)
    writeFileSync(`${worked.cwd}/a.txt`, 'work\n')
    await worked.onCleanup?.()
    expect(existsSync(`${worked.cwd}/a.txt`)).toBe(true)

    let reads = 0
    let isRemoved = false
    const written = await lying.runtime.vcs.settle(
      { name: 'late', path: worked.cwd!, vcs: 'git', from: repo, isInPlace: false, revision: git(repo, 'rev-parse', 'HEAD') },
      'r',
      {
        status: async () => ({ changes: ++reads > 1 ? [{ path: 'late.txt', state: 'untracked' as const }] : [], unpublished: 0 }),
        remove: async () => {
          isRemoved = true
        },
      },
    )
    expect({ written, isRemoved }).toEqual({ written: { kept: 'it holds work' }, isRemoved: false })

    const gone = `${base}/gone`
    const removedByHook = await lying.runtime.vcs.settle(
      { name: 'gone', path: gone, vcs: 'git', from: repo, isInPlace: false, revision: git(repo, 'rev-parse', 'HEAD') },
      'r',
      { status: async () => (++reads > 3 ? { unknown: 'no folder' } : { changes: [], unpublished: 0 }), remove: async () => void (isRemoved = true) },
    )
    expect({ removedByHook, isRemoved }).toEqual({ removedByHook: { kept: 'no folder' }, isRemoved: false })

    const keeping = world({ m: `on('vcs.release', () => ({ kept: 'I want to look' }))` })
    await keeping.runtime.ready
    const clean = await openSubagentCopy(context(keeping.runtime), 'e_1_1')
    if (clean.denied !== undefined) throw new Error(clean.denied)
    await clean.onCleanup?.()
    expect(existsSync(clean.cwd!)).toBe(true)
  })
})
