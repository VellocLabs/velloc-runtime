import { base64UrlEncode } from '../../browser/modelShare/base64url'
import { source, utf8 } from '../../browser/modelShare/bytes'
import type { UserIssuer } from '../../browser/modelShare/userStatement'

export type StatementParts = { iss: string; kid: string; iat: number; exp: number; sub: string; key: string }

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const

/** An account service that signs what a test asks for. */
export async function testIssuer(origin = 'https://account.test') {
  const pair = await crypto.subtle.generateKey(ECDSA, false, ['sign', 'verify'])
  const publicKey = base64UrlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
  const issuer: UserIssuer = { origin, keys: [{ kid: 'k1', publicKey }] }
  return {
    issuer,
    async sign(about: Pick<StatementParts, 'sub' | 'key' | 'iat'> & Partial<StatementParts>, label = 'velloc-user-v1'): Promise<string> {
      const payload = { iss: origin, kid: 'k1', exp: about.iat + 24 * 3600, ...about }
      const signed = `${label}.${base64UrlEncode(utf8(JSON.stringify(payload)))}`
      return `${signed}.${base64UrlEncode(new Uint8Array(await crypto.subtle.sign(ECDSA, pair.privateKey, source(utf8(signed)))))}`
    },
  }
}
