import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { base64UrlDecode, base64UrlEncode } from '../../../browser/modelShare/base64url'
import { inviteToWire } from '../../../browser/modelShare/invite/inviteBody'
import {
  INVITE_LINK_BASE,
  readInvite,
  writeInvite,
  type Invite,
} from '../../../browser/modelShare/invite/inviteCode'

type Vector = {
  name: string
  text: string
  now: number
  result: string
  expired?: boolean
  fields?: unknown
}

const vectors: Vector[] = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../browser/modelShare/invite/vectors/invite-codes.json', import.meta.url)),
    'utf8',
  ),
).vectors

const bytes = (length: number, seed: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (seed + index * 7) & 0xff)

const sample = (snapshot: Partial<Invite['snapshot']> = {}): Invite => ({
  room: bytes(32, 1),
  inviteId: bytes(16, 50),
  knock: bytes(16, 90),
  sharerFingerprint: bytes(32, 130),
  redeemCode: bytes(16, 200),
  snapshot: {
    sharerName: 'Mira',
    modelNames: ['Alder Large', 'Alder Small'],
    modelCount: 2,
    dailyAllowance: 50_000,
    useBy: 1_800_000_000,
    sharingEnds: 0,
    places: 3,
    asks: [],
    ...snapshot,
  },
})

const NOW = 1_790_000_000

/** A code whose body is `body` exactly, with a correct check, so only step 4 can refuse it. */
async function codeOfBody(body: string | Uint8Array): Promise<string> {
  const raw = typeof body === 'string' ? new TextEncoder().encode(body) : body
  const check = new Uint8Array(await crypto.subtle.digest('SHA-256', raw as BufferSource), 0, 4)
  const packed = new Uint8Array(raw.byteLength + 4)
  packed.set(raw)
  packed.set(check, raw.byteLength)
  return `vshare1.${base64UrlEncode(packed)}0`
}

describe('invite vectors', () => {
  it('holds every result', () => {
    expect(new Set(vectors.map(v => v.result))).toEqual(
      new Set(['ok', 'notAnInvite', 'newerVersion', 'incomplete', 'invalid']),
    )
  })

  it.each(vectors.map(v => [v.name, v] as const))('%s', async (_name, vector) => {
    const read = await readInvite(vector.text, vector.now)
    expect(read.result).toBe(vector.result)
    if (read.result === 'ok') {
      expect(read.expired).toBe(vector.expired)
      expect(inviteToWire(read.invite)).toEqual(vector.fields)
    }
  })
})

describe('writeInvite', () => {
  it('round-trips the smallest invite', async () => {
    const invite = sample({ sharerName: 'M', modelNames: [], modelCount: 0, dailyAllowance: 0, useBy: 1, places: 1 })
    const written = await writeInvite(invite)
    const read = await readInvite(written.link, 0)
    expect(read).toEqual({ result: 'ok', invite, expired: false, code: written.code })
  })

  it('round-trips the largest invite within the length limit', async () => {
    const astral = String.fromCodePoint(0x1f600)
    const invite = sample({
      sharerName: astral.repeat(40),
      modelNames: Array.from({ length: 8 }, () => astral.repeat(80)),
      modelCount: 1000,
      dailyAllowance: 100_000_000,
      useBy: 2 ** 40,
      sharingEnds: 2 ** 40,
      places: 8,
      asks: ['system', 'device', 'country', 'ip'],
    })
    const written = await writeInvite(invite)
    expect(written.code.length).toBeLessThanOrEqual(4096)
    const read = await readInvite(written.link, NOW)
    expect(read.result).toBe('ok')
    if (read.result === 'ok') expect(read.invite).toEqual(invite)
  })

  it('says that the amount is a budget, and nothing of it otherwise', async () => {
    const read = await readInvite((await writeInvite(sample({ isBudget: true, asks: ['system'] }))).link, NOW)
    expect(read).toMatchObject({ result: 'ok', invite: { snapshot: { isBudget: true, asks: ['system'] } } })
    expect(inviteToWire(sample({ isBudget: true })).s).toMatchObject({ b: true })
    expect(inviteToWire(sample()).s).not.toHaveProperty('b')
  })

  it('writes both links around one code, which ends in a digit', async () => {
    const written = await writeInvite(sample())
    expect(written.code.endsWith('0')).toBe(true)
    expect(written.link).toBe(`${INVITE_LINK_BASE}#vshare1.${written.code}`)
    expect(written.appLink).toBe(`velloc://share/#vshare1.${written.code}`)
    expect((await readInvite(written.appLink, NOW)).result).toBe('ok')
  })

  it('takes the address of the page as a parameter', async () => {
    const written = await writeInvite(sample(), 'https://example.test/x')
    expect(written.link.startsWith('https://example.test/x#vshare1.')).toBe(true)
  })

  it.each([
    ['an empty name', { sharerName: '' }],
    ['a name of 41 code points', { sharerName: 'a'.repeat(41) }],
    ['a direction mark in a name', { sharerName: 'a\u202eb' }],
    ['nine model names', { modelNames: Array.from({ length: 9 }, () => 'm'), modelCount: 9 }],
    ['a model count below the names given', { modelCount: 1 }],
    ['a fractional allowance', { dailyAllowance: 1.5 }],
    ['a use-by time of zero', { useBy: 0 }],
    ['an end of sharing before the use-by time', { sharingEnds: 1_799_999_999 }],
    ['nine places', { places: 9 }],
  ] as const)('refuses %s', async (_name, snapshot) => {
    await expect(writeInvite(sample(snapshot as Partial<Invite['snapshot']>))).rejects.toBeInstanceOf(RangeError)
  })

  it('refuses a binary field of the wrong length', async () => {
    await expect(writeInvite({ ...sample(), knock: bytes(15, 1) })).rejects.toBeInstanceOf(RangeError)
  })

  it.each(['room', 'inviteId', 'knock', 'sharerFingerprint', 'redeemCode', 'snapshot'] as const)(
    'refuses an invite without its %s',
    async field => {
      const invite = { ...sample(), [field]: undefined } as unknown as Invite
      await expect(writeInvite(invite)).rejects.toBeInstanceOf(RangeError)
    },
  )

  it('refuses an invite without its model list, a binary field given as text, and no invite at all', async () => {
    await expect(writeInvite(sample({ modelNames: undefined }))).rejects.toBeInstanceOf(RangeError)
    const textKnock = { ...sample(), knock: 'a'.repeat(16) } as unknown as Invite
    await expect(writeInvite(textKnock)).rejects.toBeInstanceOf(RangeError)
    await expect(writeInvite(null as unknown as Invite)).rejects.toBeInstanceOf(RangeError)
  })
})

describe('readInvite, the exact form of the body', () => {
  const wire = JSON.stringify(inviteToWire(sample()))

  it('reads whether the allowance is the same for everybody, and writes it back as it was', async () => {
    const asking = wire.replace('"ap":false', '"ap":true')
    const read = await readInvite(await codeOfBody(asking), NOW)
    if (read.result !== 'ok') throw new Error(read.result)
    expect(read.invite.snapshot).toEqual({ ...sample().snapshot, isFixed: true })
    expect(JSON.stringify(inviteToWire(read.invite))).toBe(asking)
  })

  it('reads the exact form', async () => {
    expect((await readInvite(await codeOfBody(wire), NOW)).result).toBe('ok')
  })

  it.each([
    ['whitespace', wire.replace('{', '{ ')],
    ['a trailing line break', `${wire}\n`],
    ['a byte order mark', `\ufeff${wire}`],
    ['keys in another order', wire.replace(/^\{("r":"[^"]*"),("i":"[^"]*")/, '{$2,$1')],
    ['a repeated key', wire.replace('"mc":2', '"mc":2,"mc":2')],
    ['a number with a fraction', wire.replace('"mc":2', '"mc":2.0')],
    ['a number with an exponent', wire.replace('"a":50000', '"a":5e4')],
    ['a negative zero', wire.replace('"e":0', '"e":-0')],
    ['an escape JSON does not require', wire.replace('Mira', '\\u004dira')],
    ['an unknown field', wire.replace('"ap":false', '"ap":false,"x":1')],
    ['an unknown top-level field', wire.replace(/\}$/, ',"x":1}')],
    ['a missing field', wire.replace(',"ap":false', '')],
    ['a number where a string belongs', wire.replace('"Mira"', '7')],
    ['null', 'null'],
    ['an array', '[]'],
    ['text that is not JSON', 'not json'],
  ])('reads %s as invalid', async (_name, body) => {
    expect(await readInvite(await codeOfBody(body), NOW)).toEqual({ result: 'invalid' })
  })

  it('reads a body that is not UTF-8 as invalid', async () => {
    expect(await readInvite(await codeOfBody(Uint8Array.of(0x7b, 0xff, 0x7d)), NOW)).toEqual({ result: 'invalid' })
  })

  it('reads a run over the length limit as invalid without decoding it', async () => {
    expect(await readInvite(`vshare1.${'A'.repeat(4097)}`, NOW)).toEqual({ result: 'invalid' })
    expect(await readInvite(`vshare1.${'A'.repeat(4096)}`, NOW)).toEqual({ result: 'incomplete' })
  })
})

describe('readInvite, text around the code', () => {
  it.each([
    ['a sentence', (link: string) => `Here you go: ${link} and thanks`],
    ['a full stop', (link: string) => `${link}.`],
    ['a line break', (link: string) => `${link}\nsee you`],
    ['angle brackets', (link: string) => `<${link}>`],
    ['quotes', (link: string) => `"${link}"`],
    ['underscores', (link: string) => `_${link}_`],
    ['a dash', (link: string) => `${link}-`],
  ])('reads a link inside %s', async (_name, wrap) => {
    const written = await writeInvite(sample())
    const read = await readInvite(wrap(written.link), NOW)
    expect(read.result).toBe('ok')
    if (read.result === 'ok') expect(read.code).toBe(written.code)
  })

  it('reads a link followed at once by letters as incomplete', async () => {
    const written = await writeInvite(sample())
    expect(await readInvite(`${written.link}thanks`, NOW)).toEqual({ result: 'incomplete' })
  })

  it('reads the first readable invite when an unreadable one stands before it', async () => {
    const good = await writeInvite(sample())
    const read = await readInvite(`vshare1.broken ${good.link}`, NOW)
    expect(read.result).toBe('ok')
  })

  it('gives the result of the first prefix when none reads', async () => {
    expect(await readInvite('vshare2.abc0 vshare1.broken', NOW)).toEqual({ result: 'newerVersion' })
    expect(await readInvite('vshare1.broken vshare2.abc0', NOW)).toEqual({ result: 'incomplete' })
  })

  it.each(['vshare01.abc0', 'vshare0.abc0', 'vshare10.abc0'])('reads %s as a newer version', async text => {
    expect(await readInvite(text, NOW)).toEqual({ result: 'newerVersion' })
  })

  it('reads a code cut at any length as incomplete', async () => {
    const { code } = await writeInvite(sample())
    for (const length of [0, 1, 5, 40, code.length - 2, code.length - 1]) {
      expect(await readInvite(`vshare1.${code.slice(0, length)}`, NOW)).toEqual({ result: 'incomplete' })
    }
  })

  it('reads a code with one changed character as incomplete', async () => {
    const { code } = await writeInvite(sample())
    const changed = code.slice(0, 20) + (code[20] === 'A' ? 'B' : 'A') + code.slice(21)
    expect(await readInvite(`vshare1.${changed}`, NOW)).toEqual({ result: 'incomplete' })
  })
})

describe('readInvite, expiry', () => {
  it('is expired only after the use-by second', async () => {
    const { code } = await writeInvite(sample({ useBy: 1000 }))
    expect(await readInvite(code, 1000)).toMatchObject({ result: 'notAnInvite' })
    expect(await readInvite(`vshare1.${code}`, 1000)).toMatchObject({ result: 'ok', expired: false })
    expect(await readInvite(`vshare1.${code}`, 1001)).toMatchObject({ result: 'ok', expired: true })
  })

  it('is expired after the end of sharing, when there is one', async () => {
    const { code } = await writeInvite(sample({ useBy: 1000, sharingEnds: 1000 }))
    expect(await readInvite(`vshare1.${code}`, 1000)).toMatchObject({ expired: false })
    expect(await readInvite(`vshare1.${code}`, 1001)).toMatchObject({ expired: true })
  })
})

describe('readInvite, any input', () => {
  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a number', 7],
    ['an object without a string form', Object.create(null)],
    ['an object whose string form throws', { toString: () => { throw new Error('no text') } }],
  ])('reads %s as no invite', async (_name, value) => {
    expect(await readInvite(value as string, NOW)).toEqual({ result: 'notAnInvite' })
  })

  it('never throws and never reads random text as an invite', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ unit: 'binary', maxLength: 300 }), async text => {
        const read = await readInvite(`vshare1.${text}`, NOW)
        expect(read.result).not.toBe('ok')
      }),
      { numRuns: 200 },
    )
  })

  it('reads a changed code as ok only when it is the same invite written the same way', async () => {
    const { code } = await writeInvite(sample())
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    await fc.assert(
      fc.asyncProperty(
        fc.nat({ max: code.length - 1 }),
        fc.constantFrom(...alphabet),
        async (at, char) => {
          const changed = code.slice(0, at) + char + code.slice(at + 1)
          const read = await readInvite(`vshare1.${changed}`, NOW)
          if (read.result === 'ok') expect(changed).toBe(code)
        },
      ),
      { numRuns: 300 },
    )
  })
})

describe('base64url', () => {
  it('round-trips every length', () => {
    for (let length = 0; length < 40; length += 1) {
      const value = bytes(length, 3)
      expect(base64UrlDecode(base64UrlEncode(value))).toEqual(value)
    }
  })

  it('refuses another spelling of the same bytes', () => {
    expect(base64UrlDecode('AA')).toEqual(Uint8Array.of(0))
    expect(base64UrlDecode('AB')).toBeNull()
    expect(base64UrlDecode('A')).toBeNull()
    expect(base64UrlDecode('A+')).toBeNull()
    expect(base64UrlDecode('AA==')).toBeNull()
  })
})
