/**
 * Contract: the sharer's connection hub (F-47). `acceptLeg` takes one paired
 * relay connection, runs the encrypted channel over it, and then either
 * redeems an invite on it or serves it as a credential's connection, one per
 * person: a second one replaces the first. `change` applies one change from
 * `people.ts` and makes it hold at once for everyone connected. Model requests
 * are served by `shareRequests.ts`.
 *
 * Security: this is a second `ConnectionHub` with a registry and a broker of
 * its own, so a consumer can reach `modelShare.*` and `modelShare/offer` and
 * nothing else of the runtime. Who a connection belongs to is what its channel
 * proved, never what its `hello` says.
 */
import { CapabilityRegistry } from '../../runtimeHub/CapabilityRegistry'
import { ConnectionHub, type ConnectionHandle } from '../../runtimeHub/ConnectionHub'
import { TopicBroker } from '../../runtimeHub/TopicBroker'
import type { RuntimeContext, TopicProvider } from '../../runtimeHub/types'
import { wireError } from '../../runtimeProtocol'
import { createWebSocketTransport, type SocketSurface } from '../../runtimeTransport'
import { base64UrlDecode, base64UrlEncode } from '../base64url'
import { MODE_REDEEM, acceptSharerChannel, type ChannelMode, type PeerSecret } from '../channel'
import { importVerifyKey, sha256 } from '../channel/handshake'
import {
  CLOSE_SHARE_REFUSED,
  MODEL_SHARE_CAPABILITY,
  MODEL_SHARE_LEAVE_ACTION,
  MODEL_SHARE_OFFER_TOPIC,
  MODEL_SHARE_STREAM_CANCEL_ACTION,
  MODEL_SHARE_STREAM_READ_ACTION,
  MODEL_SHARE_STREAM_START_ACTION,
  readRedeemRequest,
  type ModelShareOffer,
  type ModelShareOfferRow,
  type RedeemReply,
  type ShareRefusal,
} from '../wire'
import {
  admittedKnocks,
  isAnswered,
  isOpen,
  leave,
  nextDeadline,
  redeemPlace,
  standingOf,
  type Change,
  type ShareContext,
} from './people'
import { identityOf, type ShareCredential, type ShareState } from './shareState'
import { createSharedModelView, withoutRemovedProviders, type ModelSource } from './sharedModels'
import { createShareRequests, type ShareRequestLimits, type ShareRequestPorts, type ShareRequests } from './shareRequests'
import { randomBase64Url, type ShareStore } from './shareStore'
import { SPOT_HOLD_MS } from './limits'
import { endReply, fitSpots, nextHoldEnd, releaseSpots, spotsInUse, takeSpot, type SpotRules, type SpotTable } from './spots'
import { cumulativeReached, dayEndOf, usedPercentOf } from './spending'

/** Channel handshakes begun for one credential or invite in a minute, failed ones included. */
const HANDSHAKES_PER_MINUTE = 10
/** How long a consumer that proved an invite has to say what it redeems. */
const REDEEM_TIMEOUT_MS = 10_000
/** Longest wait for a deadline: a machine that slept or changed its clock is noticed within this. */
const DEADLINE_WAIT_MAX_MS = 60 * 60_000
const CLOSE_NORMAL = 1000
const SOCKET_OPEN = 1

export type SharingHubDeps = {
  store: ShareStore
  runtimeVersion: string
  /** Milliseconds. */
  now?(): number
  log?(message: string): void
  /** The hashes the relay should admit, base64url; called when the set changed. */
  onKnocks?(hashes: readonly string[]): void
  models: ModelSource
  /** Where model requests go and are recorded. */
  send: ShareRequestPorts['send']
  record: ShareRequestPorts['record']
  requestLimits?: ShareRequestLimits
  redeemTimeoutMs?: number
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
  spotsInUse(): number
  /** Epoch ms at which `spotsInUse` falls by itself, or null. */
  nextHoldEnd(): number | null
  /** Every reply in progress, those of someone paused meanwhile too. */
  running(): readonly RunningReply[]
  /** The sharer's own providers whose last answer turned their account away. */
  refusing(): readonly RefusingProvider[]
  /** The shared models as consumers see them now. */
  offered(): readonly ModelShareOfferRow[]
  /** Reads what the shared models can do again, and tells those connected when it changed. */
  refreshModels(): Promise<void>
  /** People with an open connection. */
  connected(): readonly string[]
  /** Closes every connection at once; resolves when the last change is saved, which is tried once more if it failed. */
  dispose(): Promise<void>
}

type Leg = { socket: SocketSurface; handle: ConnectionHandle; deviceKey: string }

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
  const legs = new Map<string, Leg>()
  const handshakes = new Map<string, number[]>()
  let spots: SpotTable = []
  let deadline: ReturnType<typeof setTimeout> | undefined
  let knocksSent: string | null = null
  let disposed = false
  const replies = new Map<string, RunningReply>()
  const refusing = new Map<string, RefusingProvider>()
  const changed = (): void => {
    if (!disposed) deps.onChanged?.()
  }
  const view = createSharedModelView(() => store.state, deps.models)

  const credentialOf = (id: string): ShareCredential | undefined =>
    store.state.credentials.find(credential => credential.id === id)
  const context = (): ShareContext => ({ now: nowSeconds(), random: randomBase64Url })
  const spotRules = (): SpotRules => ({ count: store.state.spotCount, holdMs: SPOT_HOLD_MS, now: nowMs() })

  // ---- the hub -----------------------------------------------------------------

  const offerFor = (peer: string | undefined): ModelShareOffer | undefined => {
    const credential = peer === undefined ? undefined : credentialOf(peer)
    if (!credential) return undefined
    const standing = standingOf(credential, nowSeconds())
    return {
      sharerName: store.state.sharerName,
      tier: credential.tier,
      dailyAllowance: credential.dailyAllowance,
      usedPercent: usedPercentOf(store.state, nowMs(), identityOf(credential), credential.dailyAllowance),
      resetsAt: Math.floor(dayEndOf(nowMs()) / 1000),
      sharingEnds: credential.sharingEnds,
      // Everyone is paused once the cumulative limit is reached; which of the two it is stays here.
      paused: credential.paused || cumulativeReached(store.state),
      awaitingApproval: standing === 'awaiting_approval',
      models: standing === 'awaiting_approval' ? [] : view.offer(),
    }
  }

  const offerTopic: TopicProvider = {
    matches: id => id === MODEL_SHARE_OFFER_TOPIC,
    authorize: (_id, conn) => conn.peer !== undefined,
    async *snapshot(_id, conn) {
      await view.refresh().catch(error => log(`[modelShare] reading the shared models failed: ${String(error)}`))
      yield { type: 'offer', payload: offerFor(conn.peer) ?? null }
    },
    // The published event only says that something changed; each subscriber gets its own view.
    project: (_id, conn) => offerFor(conn.peer),
  }
  broker.registerProvider(offerTopic)

  registry.registerCapability({
    cap: MODEL_SHARE_CAPABILITY,
    actions: {
      // Acts on the calling credential alone, so the lowest scope will do.
      [MODEL_SHARE_LEAVE_ACTION]: { scope: 'observe', stability: 'beta', guard: payload => payload == null },
      // The credential decides what these may do, not the scope: every connection here has the lowest.
      [MODEL_SHARE_STREAM_START_ACTION]: { scope: 'observe', stability: 'beta' },
      [MODEL_SHARE_STREAM_READ_ACTION]: { scope: 'observe', stability: 'beta' },
      [MODEL_SHARE_STREAM_CANCEL_ACTION]: { scope: 'observe', stability: 'beta' },
    },
    handle: async request => {
      const { peer } = request.conn
      if (peer !== undefined) {
        const caller = { connectionId: request.conn.connectionId, credentialId: peer, signal: request.signal }
        if (request.route.act === MODEL_SHARE_STREAM_START_ACTION) return requests.start(caller, request.payload)
        if (request.route.act === MODEL_SHARE_STREAM_READ_ACTION) return requests.read(caller, request.payload)
        if (request.route.act === MODEL_SHARE_STREAM_CANCEL_ACTION) return requests.cancel(caller, request.payload)
      }
      if (request.route.act !== MODEL_SHARE_LEAVE_ACTION || peer === undefined) {
        throw wireError('unknown_route', `modelShare has no action '${request.route.act}'`)
      }
      try {
        await store.change(state => ({ state: leave(state, nowSeconds(), peer), value: null }))
      } finally {
        // After the answer, which goes out as soon as this handler is done.
        setTimeout(() => legs.get(peer)?.socket.close(CLOSE_NORMAL), 0)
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
    onConnectionClosed: info => requests.connectionEnded(info.connectionId),
  })

  // ---- what a change means for those connected -----------------------------------

  const refuse = (socket: SocketSurface, refusal: ShareRefusal): void => socket.close(CLOSE_SHARE_REFUSED, refusal)

  const endAccess = (id: string, refusal: 'revoked' | 'expired'): void => {
    // After the answer to the request that found it.
    setTimeout(() => {
      const leg = legs.get(id)
      if (!leg) return
      legs.delete(id)
      refuse(leg.socket, refusal)
    }, 0)
  }

  const takeSpotFor = (credentialId: string, reply: string, modelName: string): boolean => {
    const credential = credentialOf(credentialId)
    if (!credential || standingOf(credential, nowSeconds()) !== 'usable') return false
    const taken = takeSpot(spots, spotRules(), identityOf(credential), reply)
    if (!taken) return false
    spots = taken
    replies.set(reply, { credentialId, modelName })
    changed()
    return true
  }
  const endReplyOf = (credentialId: string, reply: string): void => {
    spots = fitSpots(endReply(spots, nowMs(), identityOf({ id: credentialId, kind: 'invite' }), reply), spotRules())
    replies.delete(reply)
    changed()
  }

  const providerAnswered = (provider: RefusingProvider, refused: boolean): void => {
    if (refusing.has(provider.id) === refused) return
    if (refused) refusing.set(provider.id, provider)
    else refusing.delete(provider.id)
    changed()
  }

  const requests: ShareRequests = createShareRequests({
    state: () => store.state,
    credential: credentialOf,
    apply: step => store.change(state => ({ state: step(state), value: undefined })),
    models: deps.models,
    send: deps.send,
    record: deps.record,
    takeSpot: takeSpotFor,
    endReply: endReplyOf,
    providerAnswered,
    endAccess,
    now: nowMs,
    log,
  }, deps.requestLimits)

  const settleLegs = (): void => {
    const now = nowSeconds()
    for (const [id, leg] of Array.from(legs)) {
      const credential = credentialOf(id)
      // The `leave` action closes the connection itself, once it has answered.
      if (credential?.status === 'left') continue
      // A replaced computer is told the same as a revoked person: its access is over.
      const standing = credential && credential.deviceKey === leg.deviceKey ? standingOf(credential, now) : 'revoked'
      if (standing === 'revoked' || standing === 'expired') {
        legs.delete(id)
        refuse(leg.socket, standing)
      }
    }
  }

  const settleSpots = (): void => {
    const now = nowSeconds()
    const usable = new Set(
      store.state.credentials.filter(credential => standingOf(credential, now) === 'usable').map(identityOf),
    )
    spots = fitSpots(releaseSpots(spots, identity => usable.has(identity)), spotRules())
  }

  const publishKnocks = async (): Promise<void> => {
    const knocks = admittedKnocks(store.state, nowSeconds())
    const key = knocks.join()
    if (key === knocksSent) return
    knocksSent = key
    const hashes = await Promise.all(knocks.map(async knock => base64UrlEncode(await sha256(base64UrlDecode(knock)!))))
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
    broker.publish(MODEL_SHARE_OFFER_TOPIC, {}, { type: 'offer' })
    publishKnocks().catch(error => log(`[modelShare] hashing knock values failed: ${String(error)}`))
    armDeadline()
    changed()
  }

  // ---- one connection ------------------------------------------------------------

  const tooManyHandshakes = (key: string): boolean => {
    const since = nowMs() - 60_000
    const recent = (handshakes.get(key) ?? []).filter(at => at > since)
    if (recent.length < HANDSHAKES_PER_MINUTE) recent.push(nowMs())
    else return true
    handshakes.set(key, recent)
    return false
  }

  const redeemOn = (socket: SocketSurface, inviteId: string): void => {
    const timer = setTimeout(() => socket.close(CLOSE_NORMAL), deps.redeemTimeoutMs ?? REDEEM_TIMEOUT_MS)
    const redeem = async (data: unknown): Promise<RedeemReply> => {
      const request = readRedeemRequest(data)
      if (!request) return { ok: false, refusal: 'invite_invalid' }
      const isKey = await importVerifyKey(base64UrlDecode(request.deviceKey)!).then(() => true, () => false)
      if (!isKey || disposed) return { ok: false, refusal: 'invite_invalid' }
      const redeemed = await store.change(state => redeemPlace(state, context(), inviteId, request))
      if (!redeemed.ok) return redeemed
      const { id, knock, status } = redeemed.credential
      return { ok: true, credentialId: id, knock: knock!, awaitingApproval: status === 'awaiting' }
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

  const serve = (socket: SocketSurface, id: string, provenKey: string | null): void => {
    const credential = credentialOf(id)
    // The state may have changed while the handshake ran.
    if (!credential || credential.deviceKey === null || credential.deviceKey !== provenKey) {
      refuse(socket, 'revoked')
      return
    }
    const standing = standingOf(credential, nowSeconds())
    if (standing === 'revoked' || standing === 'expired') {
      refuse(socket, standing)
      return
    }
    legs.get(id)?.handle.close('replaced')
    const handle = hub.attach(createWebSocketTransport(socket, { binaryEncoding: 'native' }), {
      proven: { peer: id, scope: { mode: 'observe', sessions: [] } },
    })
    const leg: Leg = { socket, handle, deviceKey: provenKey }
    legs.set(id, leg)
    socket.addEventListener('close', () => {
      if (legs.get(id) === leg) legs.delete(id)
    })
  }

  const acceptLeg = (under: SocketSurface): void => {
    if (disposed) {
      under.close(CLOSE_NORMAL)
      return
    }
    /** The device key the proof was checked against. */
    let checkedKey: string | null = null
    const lookup = async (mode: ChannelMode, rawId: Uint8Array): Promise<PeerSecret | null> => {
      const id = base64UrlEncode(rawId)
      const now = nowSeconds()
      if (mode === MODE_REDEEM) {
        const invite = store.state.invites.find(row => row.id === id)
        if (!invite || !isOpen(invite, now) || tooManyHandshakes(id)) return null
        return { kind: 'redeemCode', code: base64UrlDecode(invite.redeemCode)! }
      }
      const credential = credentialOf(id)
      if (!credential || !isAnswered(credential, now) || tooManyHandshakes(id)) return null
      checkedKey = credential.deviceKey
      return { kind: 'deviceKey', publicKey: await importVerifyKey(base64UrlDecode(checkedKey!)!) }
    }
    const { socket, handshake } = acceptSharerChannel(under, { longTermKey: store.longTermKey, lookup })
    sockets.add(socket)
    socket.addEventListener('close', () => sockets.delete(socket))
    handshake.then(
      peer => {
        // A closed socket fires no more `close`, so nothing would take its leg away.
        if (socket.readyState !== SOCKET_OPEN) return
        const id = base64UrlEncode(peer.id)
        if (peer.mode === MODE_REDEEM) redeemOn(socket, id)
        else serve(socket, id, checkedKey)
      },
      () => undefined,
    )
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

  return {
    registry,
    broker,
    acceptLeg,
    state: () => store.state,
    change: step =>
      store.change(state => {
        const outcome = step(state, context())
        return { state: outcome.ok ? outcome.state : state, value: outcome }
      }),
    takeSpot: takeSpotFor,
    endReply: endReplyOf,
    offered: view.offer,
    async refreshModels() {
      if (!(await view.refresh())) return
      broker.publish(MODEL_SHARE_OFFER_TOPIC, {}, { type: 'offer' })
      changed()
    },
    spotsInUse: () => spotsInUse(spots, spotRules()),
    nextHoldEnd: () => nextHoldEnd(spots, spotRules()),
    running: () => Array.from(replies.values()),
    refusing: () => Array.from(refusing.values()),
    connected: () => Array.from(legs.keys()),
    dispose() {
      if (disposed) return store.flush()
      disposed = true
      clearTimeout(deadline)
      forgetProviders()
      store.onChange = null
      hub.dispose()
      for (const socket of Array.from(sockets)) socket.close(CLOSE_NORMAL)
      legs.clear()
      // What the cut replies cost is counted before the last save.
      return requests.dispose().then(() => {
        spots = []
        return store.flush()
      })
    },
  }
}
