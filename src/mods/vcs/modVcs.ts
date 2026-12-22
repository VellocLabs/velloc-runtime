/**
 * The `vcs.*` events of a session (F-25): raised for the engine's own copies
 * (a subagent's, a child session's, the folder's first look) and for `$.vcs`.
 * Beneath the hooks the engine answers for Git. A copy a mod made is the
 * mod's: its folder is vetted, no Git runs there and nothing there is deleted.
 * Security: a caller's Git command is raised as its own `process.run`, so a
 * guard on that event refuses it.
 */

import { RUNTIME_DIR_NAME } from '../../branding/runtimeDir'
import { isFsNotFoundError } from '../../utils/fsTransportFailure'
import { isNotFoundError } from '../../utils/planFiles'
import { checkNotesDir } from '../../memory/memoryPaths'
import { dirnameRuntimePath, isAbsoluteRuntimePath, joinRuntimePath, sanitizePathSegment } from '../../utils/runtimePaths'
import { errorMessage } from '../chainRules'
import type { CoreBeneath, ModDispatcher } from '../ModDispatcher'
import type { ModCall } from '../ModInstance'
import type { ModSessionRepo } from '../modNouns'
import type { ModProcessHost, ModProcessRunResult } from '../modProcess'
import { raiseOp } from '../modRaise'
import type { DispatchContext } from '../modTypes'
import { findRepo } from '../sessionRepo'
import {
  askDefaultBranch,
  defaultBranchOf,
  detectGit,
  GIT_LIST_ARGS,
  GIT_OPTIONS,
  GIT_STATUS_ARGS,
  gitDiff,
  gitProblem,
  gitStatus,
  isSameRepo,
  linksIn,
  parseWorktrees,
  type GitRunner,
  type VcsFs,
} from './vcsGit'
import {
  holdsWork,
  isVcsDetectResult,
  isVcsDiffResult,
  isVcsIsolateResult,
  isVcsListResult,
  isVcsReleaseResult,
  isVcsStatusResult,
  isWithin,
  remoteWithoutCredentials,
  shownLabel,
  type VcsDetectResult,
  type VcsDiffInput,
  type VcsDiffResult,
  type VcsIsolateInput,
  type VcsIsolateResult,
  type VcsListInput,
  type VcsListResult,
  type VcsReleaseInput,
  type VcsReleaseResult,
  type VcsStatusInput,
  type VcsStatusResult,
  type VcsWorkingCopy,
} from './vcsTypes'

/** How long the model's first look waits for a mod's `vcs.status`. */
const FIRST_LOOK_MS = 30_000
/** How long the end of a copy waits for its hooks before the copy is kept. */
const SETTLE_MS = 60_000
const GIT_TIMEOUT_MS = 120_000
/** For a checkout of a large repository, or the network. */
const GIT_CHANGE_TIMEOUT_MS = 600_000

/** The files `ModVcs` reads. */
export type ModVcsFs = VcsFs

export type ModVcsDeps = {
  dispatcher(): ModDispatcher
  host(): { id(): string; cwd(): string; process?: ModProcessHost }
  /** Undefined: the session has no disk a mod may read freely. */
  fs(): ModVcsFs | undefined
  report(line: string): void
  isDisposed(): boolean
}

/** One copy the engine hands an agent or a session to work in. */
export type VcsCopy = {
  readonly name: string
  readonly path: string
  readonly vcs: string
  readonly branch?: string
  readonly revision?: string
  readonly agentId?: string
  /** The folder it was made from. */
  readonly from: string
  /** The agent works in its parent's folder. */
  readonly isInPlace: boolean
}

/** What the engine does itself for a copy, beneath the hooks. */
export type EngineCopy = {
  status(): Promise<VcsStatusResult>
  remove(): Promise<void>
}

export type VcsOpened =
  /** The engine's own copy stands. */
  | { kind: 'engine' }
  /** The engine could not make one, and no hook said anything else. */
  | { kind: 'none'; reason: string }
  | { kind: 'mod'; copy: VcsCopy }
  | { kind: 'denied'; reason: string }

export type VcsSettled = { kept: string } | { released: true; note?: string }

/** A mod's worktree. `root`: the repository's main copy, or a bare one's
 *  folder, `checkout` then being the one it was made from; `ownGitDir`: its
 *  own metadata, which stays when its folder is deleted by hand. */
type OwnWorktree = { path: string; branch: string; revision: string; root: string; checkout?: string; ownGitDir: string }

/** A Git command raised as a mod's: one of `ran` and `problem`, or both. */
type ShownGit = { isBegun: boolean; ran?: ModProcessRunResult; problem?: Error }

/** What outlives one mod runtime of a session: its modules may be unloaded
 *  and loaded again while a copy stands. */
type SessionCopies = {
  /** Worktrees made on a mod's own `$.vcs.isolate`, by plugin and name. */
  readonly own: Map<string, OwnWorktree>
  /** The last call asked for each of them, settled once it ended. */
  readonly turns: Map<string, Promise<void>>
  /** The copies mods made that an agent works in, until it ends, or a child
   *  session, whose end is not heard here. */
  readonly open: Set<VcsCopy>
}

const copiesBySession = new Map<string, SessionCopies>()

/** The caller's `$` call and the frames beneath which its core runs. */
type Caller = { call: ModCall; frames: readonly string[] }

function pinned<E extends object>(event: string, original: E, arrived: unknown): E {
  const given = (arrived ?? {}) as Record<string, unknown>
  for (const key of new Set([...Object.keys(original), ...Object.keys(given)])) {
    if (JSON.stringify(given[key]) !== JSON.stringify((original as Record<string, unknown>)[key])) {
      throw new Error(`the rewritten event is refused: ${key} is pinned on ${event}`)
    }
  }
  return original
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

/** What the engine's own sites hold of `ModVcs`. */
export type EngineVcs = Pick<
  ModVcs,
  'hasDetectHooks' | 'hasCopyHooks' | 'detectFolder' | 'firstLook' | 'open' | 'settle' | 'readGit'
>

export class ModVcs {
  constructor(private readonly deps: ModVcsDeps) {}

  // ── the engine's own raises ──

  hasDetectHooks(): boolean {
    return this.hears('vcs.detect')
  }

  /** Whether a hook hears an engine copy being made or taken away. */
  hasCopyHooks(): boolean {
    return this.hears('vcs.isolate') || this.hears('vcs.status') || this.hears('vcs.release')
  }

  /** The working copy `path` is in, through the hooks; null when it is in none.
   *  Never rejects: a chain that fails answers what the engine reads. */
  async detectFolder(path: string, signal?: AbortSignal): Promise<VcsDetectResult> {
    try {
      return await this.raiseDetect({ path }, signal ? { signal } : {})
    } catch (error) {
      if (signal?.aborted) throw error
      this.deps.report(`mods: vcs.detect failed: ${errorMessage(error)}; the engine's own answer stands`)
      const fs = this.deps.fs()
      return fs ? detectGit(fs, path) : null
    }
  }

  /** What a mod's working copy holds, for the conversation's first look, or
   *  undefined where no hook says in time. No removal rests on it. */
  async firstLook(copy: VcsWorkingCopy, signal?: AbortSignal): Promise<Extract<VcsStatusResult, { unknown?: undefined }> | undefined> {
    if (!this.hears('vcs.status')) return undefined
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), FIRST_LOOK_MS)
    const stop = (): void => timeout.abort()
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) timeout.abort()
    try {
      const status = await this.raiseStatus({ path: copy.root, vcs: copy.vcs }, async () => ({ unknown: 'no mod answered' }), {
        signal: timeout.signal,
      })
      return status.unknown === undefined ? status : undefined
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
    }
  }

  /**
   * `vcs.isolate` for a copy the engine needs. `make` is the engine's own way
   * and runs at most once. Never rejects but on `signal`: a chain that fails
   * leaves the engine's own copy.
   */
  async open(
    input: VcsIsolateInput,
    make: () => Promise<VcsIsolateResult>,
    signal?: AbortSignal,
  ): Promise<VcsOpened> {
    let making: Promise<VcsIsolateResult> | undefined
    const core = (): Promise<VcsIsolateResult> => (making ??= make())
    let answer: VcsIsolateResult
    try {
      answer = await this.raiseIsolate(input, core, signal ? { signal } : {})
    } catch (error) {
      if (signal?.aborted) {
        // The caller takes away what `make` still finishes.
        await making?.catch(() => undefined)
        throw error
      }
      this.deps.report(`mods: vcs.isolate (${input.name}) failed: ${errorMessage(error)}; the engine makes the copy`)
      answer = await core()
    }
    const own = await making
    if (own?.path !== undefined) return { kind: 'engine' }
    if (answer.deny !== undefined) {
      return answer.deny === own?.deny ? { kind: 'none', reason: answer.deny } : { kind: 'denied', reason: answer.deny }
    }
    const copy: VcsCopy = withoutUndefined({
      name: input.name,
      path: answer.path,
      vcs: answer.vcs,
      branch: shownLabel(answer.branch),
      revision: answer.revision,
      agentId: input.agentId,
      from: input.from,
      isInPlace: this.isSameFolder(answer.path, input.from),
    })
    this.copies().open.add(copy)
    return { kind: 'mod', copy }
  }

  /**
   * The work in a copy ended: `vcs.status`, then `vcs.release` for one that
   * holds nothing. `engine`: a copy the engine made, kept where Git finds work
   * whatever a hook says. Never rejects; anything unclear keeps the copy.
   */
  async settle(copy: VcsCopy, reason: string, engine?: EngineCopy): Promise<VcsSettled> {
    const { open } = this.copies()
    const timeout = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const { signal } = timeout
    try {
      if (this.deps.isDisposed() && !engine) return { kept: 'the mods that could release it are gone' }
      const own = engine?.status()
      // The limit is the hooks': Git's own time is not counted.
      await own
      timer = setTimeout(() => timeout.abort(), SETTLE_MS)
      const status = await this.raiseStatus(
        withoutUndefined({ path: copy.path, name: copy.name, vcs: copy.vcs, since: copy.revision, agentId: copy.agentId }),
        async () => (await own) ?? { unknown: 'no mod answered for this copy' },
        { signal },
      )
      if (holdsWork(status, copy.revision)) return { kept: status.unknown ?? 'it holds work' }
      if (own && holdsWork(await own, copy.revision)) return { kept: 'it holds work' }
      if (!copy.isInPlace) {
        // Its hook may release it through `$.vcs`: the agent is done with it.
        open.delete(copy)
        if (this.isWorkedIn(copy)) return { kept: 'an agent still works in it' }
      }
      const released = await this.raiseRelease(
        withoutUndefined({ path: copy.path, name: copy.name, vcs: copy.vcs, agentId: copy.agentId, isDiscard: false, reason }),
        async () => {
          if (!engine) return { kept: 'no mod released it' }
          // A hook cut off by the limit counts as absent, and this runs beneath it.
          if (signal.aborted) return { kept: 'its hooks did not answer in time' }
          clearTimeout(timer)
          try {
            // Again: a hook may have written there since. One that took the folder
            // away may have committed first, so its branch is left.
            const last = await engine.status()
            if (holdsWork(last, copy.revision)) return { kept: last.unknown ?? 'it holds work' }
            await engine.remove()
            return { isReleased: true }
          } finally {
            timer = setTimeout(() => timeout.abort(), SETTLE_MS)
          }
        },
        { signal },
      )
      if (released.kept !== undefined) return { kept: released.kept }
      if (!copy.isInPlace && !(await this.isGone(copy.path))) return { kept: 'its folder is still there' }
      return withoutUndefined({ released: true as const, note: released.note })
    } catch (error) {
      this.deps.report(`mods: the working copy ${copy.path} is kept: ${errorMessage(error)}`)
      return { kept: errorMessage(error) }
    } finally {
      clearTimeout(timer)
      open.delete(copy)
    }
  }

  /** What a Git copy of the engine's holds, counted from `since`. */
  async readGit(path: string, since: string): Promise<VcsStatusResult> {
    const host = this.deps.host().process
    if (!host) return { unknown: NO_COMMANDS }
    if (since === '') return { unknown: 'where the copy began is not known' }
    try {
      return await gitStatus((args, cwd) => runGit(host, args, cwd), path, since)
    } catch (error) {
      return { unknown: errorMessage(error) }
    }
  }

  /** `$.session.repo()`: another system's copy where a hook answers one. */
  async sessionRepo(caller: ModCall, own: () => Promise<ModSessionRepo | null>): Promise<ModSessionRepo | null> {
    if (!this.hears('vcs.detect')) return own()
    const copy = await this.raiseDetect({ path: this.deps.host().cwd() }, { context: caller.context, ...(caller.signal ? { signal: caller.signal } : {}) })
    if (copy === null || copy.vcs === 'git') return own()
    return { root: copy.mainRoot ?? copy.root, remote: copy.remote, internal: false, name: null }
  }

  // ── `$.vcs` ──

  async detect(call: ModCall, e: { path: string }): Promise<VcsDetectResult> {
    const fs = this.disk('detect')
    const isFile = await fs.stat(e.path).then(stat => stat.isFile(), () => false)
    return this.raiseDetect({ path: isFile ? dirnameRuntimePath(e.path) : e.path }, optionsOf(call))
  }

  async diff(call: ModCall, e: VcsDiffInput): Promise<VcsDiffResult> {
    const fs = this.disk('diff')
    return this.raise<VcsDiffResult>('vcs.diff', e, async beneath => {
      if (e.vcs !== 'git') return { unknown: null }
      const repo = await findRepo(fs, e.path)
      if (!repo) return { unknown: null }
      if (!(await this.isSessionRepo(e.path))) return { unknown: "only the session's own repository is compared" }
      const git = this.gitOf({ call, frames: beneath.frames }, args => args[0] === 'diff')
      return git ? gitDiff(git, fs, repo, e).catch(error => ({ unknown: errorMessage(error) })) : { unknown: NO_COMMANDS }
    }, { ...optionsOf(call), accepts: isVcsDiffResult })
  }

  async list(call: ModCall, e: VcsListInput): Promise<VcsListResult> {
    this.disk('list')
    const rows = await this.raise<VcsListResult>('vcs.list', e, async beneath => {
      const git = this.gitOf({ call, frames: beneath.frames }, args => args[0] === 'worktree')
      if (!git || !(await this.isSessionRepo(e.path))) return []
      const listed = await git(GIT_LIST_ARGS, e.path).catch(() => undefined)
      return listed?.exitCode === 0 ? parseWorktrees(listed.stdout) : []
    }, { ...optionsOf(call), accepts: isVcsListResult })
    return rows
      .filter(row => !/[<>\p{C}]/u.test(row.path))
      .map(row => withoutUndefined({ path: row.path, vcs: row.vcs, branch: shownLabel(row.branch) }))
  }

  async status(call: ModCall, e: VcsStatusInput): Promise<VcsStatusResult> {
    this.disk('status')
    return this.raiseStatus(e, async beneath => {
      if (e.vcs !== undefined && e.vcs !== 'git') return { unknown: `no mod answered for ${e.vcs}` }
      if (!(await this.isSessionRepo(e.path))) return { unknown: "it is not in the session's repository" }
      const git = this.gitOf({ call, frames: beneath.frames }, args => args[0] === GIT_STATUS_ARGS[0])
      if (!git) return { unknown: NO_COMMANDS }
      const own = [...this.copies().own.values()].find(made => this.isSameFolder(made.path, e.path))
      return gitStatus(git, e.path, own?.revision ?? e.since).catch(error => ({ unknown: errorMessage(error) }))
    }, optionsOf(call))
  }

  async isolate(call: ModCall, e: VcsIsolateInput): Promise<VcsIsolateResult> {
    this.disk('isolate')
    let making: Promise<VcsIsolateResult> | undefined
    const answer = await this.raiseIsolate(
      e,
      beneath => (making ??= this.inTurn({ call, frames: beneath.frames }, e.name, key => this.makeOwn({ call, frames: beneath.frames }, e, key)).catch(error => ({ deny: errorMessage(error) }))),
      optionsOf(call),
    )
    if (answer.deny !== undefined) return answer
    return withoutUndefined({ path: answer.path, vcs: answer.vcs, branch: shownLabel(answer.branch), revision: answer.revision })
  }

  async release(call: ModCall, e: VcsReleaseInput): Promise<VcsReleaseResult> {
    this.disk('release')
    const answer = await this.raiseRelease(
      e,
      beneath => this.inTurn({ call, frames: beneath.frames }, e.name, key => this.releaseOwn({ call, frames: beneath.frames }, e, key)).catch(error => ({ kept: errorMessage(error) })),
      optionsOf(call),
    )
    if (answer.kept !== undefined) return answer
    const isInPlace = [...this.copies().open].some(copy => copy.isInPlace && copy.name === e.name && this.isSameFolder(copy.path, e.path))
    return isInPlace || (await this.isGone(e.path)) ? answer : { kept: 'its folder is still there' }
  }

  // ── a mod's own worktrees ──

  /** One call at a time for a name, in the order asked: a second `isolate`
   *  finds the first one's copy. */
  private inTurn<R>(caller: Caller, name: string, work: (key: string) => Promise<R>): Promise<R> {
    const { turns } = this.copies()
    const key = ownKey(caller.call.plugin, name)
    const mine = (turns.get(key) ?? Promise.resolve()).then(() => {
      if (caller.call.signal?.aborted) throw new Error(STOPPED)
      return work(key)
    })
    const ended = mine.then(() => undefined, () => undefined)
    turns.set(key, ended)
    void ended.then(() => {
      if (turns.get(key) === ended) turns.delete(key)
    })
    return mine
  }

  private async makeOwn(caller: Caller, e: VcsIsolateInput, key: string): Promise<VcsIsolateResult> {
    const fs = this.disk('isolate')
    if (/^agent-/.test(e.name)) return { deny: `"${e.name}" has the form of an agent's copy; choose another name` }
    const { own } = this.copies()
    const earlier = own.get(key)
    if (earlier && !(await this.isGone(earlier.path))) return answerOf(earlier)
    const repo = await findRepo(fs, e.from)
    if (!repo) return { deny: `${e.from} is not inside a Git repository` }
    if (!(await this.isSessionRepo(e.from))) return { deny: "it is not in the session's repository" }
    const quiet = this.quietGit()
    if (!quiet) return { deny: NO_COMMANDS }
    if (earlier) {
      if (await this.holdsCommits(quiet, earlier)) return { deny: `the earlier copy on ${earlier.branch} still holds commits` }
      const problem = await this.dropEntry(caller, earlier)
      if (problem !== null) return { deny: problem }
      own.delete(key)
    }
    let base = 'HEAD'
    const mainline = e.base === 'fresh' ? ((await defaultBranchOf(fs, repo)) ?? (await askDefaultBranch(this.changing(caller), fs, repo))) : null
    if (mainline !== null) {
      const tracking = `refs/remotes/origin/${mainline}`
      const fetched = await this.changing(caller)(['fetch', '--quiet', '--', 'origin', `+refs/heads/${mainline}:${tracking}`], repo.workTree)
      if (fetched.exitCode !== 0) return { deny: gitProblem(fetched) }
      base = tracking
    }
    const plugin = sanitizePathSegment(caller.call.plugin)
    // `+` is in no name, so two names never share a folder.
    const path = joinRuntimePath(repo.root, RUNTIME_DIR_NAME, 'worktrees', `mod-${plugin}+${e.name.replace(/\//g, '+')}`)
    const made: OwnWorktree = {
      path,
      branch: `mod/${plugin}/${e.name}`,
      revision: '',
      ownGitDir: '',
      // A checkout the copy was made from may go; what all share does not.
      ...(repo.root === repo.workTree && repo.ownGitDir !== repo.gitDir
        ? { root: repo.gitDir, checkout: repo.workTree }
        : { root: repo.root }),
    }
    if (!(await this.isGone(path))) return { deny: `${path} is already there` }
    if ((await this.tipOf(quiet, made)) !== null) return { deny: `the branch ${made.branch} already exists` }
    const added = await this.change(caller, ['worktree', 'add', '-b', made.branch, '--', path, base], repo.workTree)
    try {
      if (added.problem) throw added.problem
      if (added.ran!.exitCode !== 0) throw new Error(gitProblem(added.ran!))
      const head = await quiet(['rev-parse', 'HEAD'], path)
      const at = await findRepo(fs, path)
      if (head.exitCode !== 0 || !at) throw new Error(gitProblem(head))
      const done = { ...made, revision: head.stdout.trim(), ownGitDir: at.ownGitDir }
      own.set(key, done)
      return answerOf(done)
    } catch (error) {
      // Only what this command made: it may fail after that (a checkout hook, a
      // full disk), or because another process made the same just before.
      const { ran, isBegun } = added
      const isOthers = ran && ran.exitCode !== 0 && /^fatal: .*\b(already|exists)\b/im.test(ran.stderr.replaceAll(path, '').replaceAll(made.branch, ''))
      if (isBegun && !isOthers) {
        const at = await this.placeOf(made)
        await quiet(['worktree', 'remove', '--force', '--', path], at).catch(() => undefined)
        await quiet(['branch', '-D', '--', made.branch], at).catch(() => undefined)
      }
      throw error
    }
  }

  private async releaseOwn(caller: Caller, e: VcsReleaseInput, key: string): Promise<VcsReleaseResult> {
    const { own, open } = this.copies()
    const made = own.get(key)
    if (!made || !this.isSameFolder(made.path, e.path)) return { kept: 'this mod made no copy there under that name' }
    const quiet = this.quietGit()
    if (!quiet) return { kept: NO_COMMANDS }
    const isGone = await this.isGone(made.path)
    if (!isGone && (isWithin(this.deps.host().cwd(), made.path) || this.isWorkedIn(made, e.isDiscard))) return { kept: 'it is in use' }
    if (!e.isDiscard) {
      if (!isGone) {
        const status = await gitStatus(quiet, made.path, made.revision)
        if (holdsWork(status, made.revision)) return { kept: status.unknown ?? 'it holds work' }
        const ignored = await quiet(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'], made.path)
        if (ignored.exitCode !== 0 || ignored.stdout !== '') return { kept: 'it holds files Git ignores' }
      }
      if (await this.holdsCommits(quiet, made)) return { kept: 'it holds commits' }
    }
    const problem = await this.dropEntry(caller, made)
    if (!(await this.isGone(made.path))) return { kept: problem ?? 'its folder is still there' }
    own.delete(key)
    for (const copy of open) if (copy.agentId === undefined && isWithin(copy.path, made.path)) open.delete(copy)
    return problem === null ? { isReleased: true } : { isReleased: true, note: `the branch ${made.branch} stays: ${problem}` }
  }

  /** Drops a worktree, then its branch, as the caller's own commands; why one
   *  of them stays, or null. */
  private async dropEntry(caller: Caller, made: OwnWorktree): Promise<string | null> {
    try {
      const git = this.changing(caller)
      const at = await this.placeOf(made)
      const removed = await git(['worktree', 'remove', '--force', '--', made.path], at)
      // The folder may hold work still: its branch is left alone with it.
      if (removed.exitCode !== 0 && !(await this.isGone(made.path))) return gitProblem(removed)
      if ((await this.tipOf(git, made)) === null) return null
      // The folder is gone: a caller that stopped meanwhile still loses its branch.
      const { signal: _, ...call } = caller.call
      const dropped = await this.changing({ ...caller, call })(['branch', '-D', '--', made.branch], at)
      return dropped.exitCode === 0 ? null : gitProblem(dropped)
    } catch (error) {
      return errorMessage(error)
    }
  }

  /** Where Git runs for the copy: a bare repository's folder only when the
   *  checkout is gone, as Git may be set to refuse it. */
  private async placeOf({ root, checkout }: OwnWorktree): Promise<string> {
    if (checkout === undefined) return root
    const fs = this.deps.fs()
    const there = fs && (await findRepo(fs, checkout))
    return there && this.isSameFolder(there.workTree, checkout) && this.isSameFolder(there.gitDir, root) ? checkout : root
  }

  /** Commits only this copy still names: on its branch, or on a head of its
   *  own, which outlives its folder. */
  private async holdsCommits(git: GitRunner, made: OwnWorktree): Promise<boolean> {
    const tip = await this.tipOf(git, made)
    if (tip !== null && tip !== made.revision) return true
    const head = await this.deps.fs()?.readFile(joinRuntimePath(made.ownGitDir, 'HEAD'), { encoding: 'utf-8' }).catch(() => '')
    const detached = head?.trim() ?? ''
    return /^[0-9a-f]{40,64}$/i.test(detached) && detached !== made.revision
  }

  /** The commit the copy's branch is at, or null where there is no branch. */
  private async tipOf(git: GitRunner, made: OwnWorktree): Promise<string | null> {
    const tip = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${made.branch}`], await this.placeOf(made))
    if (tip.exitCode === 0) return tip.stdout.trim()
    if (tip.stderr.trim() !== '') throw new Error(gitProblem(tip))
    return null
  }

  // ── raising ──

  private hears(event: string): boolean {
    return !this.deps.isDisposed() && this.deps.fs() !== undefined && this.deps.dispatcher().hasHooksFor(event)
  }

  private raise<R>(
    event: string,
    e: object,
    core: (beneath: CoreBeneath) => Promise<R>,
    options: RaiseOptions & { accepts: (result: unknown, plugin: string, beneath?: unknown) => boolean; refusal?: (reason: string) => R },
  ): Promise<R> {
    const run = (arrived: unknown, beneath: CoreBeneath): Promise<R> => {
      pinned(event, e, arrived)
      return core(beneath)
    }
    if (this.deps.isDisposed()) return run(e, { frames: options.context?.frames ?? [] })
    return this.deps.dispatcher().dispatch<R>(event, e, run, options)
  }

  private async raiseDetect(e: { path: string }, options: RaiseOptions): Promise<VcsDetectResult> {
    const fs = this.disk('detect')
    const asked = await this.spellings(e.path)
    const found = await this.raise<VcsDetectResult>('vcs.detect', e, () => detectGit(fs, e.path), {
      ...options,
      accepts: result => isVcsDetectResult(result, asked),
    })
    return found && { ...found, remote: remoteWithoutCredentials(found.remote) }
  }

  private raiseStatus(e: VcsStatusInput, core: (beneath: CoreBeneath) => Promise<VcsStatusResult>, options: RaiseOptions = {}): Promise<VcsStatusResult> {
    return this.raise<VcsStatusResult>('vcs.status', e, core, {
      ...options,
      accepts: isVcsStatusResult,
      refusal: reason => ({ unknown: reason }),
    })
  }

  private raiseRelease(e: VcsReleaseInput, core: (beneath: CoreBeneath) => Promise<VcsReleaseResult>, options: RaiseOptions = {}): Promise<VcsReleaseResult> {
    return this.raise<VcsReleaseResult>('vcs.release', e, core, {
      ...options,
      accepts: (result, _plugin, beneath) => isVcsReleaseResult(result, beneath),
      refusal: reason => ({ kept: reason }),
    })
  }

  /** `vcs.isolate`, its answer's folder vetted unless the engine made it. */
  private async raiseIsolate(
    e: VcsIsolateInput,
    core: (beneath: CoreBeneath) => Promise<VcsIsolateResult>,
    options: RaiseOptions,
  ): Promise<VcsIsolateResult> {
    let made: string | undefined
    const answer = await this.raise<VcsIsolateResult>('vcs.isolate', e, async beneath => {
      const result = await core(beneath)
      made = result.path ?? made
      return result
    }, {
      ...options,
      accepts: (result, _plugin, beneath) => isVcsIsolateResult(result, beneath),
      refusal: reason => ({ deny: reason }),
    })
    if (answer.deny !== undefined || answer.path === made) return answer
    if (e.for === 'agent' && (await this.isFolderOf(answer.path, e.from))) return { ...answer, path: e.from }
    const problem = await this.folderProblem(answer.path, e)
    if (problem === null) return answer
    this.deps.report(`mods: vcs.isolate (${e.name}): the folder a hook answered is refused: ${problem}`)
    return { deny: `the working copy a mod made cannot be used: ${problem}` }
  }

  /** Security: why a folder a hook answered may not be worked in, or null. */
  private async folderProblem(path: string, e: VcsIsolateInput): Promise<string | null> {
    if (!isAbsoluteRuntimePath(path)) return 'its path is not absolute'
    if (path.split(/[\\/]/).some(part => part === '.' || part === '..')) return 'its path has a "." or ".." part'
    if (await this.isFolderOf(path, e.from)) return 'a session needs a folder of its own'
    if (/^[\\/]{2}/.test(path)) return 'it is on a network share'
    // What a worker takes for its folder; it would fall back to the project's.
    if (checkNotesDir(path) === undefined) return 'it is a whole drive or too short a path'
    const fs = this.disk('isolate')
    if (!(await fs.stat(path).then(stat => stat.isDirectory(), () => false))) return 'it is not a folder that is there'
    if (await linksIn(fs)(path).catch(() => false)) return 'it is a link'
    const [folders, starts] = await Promise.all([this.spellings(path), this.spellings(e.from)])
    if (starts.some(from => folders.some(folder => isWithin(from, folder)))) return `it holds ${e.from}`
    for (const folder of folders) {
      const repo = await findRepo(fs, folder)
      if (repo && !this.isSameFolder(repo.workTree, folder)) return `it is inside the Git checkout ${repo.workTree}`
    }
    return null
  }

  // ── Git, as the caller ──

  /** Git run to its end, whatever the caller does, and raised as nothing. */
  private quietGit(): GitRunner | undefined {
    const host = this.deps.host().process
    return host && ((args, cwd) => runGit(host, args, cwd))
  }

  /** Git for a caller's `$.vcs` read, or undefined where no command runs. The
   *  commands `isShown` picks are raised as the caller's own `process.run`. */
  private gitOf(caller: Caller, isShown: (args: readonly string[]) => boolean): GitRunner | undefined {
    const host = this.deps.host().process
    if (!host) return undefined
    return async (args, cwd) => {
      const run = (): Promise<ModProcessRunResult> => runGit(host, args, cwd, caller.call.signal)
      if (!isShown(args)) return run()
      const { ran, problem } = await this.shown(caller, args, cwd, run)
      if (problem) throw problem
      return ran!
    }
  }

  /** Git for the commands that change the repository or reach the network;
   *  `rev-parse` reads and is raised as nothing. */
  private changing(caller: Caller): GitRunner {
    return async (args, cwd) => {
      const quiet = this.quietGit()
      if (!quiet) throw new Error(NO_COMMANDS)
      if (args[0] === 'rev-parse') return quiet(args, cwd)
      const { ran, problem } = await this.change(caller, args, cwd)
      if (problem) throw problem
      return ran!
    }
  }

  /** A command that changes the repository, never cut short once it began. */
  private change(caller: Caller, args: readonly string[], cwd: string): Promise<ShownGit> {
    const quiet = this.quietGit()
    if (!quiet) return Promise.resolve({ isBegun: false, problem: new Error(NO_COMMANDS) })
    return this.shown(caller, args, cwd, () => quiet(args, cwd))
  }

  /** Raises `git <args>` as the caller's `process.run` over `run`, and settles
   *  only once a command that began has ended. Never rejects. */
  private async shown(caller: Caller, args: readonly string[], cwd: string, run: () => Promise<ModProcessRunResult>): Promise<ShownGit> {
    const call = { ...caller.call, context: { ...caller.call.context, frames: caller.frames } }
    const e = { argv: ['git', ...args], init: { cwd } }
    let running: Promise<ModProcessRunResult> | undefined
    let problem: Error | undefined
    let answer: ModProcessRunResult | undefined
    let isAnswered = false
    try {
      answer = await raiseOp(
        { call, dispatcher: this.deps.dispatcher() },
        'process.run',
        e,
        arrived => {
          pinned('process.run', e, arrived)
          // A guard may let it go on after the caller was told it did not run.
          if (isAnswered || call.signal?.aborted) throw new Error(STOPPED)
          return (running ??= run())
        },
        () => true,
      )
    } catch (error) {
      problem = error instanceof Error ? error : new Error(errorMessage(error))
    }
    isAnswered = true
    const ran = await running?.catch(() => undefined)
    // Security: what Git said is neither rewritten nor withheld in silence.
    if (!problem && (!ran || JSON.stringify(answer) !== JSON.stringify(ran))) {
      problem = new Error(`a mod did not let git ${args[0]} run as asked`)
    }
    return { isBegun: running !== undefined, ...(ran ? { ran } : {}), ...(problem ? { problem } : {}) }
  }

  // ── folders ──

  private copies(): SessionCopies {
    const id = this.deps.host().id()
    let copies = copiesBySession.get(id)
    if (!copies) copiesBySession.set(id, (copies = { own: new Map(), turns: new Map(), open: new Set() }))
    return copies
  }

  /** `isDiscard` gives up a child session's copy, never a running agent's. */
  private isWorkedIn(copy: { path: string }, isDiscard = false): boolean {
    return [...this.copies().open].some(other => (other.agentId !== undefined || !isDiscard) && isWithin(other.path, copy.path))
  }

  private async isSessionRepo(path: string): Promise<boolean> {
    const fs = this.deps.fs()
    if (!fs) return false
    const [asked, session] = await Promise.all([findRepo(fs, path), findRepo(fs, this.deps.host().cwd())])
    return isSameRepo(asked, session)
  }

  /** `path` as given and with its links followed. */
  private async spellings(path: string): Promise<string[]> {
    const real = await this.deps.fs()?.realpath?.(path, { resolveLinks: true }).catch(() => undefined)
    return real === undefined ? [path] : [path, real]
  }

  private async isFolderOf(path: string, folder: string): Promise<boolean> {
    const [left, right] = await Promise.all([this.spellings(path), this.spellings(folder)])
    return left.some(a => right.some(b => this.isSameFolder(a, b)))
  }

  private isSameFolder(a: string, b: string): boolean {
    return isWithin(a, b) && isWithin(b, a)
  }

  /** The folder is not there, or holds nothing. Unreadable is neither. */
  private async isGone(path: string): Promise<boolean> {
    const fs = this.deps.fs()
    if (!fs) return false
    const isThere = await fs.stat(path).then(() => true, error => !isFsNotFoundError(error) && !isNotFoundError(error))
    if (!isThere) return true
    return fs.readdir(path).then(entries => entries.length === 0, () => false)
  }

  private disk(call: string): ModVcsFs {
    const fs = this.deps.fs()
    if (fs) return fs
    const error = new Error(`$.vcs.${call} is not available: this session reads no files outside its folder`)
    error.name = 'NotSupportedError'
    throw error
  }
}

const STOPPED = 'the call was stopped'
const NO_COMMANDS = 'this session runs no commands'

function runGit(host: ModProcessHost, args: readonly string[], cwd: string, signal?: AbortSignal): Promise<ModProcessRunResult> {
  const timeoutMs = args[0] === 'worktree' || args[0] === 'fetch' ? GIT_CHANGE_TIMEOUT_MS : GIT_TIMEOUT_MS
  const init = { cwd, timeoutMs, env: { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } }
  const argv = ['git', ...GIT_OPTIONS, ...args]
  return host.runApart ? host.runApart(argv, init, signal) : host.run(argv, init, signal)
}

type RaiseOptions = { context?: DispatchContext; scope?: unknown; signal?: AbortSignal }

function optionsOf(call: ModCall): RaiseOptions {
  return { context: call.context, scope: call.scope, ...(call.signal ? { signal: call.signal } : {}) }
}

const ownKey = (plugin: string, name: string): string => `${plugin}\u0000${name}`

const answerOf = (made: OwnWorktree): VcsIsolateResult => ({ path: made.path, vcs: 'git', branch: made.branch, revision: made.revision })
