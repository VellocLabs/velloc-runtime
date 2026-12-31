import { describe, expect, it } from 'vitest'

import { ACCOUNT_SERVICE } from '../../browser/account/accountOrigin'
import { base64UrlDecode, base64UrlEncode } from '../../browser/modelShare/base64url'
import { source, utf8 } from '../../browser/modelShare/bytes'
import { USER_KEYS, isStatementLive, readUserStatement, userIssuerFor } from '../../browser/modelShare/userStatement'
import { testIssuer } from './statements'
import vectors from './userStatement.vectors.json'

const KEY = vectors.payload.key
const { receiver } = vectors
const issuer = { origin: receiver.issuer, keys: receiver.keys }
const NOW = 1_800_000_000
const DAY = 24 * 3600

describe('the service\u2019s own examples', () => {
  it('gives the id of the good one', async () => {
    expect(await readUserStatement(vectors.text, issuer, KEY, receiver.now)).toBe(vectors.payload.sub)
  })

  it.each(Object.entries(vectors.refused))('gives none for %s', async (_what, text) => {
    expect(await readUserStatement(text, issuer, KEY, receiver.now)).toBeNull()
  })
})

describe('a statement', () => {
  it('counts for the key that it names and for no other', async () => {
    const { issuer: own, sign } = await testIssuer()
    const text = await sign({ sub: 'mia', key: KEY, iat: NOW })
    expect(await readUserStatement(text, own, KEY, NOW)).toBe('mia')
    expect(await readUserStatement(text, own, base64UrlEncode(new Uint8Array(65).fill(4)), NOW)).toBeNull()
  })

  it('counts from five minutes before it begins to five minutes after it ends', async () => {
    const { issuer: own, sign } = await testIssuer()
    const text = await sign({ sub: 'mia', key: KEY, iat: NOW })
    const at = (now: number) => readUserStatement(text, own, KEY, now)
    expect([await at(NOW - 301), await at(NOW - 300), await at(NOW + DAY + 300), await at(NOW + DAY + 301)]).toEqual([null, 'mia', 'mia', null])
  })

  it.each([
    ['holds longer than a day', { exp: NOW + DAY + 1 }],
    ['ends before it begins', { exp: NOW }],
    ['is of another service', { iss: 'https://account.example' }],
    ['names a key that is not known', { kid: 'k2' }],
    ['has an id that is none', { sub: '../x' }],
  ])('is refused when it %s, though it is signed', async (_what, patch) => {
    const { issuer: own, sign } = await testIssuer()
    expect(await readUserStatement(await sign({ sub: 'mia', key: KEY, iat: NOW, ...patch }), own, KEY, NOW)).toBeNull()
  })

  it('is refused when somebody else signed it, or it was signed for something else', async () => {
    const [real, other] = [await testIssuer(), await testIssuer()]
    const about = { sub: 'mia', key: KEY, iat: NOW }
    expect(await readUserStatement(await other.sign(about), real.issuer, KEY, NOW)).toBeNull()
    expect(await readUserStatement(await real.sign(about, 'velloc-identity-v1'), real.issuer, KEY, NOW)).toBeNull()
  })

  it.each(['', '.', 'velloc-user-v1..', 'velloc-user-v1.e30.AA', `velloc-user-v1.${base64UrlEncode(utf8('null'))}.AA`, `${vectors.text}.x`, 'x'.repeat(1000)])(
    'that has not the form is none: %s', async text => {
      expect(await readUserStatement(text, issuer, KEY, receiver.now)).toBeNull()
      expect(isStatementLive(text, receiver.now)).toBe(false)
    })

  it('is shown until it ends', () => {
    const { exp } = vectors.payload
    expect([isStatementLive(vectors.text, exp - 1), isStatementLive(vectors.text, exp)]).toEqual([true, false])
  })
})

describe('whose statements count', () => {
  it('are those of the service in use, and the key for tests only where the app itself signs in to a local one', () => {
    const local = userIssuerFor('http://127.0.0.1:4000')
    expect(local.origin).toBe('http://127.0.0.1:4000')
    expect(local.keys).toHaveLength(1)
    for (const override of [undefined, null, 'http://account.example:4000', 'https://127.0.0.1:4000']) {
      const real = userIssuerFor(override)
      expect(real).toEqual({ origin: ACCOUNT_SERVICE, keys: USER_KEYS })
      expect(real.keys.map(({ kid }) => kid)).not.toContain(local.keys[0]!.kid)
      expect(real.keys.map(({ publicKey }) => publicKey)).not.toContain(local.keys[0]!.publicKey)
    }
  })

  it('are known for the real service: without a key nobody would have the whole', () => {
    expect(USER_KEYS.length).toBeGreaterThan(0)
    expect(new Set(USER_KEYS.map(({ kid }) => kid)).size).toBe(USER_KEYS.length)
  })

  it('names each key by its own fingerprint', async () => {
    for (const { kid, publicKey } of [...USER_KEYS, ...userIssuerFor('http://localhost:4000').keys]) {
      const point = base64UrlDecode(publicKey)!
      expect(point.byteLength).toBe(65)
      expect(base64UrlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', source(point)))).slice(0, 16)).toBe(kid)
    }
  })
})
