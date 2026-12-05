/**
 * `$.fs` (F-25): read (≤ 4 MiB), write, remove, rename, copy, list, exists, stat and
 * ancestors through the session's fs bridge. Security: no permission prompt (enabling
 * the plugin is the consent), but the read size and the untrusted-session read boundary
 * hold exactly as for the Read tool, for every name a call reads or changes. Missing =
 * `ENOENT`; refused = `NotAllowedError`.
 */

import { readInstructionFileParts } from '../memory/instructionFiles'
import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { assertUntrustedReadAllowed } from '../permissions/untrustedReadBoundary'
import { toBase64 } from './modBytes'
import {
  basenameRuntimePath,
  dirnameRuntimePath,
  joinRuntimePath,
  pathCompareKey,
  resolveRuntimePath,
} from '../utils/runtimePaths'

export const MOD_FS_READ_LIMIT = 4 * 1024 * 1024

export type ModFsKind = 'file' | 'dir' | 'other'

export type ModFsEntry = { name: string; kind: ModFsKind; size: number; mtimeMs: number; isLink: boolean }

export type ModFsStat = { kind: ModFsKind; size: number; mtimeMs: number; isLink: boolean; realPath?: string }

/** What stands at a name: `link` is a symbolic link itself, or a name that
 *  leads nowhere; `missing` is no name at all. */
export type ModFsNameKind = ModFsKind | 'link' | 'missing'

/**
 * One name a change reads or writes, as it stood when asked. `given` is the
 * caller's spelling made absolute; `path` is the name acted on: every link
 * in its directories followed, and the name's own link too where the call
 * follows it. `size` and `mtimeMs` are a regular file's, else 0.
 */
export type ModFsName = { given: string; path: string; kind: ModFsNameKind; size: number; mtimeMs: number }

export type ModFsAncestorPart = { path: string; content: string }

export type ModFsAncestor = { dir: string; name: string; content: string; parts: ModFsAncestorPart[] }

export type ModFsAncestorsRequest = { names: readonly string[]; of?: string; below?: string }

/** What `$.fs` needs of the session. */
export type ModFsHost = {
  read(path: string, as: 'text' | 'bytes'): Promise<string | { base64: string }>
  write(path: string, data: string | Uint8Array): Promise<void>
  /**
   * Where `path` leads for a change, inside the boundary for `access` under
   * both spellings. `follow`: a link at the name is followed to what it
   * leads to (a copy's source); otherwise it stands as `link`.
   */
  name(path: string, access: 'read' | 'write', follow?: boolean): Promise<ModFsName>
  /** The most bytes one read answers: the size of a piece a change raises. */
  readonly pieceSize: number
  /** At most `length` bytes of the regular file at `name`, from `offset`. */
  piece(name: ModFsName, offset: number, length: number): Promise<Uint8Array>
  /**
   * The three changes act on names `name` answered, and reject (`EBUSY`)
   * where one no longer stands as it was answered. `remove`: a file, a link
   * itself or an empty directory. `rename` and `copy`: one regular file, onto
   * a regular file or a free name, never onto a link or a directory.
   */
  remove(target: ModFsName): Promise<void>
  rename(from: ModFsName, to: ModFsName): Promise<void>
  copy(from: ModFsName, to: ModFsName): Promise<void>
  list(path?: string): Promise<ModFsEntry[]>
  exists(path: string): Promise<boolean>
  stat(path: string, resolve: boolean): Promise<ModFsStat>
  ancestors(request: ModFsAncestorsRequest): Promise<ModFsAncestor[]>
}

export type ModFsOptions = {
  /** The session's working directory, absolute: what a relative path is under. */
  cwd: string
  /** A child session on an untrusted provider: the root it may not leave
   *  (`ToolUseContext.options.untrustedReadRoot`). Absent: no boundary. */
  readRoot?: string
  /** Further roots a path under `readRoot`'s boundary may be in (an app's
   *  declared folders, F-40); a write needs one with `write`. Nothing without `readRoot`. */
  extraRoots?: ReadonlyArray<{ root: string; write: boolean }>
  /** The session storage tree, kept out of an untrusted child's reach. */
  sessionStoragePath?: string
  /** The home directory an instruction file's `@~/` import stands under. */
  homeDir?: string
  /** The read cap, for tests. */
  readLimit?: number
  /** Told the absolute path of every file `write` wrote. */
  onWrite?: (absPath: string) => void
}

function named(name: string, message: string, code?: string): Error {
  const error = new Error(message) as Error & { code?: string }
  error.name = name
  if (code) error.code = code
  return error
}

function notFound(path: string, op: string): Error {
  return named('NotFoundError', `ENOENT: no such file or directory, ${op} '${path}'`, 'ENOENT')
}

function kindOf(stat: { isFile(): boolean; isDirectory(): boolean }): ModFsKind {
  if (stat.isFile()) return 'file'
  if (stat.isDirectory()) return 'dir'
  return 'other'
}

/** A directory's spelling for comparing two: one separator, no trailing
 *  one, a drive letter's path in one case. */
function spellingOf(dir: string): string {
  const key = pathCompareKey(dir)
  return /^[A-Za-z]:/.test(key) ? key.toLowerCase() : key
}

/** Whether two absolute paths spell one name. */
export function sameModFsPath(a: string, b: string): boolean {
  return spellingOf(a) === spellingOf(b)
}

function failed(code: string, message: string): Error {
  return named('OperationError', `${code}: ${message}`, code)
}

/** `name` as the one regular file `op` takes. */
export function regular(name: ModFsName, op: string): void {
  if (name.kind === 'file') return
  if (name.kind === 'missing') throw notFound(name.path, op)
  if (name.kind === 'dir') throw named('NotFoundError', `EISDIR: not a file, ${op} '${name.path}'`, 'EISDIR')
  throw failed('EINVAL', `${op} takes one regular file, and '${name.path}' is ${name.kind === 'link' ? 'a link' : 'not one'}`)
}

/** `name` as somewhere `op` may put a file: free, or a regular file to replace. */
export function replaceable(name: ModFsName, op: string): void {
  if (name.kind === 'missing' || name.kind === 'file') return
  if (name.kind === 'dir') throw named('NotFoundError', `EISDIR: a directory is in the way, ${op} '${name.path}'`, 'EISDIR')
  throw failed('EINVAL', `${op} writes no ${name.kind === 'link' ? 'link' : 'file of this kind'}, and '${name.path}' is one`)
}

/** Refused unless `from` and `to` are two names `op` may take: one regular
 *  file, onto a free name or a regular file. */
export function movable(from: ModFsName, to: ModFsName, op: string): void {
  regular(from, op)
  replaceable(to, op)
  if (op === 'copy' && sameModFsPath(from.path, to.path)) {
    throw failed('EINVAL', `copy takes two names, and both are '${from.path}'`)
  }
}

/** `$.fs` over the session's fs bridge. */
export function fileModFs(fs: RuntimeFs, options: ModFsOptions): ModFsHost {
  const limit = options.readLimit ?? MOD_FS_READ_LIMIT

  const within = (path: string, root: string, excluded?: string) =>
    assertUntrustedReadAllowed(
      path,
      { options: { cwd: options.cwd, untrustedReadRoot: root, ...(excluded ? { sessionStoragePath: excluded } : {}) } },
      fs,
    )

  /** The absolute path, inside the boundary when there is one: the root, or one of the extra roots (one with `write` for a write). */
  const resolve = async (path: string, write = false): Promise<string> => {
    if (typeof path !== 'string' || path === '') throw new TypeError('$.fs: path must be a non-empty string')
    const abs = resolveRuntimePath(options.cwd, path)
    if (options.readRoot) {
      const verdict = await within(path, options.readRoot, options.sessionStoragePath)
      if (verdict.ok) return abs
      let readOnly: string | undefined
      for (const extra of options.extraRoots ?? []) {
        if (!(await within(path, extra.root)).ok) continue
        if (!write || extra.write) return abs
        readOnly = extra.root
      }
      if (readOnly !== undefined) throw named('NotAllowedError', `$.fs: the folder ${readOnly} is declared for reading only`)
      const declared = (options.extraRoots ?? []).map(extra => extra.root)
      throw named(
        'NotAllowedError',
        `$.fs: ${verdict.reason}${declared.length > 0 ? ` or the declared folders (${declared.join(', ')})` : ''}`,
      )
    }
    return abs
  }

  const statOrNotFound = async (abs: string, op: string) => {
    try {
      return await fs.stat(abs)
    } catch {
      throw notFound(abs, op)
    }
  }

  const isLinkOf = (abs: string): boolean => {
    try {
      return fs.lstatSync(abs).isSymbolicLink()
    } catch {
      return false
    }
  }

  const ensureDir = async (dir: string): Promise<void> => {
    const missing: string[] = []
    let current = dir
    for (;;) {
      try {
        await fs.stat(current)
        break
      } catch {
        missing.unshift(current)
        const parent = dirnameRuntimePath(current)
        if (parent === current || parent === '') break
        current = parent
      }
    }
    for (const path of missing) {
      try {
        await fs.mkdir(path)
      } catch {
        /* made meanwhile, or the write below says what is wrong */
      }
    }
  }

  const realOf = async (abs: string): Promise<string | undefined> => {
    if (!fs.realpath) return undefined
    try {
      return await fs.realpath(abs, { resolveLinks: true })
    } catch {
      return undefined
    }
  }

  /** Whether the name itself is a link. A host with no blocking stat tells
   *  by where the name resolves. */
  const linkAt = async (abs: string): Promise<boolean> => {
    try {
      return fs.lstatSync(abs).isSymbolicLink()
    } catch {
      const real = await realOf(abs)
      return real !== undefined && !sameModFsPath(real, abs)
    }
  }

  /** Whether the directory lists the name: a link that leads nowhere has no
   *  stat and is still a name. */
  const listed = async (dir: string, leaf: string): Promise<boolean> => {
    try {
      const wanted = spellingOf(joinRuntimePath(dir, leaf))
      return (await fs.readdir(dir)).some(entry => spellingOf(joinRuntimePath(dir, entry.name)) === wanted)
    } catch {
      return false
    }
  }

  const nameOf = async (path: string, access: 'read' | 'write', follow = false): Promise<ModFsName> => {
    const write = access === 'write'
    const given = await resolve(path, write)
    const leaf = basenameRuntimePath(given)
    const parent = dirnameRuntimePath(given)
    if (leaf === '' || leaf === '.' || leaf === '..' || sameModFsPath(parent, given)) {
      throw named('NotAllowedError', `$.fs: ${given} is not a name in a directory`)
    }
    let own = joinRuntimePath((await realOf(parent)) ?? parent, leaf)
    const none = (kind: ModFsNameKind): ModFsName => ({ given, path: own, kind, size: 0, mtimeMs: 0 })
    if (await linkAt(own)) {
      const real = follow ? await realOf(own) : undefined
      if (real === undefined) {
        // Security: the link's own name is acted on, in the directory its
        // parents lead to; that spelling passes the boundary too.
        await resolve(own, write)
        return none('link')
      }
      own = real
    }
    // Security: the name acted on passes the boundary under its own spelling.
    await resolve(own, write)
    let stat
    try {
      stat = await fs.stat(own)
    } catch {
      return none((await listed(dirnameRuntimePath(own), basenameRuntimePath(own))) ? 'link' : 'missing')
    }
    const kind = kindOf(stat)
    return { given, path: own, kind, size: kind === 'file' ? stat.size : 0, mtimeMs: kind === 'file' ? (stat.mtimeMs ?? 0) : 0 }
  }

  /** The name as it stands now, refused where it is not as `asked` had it. */
  const still = async (asked: ModFsName, access: 'read' | 'write'): Promise<ModFsName> => {
    const now = await nameOf(asked.path, access)
    if (!sameModFsPath(now.path, asked.path) || now.kind !== asked.kind || now.size !== asked.size || now.mtimeMs !== asked.mtimeMs) {
      throw failed('EBUSY', `${asked.path} changed while the call was being checked`)
    }
    return now
  }

  return {
    name: nameOf,
    pieceSize: limit,
    async piece(name, offset, length) {
      regular(name, 'read')
      const abs = await resolve(name.path)
      if (!fs.readRange) throw named('NotSupportedError', '$.fs: this file system reads no range of a file')
      const { buffer, bytesRead } = await fs.readRange(abs, { offset, length })
      return buffer.subarray(0, bytesRead)
    },
    async remove(target) {
      const now = await still(target, 'write')
      if (now.kind === 'missing') throw notFound(now.path, 'remove')
      if (now.kind === 'dir') {
        if ((await fs.readdir(now.path)).length > 0) throw failed('ENOTEMPTY', `directory not empty, remove '${now.path}'`)
        // Security: never recursive. What is in a directory is not removed.
        await fs.rm(now.path, { recursive: false })
      } else {
        await fs.unlink(now.path)
      }
      options.onWrite?.(now.path)
    },
    async rename(from, to) {
      const source = await still(from, 'write')
      const target = await still(to, 'write')
      movable(source, target, 'rename')
      if (sameModFsPath(source.path, target.path)) return
      if (!fs.rename) throw named('NotSupportedError', '$.fs.rename is not available: this file system moves no file')
      await ensureDir(dirnameRuntimePath(target.path))
      // The file system's move never overwrites: a file in the way steps
      // aside first, and comes back if the move fails.
      let aside: string | undefined
      if (target.kind === 'file') {
        aside = `${target.path}.replaced-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
        await fs.rename(target.path, aside)
      }
      try {
        await fs.rename(source.path, target.path)
      } catch (error) {
        if (aside !== undefined) {
          await fs.rename(aside, target.path).catch(restoreError => {
            console.warn(`[mods] $.fs.rename: ${aside} could not be restored to ${target.path}`, restoreError)
          })
        }
        throw error
      }
      if (aside !== undefined) {
        await fs.unlink(aside).catch(cleanupError => {
          console.warn(`[mods] $.fs.rename: ${aside} could not be removed after the move`, cleanupError)
        })
      }
      options.onWrite?.(source.path)
      options.onWrite?.(target.path)
    },
    async copy(from, to) {
      const source = await still(from, 'read')
      const target = await still(to, 'write')
      movable(source, target, 'copy')
      if (!fs.copyFile) throw named('NotSupportedError', '$.fs.copy is not available: this file system copies no file')
      await ensureDir(dirnameRuntimePath(target.path))
      await fs.copyFile(source.path, target.path, { overwrite: true })
      options.onWrite?.(target.path)
    },
    async read(path, as) {
      const abs = await resolve(path)
      const stat = await statOrNotFound(abs, 'open')
      if (!stat.isFile()) throw named('NotFoundError', `EISDIR: not a file, read '${abs}'`, 'EISDIR')
      if (stat.size > limit) {
        throw named('RangeError', `$.fs.read: ${abs} is ${stat.size} bytes, over the ${limit}-byte limit of one read`)
      }
      if (as === 'bytes') return { base64: toBase64(await fs.readFileBytes(abs, limit)) }
      return String(await fs.readFile(abs, { encoding: 'utf-8' }))
    },
    async write(path, data) {
      if (typeof data !== 'string' && !(data instanceof Uint8Array)) {
        throw new TypeError('$.fs.write(path, data): data must be a string or { base64 }')
      }
      if (typeof data !== 'string' && data.length > limit) {
        throw new RangeError(`$.fs.write: ${data.length} bytes is over the ${limit}-byte limit of one write`)
      }
      const abs = await resolve(path, true)
      await ensureDir(dirnameRuntimePath(abs))
      if (typeof data === 'string') await fs.writeFile(abs, data, { encoding: 'utf-8' })
      else await fs.writeFile(abs, data)
      options.onWrite?.(abs)
    },
    async list(path) {
      const abs = await resolve(path ?? '.')
      const stat = await statOrNotFound(abs, 'scandir')
      if (!stat.isDirectory()) throw named('NotFoundError', `ENOTDIR: not a directory, scandir '${abs}'`, 'ENOTDIR')
      const entries = await fs.readdir(abs)
      const out: ModFsEntry[] = []
      for (const entry of entries) {
        const isLink = entry.isSymbolicLink()
        const kind: ModFsKind = isLink ? 'other' : entry.isFile() ? 'file' : entry.isDirectory() ? 'dir' : 'other'
        let size = 0
        let mtimeMs = 0
        if (kind === 'file') {
          try {
            const own = await fs.stat(joinRuntimePath(abs, entry.name))
            size = own.size
            mtimeMs = own.mtimeMs ?? 0
          } catch {
            /* gone between the listing and the stat */
          }
        }
        out.push({ name: entry.name, kind, size, mtimeMs, isLink })
      }
      return out
    },
    async exists(path) {
      const abs = await resolve(path)
      try {
        await fs.stat(abs)
        return true
      } catch {
        return false
      }
    },
    async stat(path, resolveLinks) {
      const abs = await resolve(path)
      const isLink = isLinkOf(abs)
      let stat
      try {
        stat = await fs.stat(abs)
      } catch {
        // A link that leads nowhere is `other`; anything else is missing.
        if (isLink) return { kind: 'other', size: 0, mtimeMs: 0, isLink: true }
        throw notFound(abs, 'stat')
      }
      const own: ModFsStat = {
        kind: kindOf(stat),
        size: stat.isFile() ? stat.size : 0,
        mtimeMs: stat.mtimeMs ?? 0,
        isLink,
      }
      if (resolveLinks && fs.realpath) {
        try {
          own.realPath = await fs.realpath(abs, { resolveLinks: true })
        } catch {
          /* leads nowhere: absent */
        }
      } else if (resolveLinks) {
        own.realPath = abs
      }
      return own
    },
    async ancestors(request) {
      const names = Array.isArray(request?.names) ? request.names : []
      for (const name of names) {
        if (typeof name !== 'string' || name === '' || name.split(/[\\/]/).includes('..') || !name.endsWith('.md')) {
          throw new TypeError(`$.fs.ancestors: names are relative .md file names with no "..", not "${String(name)}"`)
        }
      }
      const start = request.of !== undefined ? dirnameRuntimePath(await resolve(request.of)) : options.cwd
      const floor = request.below !== undefined ? spellingOf(await resolve(request.below)) : undefined
      // Climb, then read root first. "Only directories strictly inside
      // [`below`] are read …; a file not inside it finds nothing."
      const dirs: string[] = []
      let dir = start
      for (;;) {
        if (floor !== undefined && spellingOf(dir) === floor) break
        dirs.unshift(dir)
        const parent = dirnameRuntimePath(dir)
        if (parent === dir || parent === '') {
          if (floor !== undefined) return []
          break
        }
        dir = parent
      }
      const found: ModFsAncestor[] = []
      for (const where of dirs) {
        for (const name of names) {
          const file = joinRuntimePath(where, name)
          // The climb leaves the working directory, so each file passes the
          // boundary the other methods pass: under an untrusted root, one
          // above it is not read (review fix: the climb read past the root).
          if (options.readRoot) {
            try {
              await resolve(file)
            } catch {
              continue
            }
          }
          try {
            const stat = await fs.stat(file)
            if (!stat.isFile()) continue
          } catch {
            continue // not there
          }
          // "Its text as the engine's memory loader reads it": the loader's
          // own read, so an @import is followed, and a file it would not
          // load (empty once its comments are stripped) is not found.
          const read = await readInstructionFileParts(fs, file, options.homeDir, options.readRoot)
          if (read.length === 0) continue
          const parts = read.map(part => ({ path: part.path, content: part.content }))
          found.push({ dir: where, name, content: parts.map(part => part.content).join('\n\n'), parts })
        }
      }
      return found
    },
  }
}
