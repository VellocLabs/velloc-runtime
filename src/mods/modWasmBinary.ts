/**
 * A WebAssembly binary as `$.wasm.compile` checks it (F-25): the header, the
 * import, memory and export sections, read without compiling. Pure; runs in the
 * runtime and in the mod worker alike.
 * Security: every length is bounds-checked against the bytes; a binary this
 * reader cannot walk is refused, never guessed at. A memory flagged shared,
 * defined or imported, is refused: nothing a plugin compiles shares memory.
 */

/** The most bytes one `$.wasm.compile` source may hold: a file or run-time bytes. */
export const MOD_WASM_MAX_BYTES = 64 * 1024 * 1024

export type WasmImport = { module: string; name: string; kind: string }
export type WasmExport = { name: string; kind: string }

export type WasmBinaryFacts = {
  imports: WasmImport[]
  exports: WasmExport[]
}

/** Bytes that are no module this engine compiles. Named as the standard
 *  API names a compile failure. */
export class WasmBinaryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CompileError'
  }
}

const KINDS = ['function', 'table', 'memory', 'global', 'tag'] as const

const SECTION_IMPORT = 2
const SECTION_MEMORY = 5
const SECTION_EXPORT = 7

const LIMITS_HAS_MAX = 0x01
const LIMITS_SHARED = 0x02
const LIMITS_KNOWN = 0x07

class Reader {
  private at: number
  constructor(
    private readonly bytes: Uint8Array,
    from: number,
    private readonly end: number,
  ) {
    this.at = from
  }

  get done(): boolean {
    return this.at >= this.end
  }

  get offset(): number {
    return this.at
  }

  skipTo(position: number): void {
    if (position > this.end) throw new WasmBinaryError(`unexpected end of the binary at byte ${this.end}`)
    this.at = position
  }

  byte(): number {
    if (this.at >= this.end) throw new WasmBinaryError(`unexpected end of the binary at byte ${this.at}`)
    return this.bytes[this.at++]!
  }

  /** An unsigned LEB128 of at most `bits` bits, as a number (exact below 2^53). */
  leb(bits: 32 | 64): number {
    let result = 0
    let scale = 1
    for (let i = 0; i < Math.ceil(bits / 7); i++) {
      const b = this.byte()
      result += (b & 0x7f) * scale
      if ((b & 0x80) === 0) return result
      scale *= 128
    }
    throw new WasmBinaryError(`an integer at byte ${this.at} is longer than ${bits} bits`)
  }

  /** A signed LEB128 of at most 33 bits (a heap type), skipped. */
  skipS33(): void {
    for (let i = 0; i < 5; i++) {
      if ((this.byte() & 0x80) === 0) return
    }
    throw new WasmBinaryError(`a type index at byte ${this.at} is longer than 33 bits`)
  }

  name(): string {
    const length = this.leb(32)
    if (length > this.end - this.at) throw new WasmBinaryError(`a name at byte ${this.at} runs past its section`)
    const slice = this.bytes.subarray(this.at, this.at + length)
    this.at += length
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(slice)
    } catch {
      throw new WasmBinaryError(`a name at byte ${this.at - length} is not UTF-8`)
    }
  }

  /** Limits; answers whether they are flagged shared. */
  limits(): boolean {
    const flags = this.byte()
    if ((flags & ~LIMITS_KNOWN) !== 0) throw new WasmBinaryError(`limits at byte ${this.at - 1} carry unknown flags`)
    const bits = (flags & 0x04) !== 0 ? 64 : 32
    this.leb(bits)
    if ((flags & LIMITS_HAS_MAX) !== 0) this.leb(bits)
    return (flags & LIMITS_SHARED) !== 0
  }

  /** A value or reference type, skipped. */
  valueType(): void {
    const b = this.byte()
    // A reference type with a heap type operand (typed function references).
    if (b === 0x63 || b === 0x64) this.skipS33()
  }
}

function kindName(code: number, at: number): string {
  const kind = KINDS[code]
  if (kind === undefined) throw new WasmBinaryError(`an unknown import or export kind ${code} at byte ${at}`)
  return kind
}

function sharedMemoryError(where: string): WasmBinaryError {
  return new WasmBinaryError(`the module ${where} a shared memory, and nothing a plugin compiles shares memory`)
}

/**
 * The binary's imports and exports, in section order. Throws `WasmBinaryError`
 * for bytes that are no WebAssembly module, for a section this reader cannot
 * walk, and for a memory flagged shared.
 */
export function readWasmBinary(bytes: Uint8Array): WasmBinaryFacts {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d
  ) {
    throw new WasmBinaryError('the bytes are not a WebAssembly module (no \\0asm header)')
  }
  if (bytes[4] !== 0x01 || bytes[5] !== 0x00 || bytes[6] !== 0x00 || bytes[7] !== 0x00) {
    throw new WasmBinaryError('the bytes are not a version 1 WebAssembly module')
  }
  const imports: WasmImport[] = []
  const exports: WasmExport[] = []
  const top = new Reader(bytes, 8, bytes.length)
  while (!top.done) {
    const id = top.byte()
    const size = top.leb(32)
    const start = top.offset
    if (size > bytes.length - start) throw new WasmBinaryError(`section ${id} at byte ${start} runs past the binary`)
    const section = new Reader(bytes, start, start + size)
    if (id === SECTION_IMPORT) {
      for (let count = section.leb(32); count > 0; count--) {
        const module = section.name()
        const name = section.name()
        const at = section.offset
        const kind = kindName(section.byte(), at)
        if (kind === 'function') section.leb(32)
        else if (kind === 'table') {
          section.valueType()
          section.limits()
        } else if (kind === 'memory') {
          if (section.limits()) throw sharedMemoryError('imports')
        } else if (kind === 'global') {
          section.valueType()
          section.byte()
        } else {
          section.byte()
          section.leb(32)
        }
        imports.push({ module, name, kind })
      }
      if (!section.done) throw new WasmBinaryError(`the import section at byte ${start} has trailing bytes`)
    } else if (id === SECTION_MEMORY) {
      for (let count = section.leb(32); count > 0; count--) {
        if (section.limits()) throw sharedMemoryError('defines')
      }
      if (!section.done) throw new WasmBinaryError(`the memory section at byte ${start} has trailing bytes`)
    } else if (id === SECTION_EXPORT) {
      for (let count = section.leb(32); count > 0; count--) {
        const name = section.name()
        const at = section.offset
        const kind = kindName(section.byte(), at)
        section.leb(32)
        exports.push({ name, kind })
      }
      if (!section.done) throw new WasmBinaryError(`the export section at byte ${start} has trailing bytes`)
    }
    // Every other section is the compiler's to check.
    top.skipTo(start + size)
  }
  return { imports, exports }
}
