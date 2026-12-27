/** Contract: small byte helpers shared by the model sharing modules (F-47). No I/O. */

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.byteLength
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.byteLength
  }
  return out
}

/** Compares without stopping at the first difference. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i += 1) diff |= a[i] ^ b[i]
  return diff === 0
}

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** WebCrypto takes a view over an ArrayBuffer; every view made here is one. */
export function source(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource
}
