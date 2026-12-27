/**
 * Contract: base64url without padding, canonical form only (F-47). Decoding
 * returns null for any character outside the alphabet, an impossible length,
 * or unused trailing bits that are not zero, so one byte string has exactly
 * one spelling.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

const VALUE_OF = new Map<string, number>(Array.from(ALPHABET, (char, index) => [char, index]))

export function base64UrlEncode(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0
    out += ALPHABET[a >> 2] + ALPHABET[((a & 3) << 4) | (b >> 4)]
    if (i + 1 < bytes.length) out += ALPHABET[((b & 15) << 2) | (c >> 6)]
    if (i + 2 < bytes.length) out += ALPHABET[c & 63]
  }
  return out
}

export function base64UrlDecode(text: string): Uint8Array | null {
  const tail = text.length % 4
  if (tail === 1) return null
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let acc = 0
  let bits = 0
  let at = 0
  for (const char of text) {
    const value = VALUE_OF.get(char)
    if (value === undefined) return null
    acc = (acc << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[at++] = (acc >> bits) & 0xff
      acc &= (1 << bits) - 1
    }
  }
  // What is left in `acc` are the unused trailing bits.
  return acc === 0 ? out : null
}
