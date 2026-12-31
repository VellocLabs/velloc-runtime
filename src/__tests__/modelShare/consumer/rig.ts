import { vi } from 'vitest'

import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import { SharedProviderStore } from '../../../browser/modelShare/consumer/sharedProviders'
import { createSharedProvidersService, type SharedProvidersPorts } from '../../../browser/modelShare/consumer/sharedProvidersService'
import { createShare, type ShareDraft } from '../../../browser/modelShare/sharer/people'
import { createSharingHub, type SharingHub, type SharingHubDeps } from '../../../browser/modelShare/sharer/sharingHub'
import { inviteLinks } from '../../../browser/modelShare/sharer/sharingActions'
import type { ShareInvite } from '../../../browser/modelShare/sharer/shareState'
import { SHARE_REQUEST_LIMITS, type ShareRequestLimits } from '../../../browser/modelShare/sharer/shareRequests'
import { ShareStore } from '../../../browser/modelShare/sharer/shareStore'
import type { SocketSurface } from '../../../browser/runtimeTransport'
import { memoryDeviceKeys, type MemoryDeviceKeys } from '../../deviceKey/memoryKeys'
import { Link } from '../channel/harness'
import { NOW, draft, facts, fakeProvider, memoryFiles, sharedModel, sourceOf, type FakeProvider, type MemoryFiles } from '../sharer/fixtures'

export const RELAY_BASE = 'wss://relay.test'
export const MODEL_ROW = base64UrlEncode(new Uint8Array(16).fill(9))

/** A relay that pairs a consumer with the sharer's hub while the sharer is there. */
export type FakeRelay = {
  createSocket(url: string): SocketSurface
  up: boolean
  sharerThere: boolean
  /** Knock values the sharer named as paused. */
  paused: Set<string>
  urls: string[]
  knocks: string[]
  links: Link[]
  /** What it says of where a consumer that asks connects from. */
  where: { ip: string; country?: string }
  /** Links whose consumer asked for that. */
  asked: number
  /** Runs on each new link before the sharer gets it. */
  onLink: ((link: Link) => void) | null
}

export function fakeRelay(hub: () => SharingHub): FakeRelay {
  const relay: FakeRelay = {
    up: true,
    sharerThere: true,
    paused: new Set(),
    urls: [],
    knocks: [],
    links: [],
    where: { ip: '203.0.113.7', country: 'NZ' },
    asked: 0,
    onLink: null,
    createSocket(url) {
      relay.urls.push(url)
      const link = new Link()
      relay.links.push(link)
      link.consumer.readyState = 0
      relay.onLink?.(link)
      const inner = link.tamper
      link.tamper = (from, message, index) => {
        if (from === 'sharer' && message === 'ping') {
          link.inject('sharer', 'pong')
          return []
        }
        if (from === 'sharer' || typeof message !== 'string') return inner ? inner(from, message, index) : [message]
        if (message === 'ping') {
          link.inject('consumer', 'pong')
          return []
        }
        const said = (JSON.parse(message) as { t: string; value: string; where?: true })
        if (said?.t === 'knock') {
          relay.knocks.push(said.value)
          if (said.where) relay.asked += 1
          if (relay.paused.has(said.value)) queueMicrotask(() => link.consumer.arriveClose(4003))
          else if (relay.sharerThere) {
            hub().acceptLeg(link.sharer.surface)
            link.inject('consumer', JSON.stringify({ t: 'paired', ...(said.where ? { where: relay.where } : {}) }))
          } else queueMicrotask(() => link.consumer.arriveClose(4002))
        }
        return []
      }
      queueMicrotask(() => {
        if (!relay.up) return link.consumer.arriveClose(1006)
        link.consumer.readyState = 1
        link.consumer.fireOpen()
      })
      return link.consumer.surface
    },
  }
  return relay
}

export type SharerRig = {
  hub: SharingHub
  store: ShareStore
  provider: FakeProvider
  fingerprint: string
  clock: { ms: number }
  relay: FakeRelay
  invite(patch?: Partial<ShareDraft>): Promise<{ row: ShareInvite; link: string }>
  dispose(): Promise<void>
}

/** A person who shares one model, behind a relay. */
export async function sharerRig(limits: Partial<ShareRequestLimits> = {}, answerDirect?: SharingHubDeps['answerDirect'], enforceBills?: boolean, model: Parameters<typeof facts>[0] = {}, more: Pick<SharingHubDeps, 'userIssuer' | 'log' | 'history'> = {}): Promise<SharerRig> {
  const clock = { ms: NOW * 1000 }
  const provider = fakeProvider()
  const files = memoryFiles()
  const store = await ShareStore.open(() => files, memoryDeviceKeys())
  await store.change(state => ({ state: { ...state, sharerName: 'Sam' }, value: null }))
  const hub = createSharingHub({
    store,
    runtimeVersion: 'test',
    now: () => clock.ms,
    redeemTimeoutMs: 500,
    models: sourceOf(facts(model)),
    send: () => provider.via,
    record: () => undefined,
    ...(answerDirect ? { answerDirect } : {}),
    ...(enforceBills !== undefined ? { enforceBills } : {}),
    ...more,
    requestLimits: { ...SHARE_REQUEST_LIMITS, waitMs: 50, gatherMs: 1, relayedPartMs: 1, ...limits },
  })
  const { fingerprint } = store.key
  return {
    hub,
    store,
    provider,
    clock,
    fingerprint,
    relay: fakeRelay(() => hub),
    async invite(patch = {}) {
      const made = await hub.change((state, ctx) => createShare(state, ctx, draft(patch), [sharedModel({ row: MODEL_ROW })]))
      if (!made.ok) throw new Error(made.reason)
      return { row: made.value, link: (await inviteLinks(hub.state(), made.value, [], made.value.rules!.asks, fingerprint)).link }
    },
    dispose: async () => void (await hub.dispose()),
  }
}

export type ConsumerRig = {
  service: ReturnType<typeof createSharedProvidersService>
  store: SharedProviderStore
  files: MemoryFiles
  entries: Map<string, string>
  /** This person's computer. */
  keys: MemoryDeviceKeys
}

/** The person who uses it, with settings that are a map. */
export async function consumerRig(sharer: SharerRig, patch: Partial<SharedProvidersPorts> = {}): Promise<ConsumerRig> {
  const files = memoryFiles()
  const store = await SharedProviderStore.open(files)
  const entries = new Map<string, string>()
  const keys = memoryDeviceKeys()
  const service = createSharedProvidersService({
    store,
    keys,
    relay: { base: RELAY_BASE, createSocket: url => sharer.relay.createSocket(url) },
    entries: () => entries,
    writeEntry: async (id, name) => void entries.set(id, name),
    onChange: () => undefined,
    now: () => sharer.clock.ms,
    timeouts: { openMs: 1000, pairMs: 1000, replyMs: 1000 },
    ...patch,
  })
  return { service, store, files, entries, keys }
}

const clockNow = Date.now.bind(Date)
let ahead = 0
/** Lets that much time pass on the clock alone; `vi.restoreAllMocks` ends it. */
export function later(ms: number): void {
  ahead = (vi.isMockFunction(Date.now) ? ahead : 0) + ms
  vi.spyOn(Date, 'now').mockImplementation(() => clockNow() + ahead)
}

/** Adds the sharer's provider and returns its id. */
export async function addShared(sharer: SharerRig, consumer: ConsumerRig, draftPatch: Partial<ShareDraft> = {}): Promise<string> {
  const { link } = await sharer.invite(draftPatch)
  const added = await consumer.service.add(link, 'Ada')
  if (!added.ok) throw new Error(added.refusal)
  return added.id
}
