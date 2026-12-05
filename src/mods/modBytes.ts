/**
 * Bytes as a mod hands them over (F-25): `{ base64 }`, standard and padded,
 * since only plain data crosses into a plugin's worker. Text is UTF-8; a
 * byte-order mark is kept, so bytes read as text encode back to themselves.
 */

/** A mod's bytes, as `$.fs.read` answers them and `$.fs.write` takes them. */
export type ModBytes = { base64: string }

const STANDARD_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

type NodeBuffer = {
  from(data: Uint8Array | string, encoding?: string): Uint8Array & { toString(encoding: string): string }
}

function nodeBuffer(): NodeBuffer | undefined {
  return (globalThis as { Buffer?: NodeBuffer }).Buffer
}

export function isModBytes(value: unknown): value is ModBytes {
  return typeof value === 'object' && value !== null && typeof (value as { base64?: unknown }).base64 === 'string'
}

export function toBase64(bytes: Uint8Array): string {
  const B = nodeBuffer()
  if (B) return B.from(bytes).toString('base64')
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * The bytes of a standard padded base64 text. Security: validated before it
 * is decoded, and refused over `limit` bytes; `what` names the argument in
 * the error.
 */
export function fromBase64(text: unknown, what: string, limit?: number): Uint8Array {
  if (typeof text !== 'string' || text.length % 4 !== 0 || !STANDARD_BASE64.test(text)) {
    throw new TypeError(`${what} must be standard padded base64`)
  }
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  const size = (text.length / 4) * 3 - padding
  if (limit !== undefined && size > limit) {
    throw new RangeError(`${what} is ${size} bytes, over the ${limit}-byte limit`)
  }
  const B = nodeBuffer()
  if (B) {
    const decoded = B.from(text, 'base64')
    return new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength)
  }
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** The bytes' text when they are valid UTF-8, else undefined. */
export function exactUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return undefined
  }
}

/** The bytes' UTF-8 reading, U+FFFD where they are not UTF-8. */
export function utf8Reading(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}
