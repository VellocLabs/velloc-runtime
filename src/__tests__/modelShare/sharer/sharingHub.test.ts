import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DeviceKey } from '../../../browser/deviceKey/deviceKey'
import { base64UrlDecode, base64UrlEncode } from '../../../browser/modelShare/base64url'
import { openConsumerChannel, type ConsumerIdentity } from '../../../browser/modelShare/channel'
import { sha256 } from '../../../browser/modelShare/channel/handshake'
import {
  changeShare,
  changePerson,
  createShare,
  deleteShare,
  identify,
  pauseShare,
  replaceDevice,
  revoke,
  type ShareDraft,
} from '../../../browser/modelShare/sharer/people'
import { onSharingUsed } from '../../../browser/modelShare/sharingUse'
import { createJoinedSpaces, offerLine } from '../../../browser/modelShare/consumer/joinedSpaces'
import { createSharingHub, type SharingHub } from '../../../browser/modelShare/sharer/sharingHub'
import type { SharedModel, ShareInvite } from '../../../browser/modelShare/sharer/shareState'
import type { KnockHashes } from '../../../browser/modelShare/sharer/relayLink'
import type { ModelSource } from '../../../browser/modelShare/sharer/sharedModels'
import { ShareStore } from '../../../browser/modelShare/sharer/shareStore'
import { CLOSE_SHARE_REFUSED, readRedeemReply, type ModelShareOffer, type RedeemReply } from '../../../browser/modelShare/wire'
import type { PeerAddress } from '../../../browser/modelShare/direct/peerWire'
import { HOST_PROXY_TABLE, LEGACY_WEBUI_CAPABILITIES } from '../../../browser/runtimeHub'
import type { EvtFrame, Frame, HelloFrame, ResFrame, WelcomeFrame } from '../../../browser/runtimeProtocol'
import { createWebSocketTransport, type SocketSurface } from '../../../browser/runtimeTransport'
import { memoryDeviceKeys, newDeviceKey, type MemoryDeviceKeys } from '../../deviceKey/memoryKeys'
import { Link, quiet, record, until, type Recorder } from '../channel/harness'
import {
  DAY, NOW, draft, facts, fakeProvider, memoryFiles, midnightAfter, mint, must, setPaused, sharedModel, sourceOf, storedJson, textDelta, usageDelta, type FakeProvider, type MemoryFiles,
} from './fixtures'

/** The real channel, but a test may be given the sharer's socket the moment it is made. */
const channelSeam = vi.hoisted(() => ({ onAccepted: null as ((socket: unknown) => void) | null }))
vi.mock('../../../browser/modelShare/channel', async importOriginal => {
  const real = await importOriginal<typeof import('../../../browser/modelShare/channel')>()
  return {
    ...real,
    acceptSharerChannel: (...args: Parameters<typeof real.acceptSharerChannel>) => {
      const made = real.acceptSharerChannel(...args)
      channelSeam.onAccepted?.(made.socket)
      return made
    },
  }
})

let files: MemoryFiles
let keys: MemoryDeviceKeys
let store: ShareStore
let hub: SharingHub
let fingerprint: Uint8Array
let clock: number
let knocks: KnockHashes[]
let provider: FakeProvider
let unsigned: number
let directs: Link[]
/** Addresses each direct connection was given, and those this side finds. */
let given: PeerAddress[][]
let finds: PeerAddress[] | null
const addressesOf = () => {
  const own: PeerAddress[] = []
  given.push(own)
  return { addAddresses: (more: readonly PeerAddress[]) => void own.push(...more), moreAddresses: async () => finds, isGathered: () => finds === null }
}
let models: ModelSource
const DESCRIPTION = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'

const start = (): SharingHub => {
  const made = createSharingHub({
    store,
    runtimeVersion: 'test',
    now: () => clock,
    onKnocks: hashes => knocks.push(hashes),
    redeemTimeoutMs: 200,
    accountWaitMs: 50,
    onSignFailed: () => { unsigned += 1 },
    models,
    send: () => provider.via,
    record: () => undefined,
    answerDirect: () => {
      const link = new Link()
      link.consumer.readyState = 0
      link.sharer.readyState = 0
      directs.push(link)
      return { socket: link.sharer.surface, description: Promise.resolve(DESCRIPTION), ...addressesOf() }
    },
  })
  return made
}

beforeEach(async () => {
  clock = NOW * 1000
  knocks = []
  unsigned = 0
  directs = []
  given = []
  finds = null
  models = sourceOf(facts())
  provider = fakeProvider()
  files = memoryFiles()
  keys = memoryDeviceKeys()
  store = await ShareStore.open(() => files, keys)
  await store.change(state => ({ state: { ...state, sharerName: 'Sam' }, value: null }))
  fingerprint = base64UrlDecode(store.key.fingerprint)!
  hub = start()
})
afterEach(() => {
  channelSeam.onAccepted = null
  return hub.dispose()
})

type Dialled = { link: Link; socket: SocketSurface; seen: Recorder; handshake: Promise<void> }
const dial = (identity: ConsumerIdentity): Dialled => {
  const link = new Link()
  hub.acceptLeg(link.sharer.surface)
  const channel = openConsumerChannel(link.consumer.surface, { identity, sharerFingerprint: fingerprint })
  channel.handshake.catch(() => undefined)
  return { link, socket: channel.socket, seen: record(channel.socket), handshake: channel.handshake }
}

const LARGE = sharedModel()
const invite = async (patch: Partial<ShareDraft> = {}, models: SharedModel[] = [LARGE]): Promise<ShareInvite> => {
  const made = await hub.change((state, ctx) => createShare(state, ctx, draft(patch), models))
  if (!made.ok) throw new Error(made.reason)
  return made.value
}

const redeemIdentity = (row: ShareInvite, key: DeviceKey): ConsumerIdentity => ({
  kind: 'redeem', key, inviteId: base64UrlDecode(row.id)!, redeemCode: base64UrlDecode(row.redeemCode)!,
})

const redeem = async (row: ShareInvite, device: DeviceKey, name?: string): Promise<RedeemReply> => {
  const dialled = dial(redeemIdentity(row, device))
  await dialled.handshake
  dialled.socket.send(JSON.stringify(name ? { name } : {}))
  await until(() => expect(dialled.seen.closes).toHaveLength(1))
  expect(dialled.seen.closes[0]).toMatchObject({ code: 1000, wasClean: true })
  return readRedeemReply(dialled.seen.messages[0])!
}

type Person = { id: string; device: DeviceKey; row: ShareInvite }
const joinTo = async (row: ShareInvite): Promise<Person> => {
  const device = await newDeviceKey()
  const reply = await redeem(row, device, 'Ada')
  if (!reply.ok) throw new Error(reply.refusal)
  return { id: reply.credentialId, device, row }
}
const join = async (patch: Partial<ShareDraft> = {}): Promise<Person> => joinTo(await invite(patch))

type Client = Dialled & {
  frames: Frame[]
  request(route: string, payload?: unknown): Promise<ResFrame>
  offers(): EvtFrame[]
  replies(): EvtFrame[]
  /** Sees each frame. */
  watch: ((frame: Frame) => void) | null
}
const connect = (person: Person, hello: Partial<HelloFrame> = {}): Client => {
  const dialled = dial({ kind: 'credential', credentialId: base64UrlDecode(person.id)!, key: person.device })
  const transport = createWebSocketTransport(dialled.socket)
  const frames: Frame[] = []
  transport.onFrame(frame => {
    frames.push(frame)
    client.watch?.(frame)
  })
  transport.send({ kind: 'hello', v: 1, client: { clientId: 'c', kind: 'browser', userAgent: 'Secret/1' }, auth: { mode: 'local' }, ...hello } as never)
  let next = 0
  const client: Client = {
    ...dialled,
    watch: null,
    frames,
    async request(route, payload) {
      const id = `q${(next += 1)}`
      transport.send({ kind: 'req', id, route, payload } as never)
      let res: ResFrame | undefined
      await until(() => {
        res = frames.find((frame): frame is ResFrame => frame.kind === 'res' && frame.id === id)
        expect(res).toBeDefined()
      })
      return res!
    },
    offers: () => frames.filter((frame): frame is EvtFrame => frame.kind === 'evt' && frame.topic === 'modelShare/offer'),
    replies: () => frames.filter((frame): frame is EvtFrame => frame.kind === 'evt' && frame.topic.startsWith('modelShare/reply/') && 'id' in (frame.payload as object)),
  }
  return client
}
/** `told`: the offers with what the space says of this person's balance, as the consumer puts them together. */
const ready = async (person: Person): Promise<Client & { welcome: WelcomeFrame; told: ModelShareOffer[] }> => {
  const client = connect(person)
  const told: ModelShareOffer[] = []
  const spaces = createJoinedSpaces({ now: () => clock, log: () => undefined })
  const line = offerLine({
    way: 'relay', sharer: store.key.fingerprint, now: () => clock,
    enter: first => spaces.enter('p', store.key.fingerprint, person.device, first),
    say: async batch => ((await client.request('modelShare.space', { space: batch })) as { result?: { space: unknown } }).result?.space,
    onOffer: offer => void told.push(offer),
    onOdd: () => undefined,
  })
  client.watch = frame => {
    if (frame.kind !== 'evt') return
    if (frame.topic === 'modelShare/offer') return line.offer(frame.payload)
    const { space } = (frame.payload ?? {}) as { space?: unknown }
    if (space !== undefined) line.space(space, frame.form === 'snapshot')
  }
  await until(() => expect(client.frames.some(frame => frame.kind === 'welcome')).toBe(true))
  const welcome = client.frames[0] as WelcomeFrame
  await client.request('topics.subscribe', { topics: [{ topic: `modelShare/reply/${welcome.connectionId}` }] })
  return Object.assign(client, { welcome, told })
}
const closedWith = async (client: Dialled, reason: string): Promise<void> => {
  await until(() => expect(client.seen.closes).toHaveLength(1))
  expect(client.seen.closes[0]).toEqual({ code: CLOSE_SHARE_REFUSED, reason, wasClean: true })
}
/** Turned away without a reason. The consumer's side of the handshake is over before its own proof is checked. */
const turnedAway = async (client: Dialled): Promise<void> => {
  await until(() => expect(client.seen.closes).toHaveLength(1))
  expect(client.seen.closes[0]).toMatchObject({ code: 4410, reason: '' })
}
const lastOffer = (client: Client): Record<string, unknown> => client.offers().at(-1)!.payload as Record<string, unknown>
const refusedCode = (res: ResFrame): string | null => (res.ok ? null : res.error.code)

describe('redeeming over a connection', () => {
  it('registers the device, saves it before answering, and lets it in afterwards', async () => {
    const person = await join()
    expect(new TextDecoder().decode(files.stored!)).toContain(person.device.publicText)
    const client = await ready(person)
    expect(client.welcome.kind).toBe('welcome')
    expect(hub.connected()).toEqual([person.id])
  })

  it('answers a repeat from the same computer with the same credential', async () => {
    const person = await join()
    expect(await redeem(person.row, person.device)).toMatchObject({ ok: true, credentialId: person.id })
    expect(await redeem(person.row, await newDeviceKey())).toEqual({ ok: false, refusal: 'no_places_left' })
  })

  it('lets nobody in when the account turns out to be over on this computer, and goes on when it does not answer', async () => {
    const [row, device] = [await invite(), await newDeviceKey()]
    let stop = onSharingUsed(async () => false)
    expect(await redeem(row, device)).toEqual({ ok: false, refusal: 'busy' })
    expect(hub.state().credentials).toEqual([])
    stop()
    stop = onSharingUsed(() => new Promise(() => undefined))
    expect(await redeem(row, device)).toMatchObject({ ok: true })
    stop()
  })

  it('refuses something that is not a request', async () => {
    const dialled = dial(redeemIdentity(await invite(), await newDeviceKey()))
    await dialled.handshake
    dialled.socket.send('[]')
    await until(() => expect(dialled.seen.closes).toHaveLength(1))
    expect(readRedeemReply(dialled.seen.messages[0])).toEqual({ ok: false, refusal: 'invite_invalid' })
    expect(hub.state().credentials).toEqual([])
  })

  it('gives the place to the key that was proven, whatever the request says', async () => {
    const [mine, theirs] = [await newDeviceKey(), await newDeviceKey()]
    const dialled = dial(redeemIdentity(await invite(), mine))
    await dialled.handshake
    dialled.socket.send(JSON.stringify({ deviceKey: theirs.publicText }))
    await until(() => expect(dialled.seen.closes).toHaveLength(1))
    expect(hub.state().credentials.map(({ deviceKey }) => deviceKey)).toEqual([mine.publicText])
  })

  it('says nothing about the invite, and gives nothing back, to who names a key that is not theirs', async () => {
    const person = await join()
    const { publicKey, publicText, fingerprint: of } = person.device
    const stolen: DeviceKey = { publicKey, publicText, fingerprint: of, sign: (await newDeviceKey()).sign }
    const dialled = dial(redeemIdentity(person.row, stolen))
    dialled.handshake.then(() => dialled.socket.send('{}'), () => undefined)
    await turnedAway(dialled)
    expect(dialled.seen.messages).toEqual([])
  })

  it('lets in again who left, with the same link', async () => {
    const person = await join()
    await (await ready(person)).request('modelShare.leave')
    await until(() => expect(hub.state().credentials[0]!.status).toBe('left'))
    expect(await redeem(person.row, person.device)).toMatchObject({ ok: true, credentialId: person.id })
    await ready(person)
    expect(hub.connected()).toEqual([person.id])
  })

  it('ends the old connection of who redeems again, so a late "leave" on it cannot end the place', async () => {
    const person = await join()
    const old = await ready(person)
    files.writeMs = 30
    const again = redeem(person.row, person.device)
    await until(() => expect(old.seen.closes).toMatchObject([{ code: 1000, wasClean: true }]))
    expect(await again).toMatchObject({ ok: true, credentialId: person.id })
    expect(hub.state().credentials[0]!.status).toBe('active')
    expect(hub.connected()).toEqual([])
    await ready(person)
  })

  it('leaves somebody connected who tries once more with a link that is over', async () => {
    const row = await invite({ places: 3 })
    const person = await joinTo(row)
    const other = await joinTo(row)
    const client = await ready(person)
    const dialled = dial(redeemIdentity(row, person.device))
    await dialled.handshake
    // The link changes after they had proven it.
    await hub.change((state, ctx) => revoke(state, ctx, other.id))
    dialled.socket.send('{}')
    await until(() => expect(dialled.seen.closes).toHaveLength(1))
    expect(readRedeemReply(dialled.seen.messages[0])).toEqual({ ok: false, refusal: 'invite_invalid' })
    expect(client.seen.closes).toEqual([])
    expect(hub.connected()).toEqual([person.id])
  })

  it('tells when its key does not sign, and lets nobody in', async () => {
    const row = await invite()
    vi.spyOn(store.key, 'sign').mockRejectedValue(new Error('gone'))
    const dialled = dial(redeemIdentity(row, await newDeviceKey()))
    dialled.handshake.catch(() => undefined)
    await turnedAway(dialled)
    expect(unsigned).toBe(1)
  })

  it('gives no answer when the place could not be saved, and the credential on the next try', async () => {
    const row = await invite()
    const device = await newDeviceKey()
    files.failing = true
    const dialled = dial(redeemIdentity(row, device))
    await dialled.handshake
    dialled.socket.send('{}')
    await until(() => expect(dialled.seen.closes).toHaveLength(1))
    expect(dialled.seen.messages).toEqual([])
    files.failing = false
    expect(await redeem(row, device)).toMatchObject({ ok: true })
    expect(new TextDecoder().decode(files.stored!)).toContain(device.publicText)
  })

  it('does not wait for ever for the request', async () => {
    const dialled = dial(redeemIdentity(await invite(), await newDeviceKey()))
    await dialled.handshake
    await until(() => expect(dialled.seen.closes).toHaveLength(1))
  })

  it('does not let someone in with a link that was replaced after they had proven it', async () => {
    const row = await invite({ places: 2 })
    const first = await joinTo(row)
    const dialled = dial(redeemIdentity(row, await newDeviceKey()))
    await dialled.handshake
    await hub.change((state, ctx) => revoke(state, ctx, first.id))
    dialled.socket.send(JSON.stringify({ name: 'Eve' }))
    await until(() => expect(dialled.seen.closes).toHaveLength(1))
    expect(readRedeemReply(dialled.seen.messages[0])).toEqual({ ok: false, refusal: 'invite_invalid' })
    expect(hub.state().credentials).toHaveLength(1)
  })

  it('does not answer the link of a deleted share', async () => {
    const row = await invite()
    await hub.change((state, ctx) => deleteShare(state, ctx.now, row.id))
    await turnedAway(dial(redeemIdentity(row, await newDeviceKey())))
  })
})

describe('what a consumer can reach', () => {
  it('is told nothing about this machine', async () => {
    const { welcome } = await ready(await join())
    expect(welcome.bootstrap).toBeUndefined()
    expect(welcome.scope).toEqual({ mode: 'observe', sessions: [] })
    expect(welcome.server.capabilities).toEqual([{ cap: 'modelShare', acts: ['leave', 'forgetInfo', 'renewInfo', 'direct', 'directAddresses', 'streamStart', 'streamCancel', 'streamResume', 'sign', 'space'] }])
  })

  it('is this closed list', () => {
    expect(hub.registry.capabilities()).toEqual(['modelShare'])
    expect(hub.registry.publicSurface()).toEqual(
      ['direct', 'directAddresses', 'forgetInfo', 'leave', 'renewInfo', 'sign', 'space', 'streamCancel', 'streamResume', 'streamStart'].map(act => ({ route: `modelShare.${act}`, stability: 'beta' })),
    )
  })

  it('is told what somebody tells about themselves so many times a minute only', async () => {
    const client = await ready(await join())
    for (let told = 0; told < 10; told += 1) expect(await client.request('modelShare.renewInfo', { country: 'CA' })).toMatchObject({ ok: true })
    expect(refusedCode(await client.request('modelShare.renewInfo', { country: 'CA' }))).toBe('conflict')
    // Nothing was asked of them, so nothing is kept.
    expect(hub.state().credentials[0]!.info.country).toBeNull()
  })

  it('is none of the runtime\u2019s topics', async () => {
    const client = await ready(await join())
    for (const topic of [
      'sessions', 'session/s1/state', 'session/s1/stream', 'session/s1/transcript', 'tasks', 'workspace', 'notifications',
      'settings/providers', 'settings/agent', 'shell/default', 'remote/state', 'mods/state', 'mods/themes', 'providers/usage',
      'providers/status', 'providers/login', 'providers/keyRequests', 'plugins/updates', 'plugins/providerUpdates', 'catalog/status',
      'appUpdate/status', 'mcpAuth/status', 'shellSandbox/status', 'shellGuard/unguarded', 'renderCache/status', 'proposals/s1',
      'chapters/s1', 'turn/s1', 'hint/s1', 'theme/switch', 'diag/trace', 'modelShare/offer/other', 'modelShare',
    ]) {
      expect(refusedCode(await client.request('topics.subscribe', { topics: [{ topic }] })), topic).toBe('not_found')
    }
  })

  it('is none of the runtime\u2019s actions, and no upload', async () => {
    const client = await ready(await join())
    const routes = [
      ...Object.entries(LEGACY_WEBUI_CAPABILITIES), ...Object.entries(HOST_PROXY_TABLE as Record<string, object>),
    ].map(([cap, acts]) => `${cap}.${Object.keys(acts)[0]}`)
    for (const route of [...routes, 'modelSharing.setOn', 'remote.createPairing', 'session.open', 'fsx.readFile', 'modelShare.other']) {
      expect(refusedCode(await client.request(route, {})), route).toBe('unknown_route')
    }
    expect(refusedCode(await client.request('sys.putBlob', { bytes: 1 }))).toBe('forbidden_scope')
    expect(await client.request('sys.ping', { t: 7 })).toMatchObject({ ok: true, result: { t: 7 } })
  })

  it('refuses a remote-access pairing at this entrance', async () => {
    const client = connect(await join(), { auth: { mode: 'pair', pairId: 'p1' } })
    await until(() => expect(client.frames).toContainEqual({ kind: 'bye', code: 'unauthorized' }))
    expect(client.frames.some(frame => frame.kind === 'challenge' || frame.kind === 'welcome')).toBe(false)
  })

  it('does not learn whether an id exists', async () => {
    const person = await join()
    const stranger = await newDeviceKey()
    const wrongKey = connect({ ...person, device: stranger })
    const unknown = connect({ ...person, id: base64UrlEncode(new Uint8Array(16)), device: stranger })
    for (const client of [wrongKey, unknown]) await turnedAway(client)
    expect(wrongKey.seen).toEqual(unknown.seen)
    expect(hub.connected()).toEqual([])
  })

  it('may connect only so many times a minute, and strangers who know the id use up none of them', async () => {
    const person = await join()
    const stranger = await newDeviceKey()
    for (let index = 0; index < 11; index += 1) await turnedAway(connect({ ...person, device: stranger }))
    for (let index = 0; index < 10; index += 1) expect((await ready(person)).welcome.kind).toBe('welcome')
    const late = connect(person)
    await until(() => expect(late.seen.closes).toHaveLength(1))
    expect(late.frames.some(frame => frame.kind === 'welcome')).toBe(false)
    clock += 61_000
    expect((await ready(person)).welcome.kind).toBe('welcome')
  }, 20_000)

  it('has this computer\u2019s key sign only so often for ids it does not know, and for those it does all the same', async () => {
    const person = await join()
    const sign = vi.spyOn(store.key, 'sign')
    const stranger = { ...person, device: await newDeviceKey() }
    for (let index = 0; index < 61; index += 1) await turnedAway(connect({ ...stranger, id: mint(16) }))
    expect(sign).toHaveBeenCalledTimes(60)
    expect((await ready(person)).welcome.kind).toBe('welcome')
    sign.mockClear()
    for (let index = 0; index < 30; index += 1) await turnedAway(connect(stranger))
    expect(sign).toHaveBeenCalledTimes(29)
    expect(unsigned).toBe(0)
    clock += 61_000
    expect((await ready(person)).welcome.kind).toBe('welcome')
  }, 20_000)

  it('may use one link many times a minute, as many people can have it', async () => {
    const row = await invite({ places: 2 })
    const device = await newDeviceKey()
    for (let index = 0; index < 60; index += 1) expect((await redeem(row, device, 'Ada')).ok).toBe(true)
    const late = dial(redeemIdentity(row, await newDeviceKey()))
    await until(() => expect(late.seen.closes).toHaveLength(1))
    expect(late.seen.messages).toEqual([])
  }, 30_000)
})

describe('a door that a password opens', () => {
  /** Dials with a code; whether it got in. */
  const tries = async (row: ShareInvite, redeemCode = mint(16)): Promise<boolean> => {
    const dialled = dial(redeemIdentity({ ...row, redeemCode }, await newDeviceKey()))
    void dialled.handshake.then(() => dialled.socket.send('{}'), () => undefined)
    await until(() => expect(dialled.seen.closes).toHaveLength(1))
    return dialled.seen.closes[0]!.code === 1000
  }
  const doorOf = async (join: 'password' | 'linkSecret'): Promise<ShareInvite> => {
    const row = await invite({ places: 5 })
    await store.change(state => ({
      state: { ...state, invites: state.invites.map(one => (one.rules ? { ...one, rules: { ...one.rules, space: { ...one.rules.space, join } } } : one)) }, value: null,
    }))
    return row
  }

  it('stays shut for a while after five wrong ones in a row, for the right one too', async () => {
    const row = await doorOf('password')
    for (let times = 0; times < 4; times += 1) expect(await tries(row)).toBe(false)
    expect(await tries(row, row.redeemCode)).toBe(true)
    for (let times = 0; times < 5; times += 1) expect(await tries(row)).toBe(false)
    expect(await tries(row, row.redeemCode)).toBe(false)
    clock += 60_000
    expect(await tries(row, row.redeemCode)).toBe(true)
  })

  it('is not opened by who was already at it as it shut, with the right code or one more wrong one', async () => {
    const row = await doorOf('password')
    const codes = [...Array.from({ length: 9 }, () => mint(16)), row.redeemCode]
    for (let times = 0; times < 4; times += 1) expect(await tries(row)).toBe(false)
    const own = await newDeviceKey()
    // All have their answer to the first message before any gives its proof.
    const proofs = new Map<number, () => void>()
    const dialled = codes.map((redeemCode, index) => {
      const one = dial(redeemIdentity({ ...row, redeemCode }, { ...own, sign: async (...args) => {
        await new Promise<void>(resolve => proofs.set(index, resolve))
        return own.sign(...args)
      } }))
      void one.handshake.then(() => one.socket.send('{}'), () => undefined)
      return one
    })
    await until(() => expect(proofs.size).toBe(codes.length))
    for (const index of codes.keys()) {
      proofs.get(index)!()
      await until(() => expect(dialled[index]!.seen.closes).toHaveLength(1))
      expect(dialled[index]!.seen.closes[0]!.code).not.toBe(1000)
    }
    expect(await tries(row, row.redeemCode)).toBe(false)
    clock += 60_000
    expect(await tries(row, row.redeemCode)).toBe(true)
  })

  it('is not shut where a link opens it, as its code cannot be guessed', async () => {
    const row = await doorOf('linkSecret')
    for (let times = 0; times < 6; times += 1) expect(await tries(row)).toBe(false)
    expect(await tries(row, row.redeemCode)).toBe(true)
  })
})

describe('the offer', () => {
  it('reads the models once for all who connect at about the same time', async () => {
    const people = [await join(), await join(), await join()]
    const find = vi.spyOn(models, 'find')
    const connected = async (person: Person): Promise<void> => {
      const client = await ready(person)
      await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
      await until(() => expect(client.offers().length).toBeGreaterThan(0))
    }
    await connected(people[0]!)
    const once = find.mock.calls.length
    expect(once).toBeGreaterThan(0)
    await connected(people[1]!)
    expect(find.mock.calls.length).toBe(once)
    clock += 1_000
    await connected(people[2]!)
    expect(find.mock.calls.length).toBe(2 * once)
  })

  it('shows each person their own view and follows changes', async () => {
    const [ada, bob] = [await join(), await join({ dailyAllowance: 10_000, tier: 'light' })]
    const [adaClient, bobClient] = [await ready(ada), await ready(bob)]
    for (const client of [adaClient, bobClient]) {
      await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
      await until(() => expect(client.offers()).toHaveLength(1))
    }
    await until(() => expect(adaClient.told.at(-1)).toMatchObject({ sharerName: 'Sam', balance: { period: 'day', start: 15_000, added: 0, floor: 0, usedPercent: 0, usedUp: false }, userKnown: false, paused: false, models: [{ row: LARGE.row }] }))
    await until(() => expect(bobClient.told.at(-1)).toMatchObject({ balance: { start: 5_000 } }))
    await hub.change(state => setPaused(state, ada.id, true))
    await until(() => expect(lastOffer(adaClient)).toMatchObject({ paused: true }))
    expect(lastOffer(bobClient)).toMatchObject({ paused: false })
    // Each message counts at the relay: nothing is sent to whom nothing changed, and nothing twice.
    await hub.change(state => ({ ok: true, state: { ...state }, value: null }))
    await quiet()
    expect([adaClient.offers().length, bobClient.offers().length]).toEqual([2, 1])
    for (const client of [adaClient, bobClient]) expect(client.frames.filter(frame => frame.kind === 'evt' && 'space' in (frame.payload as object))).toHaveLength(1)
    expect(JSON.stringify(bobClient.frames)).not.toContain(ada.id)
  })

  it('counts what was added for today, and tells everyone connected when midnight takes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      clock = (midnightAfter(NOW) - 30) * 1000
      const person = await join()
      const client = await ready(person)
      await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
      await until(() => expect(client.offers()).toHaveLength(1))
      await hub.change((state, ctx) => changePerson(state, ctx, person.id, { allowance: 100_000, extraToday: 50_000 }))
      await until(() => expect(client.told.at(-1)).toMatchObject({ balance: { start: 100_000, added: 50_000 }, tier: 'custom' }))
      clock += 30_000
      await vi.advanceTimersByTimeAsync(31_000)
      await until(() => expect(client.told.at(-1)).toMatchObject({ balance: { start: 100_000, added: 0 } }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an own allowance and what was added over a restart', async () => {
    const person = await join()
    await hub.change((state, ctx) => changePerson(state, ctx, person.id, { allowance: 100_000, extraToday: 50_000 }))
    await hub.dispose()
    store = await ShareStore.open(() => files, keys)
    hub = start()
    const client = await ready(person)
    await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
    await until(() => expect(client.told.at(-1)).toMatchObject({ balance: { start: 100_000, added: 50_000 } }))
  })

  it('changes nothing for an action that was still at work when sharing was turned off', async () => {
    const person = await join()
    const before = hub.state()
    await hub.dispose()
    await expect(hub.change((state, ctx) => changePerson(state, ctx, person.id, { allowance: 100_000 }))).rejects.toMatchObject({ code: 'conflict' })
    expect(store.state).toBe(before)
  })

  it('gives no more than once what is sent again', async () => {
    const person = await join()
    const add = () => hub.change((state, ctx) => changePerson(state, ctx, person.id, { extraToday: 10_000 }))
    await Promise.all([add(), add(), add()])
    expect(hub.state().credentials[0]!.added!.amount).toBe(10_000)
  })

  it('follows a context window that is only known later, while the person is connected', async () => {
    await hub.dispose()
    let known = facts({ contextLength: 200_000 })
    const listeners = new Set<() => void>()
    const models = {
      ...sourceOf(known),
      find: async () => known,
      onModelsChanged: (listener: () => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    hub = createSharingHub({ store, runtimeVersion: 'test', now: () => clock, models, send: () => null, record: () => undefined })
    const client = await ready(await join())
    await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
    await until(() => expect(client.offers()).toHaveLength(1))
    expect(lastOffer(client)).toMatchObject({ models: [{ contextLength: 200_000 }] })
    known = facts({ contextLength: 1_048_576 })
    for (const listener of [...listeners, ...listeners]) listener()
    await until(() => expect(lastOffer(client)).toMatchObject({ models: [{ contextLength: 400_000 }] }))

    // The share's limit held it back; without one the model's own is told.
    await hub.change((state, ctx) => changeShare(state, ctx, state.invites.find(({ rules }) => rules)!.id, { windowLimit: 0 }))
    await until(() => expect(lastOffer(client)).toMatchObject({ models: [{ contextLength: 1_048_576 }] }))

    // Someone who connects in the moment before the change is told reads it first.
    known = facts({ contextLength: 300_000 })
    for (const listener of listeners) listener()
    const other = await ready(await join())
    await other.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
    await until(() => expect(lastOffer(other)).toMatchObject({ models: [{ contextLength: 300_000 }] }))
    await until(() => expect(lastOffer(client)).toMatchObject({ models: [{ contextLength: 300_000 }] }))
    await hub.dispose()
    expect(listeners.size).toBe(0)
  })
})

describe('one connection for each person', () => {
  it('replaces the first with the second', async () => {
    const person = await join()
    const first = await ready(person)
    const second = await ready(person)
    await until(() => expect(first.seen.closes).toHaveLength(1))
    expect(first.frames).toContainEqual({ kind: 'bye', code: 'replaced' })
    expect(second.seen.closes).toEqual([])
    expect(hub.connected()).toEqual([person.id])
    expect(await second.request('sys.ping', { t: 1 })).toMatchObject({ ok: true })
  })

  it('is not listed when it closed just as its handshake ended', async () => {
    const person = await join()
    let client: Client | null = null
    channelSeam.onAccepted = socket => {
      // A message longer than any record ends the channel at once, before the hub hears of the handshake.
      const cut = (): void => client!.link.sharer.arrive('x'.repeat(17 * 1024 * 1024))
      ;(socket as SocketSurface).addEventListener('open', cut)
    }
    client = connect(person)
    await until(() => expect(client!.link.sharer.closeCode).toBe(4411))
    await quiet()
    expect(hub.connected()).toEqual([])
  })

  it('cannot be resumed', async () => {
    const person = await join()
    const first = await ready(person)
    first.socket.close(1000)
    await until(() => expect(hub.connected()).toEqual([]))
    const dialled = connect(person, { resume: { connectionId: first.welcome.connectionId, topics: {} } })
    await until(() => expect(dialled.frames.some(frame => frame.kind === 'welcome')).toBe(true))
    const welcome = dialled.frames.find((frame): frame is WelcomeFrame => frame.kind === 'welcome')!
    expect(welcome.resumed).toBe(false)
    expect(welcome.connectionId).not.toBe(first.welcome.connectionId)
  })
})

describe('taking access away', () => {
  it('cuts a revoked person at once and still says why the next day', async () => {
    const person = await join()
    const client = await ready(person)
    await hub.change((state, ctx) => revoke(state, ctx, person.id))
    await closedWith(client, 'revoked')
    const again = connect(person)
    await closedWith(again, 'revoked')
    clock += (DAY + 1) * 1000
    await turnedAway(connect(person))
  })

  it('holds even when it could not be saved', async () => {
    const person = await join()
    const client = await ready(person)
    files.failing = true
    await expect(hub.change((state, ctx) => revoke(state, ctx, person.id))).rejects.toThrow('disk full')
    await closedWith(client, 'revoked')
    files.failing = false
    await hub.dispose()
    expect(new TextDecoder().decode(files.stored!)).toContain('"revoked"')
  })

  it('cuts the old computer when a new invite is made for the person', async () => {
    const person = await join()
    const client = await ready(person)
    const made = await hub.change((state, ctx) => replaceDevice(state, ctx, person.id))
    await closedWith(client, 'revoked')
    await turnedAway(connect(person))
    if (!made.ok) throw new Error(made.reason)
    const device = await newDeviceKey()
    expect(await redeem(made.value, device)).toMatchObject({ ok: true, credentialId: person.id })
    expect((await ready({ ...person, device })).welcome.kind).toBe('welcome')
  })

  it('ends when the end date passes, and tells an expired person so', async () => {
    const person = await join()
    const client = await ready(person)
    // The hub is woken by its own timer, which runs on real time: put the end just ahead of the clock.
    await hub.change((state, ctx) => changeShare(state, ctx, person.row.id, { sharingEnds: ctx.now + 1 }))
    clock += 5000
    await closedWith(client, 'expired')
    await closedWith(connect(person), 'expired')
  })

  it('answers a person who leaves, then lets them go', async () => {
    const person = await join()
    const client = await ready(person)
    files.writeMs = 30
    expect(await client.request('modelShare.leave')).toMatchObject({ ok: true })
    await until(() => expect(client.seen.closes).toHaveLength(1))
    expect(client.seen.closes[0]).toMatchObject({ code: 1000, wasClean: true })
    expect(hub.state().credentials[0].status).toBe('left')
    await turnedAway(connect(person))
  })

  it('closes everyone when sharing is turned off, those in their handshake too', async () => {
    const person = await join()
    const client = await ready(person)
    const redeeming = dial(redeemIdentity(await invite(), await newDeviceKey()))
    await redeeming.handshake
    hub.dispose()
    for (const one of [client, redeeming]) await until(() => expect(one.seen.closes).toHaveLength(1))
    const link = new Link()
    hub.acceptLeg(link.sharer.surface)
    expect(link.sharer.closeCode).toBe(1000)
  })
})

describe('spots', () => {
  it('belong to the person, not the connection, and go when the person is paused', async () => {
    const team = await invite({ places: 2, spotCount: 1 })
    const [ada, bob] = [await joinTo(team), await joinTo(team)]
    const client = await ready(ada)
    expect(hub.takeSpot(ada.id, 'r1', 'Acme Large')).toBe(true)
    expect(hub.takeSpot(bob.id, 'r2', 'Acme Large')).toBe(false)
    client.socket.close(1000)
    await until(() => expect(hub.connected()).toEqual([]))
    hub.endReply(ada.id, 'r1')
    expect(hub.takeSpot(bob.id, 'r2', 'Acme Large')).toBe(false)
    await hub.change(state => setPaused(state, ada.id, true))
    expect(hub.takeSpot(bob.id, 'r2', 'Acme Large')).toBe(true)
    expect(hub.takeSpot(ada.id, 'r3', 'Acme Large')).toBe(false)
  })

  it('says who a reply is running for, also once they are paused', async () => {
    const ada = await join()
    hub.takeSpot(ada.id, 'r1', 'Acme Large')
    await hub.change(state => setPaused(state, ada.id, true))
    expect(hub.running()).toEqual([{ credentialId: ada.id, modelName: 'Acme Large' }])
    await hub.change(state => setPaused(state, ada.id, false))
    hub.takeSpot(ada.id, 'r2', 'Acme Large')
    hub.endReply(ada.id, 'r1')
    hub.endReply(ada.id, 'r2')
    expect(hub.running()).toEqual([])
    expect(hub.lastModel(ada.id)).toBe('Acme Large')
    expect(hub.lastModel('x')).toBeNull()
  })
})

describe('knock values for the relay', () => {
  it('are published as hashes, and only when they change', async () => {
    const row = await invite()
    const hash = base64UrlEncode(await sha256(base64UrlDecode(row.knock)!))
    await until(() => expect(knocks.at(-1)).toEqual({ admit: [hash], paused: [] }))
    const count = knocks.length
    await hub.change(state => ({ ok: true, state: { ...state, sharerName: 'Other' }, value: null }))
    await hub.change((state, ctx) => deleteShare(state, ctx.now, row.id))
    await until(() => expect(knocks.at(-1)).toEqual({ admit: [], paused: [] }))
    expect(knocks).toHaveLength(count + 1)
  })

  it('name a paused share as paused, and let it in again afterwards', async () => {
    const row = await invite()
    const hash = base64UrlEncode(await sha256(base64UrlDecode(row.knock)!))
    await hub.change(state => pauseShare(state, row.id, true))
    await until(() => expect(knocks.at(-1)).toEqual({ admit: [], paused: [hash] }))
    await hub.change(state => pauseShare(state, row.id, false))
    await until(() => expect(knocks.at(-1)).toEqual({ admit: [hash], paused: [] }))
  })
})

describe('a provider this person removed', () => {
  it('takes its shared models with it, whether sharing runs or not', async () => {
    await hub.dispose()
    let saved = ['acme', 'other']
    let changed = (): void => undefined
    let listening = false
    const models = {
      ...sourceOf(facts()),
      hasProvider: (id: string) => saved.includes(id),
      onProvidersChanged: (listener: () => void) => {
        changed = listener
        listening = true
        return () => { listening = false }
      },
    }
    const [acme, other] = [sharedModel(), sharedModel({ providerId: 'other' })]
    await store.change(state => must(createShare(state, { now: NOW, random: mint }, draft(), [acme, other])))
    const kept = () => hub.state().invites[0]!.rules!.models
    const open = () => createSharingHub({ store, runtimeVersion: 'test', now: () => clock, models, send: () => null, record: () => undefined })
    hub = open()
    changed()
    expect(kept()).toEqual([acme, other])
    saved = ['other']
    changed()
    expect(kept()).toEqual([other])
    await hub.dispose()
    expect(listening).toBe(false)
    saved = []
    hub = open()
    expect(kept()).toEqual([])
  })
})

describe('a model request over a connection', () => {
  const ask = (row: string) => ({ id: mint(16), request: { row, messages: [{ role: 'user', content: 'Hello' }] } })

  it('is offered, sent, answered to its end and counted', async () => {
    const { row } = LARGE
    const client = await ready(await join())
    await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
    await until(() => expect(lastOffer(client).models).toMatchObject([{ row, displayName: 'Acme Large' }]))
    const asked = ask(row)
    expect(await client.request('modelShare.streamStart', asked)).toMatchObject({ ok: true, result: { ok: true } })
    provider.calls[0]!.push([textDelta('Hi'), usageDelta(1_000_000, 1_000_000)], true)
    await until(() => expect(client.replies()).toHaveLength(1))
    expect(client.replies()[0]!.payload).toMatchObject({ id: asked.id, seq: 0, done: true, chunks: [textDelta('Hi'), { type: 'message_delta' }] })
    // Three dollars, the whole of this person's day.
    await until(() => expect(client.told.at(-1)).toMatchObject({ balance: { usedPercent: 100, usedUp: true } }))
    expect((await client.request('modelShare.streamStart', ask(row)))).toMatchObject({ result: { ok: false, refusal: 'allowance_used' } })
  })

  it('with a budget used up is refused, also after a restart, and served again when more was added', async () => {
    const person = await join({ period: 'none' } as Partial<ShareDraft>)
    await hub.change(state => ({ ok: true, state: identify(state, { now: NOW, random: mint }, person.id, 'mia'), value: null }))
    let client = await ready(person)
    const request = async () => (await client.request('modelShare.streamStart', ask(LARGE.row)) as { result: unknown }).result
    expect(await request()).toMatchObject({ ok: true })
    // Saved before the provider was asked: an app that ends now has it as spent.
    const held = Object.values((storedJson(files) as { budgets: Record<string, { held: number }> }).budgets)[0]!.held
    expect(held).toBeGreaterThan(0)
    provider.calls[0]!.push([textDelta('Hi'), usageDelta(1_000_000, 1_000_000)], true)
    await until(() => expect(hub.running()).toEqual([]))
    await hub.dispose()
    clock += 3 * 24 * 3600_000
    store = await ShareStore.open(() => files, keys)
    hub = start()
    client = await ready(person)
    await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
    await until(() => expect(client.told.at(-1)).toMatchObject({ balance: { period: 'none', usedPercent: 100, usedUp: true, resetsAt: 0 } }))
    expect(await request()).toMatchObject({ ok: false, refusal: 'allowance_used' })
    await hub.change((state, ctx) => changePerson(state, ctx, person.id, { added: 10_000 }))
    await until(() => expect(client.told.at(-1)).toMatchObject({ balance: { added: 10_000, usedPercent: 75, usedUp: false } }))
    expect(await request()).toMatchObject({ ok: true })
  })

  it('marks the provider that turned this account away, until it answers again', async () => {
    const { row } = LARGE
    const client = await ready(await join())
    const reply = async (chunks: object[]): Promise<void> => {
      await client.request('modelShare.streamStart', ask(row))
      provider.calls.at(-1)!.push(chunks, true)
      await until(() => expect(hub.running()).toEqual([]))
    }
    await reply([{ type: 'error', error: { type: 'auth', message: 'no', httpStatus: 401 } }])
    expect(hub.refusing()).toEqual([{ id: 'acme', label: 'Acme' }])
    await reply([{ type: 'error', error: { type: 'provider_error', message: 'Stream network error: net::ERR_CONNECTION_REFUSED' } }])
    expect(hub.refusing()).toHaveLength(1)
    await reply([textDelta('Hi'), usageDelta(1, 1)])
    expect(hub.refusing()).toEqual([])
    provider.failing = 'no_host'
    await client.request('modelShare.streamStart', ask(row))
    expect(hub.refusing()).toEqual([])
    provider.failing = 'no_key'
    await client.request('modelShare.streamStart', ask(row))
    expect(hub.refusing()).toHaveLength(1)
  })

  it('is pushed to nobody but the connection that asked', async () => {
    const person = await join()
    const one = await ready(person)
    const two = await ready(await join())
    const topic = `modelShare/reply/${one.welcome.connectionId}`
    expect(refusedCode(await two.request('topics.subscribe', { topics: [{ topic }] }))).toBe('forbidden_scope')
    expect(await one.request('topics.subscribe', { topics: [{ topic }] })).toMatchObject({ ok: true })
  })

  it('belongs to its connection and ends with it', async () => {
    const { row } = LARGE
    const first = await ready(await join())
    const second = await ready(await join())
    const asked = ask(row)
    await first.request('modelShare.streamStart', asked)
    await second.request('modelShare.streamCancel', { id: asked.id })
    expect(provider.calls[0]!.cancelled).toBe(false)
    first.socket.close(1000)
    await until(() => expect(provider.calls[0]!.cancelled).toBe(true))
  })

  it('stops for a person who is revoked and for everyone when sharing is turned off', async () => {
    const { row } = LARGE
    const gone = await join()
    const one = await ready(gone)
    const two = await ready(await join())
    await one.request('modelShare.streamStart', ask(row))
    await two.request('modelShare.streamStart', ask(row))
    await hub.change((state, ctx) => revoke(state, ctx, gone.id))
    await until(() => expect(provider.calls[0]!.cancelled).toBe(true))
    expect(provider.calls[1]!.cancelled).toBe(false)
    await hub.dispose()
    expect(provider.calls[1]!.cancelled).toBe(true)
  })

  it('serves nothing to who waits for approval, and keeps them as paused for a version that knows no approval', async () => {
    const { row } = LARGE
    const person = await join({ approval: true })
    expect((storedJson(files) as { credentials: unknown[] }).credentials).toMatchObject([{ awaiting: true, paused: true }])
    const client = await ready(person)
    await client.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
    await until(() => expect(lastOffer(client).paused).toBe(true))
    expect(await client.request('modelShare.streamStart', ask(row))).toMatchObject({ result: { ok: false, refusal: 'paused' } })
    await hub.change((state, ctx) => changePerson(state, ctx, person.id, { approved: true }))
    await until(() => expect(lastOffer(client).paused).toBe(false))
    expect(await client.request('modelShare.streamStart', ask(row))).toMatchObject({ result: { ok: true } })
  })

  it('shows everyone of a share as paused, without saying why, when it is paused or its total limit is reached', async () => {
    const { row } = LARGE
    const [one, two] = [await join(), await join()]
    const [client, other] = [await ready(one), await ready(two)]
    for (const each of [client, other]) await each.request('topics.subscribe', { topics: [{ topic: 'modelShare/offer' }] })
    const refused = { result: { ok: false, refusal: 'paused' } }
    await hub.change((state, ctx) => changeShare(state, ctx, one.row.id, { totalLimit: 0 }))
    await until(() => expect(lastOffer(client).paused).toBe(true))
    expect(await client.request('modelShare.streamStart', ask(row))).toMatchObject(refused)
    await hub.change((state, ctx) => changeShare(state, ctx, one.row.id, { totalLimit: 500_000 }))
    await until(() => expect(lastOffer(client).paused).toBe(false))
    await hub.change(state => pauseShare(state, one.row.id, true))
    await until(() => expect(lastOffer(client).paused).toBe(true))
    expect(await client.request('modelShare.streamStart', ask(row))).toMatchObject(refused)
    // Nobody is cut off: their connection learns when it goes on. The other share never stopped.
    expect(client.seen.closes).toEqual([])
    expect(lastOffer(other).paused).toBe(false)
    expect(await other.request('modelShare.streamStart', ask(row))).toMatchObject({ result: { ok: true } })
  })

  it('takes no spot of another share', async () => {
    const [one, two] = [await join({ spotCount: 1 }), await join({ spotCount: 1 })]
    expect([one, two].map(({ id }) => hub.takeSpot(id, id, 'Acme Large'))).toEqual([true, true])
  })
})

describe('a direct connection', () => {
  const meet = (link: Link): void => {
    link.consumer.readyState = 1
    link.sharer.readyState = 1
    link.sharer.fireOpen()
  }
  const prove = (link: Link, person: Person) => {
    const channel = openConsumerChannel(link.consumer.surface, {
      identity: { kind: 'credential', credentialId: base64UrlDecode(person.id)!, key: person.device },
      sharerFingerprint: fingerprint,
    })
    channel.handshake.catch(() => undefined)
    return channel
  }

  it('lets in the person it was made for, beside the one through the relay, and nobody else', async () => {
    const [ada, ben] = [await join(), await join()]
    const client = await ready(ada)
    expect(await client.request('modelShare.direct', { offer: DESCRIPTION })).toMatchObject({ ok: true, result: { answer: DESCRIPTION } })
    meet(directs[0]!)
    // Like a wrong proof, this is not said in the handshake: the connection ends after it.
    prove(directs[0]!, ben)
    await until(() => expect(directs[0]!.consumer.readyState).toBe(3))
    expect(hub.connected('direct')).toEqual([])

    await client.request('modelShare.direct', { offer: DESCRIPTION })
    meet(directs[1]!)
    await prove(directs[1]!, ada).handshake
    await until(() => expect(hub.connected('direct')).toEqual([ada.id]))
    expect(hub.connected('relay')).toEqual([ada.id])
  })

  it('is refused while the sharer keeps to the relay, and for anything but data', async () => {
    const person = await join()
    const client = await ready(person)
    await store.change(state => ({ state: { ...state, direct: false }, value: null }))
    expect(await client.request('modelShare.direct', { offer: DESCRIPTION })).toMatchObject({ result: { off: true } })
    await store.change(state => ({ state: { ...state, direct: true }, value: null }))
    expect((await client.request('modelShare.direct', { offer: `${DESCRIPTION}m=audio 9 RTP 0\r\n` })).ok).toBe(false)
    expect((await client.request('modelShare.direct', null)).ok).toBe(false)
    expect(directs).toHaveLength(0)
  })

  it('passes on the addresses that follow, for the person who asked for it', async () => {
    const [ada, ben] = [await ready(await join()), await ready(await join())]
    const [theirs, own]: PeerAddress[] = ['203.0.113.7', '198.51.100.9'].map(address => ({ candidate: `candidate:1 1 udp 1 ${address} 5000 typ srflx`, of: 'abcd' }))
    finds = [own!]
    expect(await ada.request('modelShare.direct', { offer: DESCRIPTION })).toMatchObject({ result: { answer: DESCRIPTION, more: true } })
    expect(await ada.request('modelShare.directAddresses', { addresses: [theirs] })).toMatchObject({ ok: true })
    expect(await ben.request('modelShare.directAddresses', { addresses: [theirs] })).toMatchObject({ ok: true })
    expect(given).toEqual([[theirs]])
    expect(await ada.request('modelShare.directAddresses', { addresses: null })).toMatchObject({ result: { addresses: [own] } })
    expect(await ben.request('modelShare.directAddresses', { addresses: null })).toMatchObject({ result: { addresses: null } })
    for (const odd of [null, {}, { addresses: 'x' }, { addresses: [{ candidate: 'x', of: 'abcd' }] }]) {
      expect((await ada.request('modelShare.directAddresses', odd)).ok).toBe(false)
    }
  })

  it('that is being set up ends, and gives out no more addresses, once the sharer goes back to the relay', async () => {
    const client = await ready(await join())
    finds = [{ candidate: 'candidate:1 1 udp 1 198.51.100.9 5000 typ srflx', of: 'abcd' }]
    await client.request('modelShare.direct', { offer: DESCRIPTION })
    await store.change(state => ({ state: { ...state, direct: false }, value: null }))
    expect(directs[0]!.sharer.closeCode).toBe(1000)
    expect(await client.request('modelShare.directAddresses', { addresses: null })).toMatchObject({ result: { addresses: null } })
  })

  it('that opens after the sharer went back to the relay is closed', async () => {
    const ada = await join()
    const client = await ready(ada)
    await client.request('modelShare.direct', { offer: DESCRIPTION })
    await store.change(state => ({ state: { ...state, direct: false }, value: null }))
    meet(directs[0]!)
    expect(directs[0]!.sharer.closeCode).toBe(1000)
    expect(hub.connected()).toEqual([ada.id])
  })

  it('that did not come about is closed when it is asked for again, and with sharing', async () => {
    const client = await ready(await join())
    await client.request('modelShare.direct', { offer: DESCRIPTION })
    await client.request('modelShare.direct', { offer: DESCRIPTION })
    expect(directs[0]!.sharer.closeCode).toBe(1000)
    await hub.dispose()
    expect(directs[1]!.sharer.closeCode).toBe(1000)
  })
})
