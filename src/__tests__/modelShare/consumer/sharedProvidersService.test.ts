import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { viewOf } from '../../../browser/modelShare/consumer/sharedProvidersState'
import { deleteShare, invitedBy, replaceDevice, revoke } from '../../../browser/modelShare/sharer/people'
import { inviteLinks } from '../../../browser/modelShare/sharer/sharingActions'
import { quiet, until } from '../channel/harness'
import { DAY, setPaused, storedJson } from '../sharer/fixtures'
import { DeviceKeyError } from '../../../browser/deviceKey/deviceKey'
import { memoryDeviceKeys } from '../../deviceKey/memoryKeys'
import { createDialBudget } from '../../../browser/modelShare/dialBudget'
import { MODEL_ROW, RELAY_BASE, addShared, consumerRig, later, sharerRig, type ConsumerRig, type SharerRig } from './rig'

let sharer: SharerRig
let consumer: ConsumerRig

beforeEach(async () => {
  sharer = await sharerRig()
  consumer = await consumerRig(sharer)
})
afterEach(async () => {
  vi.restoreAllMocks()
  consumer.service.dispose()
  await sharer.dispose()
})

const only = () => {
  const records = consumer.store.all()
  expect(records).toHaveLength(1)
  return records[0]!
}

describe('adding a provider from an invite', () => {
  it('redeems it, saves the place and lists the models', async () => {
    const { link, row } = await sharer.invite()
    const added = await consumer.service.add(`Hi, use this: ${link} \u2014 Sam`)
    expect(added).toEqual({ ok: true, id: only().id, status: 'online' })
    expect(consumer.entries.get(only().id)).toBe('Sam')
    expect(only()).toMatchObject({ waiting: null, sharerName: 'Sam', offer: { models: [{ row: MODEL_ROW, displayName: 'Acme Large' }] } })
    expect(sharer.hub.state().credentials.map(({ id }) => id)).toEqual([only().credentialId])
    // The place has a knock value of its own; the invite's is used once.
    expect(sharer.relay.knocks[0]).toBe(row.knock)
    expect(only().knock).not.toBe(row.knock)
    expect(sharer.relay.urls.every(url => url.startsWith(`${RELAY_BASE}/r/`))).toBe(true)
  })

  it('is called what this person called it, and remembers their answer about running tools', async () => {
    const { link } = await sharer.invite()
    await consumer.service.add(link, undefined, "  Sam's desk ")
    expect(consumer.entries.get(only().id)).toBe("Sam's desk")
    expect(only()).toMatchObject({ sharerName: 'Sam', autoRunAccepted: false })
    await consumer.service.acceptAutoRun(only().id)
    expect(only().autoRunAccepted).toBe(true)
  })

  it('records an agreed risk at once, also for a place that was left without its settings entry', async () => {
    const { link } = await sharer.invite()
    await consumer.service.add(link, 'Ada', undefined, true)
    expect(only().autoRunAccepted).toBe(true)
    await consumer.store.update(only().id, { autoRunAccepted: false })
    consumer.entries.clear()
    expect(await consumer.service.add(link, 'Ada', undefined, true)).toMatchObject({ ok: true })
    expect(only().autoRunAccepted).toBe(true)
  })

  it('tells the sharer the name and the system of this computer, and is listed under it', async () => {
    const system = { os: 'Ubuntu 26.04', arch: 'x86_64' }
    const own = await consumerRig(sharer, { system: () => system })
    await own.service.add((await sharer.invite({ label: 'Dana', asks: ['system'] })).link, ' Ada ')
    expect(sharer.hub.state().credentials[0]).toMatchObject({ name: 'Ada', ownName: 'Ada', info: { system } })
  })

  describe('what the sharer asks for', () => {
    const code = { code: 'A'.repeat(43), source: 'tpm' as const }
    const system = { os: 'Ubuntu 26.04' }
    const NOTHING = { system: null, device: null, country: null, ip: null }
    const rigged = async (patch: Parameters<typeof consumerRig>[1] = {}) => {
      const made: string[] = []
      const rig = await consumerRig(sharer, {
        system: () => system,
        device: { available: () => true, codeFor: async fingerprint => (made.push(fingerprint), code) },
        ...patch,
      })
      return { rig, made, held: () => sharer.hub.state().credentials.map(({ info }) => info), mine: () => rig.store.all()[0]! }
    }
    const ALL = ['system', 'device', 'country', 'ip'] as const

    it('is shown first, and nothing of it is made or sent when nothing is asked', async () => {
      const { rig, made, held, mine } = await rigged()
      const plain = await sharer.invite()
      expect(await rig.service.preview((await sharer.invite({ asks: ALL })).link)).toMatchObject({ asks: ALL, cannotTell: [], system })
      expect(await rig.service.preview(plain.link)).toMatchObject({ asks: [], system: null })
      await rig.service.add(plain.link, 'Ada', undefined, true, true)
      expect([made, held(), mine().told, sharer.relay.asked]).toEqual([[], [NOTHING], [], 0])
      rig.service.dispose()
    })

    it('is refused without the agreement, before anyone is contacted', async () => {
      const { rig, made } = await rigged()
      const { link } = await sharer.invite({ asks: ['country'] })
      expect(await rig.service.add(link, 'Ada', undefined, true)).toEqual({ ok: false, refusal: 'info_not_agreed' })
      expect([made, rig.store.all(), sharer.relay.urls]).toEqual([[], [], []])
      rig.service.dispose()
    })

    it('is sent once agreed, not written down here, and deleted there when taken back', async () => {
      const { rig, made, held, mine } = await rigged()
      await rig.service.add((await sharer.invite({ asks: ALL })).link, 'Ada', undefined, true, true)
      expect([made, held(), mine().told]).toEqual([[sharer.fingerprint], [{ system, device: code, country: 'NZ', ip: '203.0.113.7' }], ALL])
      const stored = JSON.stringify(storedJson(rig.files))
      for (const secret of [code.code, '203.0.113.7']) expect(stored).not.toContain(secret)
      await rig.service.takeBackInfo(mine().id)
      expect([held(), mine().told]).toEqual([[NOTHING], []])
      expect(sharer.hub.state().credentials[0]).toMatchObject({ infoTakenBack: true, status: 'active' })
      rig.service.dispose()
    })

    it('is not sent in part: what cannot be told ends the try', async () => {
      const { rig, held } = await rigged({ device: { available: () => false, codeFor: async () => null } })
      const { link } = await sharer.invite({ asks: ['system', 'device'] })
      expect(await rig.service.preview(link)).toMatchObject({ cannotTell: ['device'] })
      expect(await rig.service.add(link, 'Ada', undefined, true, true)).toEqual({ ok: false, refusal: 'info_needed' })
      expect(held()).toEqual([])
      rig.service.dispose()
    })

    it.each([['XX'], ['T1'], [undefined]])('keeps nobody out whose country the relay cannot tell, once they agreed: %s', async country => {
      const { rig, held } = await rigged()
      sharer.relay.where = { ip: '203.0.113.7', ...(country && { country }) }
      const { link } = await sharer.invite({ asks: ['system', 'country'] })
      expect(await rig.service.add(link, 'Ada', undefined, true)).toEqual({ ok: false, refusal: 'info_not_agreed' })
      expect(await rig.service.add(link, 'Ada', undefined, true, true)).toMatchObject({ ok: true })
      expect(held()).toEqual([{ ...NOTHING, system, country: 'XX' }])
      rig.service.dispose()
    })

    describe('is deleted once the sharer, who was away, is reached', () => {
      const takenBackWhileAway = async () => {
        const rigs = await rigged()
        const added = await rigs.rig.service.add((await sharer.invite({ asks: ['ip'] })).link, 'Ada', undefined, true, true)
        if (!added.ok) throw new Error(added.refusal)
        for (const link of sharer.relay.links) link.consumer.arriveClose(1006)
        sharer.relay.sharerThere = false
        await rigs.rig.service.takeBackInfo(added.id)
        expect([rigs.held()[0]!.ip, rigs.mine().tellToForget]).toEqual(['203.0.113.7', true])
        sharer.relay.sharerThere = true
        const deleted = () => until(() => expect([rigs.held(), rigs.mine().told, rigs.mine().tellToForget]).toEqual([[NOTHING], [], false]))
        return { ...rigs, id: added.id, deleted }
      }

      it('by a check', async () => {
        const { rig, id, deleted } = await takenBackWhileAway()
        await rig.service.check(id, true)
        await deleted()
        rig.service.dispose()
      })

      it('by a request, which goes on', async () => {
        const { rig, id, deleted } = await takenBackWhileAway()
        later(60_000)
        const abort = new AbortController()
        const failed: unknown[] = []
        const ended = rig.service.source.run({ providerId: id, model: MODEL_ROW, messages: [{ role: 'user', content: 'Hi' }] }, MODEL_ROW, {
          signal: abort.signal, checkOutgoing: () => undefined, answered: () => undefined,
          push: events => void failed.push(...events.filter(event => event.type === 'error')),
        })
        await deleted()
        await until(() => expect(sharer.provider.calls).toHaveLength(1))
        expect(failed).toEqual([])
        abort.abort()
        await ended
        rig.service.dispose()
      })

      it('by the next start', async () => {
        const { rig, deleted } = await takenBackWhileAway()
        rig.service.dispose()
        const next = await consumerRig(sharer, { store: rig.store, keys: rig.keys })
        await deleted()
        next.service.dispose()
      })
    })

    describe('is told again over a new connection', () => {
      const elsewhere = { ip: '198.51.100.4', country: 'CA' }
      const cut = () => sharer.relay.links.forEach(link => link.consumer.arriveClose(1006))
      const joined = async (asks: (typeof ALL)[number][], patch: Parameters<typeof consumerRig>[1] = {}) => {
        const rigs = await rigged(patch)
        const added = await rigs.rig.service.add((await sharer.invite({ asks })).link, 'Ada', undefined, true, true)
        if (!added.ok) throw new Error(added.refusal)
        await quiet()
        return { ...rigs, id: added.id }
      }

      it('from another place and with another version, without the device code', async () => {
        let version = '1.0'
        const { rig, id, made, held } = await joined([...ALL], { system: () => ({ ...system, version }) })
        cut()
        version = '1.1'
        sharer.relay.where = elsewhere
        await rig.service.check(id, true)
        await until(() => expect(held()).toEqual([{ system: { ...system, version: '1.1' }, device: code, ...elsewhere }]))
        expect(made).toHaveLength(1)
        expect(JSON.stringify(storedJson(rig.files))).not.toContain(elsewhere.ip)
        rig.service.dispose()
      })

      it('only where they agreed to that, and only what they agreed to', async () => {
        const { rig, id, held } = await joined(['country'])
        await rig.store.update(id, { renewsInfo: false })
        const before = sharer.relay.asked
        cut()
        sharer.relay.where = elsewhere
        await rig.service.check(id, true)
        await quiet()
        expect([held()[0]!.country, sharer.relay.asked]).toEqual(['NZ', before])
        await rig.store.update(id, { renewsInfo: true })
        cut()
        await rig.service.check(id, true)
        await until(() => expect(held()).toEqual([{ ...NOTHING, country: 'CA' }]))
        rig.service.dispose()
      })

      it('not once they had it deleted', async () => {
        const { rig, id, held } = await joined(['country'])
        await rig.service.takeBackInfo(id)
        const before = sharer.relay.asked
        cut()
        await rig.service.check(id, true)
        await quiet()
        expect([held(), sharer.relay.asked]).toEqual([[NOTHING], before])
        rig.service.dispose()
      })
    })

    it('is sent when a waiting invite is redeemed later', async () => {
      const { rig, held } = await rigged()
      sharer.relay.sharerThere = false
      const added = await rig.service.add((await sharer.invite({ asks: ['device'] })).link, 'Ada', undefined, true, true)
      if (!added.ok) throw new Error(added.refusal)
      sharer.relay.sharerThere = true
      await rig.service.check(added.id, true)
      expect(held()[0]!.device).toEqual(code)
      rig.service.dispose()
    })

    it('is asked anew by an invite that replaces another', async () => {
      const { rig, held, mine } = await rigged()
      await rig.service.add((await sharer.invite()).link, 'Ada', undefined, true)
      const { link } = await sharer.invite({ asks: ['country'], label: 'Other' })
      expect(await rig.service.replaceInvite(mine().id, link, 'Ada')).toEqual({ ok: false, refusal: 'info_not_agreed' })
      expect(await rig.service.replaceInvite(mine().id, link, 'Ada', true)).toMatchObject({ ok: true })
      expect([held().at(-1)!.country, mine().told]).toEqual(['NZ', ['country']])
      rig.service.dispose()
    })
  })

  it.each(['   ', 'x'.repeat(101)])('is called like the sharer when the name given will not do', async displayName => {
    await consumer.service.add((await sharer.invite()).link, undefined, displayName)
    expect(consumer.entries.get(only().id)).toBe('Sam')
  })

  it('keeps neither the redeem code nor any private key in the file', async () => {
    const { link, row } = await sharer.invite()
    await consumer.service.add(link)
    const text = JSON.stringify(storedJson(consumer.files))
    expect(text).not.toContain(row.redeemCode)
    expect(text).not.toMatch(/"d"|private/i)
    expect(only().deviceKey).toBe(consumer.keys.key!.publicText)
  })

  it('shows what an invite says before anything is sent', async () => {
    const { link } = await sharer.invite({ places: 3 })
    expect(await consumer.service.preview(link)).toMatchObject({
      ok: true, sharerName: 'Sam', perDay: 30_000, isBudget: false, nameNeeded: true, sameSharer: [],
    })
    expect(sharer.relay.urls).toEqual([])
    expect(consumer.store.all()).toEqual([])
  })

  it('asks for a name when the invite has several places, and gives it to the sharer', async () => {
    const { link } = await sharer.invite({ places: 2 })
    for (const name of [undefined, '  ']) {
      expect(await consumer.service.add(link, name)).toEqual({ ok: false, refusal: 'name_needed' })
    }
    expect(sharer.relay.urls).toEqual([])
    expect(await consumer.service.add(link, ' Ada ')).toMatchObject({ ok: true })
    expect(sharer.hub.state().credentials[0]).toMatchObject({ name: 'Ada' })
  })

  it('can be used as soon as it was added', async () => {
    const id = await addShared(sharer, consumer, { places: 2 })
    expect(only()).toMatchObject({ status: 'online' })
    expect(await consumer.service.check(id)).toEqual({ status: 'online' })
  })

  it('tells every text that is no usable invite from the others', async () => {
    const { link } = await sharer.invite()
    const refusal = async (text: string) => {
      const added = await consumer.service.add(text, undefined)
      return added.ok ? null : added.refusal
    }
    expect(await refusal('hello')).toBe('notAnInvite')
    expect(await refusal(link.replace('vshare1.', 'vshare2.'))).toBe('newerVersion')
    expect(await refusal(link.slice(0, -6))).toBe('incomplete')
    expect(await refusal(`vshare1.${'A'.repeat(5000)}`)).toBe('invalid')
    expect(sharer.relay.urls).toEqual([])
    sharer.clock.ms += 8 * DAY * 1000
    expect(await refusal(link)).toBe('past_deadline')
    expect(consumer.store.all()).toEqual([])
  })

  it('refuses this person\u2019s own invite and one that is already added', async () => {
    const { link } = await sharer.invite()
    const own = await consumerRig(sharer, { keys: memoryDeviceKeys(sharer.store.key) })
    expect(await own.service.add(link)).toEqual({ ok: false, refusal: 'own_invite' })
    const first = await consumer.service.add(link)
    expect(first.ok).toBe(true)
    expect(await consumer.service.add(link)).toEqual({ ok: false, refusal: 'already_added', providerId: only().id })
  })

  it('leaves nothing behind when the sharer refuses the invite', async () => {
    const { link } = await sharer.invite()
    const other = await consumerRig(sharer)
    expect((await other.service.add(link)).ok).toBe(true)
    expect(await consumer.service.add(link)).toEqual({ ok: false, refusal: 'no_places_left' })
    expect(consumer.store.all()).toEqual([])
    expect(consumer.entries.size).toBe(0)
    other.service.dispose()
  })

  it('leaves nothing behind when the relay cannot be reached', async () => {
    const { link } = await sharer.invite()
    sharer.relay.up = false
    expect(await consumer.service.add(link)).toEqual({ ok: false, refusal: 'relay_unreachable' })
    expect(consumer.store.all()).toEqual([])
  })

  it('takes one place when the same invite is added twice at once', async () => {
    const { link } = await sharer.invite({ places: 2 })
    const both = await Promise.all([consumer.service.add(link, 'Ada'), consumer.service.add(link, 'Ada')])
    expect(both.map(({ ok }) => ok)).toEqual([true, false])
    expect(sharer.hub.state().credentials).toHaveLength(1)
  })
})

describe('a sharer who is not there', () => {
  it('keeps the invite waiting and redeems it at a later check', async () => {
    const { link, row } = await sharer.invite()
    sharer.relay.sharerThere = false
    const added = await consumer.service.add(link)
    expect(added).toMatchObject({ ok: true, status: 'waiting' })
    expect(only().waiting).toEqual({ redeemCode: row.redeemCode, useBy: row.useBy, several: false })
    expect(only().deviceKey).toBeNull()
    sharer.relay.sharerThere = true
    expect(await consumer.service.check(only().id, true)).toEqual({ status: 'online' })
    expect(only()).toMatchObject({ waiting: null, deviceKey: consumer.keys.key!.publicText })
  })

  it.each([[1, false], [3, true]])('knows whether the waiting invite of %i is for several people, whoever gave a name', async (places, several) => {
    const { link } = await sharer.invite({ places })
    sharer.relay.sharerThere = false
    await consumer.service.add(link, 'Ada')
    expect(only().waiting).toMatchObject({ name: 'Ada', several })
    expect(viewOf(only(), false, null).severalPlaces).toBe(several)
  })

  it('finds the place it took again when the answer got lost', async () => {
    const { link } = await sharer.invite()
    sharer.relay.onLink = made => {
      sharer.relay.onLink = null
      // The third message of the sharer is the answer: hello, then what follows the proof.
      made.tamper = (from, message, index) => (from === 'sharer' && index >= 1 ? (made.cut(), []) : [message])
    }
    expect(await consumer.service.add(link)).toMatchObject({ ok: true, status: 'waiting' })
    expect(await consumer.service.check(only().id)).toEqual({ status: 'online' })
    expect(sharer.hub.state().credentials).toHaveLength(1)
  })

  it('keeps a place it may hold when the invite is added again and the relay is gone', async () => {
    const { link } = await sharer.invite()
    let saving = false
    const entries = new Map<string, string>()
    const shaky = await consumerRig(sharer, {
      entries: () => entries,
      writeEntry: async (id, name) => {
        if (!saving) throw new Error('disk full')
        entries.set(id, name)
      },
    })
    sharer.relay.onLink = made => {
      sharer.relay.onLink = null
      made.tamper = (from, message, index) => (from === 'sharer' && index >= 1 ? (made.cut(), []) : [message])
    }
    await expect(shaky.service.add(link)).rejects.toThrow('disk full')
    sharer.relay.up = false
    expect(await shaky.service.add(link)).toEqual({ ok: false, refusal: 'relay_unreachable' })
    expect(shaky.store.all()).toHaveLength(1)
    sharer.relay.up = saving = true
    later(5_000)
    expect(await shaky.service.add(link)).toMatchObject({ ok: true, status: 'online' })
    expect(sharer.hub.state().credentials).toHaveLength(1)
    shaky.service.dispose()
  })

  it('redeems with the name and the link given last when the invite is added again', async () => {
    const { link, row } = await sharer.invite({ places: 3 })
    let saving = false
    const shaky = await consumerRig(sharer, {
      writeEntry: async () => {
        if (!saving) throw new Error('disk full')
      },
    })
    sharer.relay.sharerThere = false
    await expect(shaky.service.add(link, 'Adda')).rejects.toThrow('disk full')
    // Not used in time: the sharer gives out a new link for the same invite.
    sharer.clock.ms += 8 * DAY * 1000
    const made = await sharer.hub.change((state, ctx) => invitedBy(state, ctx, row.id))
    if (!made.ok) throw new Error(made.reason)
    expect(made.value).toMatchObject({ id: row.id })
    expect(made.value.knock).not.toBe(row.knock)
    const again = await inviteLinks(sharer.hub.state(), made.value, [], [], sharer.fingerprint)
    sharer.relay.sharerThere = saving = true
    expect(await shaky.service.add(again.link, 'Ada')).toMatchObject({ ok: true })
    expect(sharer.relay.knocks).toContain(made.value.knock)
    expect(sharer.hub.state().credentials.map(({ name }) => name)).toEqual(['Ada'])
    shaky.service.dispose()
  })

  it('is online again when their offer comes late', async () => {
    const slow = await consumerRig(sharer, { timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000, offerMs: 40 } })
    const held: (string | Uint8Array)[] = []
    let holding = true
    sharer.relay.onLink = made => {
      // The first link redeems; the second one brings the offer after its two opening messages.
      if (sharer.relay.links.length !== 2) return
      made.tamper = (from, message, index) => (from === 'sharer' && index >= 2 && holding ? (held.push(message), []) : [message])
    }
    const { link } = await sharer.invite()
    const added = await slow.service.add(link)
    expect(added).toMatchObject({ ok: true, status: 'offline' })
    holding = false
    for (const message of held) sharer.relay.links[1]!.inject('consumer', message)
    await until(() => expect(slow.store.all()[0]!.status).toBe('online'))
    expect(await slow.service.check(slow.store.all()[0]!.id)).toEqual({ status: 'online' })
    expect(sharer.relay.links).toHaveLength(2)
    slow.service.dispose()
  })

  it('says how a waiting invite ended', async () => {
    const { link, row } = await sharer.invite()
    sharer.relay.sharerThere = false
    await consumer.service.add(link)
    await sharer.hub.change((state, ctx) => deleteShare(state, ctx.now, row.id))
    sharer.clock.ms += 8 * DAY * 1000
    expect(await consumer.service.check(only().id)).toEqual({ status: 'invite_lapsed' })
    expect(consumer.store.all()).toHaveLength(1)
  })

  it('is told from a relay that cannot be reached, and deletes nothing', async () => {
    const id = await addShared(sharer, consumer)
    consumer.service.dispose()
    const fresh = await consumerRig(sharer, { store: consumer.store, entries: () => consumer.entries, keys: consumer.keys })
    sharer.relay.sharerThere = false
    expect(await fresh.service.check(id)).toEqual({ status: 'offline' })
    sharer.relay.up = false
    later(60_000)
    expect(await fresh.service.check(id)).toEqual({ status: 'relay_unreachable' })
    expect(only().credentialId).not.toBeNull()
    sharer.relay.up = sharer.relay.sharerThere = true
    later(60_000)
    expect(await fresh.service.check(id)).toEqual({ status: 'online' })
    fresh.service.dispose()
  })
})

describe('what the sharer changes', () => {
  it('reaches a provider that is connected', async () => {
    const id = await addShared(sharer, consumer)
    await sharer.hub.change(state => setPaused(state, only().credentialId!, true))
    await until(() => expect(only().status).toBe('paused'))
    await sharer.hub.change(state => setPaused(state, only().credentialId!, false))
    await until(() => expect(only().status).toBe('online'))
    expect(await consumer.service.check(id)).toEqual({ status: 'online' })
  })

  it('is told by the relay when it paused, whether or not its computer is on, and ends nothing', async () => {
    const id = await addShared(sharer, consumer)
    const { knock } = sharer.hub.state().credentials[0]!
    consumer.service.dispose()
    const fresh = await consumerRig(sharer, { store: consumer.store, entries: () => consumer.entries, keys: consumer.keys })
    sharer.relay.paused.add(knock!)
    sharer.relay.sharerThere = false
    expect(await fresh.service.check(id)).toEqual({ status: 'paused' })
    expect(only().credentialId).not.toBeNull()
    sharer.relay.paused.clear()
    sharer.relay.sharerThere = true
    expect(await fresh.service.check(id, true)).toEqual({ status: 'online' })
    fresh.service.dispose()
  })

  it('shows a revoked place as stopped and keeps the provider', async () => {
    const id = await addShared(sharer, consumer)
    await sharer.hub.change((state, ctx) => revoke(state, ctx, only().credentialId!))
    await until(() => expect(consumer.service.wayOf(id)).toBeNull())
    expect(await consumer.service.check(id)).toEqual({ status: 'stopped' })
    expect(consumer.service.present().map(record => record.id)).toEqual([id])
  })
})

describe('a new invite for a provider', () => {
  it('takes the new place under the same provider', async () => {
    const id = await addShared(sharer, consumer)
    const made = await sharer.hub.change((state, ctx) => replaceDevice(state, ctx, only().credentialId!))
    if (!made.ok) throw new Error(made.reason)
    const { link } = await inviteLinks(sharer.hub.state(), made.value, [], [], sharer.fingerprint)
    expect(await consumer.service.replaceInvite(id, link)).toEqual({ ok: true, id, status: 'online' })
    expect(only()).toMatchObject({ id, inviteId: made.value.id })
  })

  it('gives the old place back when the invite is for a new one', async () => {
    const id = await addShared(sharer, consumer)
    const before = only().credentialId
    const { link } = await sharer.invite()
    expect(await consumer.service.replaceInvite(id, link)).toEqual({ ok: true, id, status: 'online' })
    expect(only().credentialId).not.toBe(before)
    await until(() => expect(sharer.hub.state().credentials.map(({ status }) => status)).toEqual(['left', 'active']))
  })

  it('refuses one of another person and leaves the place as it was', async () => {
    const id = await addShared(sharer, consumer)
    const before = only()
    const other = await sharerRig()
    const { link } = await other.invite()
    expect(await consumer.service.replaceInvite(id, link)).toEqual({ ok: false, refusal: 'other_sharer' })
    expect(only()).toEqual(before)
    await other.dispose()
  })
})

describe('this computer\u2019s key', () => {
  it('is the same at every sharer, and at every place of one', async () => {
    const other = await sharerRig()
    const elsewhere = await consumerRig(other, { store: consumer.store, entries: () => consumer.entries, keys: consumer.keys })
    await addShared(sharer, consumer)
    await addShared(sharer, consumer)
    await addShared(other, elsewhere)
    const { publicText } = consumer.keys.key!
    const known = [...sharer.hub.state().credentials, ...other.hub.state().credentials].map(({ deviceKey }) => deviceKey)
    expect(known).toEqual([publicText, publicText, publicText])
    elsewhere.service.dispose()
    await other.dispose()
  })

  it.each(['client_outdated', 'key_locked', 'key_unreadable'] as const)('that has the problem %s is said before anything is sent', async problem => {
    const { link } = await sharer.invite()
    consumer.keys.problem = problem
    expect(await consumer.service.preview(link)).toMatchObject({ ok: false, problem })
    expect(await consumer.service.add(link)).toEqual({ ok: false, refusal: problem })
    expect(sharer.relay.urls).toEqual([])
    expect(consumer.store.all()).toEqual([])
  })

  it('that cannot be used for a while ends nothing', async () => {
    const id = await addShared(sharer, consumer)
    consumer.service.dispose()
    const fresh = await consumerRig(sharer, { store: consumer.store, entries: () => consumer.entries, keys: consumer.keys })
    const before = only()
    consumer.keys.problem = 'key_unavailable'
    expect(await fresh.service.check(id)).toEqual({ status: 'key_locked' })
    expect(only()).toEqual(before)
    consumer.keys.problem = null
    expect(await fresh.service.check(id)).toEqual({ status: 'online' })
    fresh.service.dispose()
  })

  it('that nothing is known of leaves a waiting invite as it was, and is said of a new one as a locked key', async () => {
    const { link } = await sharer.invite()
    consumer.keys.problem = 'key_unavailable'
    expect(await consumer.service.preview(link)).toMatchObject({ ok: false, problem: 'key_locked' })
    expect(await consumer.service.add(link)).toEqual({ ok: false, refusal: 'key_locked' })
    consumer.keys.problem = null
    sharer.relay.sharerThere = false
    await consumer.service.add(link)
    const before = only()
    consumer.keys.problem = 'key_unavailable'
    expect(await consumer.service.check(before.id)).toEqual({ status: 'key_locked' })
    expect(only()).toEqual(before)
  })

  it.each(['key_locked', 'key_unreadable'] as const)('that turns out to be %s only when it is to sign is what is said, not that the sharer is away', async problem => {
    const { link } = await sharer.invite()
    const id = await addShared(sharer, consumer)
    consumer.service.dispose()
    const { key } = consumer.keys
    consumer.keys.key = { ...key!, sign: async () => { throw new DeviceKeyError(problem) } }
    const fresh = await consumerRig(sharer, { store: consumer.store, entries: () => consumer.entries, keys: consumer.keys })
    expect(await fresh.service.check(id)).toEqual({ status: problem })
    expect(await fresh.service.add(link, 'Ada')).toEqual({ ok: false, refusal: problem })
    fresh.service.dispose()
  })

  it('that is another one than the place was taken with leaves a place only a new invite brings back, the same link with a free place too', async () => {
    const { link } = await sharer.invite({ places: 2 })
    const added = await consumer.service.add(link, 'Ada')
    if (!added.ok) throw new Error(added.refusal)
    consumer.service.dispose()
    const fresh = await consumerRig(sharer, { store: consumer.store, entries: () => consumer.entries })
    expect(await fresh.service.check(added.id)).toEqual({ status: 'stopped' })
    expect(await fresh.service.replaceInvite(added.id, link, 'Ada')).toEqual({ ok: true, id: added.id, status: 'online' })
    expect(only().deviceKey).toBe(fresh.keys.key!.publicText)
    fresh.service.dispose()
  })
})

describe('removing a provider', () => {
  it('gets the place back when the same link is opened again, even at once', async () => {
    const { link } = await sharer.invite()
    const added = await consumer.service.add(link)
    if (!added.ok) throw new Error(added.refusal)
    const place = only().credentialId
    consumer.entries.delete(added.id)
    await consumer.service.removed(added.id)
    expect(await consumer.service.add(link)).toMatchObject({ ok: true, status: 'online' })
    expect(only().credentialId).toBe(place)
    expect(sharer.hub.state().credentials.map(({ status }) => status)).toEqual(['active'])
  })

  it('has the place it got back by the link answer for itself, whatever was said to it before', async () => {
    const budget = createDialBudget()
    const other = await consumerRig(sharer, { budget })
    const { link } = await sharer.invite()
    const added = await other.service.add(link)
    if (!added.ok) throw new Error(added.refusal)
    const { room, credentialId } = other.store.get(added.id)!
    other.entries.delete(added.id)
    await other.service.removed(added.id)
    budget.guest(room, credentialId!).failed('revoked', false)
    expect(budget.guest(room, credentialId!).held(true)).toBeNull()
    expect(await other.service.add(link)).toMatchObject({ ok: true, status: 'online' })
    other.service.dispose()
  })

  it('forgets the place at once and tells the sharer', async () => {
    const id = await addShared(sharer, consumer)
    consumer.entries.delete(id)
    await consumer.service.removed(id)
    expect(consumer.store.all()).toEqual([])
    await until(() => expect(sharer.hub.state().credentials[0]!.status).toBe('left'))
  })

  it('does not wait for a sharer who is not there', async () => {
    const id = await addShared(sharer, consumer)
    sharer.relay.sharerThere = false
    consumer.entries.delete(id)
    await consumer.service.removed(id)
    expect(consumer.store.all()).toEqual([])
    await quiet()
    expect(sharer.hub.state().credentials[0]!.status).not.toBe('left')
  })

  it('takes a record whose settings entry is missing for no provider, but keeps it', async () => {
    const id = await addShared(sharer, consumer)
    consumer.entries.delete(id)
    expect(consumer.service.present()).toEqual([])
    expect(only().id).toBe(id)
  })
})
