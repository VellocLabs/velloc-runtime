/**
 * Contract: fixed layouts of bytes (F-47), written and read in order. Numbers
 * are big-endian whole numbers. A reader that runs past the end, or meets a
 * value its caller refuses, is `bad` from then on and gives zeros, so that a
 * layout is read straight through and judged once. Pure.
 */
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { concatBytes, utf8 } from '../bytes'

export class LayoutWriter {
  private readonly parts: Uint8Array[] = []

  /** `bytes` wide, up to 6: what a number holds exactly. */
  uint(value: number, bytes: number): this {
    if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** (8 * bytes)) throw new RangeError(`not a number of ${bytes} bytes: ${value}`)
    const out = new Uint8Array(bytes)
    for (let at = bytes - 1, rest = value; at >= 0; at -= 1, rest = Math.floor(rest / 256)) out[at] = rest % 256
    this.parts.push(out)
    return this
  }

  /** An amount, which can be below zero: 6 bytes, counted from the lowest. */
  amount(value: number): this {
    return this.uint(value + AMOUNT_ZERO, 6)
  }

  raw(bytes: Uint8Array): this {
    this.parts.push(bytes)
    return this
  }

  /** What `text` is the base64url of. */
  id(text: string): this {
    return this.raw(base64UrlDecode(text)!)
  }

  /** With its length in front, in `bytes` bytes. */
  sized(value: Uint8Array, bytes: number): this {
    return this.uint(value.byteLength, bytes).raw(value)
  }

  text(value: string, bytes: number): this {
    return this.sized(utf8(value), bytes)
  }

  done(): Uint8Array {
    return concatBytes(...this.parts)
  }
}

const AMOUNT_ZERO = 2 ** 47
export const AMOUNT_MAX = AMOUNT_ZERO - 1

export class LayoutReader {
  private at = 0
  bad = false

  constructor(private readonly bytes: Uint8Array) {}

  get left(): number {
    return this.bytes.byteLength - this.at
  }

  uint(bytes: number, max = Infinity): number {
    let value = 0
    for (const byte of this.raw(bytes)) value = value * 256 + byte
    if (value <= max) return value
    this.bad = true
    return 0
  }

  amount(): number {
    const value = this.uint(6)
    return this.bad ? 0 : value - AMOUNT_ZERO
  }

  raw(length: number): Uint8Array {
    if (this.bad || length > this.left) {
      this.bad = true
      return new Uint8Array(0)
    }
    this.at += length
    return this.bytes.slice(this.at - length, this.at)
  }

  id(length: number): string {
    return base64UrlEncode(this.raw(length))
  }

  sized(bytes: number, max: number): Uint8Array {
    return this.raw(this.uint(bytes, max))
  }

  text(bytes: number, max: number): string {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(this.sized(bytes, max))
    } catch {
      this.bad = true
      return ''
    }
  }
}
