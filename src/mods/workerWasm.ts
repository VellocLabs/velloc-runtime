/**
 * Security: WebAssembly in a mod worker (F-25). The realm's own `WebAssembly` is taken
 * off the global before any module runs (`takeWebAssembly`); a module the runtime
 * admitted with a `$.wasm.compile` call gets the restricted API instead
 * (`WorkerWasm.enable`): it instantiates what `$.wasm.compile` answers and compiles
 * nothing else. `new WebAssembly.Module`, `compile`, `instantiate` over bytes and the
 * streaming forms are refused; a shared memory is refused; the constructors reachable
 * from a module or a memory are the restricted ones. The engine supplies no imports.
 * The worker's frame policy is the boundary for every other module: only the frame
 * of an admitted module allows WebAssembly to compile at all.
 */

import { fromBase64, isModBytes, toBase64 } from './modBytes'
import { MOD_WASM_MAX_BYTES, readWasmBinary } from './modWasmBinary'

type WasmApi = typeof WebAssembly

/** Takes `WebAssembly` off `scope` and answers it (undefined when the realm
 *  has none). After this the global reads `undefined`. */
export function takeWebAssembly(scope: object): WasmApi | undefined {
  const holder = scope as { WebAssembly?: WasmApi }
  const real = holder.WebAssembly
  try {
    delete holder.WebAssembly
  } catch {
    /* non-configurable: shadowed below */
  }
  if (holder.WebAssembly !== undefined) {
    Object.defineProperty(scope, 'WebAssembly', { value: undefined, writable: false, configurable: false })
  }
  return real
}

const COMPILES_THROUGH = 'modules compile through $.wasm.compile'

/** The bytes of an `ArrayBuffer` or view, copied as the call is made. */
function copyOf(source: unknown, what: string): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array
  if (source instanceof ArrayBuffer) bytes = new Uint8Array(source)
  else if (ArrayBuffer.isView(source)) bytes = new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
  else throw new TypeError(`${what}: source is a string literal path, an ArrayBuffer or an ArrayBufferView`)
  if (bytes.byteLength > MOD_WASM_MAX_BYTES) {
    throw new RangeError(`${what}: the bytes are ${bytes.byteLength} long, over the ${MOD_WASM_MAX_BYTES}-byte limit`)
  }
  return bytes.slice()
}

/** Points `prototype.constructor` at the restricted constructor. Left
 *  configurable: another value put there reaches nothing the real one did. */
function lockConstructor(prototype: object, constructor: unknown): void {
  Object.defineProperty(prototype, 'constructor', { value: constructor, writable: false, configurable: true, enumerable: false })
}

/** The restricted namespace over `real`, frozen. */
export function restrictedWebAssembly(real: WasmApi): WasmApi {
  const isModule = (value: unknown): value is WebAssembly.Module => value instanceof real.Module

  const Module = function Module(): never {
    throw new TypeError(`WebAssembly.Module: ${COMPILES_THROUGH}`)
  }
  Object.defineProperties(Module, {
    prototype: { value: real.Module.prototype },
    imports: { value: (module: WebAssembly.Module) => real.Module.imports(module) },
    exports: { value: (module: WebAssembly.Module) => real.Module.exports(module) },
    customSections: { value: (module: WebAssembly.Module, name: string) => real.Module.customSections(module, name) },
    [Symbol.hasInstance]: { value: isModule },
  })
  Object.freeze(Module)

  const Memory = function Memory(this: unknown, descriptor: unknown): WebAssembly.Memory {
    if (new.target === undefined) throw new TypeError('WebAssembly.Memory must be called with new')
    const given = (typeof descriptor === 'object' && descriptor !== null ? descriptor : {}) as Record<string, unknown>
    // Read once, into a plain copy: a getter cannot answer differently later.
    const shared = given.shared
    const copy: Record<string, unknown> = { initial: given.initial }
    if (given.maximum !== undefined) copy.maximum = given.maximum
    if (given.address !== undefined) copy.address = given.address
    if (shared) throw new TypeError('WebAssembly.Memory: nothing a plugin compiles shares memory')
    return new real.Memory(copy as unknown as WebAssembly.MemoryDescriptor)
  }
  Object.defineProperty(Memory, 'prototype', { value: real.Memory.prototype })
  Object.freeze(Memory)

  lockConstructor(real.Module.prototype, Module)
  lockConstructor(real.Memory.prototype, Memory)

  const refuseBytes = (name: string): Promise<never> => Promise.reject(new TypeError(`WebAssembly.${name}: ${COMPILES_THROUGH}`))
  const api: Record<string | symbol, unknown> = {
    Module,
    Memory,
    Instance: real.Instance,
    Table: real.Table,
    Global: real.Global,
    CompileError: real.CompileError,
    LinkError: real.LinkError,
    RuntimeError: real.RuntimeError,
    compile: () => refuseBytes('compile'),
    instantiate: (module: unknown, imports?: WebAssembly.Imports) =>
      isModule(module) ? real.instantiate(module, imports) : refuseBytes('instantiate'),
    validate: (bytes: unknown): boolean => {
      try {
        const copy = copyOf(bytes, 'WebAssembly.validate')
        readWasmBinary(copy)
        return real.validate(copy)
      } catch {
        return false
      }
    },
  }
  for (const name of ['Tag', 'Exception', 'JSTag', 'Suspending', 'promising'] as const) {
    const value = (real as unknown as Record<string, unknown>)[name]
    if (value !== undefined) api[name] = value
  }
  Object.defineProperty(api, Symbol.toStringTag, { value: 'WebAssembly' })
  return Object.freeze(api) as unknown as WasmApi
}

export type WorkerWasm = {
  /** Whether the module was admitted with a `$.wasm.compile` call. */
  readonly enabled: boolean
  /** Puts the restricted API on the scope. Once per worker; throws when the
   *  realm has no WebAssembly. */
  enable(): void
  /** `$.wasm.compile(source)`: `call` is the runtime round trip of the event. */
  compile(source: unknown, call: (args: unknown[]) => Promise<unknown>): Promise<WebAssembly.Module>
}

/** The worker's WebAssembly, over the API `takeWebAssembly` took (`real`). */
export function createWorkerWasm(real: WasmApi | undefined, scope: object): WorkerWasm {
  let enabled = false
  return Object.freeze({
    get enabled() {
      return enabled
    },
    enable(): void {
      if (enabled) return
      if (!real) throw new Error('this worker cannot compile WebAssembly')
      Object.defineProperty(scope, 'WebAssembly', {
        value: restrictedWebAssembly(real),
        writable: false,
        configurable: false,
        enumerable: false,
      })
      enabled = true
    },
    async compile(source: unknown, call: (args: unknown[]) => Promise<unknown>): Promise<WebAssembly.Module> {
      if (!enabled || !real) {
        const error = new Error('$.wasm.compile: this module was not admitted to compile WebAssembly (its load did not see the call)')
        error.name = 'NotAllowedError'
        throw error
      }
      const arg = typeof source === 'string' ? source : { base64: toBase64(copyOf(source, '$.wasm.compile')) }
      let answer: unknown
      try {
        answer = await call([arg])
      } catch (error) {
        if (error instanceof Error && error.name === 'CompileError') throw new real.CompileError(error.message)
        throw error
      }
      if (!isModBytes(answer)) throw new TypeError('$.wasm.compile: the answer is not { base64 }')
      const bytes = fromBase64(answer.base64, '$.wasm.compile: the answer', MOD_WASM_MAX_BYTES)
      try {
        readWasmBinary(bytes)
      } catch (error) {
        throw new real.CompileError(error instanceof Error ? error.message : String(error))
      }
      // A fresh, unshared buffer: `fromBase64` decodes into one.
      return real.compile(bytes as Uint8Array<ArrayBuffer>)
    },
  })
}
