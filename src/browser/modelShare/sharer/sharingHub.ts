/**
 * Contract: the sharer's connection hub (F-47). `acceptLeg` takes one paired
 * relay connection, runs the encrypted channel over it, and then either
 * redeems an invite on it or serves it as a credential's connection. A computer
 * has one through the relay and, once their app asked for it over that one,
 * one that is direct; a second one of a kind replaces the first. `change` applies one change from
 * `people.ts` and makes it hold at once for everyone connected. Model requests
 * are served by `shareRequests.ts`.
 *
 * Security: this is a second `ConnectionHub` with a registry and a broker of
 * its own, so a consumer can reach `modelShare.*`, `modelShare/offer` and what
 * is for their connection alone, and nothing else of the runtime. Who a connection belongs to is what its channel
 * proved, never what its `hello` says.
 */
import type { ModelSpeed } from '../../../models/usage/modelSpeed'
import { CapabilityRegistry } from '../../runtimeHub/CapabilityRegistry'
import { ConnectionHub, type ConnectionHandle } from '../../runtimeHub/ConnectionHub'
import { TopicBroker } from '../../runtimeHub/TopicBroker'
import type { ShareHistory } from '../bill/history'
import type { RuntimeContext, TopicProvider } from '../../runtimeHub/types'
import { wireError } from '../../runtimeProtocol'
import { createWebSocketTransport, type SocketSurface } from '../../runtimeTransport'
import type { DeviceKey } from '../../deviceKey/deviceKey'
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { watchRelay } from '../relayBeat'
import { giveUpWhenAwaited, type DirectConnection } from '../direct/directSocket'
import { isAddressList, isDescription, type PeerAddress } from '../direct/peerWire'
import { MODE_REDEEM, acceptSharerChannel, type ChannelMode, type PeerSecret } from '../channel'
import { sha256 } from '../channel/handshake'
import {
  CLOSE_SHARE_REFUSED,
  MODEL_SHARE_CAPABILITY,
  MODEL_SHARE_DIRECT_ACTION,
  MODEL_SHARE_DIRECT_ADDRESSES_ACTION,
  MODEL_SHARE_FORGET_INFO_ACTION,
  MODEL_SHARE_RENEW_INFO_ACTION,
  MODEL_SHARE_LEAVE_ACTION,
  MODEL_SHARE_OFFER_TOPIC,
  modelShareReplyTopic,
  MODEL_SHARE_SIGN_ACTION,
  MODEL_SHARE_SPACE_ACTION,
  MODEL_SHARE_STREAM_CANCEL_ACTION,
  MODEL_SHARE_STREAM_RESUME_ACTION,
  MODEL_SHARE_STREAM_START_ACTION,
  readRedeemRequest,
  type ModelShareOfferSaid,
  type ModelShareOfferRow,
  type RedeemReply,
  type ShareRefusal,
} from '../wire'
import { REAL_USER_ISSUER, readUserStatement, type UserIssuer } from '../userStatement'
import {
  isAnswered,
  isOpen,
  knocksOf,
  forgetInfo,
  renewInfo,
  identify,
  leave,
  nextDeadline,
  redeemPlace,
  shareOf,
  standingOf,
  type Change,
  type ShareContext,
} from './people'
import { billsGone, type BillGone } from './ledger'
import type { KnockHashes } from './relayLink'
import { identityOf, personKeyOf, type ShareCredential, type ShareState } from './shareState'
import { createSharedModelView, withoutRemovedProviders, type ModelSource } from './sharedModels'
import { SHARE_REQUEST_LIMITS, createShareRequests, type ShareRequestLimits, type ShareRequestPorts, type ShareRequests } from './shareRequests'
import { randomBase64Url, type ShareStore } from './shareStore'
import { mayBeUsed } from '../sharingUse'
import { SPOT_HOLD_MS } from './limits'
import { endReply, fitSpots, mergeSpots, releaseSpots, takeSpot, type SpotRules, type SpotTable } from './spots'
import { MICROS_PER_UNIT, limitReached } from './spending'
import { hadOf } from '../space/balance'
import { accountOf } from '../space/ofShare'
import { NO_TRIALS, afterWrong, isShut, type DoorTrials } from '../space/join'
import type { KeptSpaces } from '../space/spaceFiles'
import { createSharedSpaces } from './sharedSpaces'

/**
 * Connections a minute that proved to be one person's, or to hold one invite,
 * which several people can. Only proven ones count, so that nobody can use up
 * what another person has left.
 */
const CONNECTIONS_PER_MINUTE = { credential: 10, invite: 60 }
/**
 * Connections a minute this computer's key signs for before anything is
 * proven: for one person, for one invite, and for all the ids together that
 * are neither. More than the limits above let through, so that they are what
 * someone who connects too often meets. Someone the relay lets through who knows
 * an id can use up what it has for as long as they go on; stopping them ends it.
 */
const SIGNED_PER_MINUTE = { credential: 30, invite: 120, unknown: 60 }
/** Somebody who connects is given the models as they were read this long ago. */
const MODELS_FRESH_MS = 1_000
/** How long a consumer that proved an invite has to say what it redeems. */
const REDEEM_TIMEOUT_MS = 10_000
/** The account service may be slow or gone, and the guest waits. */
const ACCOUNT_WAIT_MS = 5_000
/** Changes to the models this close together are read once. */
const MODELS_DELAY_MS = 250
/** Longest wait for a deadline: a machine that slept or changed its clock is noticed within this. */
const DEADLINE_WAIT_MAX_MS = 60 * 60_000
const CLOSE_NORMAL = 1000
const SOCKET_OPEN = 1

export type SharingHubDeps = {
  enforceBills?: boolean
  /** Where the lines of bills are kept with their slips; absent: nowhere. */
  history?: ShareHistory
  /** Where the items of its spaces are kept; absent: nowhere. */
  spaces?: KeptSpaces
  store: ShareStore
  runtimeVersion: string
  /** Milliseconds. */
  now?(): number
  log?(message: string): void
  /** What the relay should know of the knock values; called when it changed. */
  onKnocks?(hashes: KnockHashes): void
  models: ModelSource
  /** How fast the shared models answer here; absent: consumers are told nothing of it. */
  speeds?: {
    of(providerId: string, modelId: string): ModelSpeed | undefined
    /** Reads them again when due. */
    refresh(): Promise<void>
    onChange(listener: () => void): () => void
  }
  /** Where model requests go and are recorded. */
  send: ShareRequestPorts['send']
  record: ShareRequestPorts['record']
  requestLimits?: ShareRequestLimits
  /** Answers a direct connection somebody asks for; null when this runtime cannot hold one. */
  answerDirect?(offer: string): AnsweredDirect | null
  /** Whose statements of user ids count; the account service's unless said otherwise. */
  userIssuer?: UserIssuer
  redeemTimeoutMs?: number
  accountWaitMs?: number
  /** This computer's key did not sign, so somebody could not connect. */
  onSignFailed?(): void
  /** Something `sharerView` shows may have changed. */
  onChanged?(): void
}

/** A reply in progress. */
export type RunningReply = { credentialId: string; modelName: string }
export type RefusingProvider = { id: string; label: string }

export type SharingHub = {
  readonly registry: CapabilityRegistry
  readonly broker: TopicBroker
  acceptLeg(socket: SocketSurface): void
  state(): ShareState
  /** Applies `step`; a refused one changes nothing. Rejects when it holds but could not be saved. */
  change<T>(step: (state: ShareState, ctx: ShareContext) => Change<T>): Promise<Change<T>>
  /** A spot for one reply of a person; false means everyone is busy. */
  takeSpot(credentialId: string, reply: string, modelName: string): boolean
  endReply(credentialId: string, reply: string): void
  /** Every reply in progress, those of someone paused meanwhile too. */
  running(): readonly RunningReply[]
  /** The model a person's latest reply was from; null before the first since sharing started. */
  lastModel(credentialId: string): string | null
  /** The sharer's own providers whose last answer turned their account away. */
  refusing(): readonly RefusingProvider[]
  /** The models of one share as its people see them now. */
  offered(share: string): readonly ModelShareOfferRow[]
  /** Reads what the shared models can do again, and tells those connected when it changed. */
  refreshModels(): Promise<void>
  /** People with an open connection, or with one of that kind. */
  connected(way?: LegWay): readonly string[]
  /** How somebody is connected now, the direct way first; null: not at all. */
  wayOf(id: string): LegWay | null
  /** Closes every connection at once; resolves when the last change is saved, which is tried once more if it failed. */
  dispose(): Promise<void>
}

export type LegWay = 'relay' | 'direct'

/** What the hub needs of a direct connection somebody else began. */
export type AnsweredDirect = Pick<DirectConnection, 'socket' | 'description' | 'addAddresses' | 'moreAddresses' | 'isGathered'>
/** Unsent bytes of a connection beyond which nothing is pushed to it; far below where the broker drops events. */
const PUSH_BACKLOG_BYTES = 128 * 1024
type Leg = { id: string; way: LegWay; socket: SocketSurface; handle: ConnectionHandle; deviceKey: string }

/** Contract: the sharing hub's handlers get nothing of this machine; reading any of it is a mistake that throws. */
function closedContext(publish: RuntimeContext['publish'], connections: RuntimeContext['connections']): RuntimeContext {
  const nothing = (): never => {
    throw wireError('internal', 'model sharing has no access to this machine')
  }
  return {
    get fs() { return nothing() },
    get webUiBridge() { return nothing() },
    host: null,
    homeDir: '',
    publish,
    connections,
  }
}

export function createSharingHub(deps: SharingHubDeps): SharingHub {
  const { store } = deps
  const nowMs = deps.now ?? (() => Date.now())
  const nowSeconds = (): number => Math.floor(nowMs() / 1000)
  const log = deps.log ?? (() => {})
  const registry = new CapabilityRegistry()
  const broker = new TopicBroker({ log })

  /** Every channel not yet closed, so that turning sharing off closes those still in their handshake too. */
  const sockets = new Set<SocketSurface>()
  const legs = new Set<Leg>()
  const legsOf = (id: string): Leg[] => Array.from(legs).filter(leg => leg.id === id)
  /** Direct connections that did not come about yet, one for each person. */
  const reaching = new Map<string, AnsweredDirect>()
  const connections = new Map<string, number[]>()
  /** By share: people of one never take a spot of another. */
  const spots = new Map<string, SpotTable>()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let rereading: ReturnType<typeof setTimeout> | undefined
  let knocksSent: string | null = null
  let disposed = false
  const stopSpeeds = deps.speeds?.onChange(() => publishOffers())
  const replies = new Map<string, RunningReply>()
  const lastModels = new Map<string, string>()
  const refusing = new Map<string, RefusingProvider>()
  const changed = (): void => {
    if (!disposed) deps.onChanged?.()
  }
  const view = createSharedModelView(() => store.state, deps.models, model => deps.speeds?.of(model.providerId, model.modelId))
  /** A read found something else than before, and those connected have not been told. */
  let untold = false
  /** `at`: when it was over. */
  let lastRead: { at: number; done: Promise<void> } | null = null
  const readModels = (): Promise<void> => {
    // Not waited for: figures that arrive later are told of by `onChange`.
    void deps.speeds?.refresh()
    const read = { at: Infinity, done: view.refresh().then(isNew => void (untold ||= isNew)) }
    lastRead = read
    const over = (): void => void (read.at = nowMs())
    read.done.then(over, () => {
      if (lastRead === read) lastRead = null
    })
    return read.done
  }
  /** The same for somebody who connects: one read serves all who do at about the same time. */
  const readModelsFor = (peer: string | undefined): Promise<void> => {
    const credential = peer === undefined ? undefined : credentialOf(peer)
    if (!credential || standingOf(store.state, credential, nowSeconds()) !== 'usable') return Promise.resolve()
    return lastRead && nowMs() - lastRead.at < MODELS_FRESH_MS ? lastRead.done : readModels()
  }

  const credentialOf = (id: string): ShareCredential | undefined =>
    store.state.credentials.find(credential => credential.id === id)
  const context = (): ShareContext => ({ now: nowSeconds(), random: randomBase64Url })
  const spotRules = (share: string): SpotRules => ({ count: shareOf(store.state, share)?.spotCount ?? 0, holdMs: SPOT_HOLD_MS, now: nowMs() })

  // ---- the hub -----------------------------------------------------------------

  /** How long a reply is kept for a connection that ended, as the offer says it; 0: none is. */
  const resumeSeconds = Math.floor((deps.requestLimits ?? SHARE_REQUEST_LIMITS).holdMs / 1000)

  const offerFor = (peer: string | undefined): ModelShareOfferSaid | undefined => {
    const credential = peer === undefined ? undefined : credentialOf(peer)
    if (!credential) return undefined
    const standing = standingOf(store.state, credential, nowSeconds())
    const share = shareOf(store.state, credential.share)
    const account = accountOf(store.state, credential, nowMs())
    return {
      sharerName: store.state.sharerName,
      tier: hadOf(account) === credential.start * MICROS_PER_UNIT ? credential.tier : 'custom',
      sharingEnds: credential.sharingEnds,
      // The computer, the person, their share, its total limit reached, or no approval yet: which of them it is stays here.
      paused: credential.awaiting === true || credential.paused || credential.computerPaused || credential.billLost || !share || share.paused || limitReached(share),
      direct: store.state.direct && standing === 'usable',
      userKnown: credential.user !== null,
      ...(resumeSeconds > 0 ? { resumeSeconds } : {}),
      models: share ? view.offer(share) : [],
    }
  }

  /** The offer each connection has, as text. A new one gets its first with the snapshot. */
  const told = new Map<string, string>()
  const offerText = (peer: string | undefined): string => JSON.stringify(offerFor(peer) ?? null)
  /** Every message counts at the relay, and most changes here are none to those connected. */
  const publishOffers = (): void => {
    for (const { connectionId, peer } of hub.list()) {
      const text = offerText(peer)
      if (!told.has(connectionId) || told.get(connectionId) === text) continue
      if (broker.sendAgain(MODEL_SHARE_OFFER_TOPIC, connectionId)) told.set(connectionId, text)
    }
  }

  const offerTopic: TopicProvider = {
    matches: id => id === MODEL_SHARE_OFFER_TOPIC,
    authorize: (_id, conn) => conn.peer !== undefined,
    async *snapshot(_id, conn) {
      if (!told.has(conn.connectionId)) {
        await readModelsFor(conn.peer).catch(error => log(`[modelShare] reading the shared models failed: ${String(error)}`))
      }
      // It may have closed meanwhile, and nothing would take its entry away.
      if (hub.list().some(({ connectionId }) => connectionId === conn.connectionId)) told.set(conn.connectionId, offerText(conn.peer))
      yield { type: 'offer', payload: offerFor(conn.peer) ?? null }
    },
  }
  broker.registerProvider(offerTopic)
  broker.registerProvider({
    matches: id => id.startsWith(modelShareReplyTopic('')),
    // Security: a reply goes to the connection that asked for it, and to no other of any person.
    authorize: (id, conn) => conn.peer !== undefined && id === modelShareReplyTopic(conn.connectionId),
    async *snapshot(id, conn) {
      const leg = Array.from(legs).find(({ handle }) => handle.info()?.connectionId === conn.connectionId)
      const first = leg && await spaces.open(conn.connectionId, {
        credentialId: leg.id,
        way: leg.way,
        push: batch => void broker.publish(id, { space: batch }, { type: 'space' }),
      }).catch(error => {
        log(`[modelShare] beginning with a space failed: ${String(error)}`)
        // They connect again; without their balance they could use nothing.
        setTimeout(() => leg.socket.close(CLOSE_NORMAL), 0)
        return null
      })
      const isHere = hub.list().some(({ connectionId }) => connectionId === conn.connectionId)
      if (!first || !isHere) spaces.ended(conn.connectionId)
      // Empty is not the same as none, which a version that knows no spaces says.
      if (isHere) yield { type: 'space', payload: { space: first ?? [] } }
    },
  })

  /** A connection that was ended for a new place of the same person has no say in that place. */
  const isOn = (peer: string, connectionId: string): boolean =>
    legsOf(peer).some(leg => leg.handle.info()?.connectionId === connectionId)

  registry.registerCapability({
    cap: MODEL_SHARE_CAPABILITY,
    actions: {
      // Acts on the calling credential alone, so the lowest scope will do.
      [MODEL_SHARE_LEAVE_ACTION]: { scope: 'observe', stability: 'beta', guard: payload => payload == null },
      [MODEL_SHARE_FORGET_INFO_ACTION]: { scope: 'observe', stability: 'beta', guard: payload => payload == null },
      [MODEL_SHARE_RENEW_INFO_ACTION]: { scope: 'observe', stability: 'beta', guard: payload => typeof payload === 'object' && payload !== null },
      [MODEL_SHARE_DIRECT_ACTION]: { scope: 'observe', stability: 'beta', guard: payload => isDescription((payload as { offer?: unknown } | null)?.offer) },
      [MODEL_SHARE_DIRECT_ADDRESSES_ACTION]: {
        scope: 'observe', stability: 'beta',
        guard: payload => {
          const { addresses } = (payload ?? {}) as { addresses?: unknown }
          return addresses === null || isAddressList(addresses)
        },
      },
      // The credential decides what these may do, not the scope: every connection here has the lowest.
      [MODEL_SHARE_STREAM_START_ACTION]: { scope: 'observe', stability: 'beta' },
      [MODEL_SHARE_STREAM_CANCEL_ACTION]: { scope: 'observe', stability: 'beta' },
      [MODEL_SHARE_STREAM_RESUME_ACTION]: { scope: 'observe', stability: 'beta' },
      [MODEL_SHARE_SIGN_ACTION]: { scope: 'observe', stability: 'beta' },
      [MODEL_SHARE_SPACE_ACTION]: { scope: 'observe', stability: 'beta', guard: payload => Array.isArray((payload as { space?: unknown } | null)?.space) },
    },
    handle: async request => {
      const { peer } = request.conn
      if (peer !== undefined) {
        const caller = { connectionId: request.conn.connectionId, credentialId: peer, signal: request.signal }
        if (request.route.act === MODEL_SHARE_STREAM_START_ACTION) return requests.start(caller, request.payload)
        if (request.route.act === MODEL_SHARE_STREAM_CANCEL_ACTION) return requests.cancel(caller, request.payload)
        if (request.route.act === MODEL_SHARE_STREAM_RESUME_ACTION) return requests.resume(caller, request.payload)
        if (request.route.act === MODEL_SHARE_SIGN_ACTION) return requests.sign(caller, request.payload)
        if (request.route.act === MODEL_SHARE_SPACE_ACTION) return { space: await spaces.take(caller.connectionId, (request.payload as { space: unknown }).space) }
        if (request.route.act === MODEL_SHARE_DIRECT_ACTION) return answerDirect(peer, (request.payload as { offer: string }).offer)
        if (request.route.act === MODEL_SHARE_DIRECT_ADDRESSES_ACTION) {
          const { addresses } = request.payload as { addresses: PeerAddress[] | null }
          const made = reaching.get(peer)
          if (addresses === null) return { addresses: (await made?.moreAddresses()) ?? null }
          made?.addAddresses(addresses)
          return null
        }
        if (request.route.act === MODEL_SHARE_FORGET_INFO_ACTION) {
          // The answer is given once it is off the disk.
          await store.change(state => ({ state: forgetInfo(state, peer), value: null }))
          return null
        }
        if (request.route.act === MODEL_SHARE_RENEW_INFO_ACTION) {
          if (tooMany(`info ${peer}`, CONNECTIONS_PER_MINUTE.credential)) throw wireError('conflict', 'told too often')
          const told = request.payload as Record<string, unknown>
          await store.change(state => ({ state: isOn(peer, request.conn.connectionId) ? renewInfo(state, peer, told) : state, value: null }))
          return null
        }
      }
      if (request.route.act !== MODEL_SHARE_LEAVE_ACTION || peer === undefined) {
        throw wireError('unknown_route', `modelShare has no action '${request.route.act}'`)
      }
      try {
        await store.change(state => ({ state: isOn(peer, request.conn.connectionId) ? leave(state, nowSeconds(), peer) : state, value: null }))
      } finally {
        // After the answer, which goes out as soon as this handler is done.
        setTimeout(() => legsOf(peer).forEach(leg => leg.socket.close(CLOSE_NORMAL)), 0)
      }
      return null
    },
  })

  const hub: ConnectionHub = new ConnectionHub({
    registry,
    broker,
    context: closedContext((id, payload, opts) => broker.publish(id, payload, opts), () => hub.list()),
    runtimeVersion: deps.runtimeVersion,
    // Never sent: every connection here is attached as proven.
    bootstrap: () => undefined,
    now: nowMs,
    log,
    // Nobody pings through the relay: each end watches its own way there. A direct connection notices by itself that it is over.
    heartbeatTimeoutMs: Infinity,
    onConnectionClosed: info => {
      told.delete(info.connectionId)
      spaces.ended(info.connectionId)
      requests.connectionEnded(info.connectionId)
      broker.dropTopic(modelShareReplyTopic(info.connectionId))
    },
  })

  // ---- what a change means for those connected -----------------------------------

  const refuse = (socket: SocketSurface, refusal: ShareRefusal): void => socket.close(CLOSE_SHARE_REFUSED, refusal)

  const endAccess = (id: string, refusal: 'revoked' | 'expired'): void => {
    // After the answer to the request that found it.
    setTimeout(() => {
      for (const leg of legsOf(id)) {
        legs.delete(leg)
        refuse(leg.socket, refusal)
      }
    }, 0)
  }

  const takeSpotFor = (credentialId: string, reply: string, modelName: string): boolean => {
    const credential = credentialOf(credentialId)
    if (!credential || standingOf(store.state, credential, nowSeconds()) !== 'usable') return false
    const { share } = credential
    const taken = takeSpot(spots.get(share) ?? [], spotRules(share), personKeyOf(credential), reply)
    if (!taken) return false
    spots.set(share, taken)
    replies.set(reply, { credentialId, modelName })
    lastModels.set(credentialId, modelName)
    changed()
    return true
  }
  const endReplyOf = (credentialId: string, reply: string): void => {
    const credential = credentialOf(credentialId)
    const table = credential && spots.get(credential.share)
    if (credential && table) {
      spots.set(credential.share, fitSpots(endReply(table, nowMs(), personKeyOf(credential), reply), spotRules(credential.share)))
    }
    replies.delete(reply)
    changed()
  }

  const providerAnswered = (provider: RefusingProvider, refused: boolean): void => {
    if (refusing.has(provider.id) === refused) return
    if (refused) refusing.set(provider.id, provider)
    else refusing.delete(provider.id)
    changed()
  }

  /** The user id that `statement` proves for this key, or null; whatever is wrong with it is only logged. */
  const userIdOf = async (statement: string, deviceKey: string): Promise<string | null> => {
    const userId = await readUserStatement(statement, deps.userIssuer ?? REAL_USER_ISSUER, deviceKey, nowSeconds()).catch(() => null)
    if (userId === null) log('[modelShare] a statement of a user id did not check out')
    return userId
  }
  const identifyCaller = async (credentialId: string, statement: string): Promise<void> => {
    const deviceKey = credentialOf(credentialId)?.deviceKey
    const userId = deviceKey ? await userIdOf(statement, deviceKey) : null
    // Another computer may have taken the place while that was checked.
    if (userId === null || disposed || credentialOf(credentialId)?.deviceKey !== deviceKey) return
    await store.change(state => ({ state: identify(state, context(), credentialId, userId), value: null }))
      .catch(error => log(`[modelShare] saving a user id failed: ${String(error)}`))
  }

  const requests: ShareRequests = createShareRequests({
    state: () => store.state,
    credential: credentialOf,
    saidOf: id => spaces.saidOf(id),
    apply: step => store.change(state => ({ state: step(state), value: undefined })),
    keep: step => {
      const saved = store.keep(step)
      changed()
      return saved
    },
    identify: identifyCaller,
    fingerprint: store.key.fingerprint,
    ...(deps.history ? { history: deps.history } : {}),
    models: deps.models,
    send: deps.send,
    record: deps.record,
    takeSpot: takeSpotFor,
    endReply: endReplyOf,
    providerAnswered,
    replyPath: connectionId => {
      const topic = modelShareReplyTopic(connectionId)
      const leg = Array.from(legs).find(({ handle }) => handle.info()?.connectionId === connectionId)
      if (!leg || !broker.subscribersOf(topic).includes(connectionId)) return null
      return {
        relayed: leg.way === 'relay',
        isBehind: () => leg.socket.bufferedAmount > PUSH_BACKLOG_BYTES || broker.isHolding(topic, connectionId),
        push: part => void broker.publish(topic, part),
      }
    },
    endAccess,
    now: nowMs,
    log,
    ...(deps.enforceBills !== undefined ? { enforceBills: deps.enforceBills } : {}),
  }, deps.requestLimits)

  const mayBeDirect = (id: string): boolean => {
    const credential = credentialOf(id)
    return store.state.direct && !!credential && standingOf(store.state, credential, nowSeconds()) === 'usable'
  }

  const settleLegs = (): void => {
    const now = nowSeconds()
    for (const leg of Array.from(legs)) {
      const credential = credentialOf(leg.id)
      // The `leave` action closes the connection itself, once it has answered.
      if (credential?.status === 'left') continue
      // A replaced computer is told the same as a revoked person: its access is over.
      const standing = credential && credential.deviceKey === leg.deviceKey ? standingOf(store.state, credential, now) : 'revoked'
      if (standing === 'revoked' || standing === 'expired') {
        legs.delete(leg)
        refuse(leg.socket, standing)
      } else if (leg.way === 'direct' && !store.state.direct) {
        // A reply it carried is asked for again, through the relay.
        leg.socket.close(CLOSE_NORMAL)
      }
    }
    // One being set up would still give out addresses of this computer.
    for (const [id, made] of Array.from(reaching)) if (!mayBeDirect(id)) made.socket.close(CLOSE_NORMAL)
  }

  const settleSpots = (): void => {
    const now = nowSeconds()
    const usable = new Set(
      store.state.credentials.filter(credential => standingOf(store.state, credential, now) === 'usable').map(personKeyOf),
    )
    const people = new Map(store.state.credentials.map(credential => [identityOf(credential), personKeyOf(credential)]))
    for (const [share, table] of spots) {
      const left = fitSpots(releaseSpots(mergeSpots(table, person => people.get(person) ?? person), identity => usable.has(identity)), spotRules(share))
      if (left.length > 0) spots.set(share, left)
      else spots.delete(share)
    }
  }

  const publishKnocks = async (): Promise<void> => {
    const { admit, paused } = knocksOf(store.state, nowSeconds())
    const key = `${admit.join()};${paused.join()}`
    if (key === knocksSent) return
    knocksSent = key
    const hashed = (knocks: string[]): Promise<string[]> =>
      Promise.all(knocks.map(async knock => base64UrlEncode(await sha256(base64UrlDecode(knock)!))))
    const hashes = { admit: await hashed(admit), paused: await hashed(paused) }
    // A later change may have finished hashing first.
    if (!disposed && knocksSent === key) deps.onKnocks?.(hashes)
  }

  const armDeadline = (): void => {
    clearTimeout(deadline)
    const next = nextDeadline(store.state, nowSeconds())
    if (next === null) return
    deadline = setTimeout(settle, Math.min(Math.max(next * 1000 - nowMs(), 0), DEADLINE_WAIT_MAX_MS))
  }

  function settle(): void {
    if (disposed) return
    settleLegs()
    settleSpots()
    requests.peopleChanged()
    void deps.speeds?.refresh()
    publishOffers()
    spaces.tell()
    publishKnocks().catch(error => log(`[modelShare] hashing knock values failed: ${String(error)}`))
    armDeadline()
    changed()
  }

  // ---- one connection ------------------------------------------------------------

  const tooMany = (key: string, perMinute: number): boolean => {
    const since = nowMs() - 60_000
    const recent = (connections.get(key) ?? []).filter(at => at > since)
    if (recent.length >= perMinute) return true
    connections.set(key, [...recent, nowMs()])
    return false
  }

  /** What a change to the people left of bills without their slips. In the turn of the change: it holds in memory even when it cannot be saved. */
  const keepGone = (gone: readonly BillGone[]): void => {
    for (const { credentialId, consumer, ledger } of gone) requests.gaveUp(credentialId, consumer, ledger)
  }

  /** `code` and `deviceKey`: the redeem code and the key that were proven. */
  const redeemOn = (socket: SocketSurface, inviteId: string, code: string | null, deviceKey: string): void => {
    const timer = setTimeout(() => socket.close(CLOSE_NORMAL), deps.redeemTimeoutMs ?? REDEEM_TIMEOUT_MS)
    const redeem = async (data: unknown): Promise<RedeemReply> => {
      const request = readRedeemRequest(data)
      if (!request || disposed) return { ok: false, refusal: 'invite_invalid' }
      // Security: a computer that was revoked elsewhere lets nobody in. Without an answer it does as before.
      let late: ReturnType<typeof setTimeout> | undefined
      const isWaitOver = new Promise<true>(resolve => (late = setTimeout(() => resolve(true), deps.accountWaitMs ?? ACCOUNT_WAIT_MS)))
      const isStanding = await Promise.race([mayBeUsed(), isWaitOver]).finally(() => clearTimeout(late))
      // Its shares pause: the guest may ask again later.
      if (!isStanding || disposed) return { ok: false, refusal: 'busy' }
      const userId = request.user === undefined ? null : await userIdOf(request.user, deviceKey)
      if (disposed) return { ok: false, refusal: 'invite_invalid' }
      const over: Leg[] = []
      let gone: BillGone[] = []
      const saved = store.change(state => {
        // The link may have been replaced since.
        const isCurrent = state.invites.some(invite => invite.id === inviteId && invite.redeemCode === code)
        if (!isCurrent) return { state, value: { ok: false as const, refusal: 'invite_invalid' as const } }
        const outcome = redeemPlace(state, context(), inviteId, deviceKey, request, userId)
        // Who redeems again holds no place on their side: a "leave" still under way on an old connection must not end this one.
        // Taken out here, before the change reaches those connected, and closed below, outside of it.
        const before = new Set(state.credentials.filter(one => one.inviteId === inviteId).map(({ id }) => id))
        for (const leg of outcome.value.ok ? Array.from(legs) : []) {
          if (leg.deviceKey === deviceKey && before.has(leg.id) && legs.delete(leg)) over.push(leg)
        }
        gone = billsGone(state, outcome.state)
        return outcome
      })
      for (const leg of over) leg.socket.close(CLOSE_NORMAL)
      keepGone(gone)
      const redeemed = await saved
      if (!redeemed.ok) return redeemed
      const { id, knock } = redeemed.credential
      return { ok: true, credentialId: id, knock: knock! }
    }
    const onMessage = (event: MessageEvent): void => {
      socket.removeEventListener('message', onMessage)
      clearTimeout(timer)
      redeem(event.data).then(
        reply => {
          socket.send(JSON.stringify(reply))
          socket.close(CLOSE_NORMAL)
        },
        error => {
          // Not saved: no answer is given, and the consumer asks again.
          log(`[modelShare] saving a redeemed place failed: ${String(error)}`)
          socket.close(CLOSE_NORMAL)
        },
      )
    }
    socket.addEventListener('message', onMessage)
    socket.addEventListener('close', () => clearTimeout(timer))
  }

  const serve = (socket: SocketSurface, id: string, provenKey: string, way: LegWay): void => {
    const credential = credentialOf(id)
    // The state may have changed while the handshake ran.
    if (!credential || credential.deviceKey === null || credential.deviceKey !== provenKey) {
      refuse(socket, 'revoked')
      return
    }
    const standing = standingOf(store.state, credential, nowSeconds())
    if (standing === 'revoked' || standing === 'expired') {
      refuse(socket, standing)
      return
    }
    if (way === 'direct' && !store.state.direct) {
      socket.close(CLOSE_NORMAL)
      return
    }
    legsOf(id).find(leg => leg.way === way)?.handle.close('replaced')
    const handle = hub.attach(createWebSocketTransport(socket, { binaryEncoding: 'native' }), {
      proven: { peer: id, scope: { mode: 'observe', sessions: [] } },
    })
    const leg: Leg = { id, way, socket, handle, deviceKey: provenKey }
    legs.add(leg)
    changed()
    socket.addEventListener('close', () => {
      legs.delete(leg)
      changed()
    })
  }

  const key: DeviceKey = {
    ...store.key,
    sign: (purpose, message) => store.key.sign(purpose, message).catch((error: unknown) => {
      log(`[modelShare] this computer's key did not sign: ${String(error)}`)
      deps.onSignFailed?.()
      throw error
    }),
  }

  /** Wrong codes at each invite, in a row. */
  const trials = new Map<string, DoorTrials>()
  /** Security: a password can be guessed, a code from a link cannot. */
  const isDoorShut = (inviteId: string): boolean =>
    shareOf(store.state, inviteId)?.space.join === 'password' && isShut(trials.get(inviteId) ?? NO_TRIALS, nowMs())
  const spaces = createSharedSpaces({ state: () => store.state, key, now: nowMs, log, ...(deps.spaces ? { kept: deps.spaces } : {}) })

  /** `only`: the person a direct connection was made for; nobody else is let in on it. */
  const acceptLeg = (under: SocketSurface, only?: string): void => {
    if (disposed) {
      under.close(CLOSE_NORMAL)
      return
    }
    /** The redeem code the proof was checked against. */
    let checkedCode: string | null = null
    let isCrowded = false
    const lookup = (mode: ChannelMode, rawId: Uint8Array): PeerSecret | null => {
      const secret = secretOf(mode, rawId)
      const kind = !secret ? 'unknown' : mode === MODE_REDEEM ? 'invite' : 'credential'
      isCrowded = tooMany(secret ? `signed ${base64UrlEncode(rawId)}` : 'signed unknown', SIGNED_PER_MINUTE[kind])
      return secret
    }
    const secretOf = (mode: ChannelMode, rawId: Uint8Array): PeerSecret | null => {
      const id = base64UrlEncode(rawId)
      const now = nowSeconds()
      if (only !== undefined && (mode === MODE_REDEEM || id !== only)) return null
      if (mode === MODE_REDEEM) {
        const invite = store.state.invites.find(row => row.id === id)
        if (!invite || !isOpen(invite, now)) return null
        if (isDoorShut(id)) return null
        checkedCode = invite.redeemCode
        return { kind: 'redeemCode', code: base64UrlDecode(checkedCode)! }
      }
      const credential = credentialOf(id)
      if (!credential || !isAnswered(credential, now)) return null
      return { kind: 'deviceKey', publicKey: base64UrlDecode(credential.deviceKey!)! }
    }
    const { socket, handshake } = acceptSharerChannel(under, {
      isShut: rawId => isDoorShut(base64UrlEncode(rawId)),
      onWrongCode: rawId => {
        const id = base64UrlEncode(rawId)
        if (store.state.invites.some(invite => invite.id === id)) trials.set(id, afterWrong(trials.get(id) ?? NO_TRIALS, nowMs()))
      },
      key: {
        ...key,
        sign: (purpose, message) => (isCrowded ? Promise.reject(new Error('too many connections at once')) : key.sign(purpose, message)),
      },
      lookup,
    })
    sockets.add(socket)
    socket.addEventListener('close', () => sockets.delete(socket))
    const isServing = (): boolean => {
      const connectionId = Array.from(legs).find(leg => leg.socket === socket)?.handle.info()?.connectionId
      return connectionId !== undefined && requests.isServing(connectionId)
    }
    if (only === undefined) watchRelay(under, isServing)
    else giveUpWhenAwaited(under, isServing)
    handshake.then(
      peer => {
        // A closed socket fires no more `close`, so nothing would take its leg away.
        if (socket.readyState !== SOCKET_OPEN) return
        const id = base64UrlEncode(peer.id)
        const isInvite = peer.mode === MODE_REDEEM
        if (tooMany(id, CONNECTIONS_PER_MINUTE[isInvite ? 'invite' : 'credential'])) return socket.close(CLOSE_NORMAL)
        const deviceKey = base64UrlEncode(peer.publicKey)
        if (isInvite) trials.delete(id)
        if (isInvite) redeemOn(socket, id, checkedCode, deviceKey)
        else serve(socket, id, deviceKey, only === undefined ? 'relay' : 'direct')
      },
      () => undefined,
    )
  }

  const answerDirect = async (id: string, offer: string): Promise<{ answer: string; more: boolean } | { off: true }> => {
    if (!mayBeDirect(id) || disposed || tooMany(`direct ${id}`, CONNECTIONS_PER_MINUTE.credential)) return { off: true }
    const made = deps.answerDirect?.(offer)
    if (!made) return { off: true }
    const { socket } = made
    reaching.get(id)?.socket.close(CLOSE_NORMAL)
    reaching.set(id, made)
    const settled = (): void => {
      if (reaching.get(id) === made) reaching.delete(id)
    }
    socket.addEventListener('close', settled)
    socket.addEventListener('open', () => {
      settled()
      if (store.state.direct) acceptLeg(socket, id)
      else socket.close(CLOSE_NORMAL)
    })
    return made.description.then(answer => ({ answer, more: !made.isGathered() }), () => ({ off: true }))
  }

  const dropRemovedProviders = (): void => {
    // A key may have been put right: the next answer tells.
    refusing.clear()
    changed()
    store.change(state => ({ state: withoutRemovedProviders(state, deps.models), value: null }))
      .catch(error => log(`[modelShare] saving after a provider was removed failed: ${String(error)}`))
  }

  store.onChange = settle
  settle()
  const forgetProviders = deps.models.onProvidersChanged(dropRemovedProviders)
  dropRemovedProviders()

  const refreshModels = async (): Promise<void> => {
    await readModels()
    if (!untold || disposed) return
    untold = false
    publishOffers()
    changed()
  }
  // A router lists a guessed window until it knows its members, so what was read first may be wrong.
  const forgetModels = deps.models.onModelsChanged(() => {
    rereading ??= setTimeout(() => {
      rereading = undefined
      refreshModels().catch(error => log(`[modelShare] reading the shared models failed: ${String(error)}`))
    }, MODELS_DELAY_MS)
  })

  return {
    registry,
    broker,
    acceptLeg: socket => acceptLeg(socket),
    state: () => store.state,
    async change(step) {
      // An action may still have been at work when sharing was turned off; the store may be another half's by now.
      if (disposed) throw wireError('conflict', 'model sharing is not running')
      let gone: BillGone[] = []
      const saved = store.change(state => {
        const outcome = step(state, context())
        // Another computer in someone's place begins a bill of its own.
        gone = outcome.ok ? billsGone(state, outcome.state) : []
        return { state: outcome.ok ? outcome.state : state, value: outcome }
      })
      keepGone(gone)
      return saved
    },
    takeSpot: takeSpotFor,
    endReply: endReplyOf,
    offered: share => {
      const rules = shareOf(store.state, share)
      return rules ? view.offer(rules) : []
    },
    refreshModels,
    running: () => Array.from(replies.values()),
    lastModel: id => lastModels.get(id) ?? null,
    refusing: () => Array.from(refusing.values()),
    connected: way => Array.from(new Set(Array.from(legs).filter(leg => way === undefined || leg.way === way).map(leg => leg.id))),
    wayOf: id => {
      const ways = Array.from(legs).filter(leg => leg.id === id).map(leg => leg.way)
      return ways.includes('direct') ? 'direct' : (ways[0] ?? null)
    },
    dispose() {
      if (disposed) return store.flush()
      disposed = true
      stopSpeeds?.()
      clearTimeout(deadline)
      clearTimeout(rereading)
      forgetProviders()
      forgetModels()
      store.onChange = null
      hub.dispose()
      for (const socket of [...sockets, ...Array.from(reaching.values(), made => made.socket)]) socket.close(CLOSE_NORMAL)
      legs.clear()
      // What the cut replies cost is counted before the last save.
      return requests.dispose().then(async () => {
        spots.clear()
        await spaces.dispose()
        return store.flush()
      })
    },
  }
}
