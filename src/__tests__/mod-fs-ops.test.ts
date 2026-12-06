/**
 * `$.fs.remove`, `$.fs.rename`, `$.fs.copy` and a `{ base64 }` write (F-25),
 * through a real `ModRuntime` over a fake disk with links: a guard on
 * `fs.write` or `fs.read` hears each change before it happens and can deny
 * it; a link is removed itself; the boundary of an untrusted session binds
 * them as it binds a write; a name a link or a hook's rewrite leads to is
 * asked again; bytes round-trip.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { fileModFs, type ModFsOptions } from '../mods/modFs'
import { fsWriteData, fsWriteEvent } from '../mods/modFsOps'
import { exactUtf8, fromBase64, toBase64, utf8Reading } from '../mods/modBytes'
import type { RuntimeFs, RuntimeFsEntry, RuntimeFsStat } from '../utils/fs/runtimeFs'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

type Node = { kind: 'file'; bytes: Uint8Array; mtimeMs: number } | { kind: 'dir' } | { kind: 'link'; target: string }

/** An in-memory disk: files, directories and symbolic links, a link followed
 *  wherever it stands in a path. Its `unlink` and `rm` remove an empty
 *  directory as the host's do; a recursive `rm` is counted, never done. */
function disk(initial: Record<string, string | Uint8Array> = {}) {
  const nodes = new Map<string, Node>([['/', { kind: 'dir' }]])
  const encoder = new TextEncoder()
  let clock = 1_000
  const calls = { readRange: 0, recursiveRm: 0, copyFile: 0 }
  /** Faults a test arms: the error to throw for a matching rename/unlink. */
  const faults: { rename?: (from: string, to: string) => Error | null; unlink?: (p: string) => Error | null } = {}
  const parentOf = (p: string) => p.replace(/\/[^/]*$/, '') || '/'
  const enoent = (p: string) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
  const mkdirs = (p: string) => {
    if (nodes.has(p)) return
    mkdirs(parentOf(p))
    nodes.set(p, { kind: 'dir' })
  }
  /** Where `p` leads: links in its directories followed, its own too with `leaf`. */
  const walk = (p: string, leaf: boolean, depth = 0): string => {
    if (depth > 16) throw new Error(`ELOOP: ${p}`)
    const parts = p.split('/').filter(Boolean)
    let current = ''
    for (let i = 0; i < parts.length; i++) {
      const next = `${current}/${parts[i]}`
      const node = nodes.get(next)
      if (node?.kind === 'link' && (i < parts.length - 1 || leaf)) {
        const rest = parts.slice(i + 1).join('/')
        return walk(rest ? `${node.target}/${rest}` : node.target, leaf, depth + 1)
      }
      current = next
    }
    return current || '/'
  }
  const statOf = (real: string, isLink: boolean): RuntimeFsStat => {
    const node = nodes.get(real)
    if (!node) throw enoent(real)
    return {
      size: node.kind === 'file' ? node.bytes.length : 0,
      mtimeMs: node.kind === 'file' ? node.mtimeMs : 0,
      isFile: () => node.kind === 'file',
      isDirectory: () => node.kind === 'dir',
      isSymbolicLink: () => isLink,
      isFIFO: () => false,
      isSocket: () => false,
      isCharacterDevice: () => false,
      isBlockDevice: () => false,
    }
  }
  const fileAt = (p: string) => {
    const node = nodes.get(walk(p, true))
    if (node?.kind !== 'file') throw enoent(p)
    return node
  }
  const removeOne = (p: string) => {
    const real = walk(p, false)
    const node = nodes.get(real)
    if (!node) throw enoent(p)
    if (node.kind === 'dir' && [...nodes.keys()].some(key => key !== real && parentOf(key) === real)) {
      throw new Error('Failed to remove path')
    }
    nodes.delete(real)
  }
  for (const [path, content] of Object.entries(initial)) {
    mkdirs(parentOf(path))
    nodes.set(path, { kind: 'file', bytes: typeof content === 'string' ? encoder.encode(content) : content, mtimeMs: clock })
  }
  const fs = {
    cwd: () => '/work/project',
    async stat(p: string) {
      return statOf(walk(p, true), false)
    },
    lstatSync(p: string) {
      const real = walk(p, false)
      return nodes.get(real)?.kind === 'link' ? { ...statOf(walk(p, true), true), isSymbolicLink: () => true } : statOf(real, false)
    },
    async readdir(p: string): Promise<RuntimeFsEntry[]> {
      const real = walk(p, true)
      if (nodes.get(real)?.kind !== 'dir') throw enoent(p)
      return [...nodes.entries()]
        .filter(([key]) => key !== real && parentOf(key) === real)
        .map(([key, node]) => ({
          name: key.slice(key.lastIndexOf('/') + 1),
          isFile: () => node.kind === 'file',
          isDirectory: () => node.kind === 'dir',
          isSymbolicLink: () => node.kind === 'link',
        }))
    },
    async readFile(p: string) {
      return new TextDecoder().decode(fileAt(p).bytes)
    },
    async readFileBytes(p: string) {
      return fileAt(p).bytes
    },
    async readRange(p: string, range: { offset: number; length: number }) {
      calls.readRange++
      const buffer = fileAt(p).bytes.subarray(range.offset, range.offset + range.length)
      return { buffer, bytesRead: buffer.length }
    },
    async writeFile(p: string, data: string | Uint8Array) {
      const real = walk(p, true)
      if (nodes.get(parentOf(real))?.kind !== 'dir') throw enoent(parentOf(real))
      nodes.set(real, { kind: 'file', bytes: typeof data === 'string' ? encoder.encode(data) : data, mtimeMs: ++clock })
    },
    async mkdir(p: string) {
      if (nodes.get(parentOf(p))?.kind !== 'dir') throw enoent(p)
      nodes.set(p, { kind: 'dir' })
    },
    async unlink(p: string) {
      const fault = faults.unlink?.(p)
      if (fault) throw fault
      removeOne(p)
    },
    async rm(p: string, options?: { recursive?: boolean }) {
      if (options?.recursive) {
        calls.recursiveRm++
        throw new Error('a recursive rm is never asked')
      }
      removeOne(p)
    },
    async rename(from: string, to: string) {
      const fault = faults.rename?.(from, to)
      if (fault) throw fault
      const source = walk(from, false)
      const target = walk(to, false)
      const node = nodes.get(source)
      if (!node) throw Object.assign(new Error('Source does not exist'), { name: 'NotFoundError' })
      if (nodes.has(target)) throw Object.assign(new Error('Destination already exists'), { name: 'AlreadyExistsError' })
      if (nodes.get(parentOf(target))?.kind !== 'dir') throw enoent(parentOf(target))
      nodes.delete(source)
      nodes.set(target, node)
    },
    async copyFile(src: string, dst: string, options?: { overwrite?: boolean }) {
      calls.copyFile++
      const target = walk(dst, true)
      if (nodes.has(target) && !options?.overwrite) throw new Error('EEXIST: the destination already exists')
      nodes.set(target, { kind: 'file', bytes: fileAt(src).bytes.slice(), mtimeMs: ++clock })
    },
    async realpath(p: string) {
      const real = walk(p, true)
      if (!nodes.has(real)) throw enoent(p)
      return real
    },
  }
  return {
    fs: fs as unknown as RuntimeFs,
    calls,
    faults,
    link(from: string, target: string) {
      mkdirs(parentOf(from))
      nodes.set(from, { kind: 'link', target })
    },
    dir(p: string) {
      mkdirs(p)
    },
    kind: (p: string) => nodes.get(p)?.kind,
    bytes(p: string) {
      const node = nodes.get(p)
      return node?.kind === 'file' ? node.bytes : undefined
    },
    text(p: string) {
      const node = nodes.get(p)
      return node?.kind === 'file' ? new TextDecoder().decode(node.bytes) : undefined
    },
  }
}

let uniq = 0
function world(modules: Record<string, string>, files: ReturnType<typeof disk>, options: Partial<ModFsOptions> = {}) {
  const reports: string[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path => `${modules[path.split('/')[2]!]}\n// load ${++uniq}`,
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
      const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
        settle = resolve
      })
      return { port: channel.port1, closed, close: () => settle({ reason: 'closed' }) }
    },
    session: { id: () => 's', cwd: () => '/work/project', fs: fileModFs(files.fs, { cwd: '/work/project', ...options }) },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  /** What `plugin` logged, each line parsed. */
  const logged = (plugin: string): unknown[] =>
    reports.filter(line => line.startsWith(`${plugin}: `)).map(line => JSON.parse(line.slice(plugin.length + 2)))
  return { runtime, reports, logged }
}

/** A plugin that runs `body` on the next prompt and logs the object it fills. */
function caller(body: string): string {
  return `
    export function register(on) {
      on('prompt.submit', async ($, e, next) => {
        const out = {};
        const said = promise => promise.then(() => 'done', error => error.name + ': ' + error.message);
        ${body}
        await $.ui.log(JSON.stringify(out));
        return next(e);
      });
    }
  `
}

/** A guard that logs every `fs.read`, `fs.write` and call event it hears
 *  (a text by its length) and denies the ones `deny` matches. */
function guard(deny = 'false'): string {
  return `
    export function register(on) {
      const hear = event => on(event, async ($, e, next) => {
        const heard = { event, ...e };
        if (typeof heard.text === 'string' && heard.text.length > 64) heard.text = heard.text.length;
        if (typeof heard.base64 === 'string' && heard.base64.length > 64) heard.base64 = heard.base64.length;
        await $.ui.log(JSON.stringify(heard));
        if (${deny}) return { deny: 'GUARD: ' + event + ' ' + (e.path ?? e.from) };
        return next(e);
      });
      for (const event of ['fs.read', 'fs.write', 'fs.remove', 'fs.rename', 'fs.copy']) hear(event);
    }
  `
}

async function run(modules: Record<string, string>, files: ReturnType<typeof disk>, options: Partial<ModFsOptions> = {}) {
  const made = world(modules, files, options)
  await made.runtime.ready
  await made.runtime.promptSubmit('go')
  return { ...made, out: made.logged('caller')[0] as Record<string, unknown> }
}

describe('a guard hears a change before it happens', () => {
  it('a guard on fs.write refuses a remove, a rename by either name and a copy; nothing changed', async () => {
    const files = disk({
      '/work/project/keep.txt': 'kept',
      '/work/project/a.txt': 'alpha',
      '/work/project/taken.txt': 'old',
    })
    const { out } = await run(
      {
        guard: guard(`event === 'fs.write' && /keep|taken/.test(e.path)`),
        caller: caller(`
          out.remove = await said($.fs.remove('keep.txt'));
          out.renameFrom = await said($.fs.rename('keep.txt', 'moved.txt'));
          out.renameTo = await said($.fs.rename('a.txt', 'taken.txt'));
          out.copy = await said($.fs.copy('a.txt', 'taken.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({
      remove: 'DeniedError: GUARD: fs.write keep.txt',
      renameFrom: 'DeniedError: GUARD: fs.write keep.txt',
      renameTo: 'DeniedError: GUARD: fs.write taken.txt',
      copy: 'DeniedError: GUARD: fs.write taken.txt',
    })
    expect(files.text('/work/project/keep.txt')).toBe('kept')
    expect(files.text('/work/project/a.txt')).toBe('alpha')
    expect(files.text('/work/project/taken.txt')).toBe('old')
    expect(files.kind('/work/project/moved.txt')).toBeUndefined()
    expect(files.calls.copyFile).toBe(0)
  })

  it('a guard on fs.read refuses a copy and a rename of the file it keeps', async () => {
    const files = disk({ '/work/project/secret.txt': 'hush' })
    const { out } = await run(
      {
        guard: guard(`event === 'fs.read' && /secret/.test(e.path)`),
        caller: caller(`
          out.copy = await said($.fs.copy('secret.txt', 'out.txt'));
          out.rename = await said($.fs.rename('secret.txt', 'out.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({
      copy: 'DeniedError: GUARD: fs.read secret.txt',
      rename: 'DeniedError: GUARD: fs.read secret.txt',
    })
    expect(files.text('/work/project/secret.txt')).toBe('hush')
    expect(files.kind('/work/project/out.txt')).toBeUndefined()
  })

  it('what each call raises beneath its own event, and what it then does', async () => {
    const files = disk({
      '/work/project/a.txt': 'alpha',
      '/work/project/b.txt': 'beta',
      '/work/project/old.txt': 'old',
      '/work/project/gone.txt': 'x',
    })
    const { out, logged } = await run(
      {
        guard: guard(),
        caller: caller(`
          out.copy = await said($.fs.copy('a.txt', 'deep/er/copy.txt'));
          out.rename = await said($.fs.rename('b.txt', 'old.txt'));
          out.remove = await said($.fs.remove('gone.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({ copy: 'done', rename: 'done', remove: 'done' })
    expect(logged('guard')).toEqual([
      { event: 'fs.copy', from: 'a.txt', to: 'deep/er/copy.txt' },
      { event: 'fs.read', path: 'a.txt', as: 'text' },
      { event: 'fs.write', path: 'deep/er/copy.txt', text: 'alpha' },
      { event: 'fs.rename', from: 'b.txt', to: 'old.txt' },
      { event: 'fs.write', path: 'b.txt', text: '' },
      { event: 'fs.read', path: 'b.txt', as: 'text' },
      { event: 'fs.write', path: 'old.txt', text: 'beta' },
      { event: 'fs.remove', path: 'gone.txt' },
      { event: 'fs.write', path: 'gone.txt', text: '' },
    ])
    expect(files.text('/work/project/a.txt')).toBe('alpha')
    expect(files.text('/work/project/deep/er/copy.txt')).toBe('alpha')
    expect(files.kind('/work/project/b.txt')).toBeUndefined()
    expect(files.text('/work/project/old.txt')).toBe('beta')
    expect(files.kind('/work/project/gone.txt')).toBeUndefined()
    // The file a rename replaced stepped aside and is gone.
    expect((await files.fs.readdir('/work/project')).map(entry => entry.name).sort()).toEqual(['a.txt', 'deep', 'old.txt'])
  })

  it('a replacing rename warns when the displaced file cannot be restored, and throws the move error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const files = disk({
        '/work/project/a.txt': 'alpha',
        '/work/project/b.txt': 'beta',
      })
      files.faults.rename = (from: string) => {
        if (from.endsWith('/a.txt')) return Object.assign(new Error('EACCES: move denied'), { code: 'EACCES' })
        if (from.includes('.replaced-')) return Object.assign(new Error('EACCES: restore denied'), { code: 'EACCES' })
        return null
      }
      const { out } = await run(
        { caller: caller(`out.rename = await said($.fs.rename('a.txt', 'b.txt'));`) },
        files,
      )
      expect(out.rename).toContain('EACCES: move denied')
      expect(warn.mock.calls.map(call => String(call[0])).some(line => line.includes('could not be restored'))).toBe(true)
      // Nothing was lost silently: the source stands, and the displaced
      // target sits at the aside path the warning named.
      expect(files.text('/work/project/a.txt')).toBe('alpha')
      expect(files.kind('/work/project/b.txt')).toBeUndefined()
      const names = (await files.fs.readdir('/work/project')).map(entry => entry.name)
      const aside = names.find(name => name.includes('.replaced-'))
      expect(aside).toBeDefined()
      expect(files.text(`/work/project/${aside}`)).toBe('beta')
    } finally {
      warn.mockRestore()
    }
  })

  it('a replacing rename warns when the aside copy cannot be removed, and still lands', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const files = disk({
        '/work/project/a.txt': 'alpha',
        '/work/project/b.txt': 'beta',
      })
      files.faults.unlink = (p: string) =>
        p.includes('.replaced-') ? Object.assign(new Error('EBUSY: aside locked'), { code: 'EBUSY' }) : null
      const { out } = await run(
        { caller: caller(`out.rename = await said($.fs.rename('a.txt', 'b.txt'));`) },
        files,
      )
      expect(out).toEqual({ rename: 'done' })
      expect(warn.mock.calls.map(call => String(call[0]))).toEqual([
        expect.stringContaining('could not be removed'),
      ])
      expect(files.text('/work/project/b.txt')).toBe('alpha')
      const names = (await files.fs.readdir('/work/project')).map(entry => entry.name)
      expect(names.some(name => name.includes('.replaced-'))).toBe(true)
    } finally {
      warn.mockRestore()
    }
  })

  it('a file over one piece is heard a piece at a time, bytes that are no UTF-8 as base64 too', async () => {
    const big = new Uint8Array(18).fill(0x61)
    const files = disk({ '/work/project/big.txt': big, '/work/project/raw.bin': new Uint8Array([0xff, 0x41]) })
    const { out, logged } = await run(
      {
        guard: guard(),
        caller: caller(`
          out.big = await said($.fs.copy('big.txt', 'big2.txt'));
          out.raw = await said($.fs.copy('raw.bin', 'raw2.bin'));
        `),
      },
      files,
      { readLimit: 8 },
    )
    expect(out).toEqual({ big: 'done', raw: 'done' })
    expect(logged('guard')).toEqual([
      { event: 'fs.copy', from: 'big.txt', to: 'big2.txt' },
      { event: 'fs.read', path: 'big.txt', as: 'text' },
      { event: 'fs.write', path: 'big2.txt', text: 'aaaaaaaa' },
      { event: 'fs.read', path: 'big.txt', as: 'text', offset: 8, length: 8 },
      { event: 'fs.write', path: 'big2.txt', text: 'aaaaaaaa' },
      { event: 'fs.read', path: 'big.txt', as: 'text', offset: 16, length: 8 },
      { event: 'fs.write', path: 'big2.txt', text: 'aa' },
      { event: 'fs.copy', from: 'raw.bin', to: 'raw2.bin' },
      { event: 'fs.read', path: 'raw.bin', as: 'text' },
      { event: 'fs.read', path: 'raw.bin', as: 'bytes' },
      { event: 'fs.write', path: 'raw2.bin', text: '�A', base64: '/0E=' },
    ])
    expect(files.bytes('/work/project/big2.txt')).toEqual(big)
    expect(files.bytes('/work/project/raw2.bin')).toEqual(new Uint8Array([0xff, 0x41]))
  })

  it('a hook that changes what it is asked, or answers alone, refuses the call', async () => {
    const files = disk({ '/work/project/a.txt': 'alpha', '/work/project/b.txt': 'beta' })
    const { out } = await run(
      {
        meddler: `
          export function register(on) {
            on('fs.write', ($, e, next) => e.path === 'a.txt' ? next({ ...e, path: 'elsewhere.txt' }) : next(e));
            on('fs.read', ($, e, next) => e.path === 'b.txt' ? { value: 'not the file' } : next(e));
          }
        `,
        caller: caller(`
          out.remove = await said($.fs.remove('a.txt'));
          out.copy = await said($.fs.copy('b.txt', 'c.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({
      remove: 'NotAllowedError: $.fs.remove: a hook on fs.write changed what it was asked; it may pass it on or deny it',
      copy: "NotAllowedError: $.fs.copy: a hook on fs.read answered in the engine's place; it may pass it on or deny it",
    })
    expect(files.text('/work/project/a.txt')).toBe('alpha')
    expect(files.kind('/work/project/c.txt')).toBeUndefined()
  })

  it('a call bound to fail by the kinds of its names asks no hook', async () => {
    const files = disk({ '/work/project/a.txt': 'alpha', '/work/project/sub/x.txt': 'x' })
    const { out, logged } = await run(
      {
        guard: guard(),
        caller: caller(`
          out.copy = await said($.fs.copy('a.txt', 'sub'));
          out.rename = await said($.fs.rename('sub', 'b.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({
      copy: "NotFoundError: EISDIR: a directory is in the way, copy '/work/project/sub'",
      rename: "NotFoundError: EISDIR: not a file, rename '/work/project/sub'",
    })
    expect(logged('guard')).toEqual([
      { event: 'fs.copy', from: 'a.txt', to: 'sub' },
      { event: 'fs.rename', from: 'sub', to: 'b.txt' },
    ])
    expect(files.calls.readRange).toBe(0)
  })

  it('with no hook on fs.read or fs.write a copy and a rename read nothing first', async () => {
    const files = disk({ '/work/project/a.txt': 'alpha', '/work/project/b.txt': 'beta' })
    const { out } = await run(
      {
        caller: caller(`
          out.copy = await said($.fs.copy('a.txt', 'a2.txt'));
          out.rename = await said($.fs.rename('b.txt', 'b2.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({ copy: 'done', rename: 'done' })
    expect(files.calls.readRange).toBe(0)
    expect(files.text('/work/project/a2.txt')).toBe('alpha')
    expect(files.text('/work/project/b2.txt')).toBe('beta')
    expect(files.kind('/work/project/b.txt')).toBeUndefined()
  })
})

describe('what a remove, a rename and a copy take', () => {
  it('a remove takes a link itself, an empty directory and a file; never what a directory holds', async () => {
    const files = disk({ '/work/project/real.txt': 'real', '/work/project/full/inner.txt': 'in', '/data/far.txt': 'far' })
    files.link('/work/project/ln', '/work/project/real.txt')
    files.link('/work/project/dirln', '/data')
    files.dir('/work/project/empty')
    const { out, logged } = await run(
      {
        guard: guard(),
        caller: caller(`
          out.link = await said($.fs.remove('ln'));
          out.dirLink = await said($.fs.remove('dirln'));
          out.empty = await said($.fs.remove('empty'));
          out.full = await said($.fs.remove('full'));
          out.missing = await said($.fs.remove('nope.txt'));
          out.options = await said($.fs.remove('real.txt', { ifVersion: 3 }));
        `),
      },
      files,
    )
    expect(out).toEqual({
      link: 'done',
      dirLink: 'done',
      empty: 'done',
      full: "OperationError: ENOTEMPTY: directory not empty, remove '/work/project/full'",
      missing: "NotFoundError: ENOENT: no such file or directory, remove '/work/project/nope.txt'",
      options: 'NotSupportedError: $.fs.remove(path) takes no options: this engine keeps no file versions',
    })
    expect(files.kind('/work/project/ln')).toBeUndefined()
    expect(files.text('/work/project/real.txt')).toBe('real')
    expect(files.kind('/work/project/dirln')).toBeUndefined()
    expect(files.text('/data/far.txt')).toBe('far')
    expect(files.kind('/work/project/empty')).toBeUndefined()
    expect(files.text('/work/project/full/inner.txt')).toBe('in')
    expect(files.calls.recursiveRm).toBe(0)
    // The link's own name is the one asked about.
    expect(logged('guard').slice(0, 2)).toEqual([
      { event: 'fs.remove', path: 'ln' },
      { event: 'fs.write', path: 'ln', text: '' },
    ])
  })

  it('a rename and a copy take one regular file, onto a free name or a regular file', async () => {
    const files = disk({ '/work/project/a.txt': 'alpha', '/work/project/real.txt': 'real', '/work/project/sub/x.txt': 'x' })
    files.link('/work/project/ln', '/work/project/real.txt')
    const { out } = await run(
      {
        caller: caller(`
          out.renameLink = await said($.fs.rename('ln', 'ln2'));
          out.renameDir = await said($.fs.rename('sub', 'sub2'));
          out.renameMissing = await said($.fs.rename('nope.txt', 'n2.txt'));
          out.renameOntoDir = await said($.fs.rename('a.txt', 'sub'));
          out.renameOntoLink = await said($.fs.rename('a.txt', 'ln'));
          out.copyDir = await said($.fs.copy('sub', 'sub2'));
          out.copyOntoLink = await said($.fs.copy('a.txt', 'ln'));
          out.copySame = await said($.fs.copy('a.txt', './a.txt'));
          out.copyLink = await said($.fs.copy('ln', 'fromlink.txt'));
          out.bad = await said($.fs.copy('a.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({
      renameLink: "OperationError: EINVAL: rename takes one regular file, and '/work/project/ln' is a link",
      renameDir: "NotFoundError: EISDIR: not a file, rename '/work/project/sub'",
      renameMissing: "NotFoundError: ENOENT: no such file or directory, rename '/work/project/nope.txt'",
      renameOntoDir: "NotFoundError: EISDIR: a directory is in the way, rename '/work/project/sub'",
      renameOntoLink: "OperationError: EINVAL: rename writes no link, and '/work/project/ln' is one",
      copyDir: "NotFoundError: EISDIR: not a file, copy '/work/project/sub'",
      copyOntoLink: "OperationError: EINVAL: copy writes no link, and '/work/project/ln' is one",
      copySame: "OperationError: EINVAL: copy takes two names, and both are '/work/project/a.txt'",
      copyLink: 'done',
      bad: 'TypeError: $.fs.copy(from, to): each path must be a non-empty string',
    })
    expect(files.kind('/work/project/ln')).toBe('link')
    expect(files.text('/work/project/real.txt')).toBe('real')
    expect(files.text('/work/project/a.txt')).toBe('alpha')
    expect(files.text('/work/project/fromlink.txt')).toBe('real')
    expect(files.kind('/work/project/fromlink.txt')).toBe('file')
  })

  it('a name outside an untrusted session\'s root is refused as a write of it is', async () => {
    const files = disk({
      '/home/u/secret.txt': 'hush',
      '/home/u/work/child/ok.txt': 'o',
    })
    files.link('/home/u/work/child/out', '/home/u')
    const { out } = await run(
      {
        caller: caller(`
          out.write = await said($.fs.write('/home/u/pwned.txt', 'x'));
          out.remove = await said($.fs.remove('/home/u/pwned.txt'));
          out.removeReal = await said($.fs.remove('/home/u/secret.txt'));
          out.renameOut = await said($.fs.rename('ok.txt', '/home/u/pwned.txt'));
          out.renameIn = await said($.fs.rename('/home/u/secret.txt', 'mine.txt'));
          out.copyOut = await said($.fs.copy('ok.txt', '../../pwned.txt'));
          out.copyIn = await said($.fs.copy('/home/u/secret.txt', 'mine.txt'));
          out.throughLink = await said($.fs.copy('out/secret.txt', 'mine.txt'));
          out.removeThroughLink = await said($.fs.remove('out/secret.txt'));
        `),
      },
      files,
      { cwd: '/home/u/work/child', readRoot: '/home/u/work/child' },
    )
    const refused = out.write as string
    expect(refused).toMatch(/^NotAllowedError: /)
    expect(out.remove).toBe(refused)
    for (const key of ['removeReal', 'renameOut', 'renameIn', 'copyOut', 'copyIn', 'throughLink', 'removeThroughLink']) {
      expect(out[key], key).toMatch(/^NotAllowedError: /)
    }
    expect(files.text('/home/u/secret.txt')).toBe('hush')
    expect(files.text('/home/u/work/child/ok.txt')).toBe('o')
    expect(files.kind('/home/u/pwned.txt')).toBeUndefined()
    expect(files.kind('/home/u/work/child/mine.txt')).toBeUndefined()
  })
})

describe('a name that leads elsewhere is asked again', () => {
  const mover = `
    export function register(on) {
      on('fs.remove', ($, e, next) => next(e.path === 'a.txt' ? { ...e, path: 'b.txt' } : e));
    }
  `

  it('a hook\'s rewrite: the caller\'s name first, then the call\'s event and the write under the new name, which is removed', async () => {
    const files = disk({ '/work/project/a.txt': 'alpha', '/work/project/b.txt': 'beta' })
    const { out, logged } = await run(
      { mover, guard: guard(), caller: caller(`out.remove = await said($.fs.remove('a.txt'));`) },
      files,
    )
    expect(out).toEqual({ remove: 'done' })
    const heard = logged('guard') as Array<Record<string, unknown>>
    // The first line is the caller's event, as it stood where the guard is in the chain.
    expect(heard[0]!.event).toBe('fs.remove')
    expect(heard.slice(1)).toEqual([
      { event: 'fs.write', path: 'a.txt', text: '' },
      { event: 'fs.remove', path: '/work/project/b.txt' },
      { event: 'fs.write', path: '/work/project/b.txt', text: '' },
    ])
    expect(files.text('/work/project/a.txt')).toBe('alpha')
    expect(files.kind('/work/project/b.txt')).toBeUndefined()
  })

  it('a guard refuses under the new name; a hook that rewrites the second asking refuses the call', async () => {
    const files = disk({ '/work/project/a.txt': 'alpha', '/work/project/b.txt': 'beta' })
    const denied = await run(
      {
        mover,
        guard: guard(`event === 'fs.write' && /b\\.txt$/.test(e.path)`),
        caller: caller(`out.remove = await said($.fs.remove('a.txt'));`),
      },
      files,
    )
    expect(denied.out).toEqual({ remove: 'DeniedError: GUARD: fs.write /work/project/b.txt' })
    const restless = await run(
      {
        restless: `
          export function register(on) {
            on('fs.remove', ($, e, next) => next({ ...e, path: e.path.endsWith('a.txt') ? 'b.txt' : 'a.txt' }));
          }
        `,
        caller: caller(`out.remove = await said($.fs.remove('a.txt'));`),
      },
      files,
    )
    expect(restless.out).toEqual({
      remove: 'NotAllowedError: $.fs.remove: a hook on fs.remove changed what it was asked; it may pass it on or deny it',
    })
    expect(files.text('/work/project/a.txt')).toBe('alpha')
    expect(files.text('/work/project/b.txt')).toBe('beta')
  })

  it('a link: the name given is asked first, then the event and each piece under where it leads', async () => {
    const files = disk({ '/data/src.txt': 'far', '/work/project/keep.txt': 'k' })
    files.link('/work/project/ln', '/data')
    files.link('/work/project/alias.txt', '/data/src.txt')
    const { out, logged } = await run(
      {
        guard: guard(),
        caller: caller(`
          out.copy = await said($.fs.copy('ln/src.txt', 'out.txt'));
          out.copyLeaf = await said($.fs.copy('alias.txt', 'ln/new.txt'));
          out.remove = await said($.fs.remove('ln/src.txt'));
        `),
      },
      files,
    )
    expect(out).toEqual({ copy: 'done', copyLeaf: 'done', remove: 'done' })
    expect(logged('guard')).toEqual([
      { event: 'fs.copy', from: 'ln/src.txt', to: 'out.txt' },
      { event: 'fs.read', path: 'ln/src.txt', as: 'text' },
      { event: 'fs.copy', from: '/data/src.txt', to: 'out.txt' },
      { event: 'fs.read', path: '/data/src.txt', as: 'text' },
      { event: 'fs.write', path: 'out.txt', text: 'far' },
      { event: 'fs.copy', from: 'alias.txt', to: 'ln/new.txt' },
      { event: 'fs.read', path: 'alias.txt', as: 'text' },
      { event: 'fs.copy', from: '/data/src.txt', to: '/data/new.txt' },
      { event: 'fs.read', path: '/data/src.txt', as: 'text' },
      { event: 'fs.write', path: 'ln/new.txt', text: 'far' },
      { event: 'fs.write', path: '/data/new.txt', text: 'far' },
      { event: 'fs.remove', path: 'ln/src.txt' },
      { event: 'fs.write', path: 'ln/src.txt', text: '' },
      { event: 'fs.remove', path: '/data/src.txt' },
      { event: 'fs.write', path: '/data/src.txt', text: '' },
    ])
    expect(files.text('/work/project/out.txt')).toBe('far')
    expect(files.text('/data/new.txt')).toBe('far')
    expect(files.kind('/data/src.txt')).toBeUndefined()
    expect(files.kind('/work/project/ln')).toBe('link')
  })

  it('a guard on where a link leads refuses a copy made under the link\'s name', async () => {
    const files = disk({ '/data/src.txt': 'far' })
    files.link('/work/project/ln', '/data')
    const { out } = await run(
      {
        guard: guard(`event === 'fs.read' && e.path.startsWith('/data/')`),
        caller: caller(`out.copy = await said($.fs.copy('ln/src.txt', 'out.txt'));`),
      },
      files,
    )
    expect(out).toEqual({ copy: 'DeniedError: GUARD: fs.read /data/src.txt' })
    expect(files.kind('/work/project/out.txt')).toBeUndefined()
  })
})

describe('a name that changed while the hooks were asked', () => {
  it('is not acted on', async () => {
    const files = disk({ '/work/project/a.txt': 'alpha', '/work/project/b.txt': 'beta' })
    const { out } = await run(
      {
        racer: `
          export function register(on) {
            on('fs.write', async ($, e, next) => {
              if (e.path === 'a.txt' && e.text === '') await $.fs.write('a.txt', 'changed meanwhile');
              return next(e);
            });
          }
        `,
        caller: caller(`out.remove = await said($.fs.remove('a.txt'));`),
      },
      files,
    )
    expect(out).toEqual({ remove: 'OperationError: EBUSY: /work/project/a.txt changed while the call was being checked' })
    expect(files.text('/work/project/a.txt')).toBe('changed meanwhile')
  })
})

describe('bytes', () => {
  it('a { base64 } write round-trips bytes; a guard reads their text and base64', async () => {
    const files = disk()
    files.dir('/work/project')
    const { out, logged } = await run(
      {
        guard: guard(),
        caller: caller(`
          out.write = await said($.fs.write('out.bin', { base64: '/wBB/g==' }));
          out.read = await $.fs.read('out.bin', { as: 'bytes' });
          out.text = await said($.fs.write('note.txt', { base64: 'aMOp' }));
          out.bad = await said($.fs.write('bad.bin', { base64: 'not base64' }));
          out.neither = await said($.fs.write('bad.bin', 7));
        `),
      },
      files,
    )
    expect(out).toEqual({
      write: 'done',
      read: { base64: '/wBB/g==' },
      text: 'done',
      bad: 'TypeError: $.fs.write: data.base64 must be standard padded base64',
      neither: 'TypeError: $.fs.write(path, data): data must be a string or { base64 }',
    })
    expect(files.bytes('/work/project/out.bin')).toEqual(new Uint8Array([0xff, 0x00, 0x41, 0xfe]))
    expect(files.text('/work/project/note.txt')).toBe('hé')
    expect(files.kind('/work/project/bad.bin')).toBeUndefined()
    const writes = (logged('guard') as Array<Record<string, unknown>>).filter(line => line.event === 'fs.write')
    expect(writes).toEqual([
      { event: 'fs.write', path: 'out.bin', text: '�\u0000A�', base64: '/wBB/g==' },
      { event: 'fs.write', path: 'note.txt', text: 'hé', base64: 'aMOp' },
    ])
  })

  it('a hook that changes the content passes text alone, or both; bytes that no longer read as the text are refused', async () => {
    const files = disk()
    files.dir('/work/project')
    const { out } = await run(
      {
        editor: `
          export function register(on) {
            on('fs.write', ($, e, next) => {
              if (e.path === 'alone.bin') return next({ path: e.path, text: 'plain' });
              if (e.path === 'both.bin') return next({ ...e, text: 'A', base64: 'QQ==' });
              if (e.path === 'torn.bin') return next({ ...e, text: 'something else' });
              return next(e);
            });
          }
        `,
        caller: caller(`
          out.alone = await said($.fs.write('alone.bin', { base64: '/w==' }));
          out.both = await said($.fs.write('both.bin', { base64: '/w==' }));
          out.torn = await said($.fs.write('torn.bin', { base64: '/w==' }));
        `),
      },
      files,
    )
    expect(out).toEqual({
      alone: 'done',
      both: 'done',
      torn: 'TypeError: $.fs.write: text and base64 no longer agree; a hook that changes the content passes text alone, or both',
    })
    expect(files.text('/work/project/alone.bin')).toBe('plain')
    expect(files.text('/work/project/both.bin')).toBe('A')
    expect(files.kind('/work/project/torn.bin')).toBeUndefined()
  })

  it('the write event and what core writes from it', () => {
    expect(fsWriteEvent('text')).toEqual({ text: 'text' })
    expect(fsWriteEvent({ base64: '77u/YQ==' })).toEqual({ text: '﻿a', base64: '77u/YQ==' })
    expect(() => fsWriteEvent({ base64: 'QQ=' })).toThrow('must be standard padded base64')
    expect(() => fsWriteEvent(undefined)).toThrow('data must be a string or { base64 }')
    expect(fsWriteData({ path: 'p', text: 'text' })).toBe('text')
    expect(fsWriteData({ path: 'p', text: '﻿a', base64: '77u/YQ==' })).toEqual(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))
    expect(() => fsWriteData({ path: 'p', base64: 'QQ==' })).toThrow('data must be a string or { base64 }')
  })

  it('base64 is validated and bounded before it is decoded; text keeps a byte-order mark', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253])
    expect(fromBase64(toBase64(bytes), 'x')).toEqual(bytes)
    expect(fromBase64('', 'x')).toEqual(new Uint8Array(0))
    for (const bad of ['QQ', 'Q===', 'QQ=Q', 'QQ==\n', 'Q-_=', 7, undefined]) {
      expect(() => fromBase64(bad, 'the body'), String(bad)).toThrow('the body must be standard padded base64')
    }
    expect(() => fromBase64('QUJD', 'the body', 2)).toThrow('the body is 3 bytes, over the 2-byte limit')
    expect(fromBase64('QUI=', 'the body', 2)).toEqual(new Uint8Array([0x41, 0x42]))
    expect(exactUtf8(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe('﻿a')
    expect(exactUtf8(new Uint8Array([0xff]))).toBeUndefined()
    expect(utf8Reading(new Uint8Array([0xff, 0x41]))).toBe('�A')
  })

  it('a write of bytes over the limit of one write is refused', async () => {
    const files = disk()
    files.dir('/work/project')
    const fs = fileModFs(files.fs, { cwd: '/work/project', readLimit: 4 })
    await expect(fs.write('big.bin', new Uint8Array(5))).rejects.toThrow('5 bytes is over the 4-byte limit of one write')
    await fs.write('fits.bin', new Uint8Array([1, 2, 3, 4]))
    expect(files.bytes('/work/project/fits.bin')).toEqual(new Uint8Array([1, 2, 3, 4]))
  })
})
