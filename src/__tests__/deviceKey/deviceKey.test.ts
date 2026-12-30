import { describe, expect, it } from 'vitest'

import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'
import { hostDeviceKeys, hostKeySlots, isSignedWith, signedMessage, type DeviceKey, type DeviceKeyHost } from '../../browser/deviceKey/deviceKey'
import { base64UrlDecode, base64UrlEncode } from '../../browser/modelShare/base64url'
import { newDeviceKey } from './memoryKeys'

const nameOf = ({ fingerprint, publicText }: DeviceKey) => ({ keyId: fingerprint, algorithm: 'ES256', publicKey: publicText })

type State = 'none' | 'ready' | 'locked' | 'unreadable'
const ACTIONS = ['get', 'list', 'create', 'use', 'rename', 'remove', 'sign'].map(action => `deviceKey.${action}`)

/** A client that keeps one key, and signs as the real one does. */
async function client(state: State, primitives: readonly string[] = ACTIONS) {
  const [first, second] = [await newDeviceKey(), await newDeviceKey()]
  const calls: Array<{ action: string; payload: unknown }> = []
  const at = { state, key: first, algorithm: 'ES256', fails: null as string | null, unnamed: false, problem: undefined as string | undefined, others: [] as unknown[] }
  const slot = { slot: 'default', inUse: true }
  const answer = async (action: string, payload: Record<string, unknown>): Promise<unknown> => {
    switch (action) {
      case 'get':
        if (at.unnamed) return { ...slot, state: at.state, problem: at.problem }
        return at.state === 'none' ? { ...slot, state: 'none' } : { ...slot, state: at.state, ...nameOf(at.key), algorithm: at.algorithm, protection: 'system' }
      case 'sign':
        return { signature: base64UrlEncode(await at.key.sign(payload.purpose as 'share-bill-v2', base64UrlDecode(payload.message as string)!)) }
      case 'remove':
        at.key = second
        at.state = 'none'
        return {}
      case 'create':
        at.state = 'ready'
        return { ...slot, state: 'ready', ...nameOf(at.key), protection: 'system' }
      case 'list':
        if (at.unnamed) return { inUse: 'default', slots: [{ ...slot, state: at.state, problem: at.problem }, ...at.others] }
        return { inUse: 'default', slots: [{ ...slot, state: at.state, ...nameOf(at.key) }, { slot: 'acc1', inUse: false, state: 'unreadable' }] }
      case 'use':
      case 'rename':
        return { ...slot, state: 'none' }
      default:
        throw new Error(`not asked for here: ${action}`)
    }
  }
  const transport = {
    request: async (envelope: { route: { capability: string; action: string }; payload: Record<string, unknown> }) => {
      const { action } = envelope.route
      calls.push({ action, payload: envelope.payload })
      if (at.fails) return { ok: false, error: { code: at.fails, message: 'x' } }
      return { ok: true, result: await answer(action, envelope.payload) }
    },
  } as unknown as BrowserBridgeTransport
  const host: DeviceKeyHost = {
    transport: () => transport,
    manifest: () => ({ capabilities: primitives.length > 0 ? ['deviceKey'] : [], primitives: [...primitives] }) as never,
    createRequestId: () => 'r',
  }
  return { at, first, second, calls, keys: hostDeviceKeys(() => host), slots: hostKeySlots(() => host) }
}
const actions = (calls: Array<{ action: string }>): string[] => calls.map(({ action }) => action)

describe('this computer\u2019s key', () => {
  it('is named also while it cannot be opened, and not when the host cannot name it', async () => {
    expect(await (await client('none')).keys.inUse()).toBeNull()
    for (const state of ['ready', 'locked', 'unreadable'] as const) {
      const { keys, first } = await client(state)
      expect(await keys.inUse(), state).toBe(first.fingerprint)
    }
    await expect((await client('ready', [])).keys.inUse()).rejects.toMatchObject({ code: 'client_outdated' })
  })

  it('is none until one is wanted, and then the same', async () => {
    const { keys, first, calls } = await client('none')
    expect(await keys.current()).toBeNull()
    expect(actions(calls)).toEqual(['get'])
    expect((await keys.obtain()).publicText).toBe(first.publicText)
    expect(await keys.obtain()).toMatchObject({ publicText: first.publicText, fingerprint: first.fingerprint })
    expect(actions(calls).filter(action => action === 'create')).toHaveLength(1)
  })

  it('signs for one purpose, over the message as it is', async () => {
    const { keys, first, calls } = await client('ready')
    const message = new TextEncoder().encode('what is said')
    const signature = await (await keys.obtain()).sign('share-bill-v2', message)
    expect(calls.at(-1)).toMatchObject({
      action: 'sign', payload: { keyId: first.fingerprint, purpose: 'share-bill-v2', message: base64UrlEncode(message) },
    })
    expect(await isSignedWith(first.publicKey, 'share-bill-v2', signature, message)).toBe(true)
    expect(await isSignedWith(first.publicKey, 'share-bill-trial-v2', signature, message)).toBe(false)
    expect(await isSignedWith((await newDeviceKey()).publicKey, 'share-bill-v2', signature, message)).toBe(false)
    expect(await isSignedWith(new Uint8Array(65), 'share-bill-v2', signature, message)).toBe(false)
  })

  it('puts what it is for before what it signs', () => {
    const [bill, trial] = (['share-bill-v2', 'share-bill-trial-v2'] as const).map(purpose =>
      new TextDecoder().decode(signedMessage(purpose, new TextEncoder().encode('m'))))
    expect([bill, trial]).toEqual(['velloc-share-bill-v2\nm', 'velloc-share-bill-trial-v2\nm'])
  })

  it('of an algorithm that is not known here is not used', async () => {
    const { keys, at } = await client('ready')
    at.algorithm = 'ML-DSA-44'
    await expect(keys.obtain()).rejects.toMatchObject({ code: 'key_unavailable' })
  })

  it.each([['locked', 'key_locked'], ['unreadable', 'key_unreadable']] as const)('that is %s is not replaced by asking for it', async (state, code) => {
    const { keys, calls } = await client(state)
    await expect(keys.current()).rejects.toMatchObject({ code })
    await expect(keys.obtain()).rejects.toMatchObject({ code })
    expect(actions(calls)).toEqual(['get', 'get'])
  })

  it('is another one only by renewing one that cannot be opened', async () => {
    const broken = await client('unreadable')
    expect((await broken.keys.renew()).publicText).toBe(broken.second.publicText)
    expect(broken.calls.map(({ action, payload }) => [action, payload])).toEqual([
      ['get', {}], ['remove', { slot: 'default', keyId: broken.first.fingerprint }], ['create', {}],
    ])
    const whole = await client('ready')
    expect((await whole.keys.renew()).publicText).toBe(whole.first.publicText)
    expect(actions(whole.calls)).not.toContain('remove')
  })

  it.each([
    ['unreadable', undefined, 'client_outdated'], ['unreadable', 'laterFile', 'client_outdated'], ['unreadable', 'of a later host', 'client_outdated'],
    ['locked', undefined, 'key_locked'],
  ] as const)(
    'is never given up, nor taken for none, when the host names no key (%s, %s)', async (state, problem, code) => {
      const { at, keys, slots, calls } = await client(state)
      Object.assign(at, { unnamed: true, problem })
      for (const step of [
        keys.renew, keys.inUse, keys.current, keys.obtain, slots.inUse, slots.list, () => slots.key('acc1'), () => slots.obtain('acc1'),
      ]) await expect(step()).rejects.toMatchObject({ code })
      expect(new Set(actions(calls))).toEqual(new Set(['get', 'list']))
    })

  it.each(['damagedFile', 'key'])('can be given up when the host says that no client can read it (%s)', async problem => {
    const { at, keys, slots, calls } = await client('unreadable')
    Object.assign(at, { unnamed: true, problem })
    for (const step of [keys.inUse, keys.current, keys.obtain]) await expect(step()).rejects.toMatchObject({ code: 'key_unreadable' })
    expect(await slots.inUse()).toEqual({ slot: 'default', keyId: null })
    expect(await slots.list()).toEqual([{ slot: 'default', keyId: null }])
    expect(actions(calls)).not.toContain('remove')
    await keys.renew()
    expect(calls.filter(({ action }) => action === 'remove').map(({ payload }) => payload)).toEqual([{ slot: 'default' }])
  })

  it('is given up alone when it is damaged and the others are not', async () => {
    const { at, keys, slots, second, calls } = await client('unreadable')
    at.unnamed = true
    at.others = [{ slot: 'acc1', inUse: false, state: 'ready', ...nameOf(second) }]
    await expect(keys.obtain()).rejects.toMatchObject({ code: 'key_unreadable' })
    expect(await slots.list()).toEqual([{ slot: 'default', keyId: null }, { slot: 'acc1', keyId: second.fingerprint }])
    await keys.renew()
    expect(calls.filter(({ action }) => action === 'remove').map(({ payload }) => payload)).toEqual([{ slot: 'default' }])
  })

  it('needs a client that keeps one, and never becomes a key of the page', async () => {
    const { keys, calls } = await client('ready', [])
    await expect(keys.obtain()).rejects.toMatchObject({ code: 'client_outdated' })
    expect(calls).toEqual([])
  })

  it.each([
    ['LOCKED_KEY', 'key_locked'], ['UNREADABLE_KEY', 'key_unreadable'],
    ['SECRET_STORE_UNAVAILABLE', 'key_unavailable'], ['OTHER_KEY', 'key_unavailable'],
  ])('reads the client\u2019s %s as %s', async (fails, code) => {
    const { keys, at } = await client('ready')
    at.fails = fails
    await expect(keys.current()).rejects.toMatchObject({ code })
  })

  it('says nothing for good while the client is not there', async () => {
    await expect(hostDeviceKeys(() => null).current()).rejects.toMatchObject({ code: 'key_unavailable' })
  })
})

describe('every key of this computer', () => {
  it('is named by its slot, also when it cannot be opened or named', async () => {
    const { slots, first } = await client('locked')
    expect(await slots.inUse()).toEqual({ slot: 'default', keyId: first.fingerprint })
    expect(await slots.list()).toEqual([{ slot: 'default', keyId: first.fingerprint }, { slot: 'acc1', keyId: null }])
  })

  it('is asked for, and signs, by its slot', async () => {
    const { slots, first, calls } = await client('ready')
    await (await slots.key('acc1'))!.sign('account-request-v1', Uint8Array.of(1))
    expect(calls.map(({ payload }) => payload)).toEqual([
      { slot: 'acc1' }, { slot: 'acc1', keyId: first.fingerprint, purpose: 'account-request-v1', message: 'AQ' },
    ])
  })

  it('is switched and renamed only from what the caller saw', async () => {
    const { slots, at, calls } = await client('ready')
    expect(await slots.use('acc1', null)).toBe(true)
    expect(await slots.rename('default', 'acc1', 'k')).toBe(true)
    expect(calls.map(({ payload }) => payload)).toEqual([{ slot: 'acc1', keyId: null }, { slot: 'default', to: 'acc1', keyId: 'k' }])
    for (const code of ['OTHER_KEY', 'SLOT_TAKEN', 'NO_SLOT', 'NO_KEY']) {
      at.fails = code
      expect(await slots.use('acc1', 'k'), code).toBe(false)
      expect(await slots.rename('default', 'acc1', 'k'), code).toBe(false)
    }
    at.fails = 'SECRET_STORE_UNAVAILABLE'
    await expect(slots.use('acc1', 'k')).rejects.toMatchObject({ code: 'key_unavailable' })
  })

  it('is destroyed only as the key that was named', async () => {
    const { slots, first, calls } = await client('unreadable')
    expect(await slots.remove('default', first.fingerprint)).toBe(true)
    expect(calls.filter(({ action }) => action === 'remove').map(({ payload }) => payload)).toEqual([{ slot: 'default', keyId: first.fingerprint }])
  })
})
