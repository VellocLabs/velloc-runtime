import { describe, expect, it } from 'vitest'

import { isLinkCode } from '../../browser/account/accountLinks'
import { accountOriginFrom, ACCOUNT_SERVICE } from '../../browser/account/accountOrigin'
import {
  accountName, isTypedCode, newVerifier, pictureType, proofHeader, proofMessage, readAccount, readDevices, readServicePage, readSession, readWho, sha256Text,
} from '../../browser/account/accountProtocol'
import { base64UrlDecode } from '../../browser/modelShare/base64url'
import { source, utf8 } from '../../browser/modelShare/bytes'
import { signedMessage } from '../../browser/deviceKey/deviceKey'
import { PNG } from './fakeService'

const account = { id: 'acc1', name: 'Mira', picture: null, identities: [{ provider: 'github', email: 'mira@example.com', login: 'mira' }] }

describe('the proof of a request', () => {
  // The same request is a test vector of the service.
  const parts = {
    origin: 'https://account.velloc.app', method: 'PUT', path: '/v1/account/name', time: 1800000000, nonce: 'uBB3I2kPt2RYeSYot-JQ-A',
    tokenHash: '-My-F3Dz0ctUUU9IYdOOBms_q_px33SFAvmW1z55PC8', body: utf8('{"name":"Mira"}'),
  }
  const signature = base64UrlDecode('1-8Qq1ML1tO1X_Dy3y9ag6aYxH2PiCHMw4rOTnhAxUHbi_qZtB1q6z2ElXgQEyGnvEFzHgiry7oZ7QSvBR-FAQ')!
  const publicKey = base64UrlDecode('BM1gjmdGpSo8tWN9bGw4xpFcPO47IwykkEC-rq8kVrtWzyRTr4kS2pOM3gVQ57agC_8GKXKLbXtJPOFBQJ-GD5E')!

  it('signs what the service checks', async () => {
    expect(await sha256Text(utf8('vaa.example'))).toBe(parts.tokenHash)
    const key = await crypto.subtle.importKey('raw', source(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
    const message = signedMessage('account-request-v1', await proofMessage(parts))
    expect(new TextDecoder().decode(message)).toBe([
      'velloc-account-request-v1', 'https://account.velloc.app', 'PUT', '/v1/account/name', '1800000000', 'uBB3I2kPt2RYeSYot-JQ-A',
      parts.tokenHash, '_xnLEJL8T_3UMYWXZ3In_MZTEQ2_0g8D8OOdL32ARTg',
    ].join('\n'))
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, source(signature), source(message))).toBe(true)
  })

  it('names the device, the time and the nonce in its header', () => {
    const tail = '1800000000.uBB3I2kPt2RYeSYot-JQ-A.1-8Qq1ML1tO1X_Dy3y9ag6aYxH2PiCHMw4rOTnhAxUHbi_qZtB1q6z2ElXgQEyGnvEFzHgiry7oZ7QSvBR-FAQ'
    expect(proofHeader('iH344IYOMqfPHV4NYgW_0A', parts, signature)).toBe(`v1.iH344IYOMqfPHV4NYgW_0A.${tail}`)
    expect(proofHeader(null, parts, signature)).toBe(`v1.-.${tail}`)
  })
})

it('gives the browser the hash of a new secret each time', async () => {
  const one = await newVerifier()
  expect(one.challenge).toBe(await sha256Text(utf8(one.verifier)))
  expect((await newVerifier()).verifier).not.toBe(one.verifier)
})

it('knows a typed code by its eight characters, and the code of a link by its form', () => {
  expect(['WXYZ-2345', 'wxyz 2345', ' wxyz2345 '].every(isTypedCode)).toBe(true)
  expect(['WXYZ-234', 'WXYZ-23456', 'WXYZ_2345', ''].some(isTypedCode)).toBe(false)
  expect(isLinkCode('a'.repeat(43))).toBe(true)
  expect([null, 'a'.repeat(42), `${'a'.repeat(42)}/`].some(isLinkCode)).toBe(false)
})

describe('the answers of the service', () => {
  it('keeps the fields it knows and drops what could not be shown', () => {
    expect(readAccount({ ...account, extra: 1 })).toEqual(account)
    expect(readAccount({ ...account, identities: [{ provider: 'other' }, { ...account.identities[0], login: 'mi\u202Era' }] })?.identities)
      .toEqual([{ provider: 'github', email: 'mira@example.com', login: null }])
    expect(readAccount({ ...account, picture: { id: '../x', sha256: 'a' } })?.picture).toBeNull()
  })

  it.each([null, [], { ...account, id: '' }, { ...account, name: 'x'.repeat(41) }, { ...account, name: 'a\nb' }, { ...account, identities: [] }])('refuses an account like %j', raw => {
    expect(readAccount(raw)).toBeNull()
  })

  it('knows an account only by a name that a slot can have', () => {
    expect(readWho({ account: 'acc1', isNew: false })).toEqual({ account: 'acc1', isNew: false })
    for (const broken of [{ account: 'default', isNew: false }, { account: '../x', isNew: false }, { account: 'acc1' }, null]) expect(readWho(broken)).toBeNull()
  })

  it('refuses a session without tokens, a device or a known outcome', () => {
    const session = { account, deviceId: 'dev1', outcome: 'created', accessToken: 'access-token-1', refreshToken: 'refresh-token-1' }
    expect(readSession(session)?.outcome).toBe('created')
    for (const broken of [{ refreshToken: undefined }, { deviceId: 'a b' }, { outcome: 'other' }, { accessToken: 'has a space' }]) {
      expect(readSession({ ...session, ...broken })).toBeNull()
    }
  })

  it('refuses a list of computers with one it cannot name by its key', () => {
    const device = { id: 'dev1', name: 'DESK-1', os: 'Windows 11', fingerprint: 'f'.repeat(43), lastUsedAt: 5, signedIn: true, current: true }
    expect(readDevices({ devices: [device] })).toEqual([{ ...device, lastUsedAt: 5000 }])
    expect(readDevices({ devices: [{ ...device, fingerprint: 'short' }] })).toBeNull()
  })

  it('opens only a page of the service itself', () => {
    expect(readServicePage({ url: `${ACCOUNT_SERVICE}/link?challenge=a` }, ACCOUNT_SERVICE)).toBe(`${ACCOUNT_SERVICE}/link?challenge=a`)
    for (const url of ['https://account.velloc.app.example/link', 'http://account.velloc.app/link', 'file:///c:/x', 7]) {
      expect(readServicePage({ url }, ACCOUNT_SERVICE)).toBeNull()
    }
  })
})

it('takes the address of another service only on this machine', () => {
  expect(accountOriginFrom('http://127.0.0.1:8791')).toBe('http://127.0.0.1:8791')
  for (const other of [undefined, 7, 'https://127.0.0.1:1', 'http://example.com:80', 'http://127.0.0.1:80/x', 'http://127.0.0.1.example:80', 'http://localhost:80@example.com']) {
    expect(accountOriginFrom(other)).toBe(ACCOUNT_SERVICE)
  }
})

it('cuts a Full name to what an account can have', () => {
  expect(accountName('  Mira Chen ')).toBe('Mira Chen')
  expect(Array.from(accountName('\u{1F600}'.repeat(50)))).toHaveLength(40)
  expect(accountName('a\u202Eb')).toBe('')
})

it('knows a picture by its first bytes', () => {
  expect(pictureType(PNG)).toBe('image/png')
  expect(pictureType(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe('image/jpeg')
  expect(pictureType(utf8('<svg>'))).toBeNull()
})
