/**
 * `$.wasm.compile` on the runtime side (F-25): the admission of the `.wasm` files a
 * hooks module names, and the `wasm.compile` event whose answer is the bytes the
 * caller's worker compiles.
 * Security: a path is a string literal the scan saw, resolved against the file
 * that makes the call; it must stay inside the plugin's folder both as spelled
 * and once links are resolved, end in `.wasm`, and hold at most
 * `MOD_WASM_MAX_BYTES`. Its SHA-256 is taken at admission and checked at every
 * call, so a call compiles only the bytes the module was admitted with; a hook
 * on the event may still replace them, as any hook may. No other file is read.
 */

import { errorMessage } from './chainRules'
import { fromBase64, isModBytes, toBase64 } from './modBytes'
import type { NounContext, NounMethod } from './modNouns'
import { isRecord, notSupported } from './modNounKit'
import type { ModWasmUse } from './modScan'
import { MOD_WASM_MAX_BYTES, readWasmBinary, type WasmExport, type WasmImport } from './modWasmBinary'
import {
  dirnameRuntimePath,
  isAbsoluteRuntimePath,
  joinRuntimePath,
  normalizeRuntimePath,
  pathCompareKey,
  relativeRuntimePath,
} from '../utils/runtimePaths'

/** What a hook on `wasm.compile` receives: the bytes about to compile, and the
 *  file under the plugin's folder they were read from (absent for run-time
 *  bytes). `path` is the call's own: a rewrite of it is not read. */
export type WasmCompileInput = { path?: string; base64: string }

/** One `.wasm` file a module names, as admission reads it. */
export type ModWasmFile = {
  /** Under the plugin's folder, `/`-separated. */
  path: string
  size: number
  /** Lowercase hex. */
  sha256: string
  imports: WasmImport[]
  exports: WasmExport[]
}

/** One thing a module's `$.wasm.compile` calls compile: a file, or (`null`)
 *  bytes the module makes at run time. */
export type ModWasmRow = { module: string; file: ModWasmFile | null }

/** An admitted file with what the call needs to read it again. */
export type ModWasmAdmittedFile = ModWasmFile & { absolute: string }

/** What a module was admitted with: the rows to list, and each literal's file. */
export type ModWasmTable = {
  rows: ModWasmRow[]
  byLiteral: ReadonlyMap<string, ModWasmAdmittedFile>
}

export type ModWasmFs = {
  stat(path: string): Promise<{ size: number }>
  readFileBytes(path: string, maxBytes?: number): Promise<Uint8Array>
  realpath?(path: string, options?: { resolveLinks?: boolean }): Promise<string>
}

/** The runtime's side of the noun: the calling seat's admitted literal, and a
 *  read of its file. Absent: the noun is refused by name. */
export type ModWasmHost = {
  admitted(seat: string | undefined, plugin: string, literal: string): ModWasmAdmittedFile | undefined
  readBytes(path: string, maxBytes: number): Promise<Uint8Array>
}

/** A module the admission will not load, with the reason. */
export class ModWasmRefusal extends Error {}

const slashed = (path: string): string => path.replace(/\\/g, '/')

/** `path` under `root`, `/`-separated, or undefined when it is not inside. */
function insideOf(root: string, path: string): string | undefined {
  const relative = slashed(relativeRuntimePath(root, path))
  if (relative === '' || relative === '.' || relative === '..' || relative.startsWith('../') || isAbsoluteRuntimePath(relative)) {
    return undefined
  }
  return relative
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()))
  let hex = ''
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/** The files `uses`' literals name inside the plugin, absolute, each once:
 *  what the dev loop watches, whether or not admission takes them. */
export function wasmCandidatePaths(uses: readonly ModWasmUse[], root: string): string[] {
  const paths: string[] = []
  for (const use of uses) {
    const literal = use.path
    if (literal === undefined || literal === '' || isAbsoluteRuntimePath(literal) || literal.includes('\\')) continue
    const absolute = normalizeRuntimePath(joinRuntimePath(dirnameRuntimePath(use.file), literal))
    if (insideOf(root, absolute) !== undefined && !paths.includes(absolute)) paths.push(absolute)
  }
  return paths
}

const MIB = 1024 * 1024
const sizeText = (bytes: number): string => `${(bytes / MIB).toFixed(1)} MiB`

/**
 * Reads and checks every `.wasm` file `uses` names. Throws `ModWasmRefusal`
 * naming the first that may not load: a path built at run time, one that is
 * absolute, spelled with `\`, not `.wasm`, outside the plugin (as spelled or
 * through a link), over the size limit, unreadable, no module, or with a
 * shared memory; and one literal that names two files from two source files.
 */
export async function admitWasmSources(input: {
  /** The hooks module, absolute. */
  module: string
  /** The plugin's folder, absolute. */
  root: string
  uses: readonly ModWasmUse[]
  fs: ModWasmFs
}): Promise<ModWasmTable> {
  const { root, fs } = input
  const module = insideOf(root, input.module) ?? slashed(input.module)
  const rows: ModWasmRow[] = []
  const byLiteral = new Map<string, ModWasmAdmittedFile>()
  const byPath = new Map<string, ModWasmAdmittedFile>()
  let realRoot: string | undefined
  const where = (use: ModWasmUse): string => insideOf(root, use.file) ?? slashed(use.file)
  const refuse = (use: ModWasmUse, reason: string): never => {
    throw new ModWasmRefusal(`$.wasm.compile in ${where(use)}: ${reason}`)
  }
  let listedBytes = false
  for (const use of input.uses) {
    if (use.computed) refuse(use, 'its path is built at run time; a path is a string literal')
    const literal = use.path
    if (literal === undefined) {
      if (!listedBytes) rows.push({ module, file: null })
      listedBytes = true
      continue
    }
    const spelled = JSON.stringify(literal)
    if (literal === '' || isAbsoluteRuntimePath(literal) || literal.startsWith('/')) {
      refuse(use, `${spelled} is not a path relative to the file that names it`)
    }
    if (literal.includes('\\')) refuse(use, `${spelled} is spelled with \\; a path is spelled with /`)
    if (!literal.toLowerCase().endsWith('.wasm')) refuse(use, `${spelled} does not name a .wasm file`)
    const absolute = normalizeRuntimePath(joinRuntimePath(dirnameRuntimePath(use.file), literal))
    const path = insideOf(root, absolute)
    if (path === undefined) refuse(use, `${spelled} is outside the plugin's folder`)
    const earlier = byLiteral.get(literal)
    if (earlier) {
      if (pathCompareKey(earlier.absolute) !== pathCompareKey(absolute)) {
        refuse(use, `${spelled} names ${path} here and ${earlier.path} elsewhere; spell each path so that it names one file`)
      }
      continue
    }
    const known = byPath.get(pathCompareKey(absolute))
    if (known) {
      byLiteral.set(literal, known)
      continue
    }
    let bytes: Uint8Array
    try {
      const { size } = await fs.stat(absolute)
      if (size > MOD_WASM_MAX_BYTES) refuse(use, `${path} is ${sizeText(size)}, over the ${sizeText(MOD_WASM_MAX_BYTES)} limit`)
      if (!fs.realpath) refuse(use, `this host cannot resolve where ${path} leads`)
      realRoot ??= await fs.realpath!(root, { resolveLinks: true })
      const real = await fs.realpath!(absolute, { resolveLinks: true })
      if (insideOf(realRoot, real) === undefined) refuse(use, `${path} leads outside the plugin's folder`)
      bytes = await fs.readFileBytes(absolute, MOD_WASM_MAX_BYTES + 1)
    } catch (error) {
      if (error instanceof ModWasmRefusal) throw error
      return refuse(use, `${path} could not be read (${errorMessage(error)})`)
    }
    if (bytes.length > MOD_WASM_MAX_BYTES) refuse(use, `${path} is over the ${sizeText(MOD_WASM_MAX_BYTES)} limit`)
    let facts: ReturnType<typeof readWasmBinary>
    try {
      facts = readWasmBinary(bytes)
    } catch (error) {
      return refuse(use, `${path}: ${errorMessage(error)}`)
    }
    const file: ModWasmAdmittedFile = {
      path: path!,
      size: bytes.length,
      sha256: await sha256Hex(bytes),
      imports: facts.imports,
      exports: facts.exports,
      absolute,
    }
    byLiteral.set(literal, file)
    byPath.set(pathCompareKey(absolute), file)
    rows.push({ module, file: { path: file.path, size: file.size, sha256: file.sha256, imports: file.imports, exports: file.exports } })
  }
  return { rows, byLiteral }
}

function wasmHost(context: NounContext): ModWasmHost {
  return context.session.wasm ?? notSupported('$.wasm is not available: this session reads no plugin files')
}

function notAllowed(message: string): Error {
  const error = new Error(message)
  error.name = 'NotAllowedError'
  return error
}

/** The admitted file the call's literal names, or null for bytes. */
function ownFile(context: NounContext): ModWasmAdmittedFile | null {
  const source = context.call.args[0]
  if (typeof source !== 'string') return null
  const file = wasmHost(context).admitted(context.call.seat, context.call.plugin, source)
  if (!file) {
    throw notAllowed(
      `$.wasm.compile: ${JSON.stringify(source)} is not a path this module was admitted with; ` +
        'a path is a string literal naming a .wasm file of the plugin\'s own',
    )
  }
  return file
}

/** The file's bytes, refused unless they are the ones admitted. */
async function readAdmitted(file: ModWasmAdmittedFile, context: NounContext): Promise<Uint8Array> {
  const bytes = await wasmHost(context).readBytes(file.absolute, MOD_WASM_MAX_BYTES + 1)
  if (bytes.length > MOD_WASM_MAX_BYTES || (await sha256Hex(bytes)) !== file.sha256) {
    throw notAllowed(`$.wasm.compile: ${file.path} changed since the module was admitted; it compiles once the module reloads`)
  }
  return bytes
}

/** `e` from `$.wasm.compile(source)`: a literal, or the worker's `{ base64 }`
 *  of run-time bytes. The file's bytes join `e` once a hook is to see them. */
function wasmCompileInput(args: readonly unknown[]): unknown {
  const source = args[0]
  if (typeof source === 'string') return { literal: source }
  if (isModBytes(source)) {
    fromBase64(source.base64, '$.wasm.compile: the bytes', MOD_WASM_MAX_BYTES)
    return { base64: source.base64 }
  }
  throw new TypeError('$.wasm.compile: source is a string literal path, an ArrayBuffer or an ArrayBufferView')
}

const isPending = (e: unknown): boolean => isRecord(e) && typeof e.base64 !== 'string'

export const WASM_NOUNS: Record<string, Record<string, NounMethod>> = Object.assign(Object.create(null), {
  // `$.wasm.compile`: `{ path?, base64 }` for the hooks; the answer is the
  // bytes the caller's worker compiles (`workerWasm.ts`).
  wasm: Object.assign(Object.create(null), {
    compile: {
      input: wasmCompileInput,
      prepare: async (e: unknown, context: NounContext) => {
        if (!isPending(e)) return e
        const file = ownFile(context)
        if (!file) throw new TypeError('$.wasm.compile: no bytes and no path')
        return { path: file.path, base64: toBase64(await readAdmitted(file, context)) }
      },
      run: async (e: unknown, context: NounContext) => {
        // A hook's `e.path` is not read: the path is the call's own.
        let bytes: Uint8Array
        if (isRecord(e) && typeof e.base64 === 'string') {
          bytes = fromBase64(e.base64, '$.wasm.compile: base64', MOD_WASM_MAX_BYTES)
        } else {
          const file = ownFile(context)
          if (!file) throw new TypeError('$.wasm.compile: no bytes and no path')
          bytes = await readAdmitted(file, context)
        }
        readWasmBinary(bytes)
        return { base64: isRecord(e) && typeof e.base64 === 'string' ? e.base64 : toBase64(bytes) }
      },
      accepts: (value: unknown) => isModBytes(value),
    },
  }),
})
