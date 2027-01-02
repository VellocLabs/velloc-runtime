/**
 * Contract: the shared providers of this runtime (F-47): reading an invite,
 * adding, checking, replacing and removing one, and what the last check found.
 * A provider exists once it has both a record here and an entry in the
 * settings; `onChange` runs whenever either side or a record changed.
 * Connections are made when a check or a request needs one, and held to sharers
 * used lately: the relay's always, a direct one while the person is there. Each
 * try at it tells whether the sharer is reached, as a check does.
 *
 * Every place here is this computer's, by the one key it has. A record keeps
 * which key that was: with another one the place is gone.
 *
 * Security: a record is deleted only because this person removed the provider
 * or the sharer refused the invite, never on the word of the relay or because
 * a settings entry was not found. A record that `add` made and never got to
 * send anything with goes when the relay cannot be reached.
 */
import { wireError } from '../../runtimeProtocol'
import type { SocketSurface } from '../../runtimeTransport'
import type { SharedModelSource } from '../../../models/drivers/sharedModelStream'
import { SHARED_PROVIDER_ID_PREFIX } from '../../../config/sharedProviderId'
import { base64UrlEncode } from '../base64url'
import { isDisplayText, type ShareAsk } from '../invite/inviteBody'
import { readInvite, type Invite } from '../invite/inviteCode'
import {
  isComplete,
  MODEL_SHARE_FORGET_INFO_ACTION,
  MODEL_SHARE_LEAVE_ACTION,
  MODEL_SHARE_RENEW_INFO_ACTION,
  readShareInfo,
  SHARE_NAME_MAX,
  toldOf,
  whereFrom,
  type ModelShareOffer,
  type ShareDevice,
  type ShareRefusal,
  type ShareSystem,
} from '../wire'
import { DeviceKeyError, type DeviceKey, type DeviceKeys } from '../../deviceKey/deviceKey'
import { statusOfFailure, statusOfOffer, statusOfRedeemRefusal, type SharedFailure } from './failures'
import { redeemOver } from './redeem'
import { LinkError, dialSharer, type LinkFailure } from './relayDial'
import { createDialBudget, type DialBudget } from '../dialBudget'
import type { ReachDirectly } from '../direct/directSocket'
import type { LadderSteps } from './ladder'
import { createSharerConnection, type LinkWay, type SharerConnection } from './sharerConnection'
import { agreedPrices, type SharedProviderRecord, type SharedProviderStatus, type SharedProviderStore } from './sharedProviders'
import {
  isKeyFailure,
  needsAgreement,
  type AddOutcome,
  type CheckOutcome,
  type InvitePreview,
  type InviteRefusal,
  type KeyFailure,
} from './sharedProvidersState'
import { createRequestBases } from '../delta/requestBases'
import { createSharedSource } from './sharedSource'
import { NEW_BOOK } from './billBook'
import { createBillKeeper } from './billKeeper'
import { createInfoRenewal } from './infoRenewal'
import { createJoinedSpaces, type EnterSpace } from './joinedSpaces'
import type { KeptSpaces } from '../space/spaceFiles'
import type { ShareHistory } from '../bill/history'

export type SharedProvidersPorts = {
  store: SharedProviderStore
  keys: Pick<DeviceKeys, 'current' | 'obtain'>
  relay: { base: string; createSocket(url: string): SocketSurface }
  /** Kept by whoever starts one service after the other; a new one without it. */
  budget?: DialBudget
  /** The settings entries of shared providers, by id, with the name each has. */
  entries(): ReadonlyMap<string, string>
  writeEntry(id: string, displayName: string): Promise<void>
  onChange(): void
  /** The system of this computer. */
  system?(): ShareSystem | null
  /** An open direct connection, given how to exchange descriptions with the sharer; absent: this runtime cannot hold one. */
  openDirect?: () => ReachDirectly | null
  /**
   * The account service's statement of this computer's user id; null while the person is not signed in, or it has run out.
   * `renews`: one that has run out is renewed first, for as long as that may take.
   */
  userStatement?(renews?: boolean): Promise<string | null>
  /** This computer's device code. `codeFor` is asked only for a sharer who wants it and whom the person agreed to give it to. */
  device?: { available(): boolean; codeFor(sharerFingerprint: string): Promise<ShareDevice | null> }
  now?(): number
  enforceBills?: boolean
  /** Where the lines of bills are kept with their slips; absent: nowhere. */
  history?: ShareHistory
  /** Where the items of the spaces this computer is in are kept; absent: nowhere. */
  spaces?: KeptSpaces
  timeouts?: { openMs?: number; pairMs?: number; replyMs?: number; idleMs?: number; offerMs?: number; aliveMs?: number; directAnswerMs?: number; lookMs?: number; silentMs?: number; resumeAgainMs?: number; directSteps?: LadderSteps; dialSteps?: LadderSteps }
  /** Calls back when the network is back or the computer woke; returns how to stop that. */
  onReturn?(back: () => void): () => void
  /** The same when a page is there that can hold a direct connection. */
  onPageThere?(there: () => void): () => void
  /** Calls back whenever the person does something in the app; returns how to stop that. Absent: they are always there. */
  onPersonActive?(active: () => void): () => void
  log?(message: string): void
}

export type SharedProvidersService = {
  source: SharedModelSource
  /** The records that have a settings entry. */
  present(): SharedProviderRecord[]
  isChecking(id: string): boolean
  /** How this computer and the sharer's are connected now; null: not. */
  wayOf(id: string): LinkWay | null
  preview(text: string): Promise<InvitePreview>
  /**
   * `name`: what the person calls themselves to the sharer. `displayName`: what they call this provider.
   * `riskAccepted`: they agreed that replies may run tools here unasked, as `acceptAutoRun` records it.
   * `infoAgreed`: they agreed to tell what the invite asks for; without it one that `needsAgreement` is refused.
   * `direct`: the two computers may connect directly.
   */
  add(text: string, name?: string, displayName?: string, riskAccepted?: boolean, infoAgreed?: boolean, direct?: boolean): Promise<AddOutcome>
  /** `pressed`: the person asked for it by hand, and not only by opening a page. */
  check(id: string, pressed?: boolean): Promise<CheckOutcome>
  replaceInvite(id: string, text: string, name?: string, infoAgreed?: boolean): Promise<AddOutcome>
  /** The person agreed to run tools without being asked on this sharer's replies. */
  acceptAutoRun(id: string): Promise<void>
  /** Whether the two computers may connect directly. Turned off, a direct connection ends with what it carries. */
  setDirect(id: string, on: boolean): Promise<void>
  /** The person wants what the sharer was told deleted. The sharer hears it now, or the next time they are reached. */
  takeBackInfo(id: string): Promise<void>
  /** The person takes the figures of the sharer that this computer did not accept, and goes on. */
  acceptBill(id: string): void
  /** This person removed the provider. */
  removed(id: string): Promise<void>
  /** Resolves when the change to the list that runs now is through, as an invite being redeemed. */
  settled(): Promise<void>
  dispose(): void
}

type Redeemed = { ok: true; status: SharedProviderStatus } | { ok: false; failure: LinkFailure }
/** The room, knock value and so on of an invite, as a record holds them. */
type Place = Pick<SharedProviderRecord, 'room' | 'sharerFingerprint' | 'knock' | 'inviteId'> & { redeemCode: string }

const LEAVE_TIMEOUT_MS = 5_000
/** As long as a piece of a request may take: it can wait behind one, and a timeout ends the connection for both. */
const INFO_TIMEOUT_MS = 60_000
/** A connection is held to those whose models were used this recently. */
const KEEP_FOR_MS = 7 * 24 * 60 * 60_000
const USED_STEP_MS = 60 * 60_000
/** The browser keeps the computer awake while a direct connection is open, so none is held for a person who is away. */
const AWAY_MS = 10 * 60_000
/** With these a sharer has nothing for this person, or not until they do something. */
const NOT_KEPT: readonly SharedProviderStatus[] =
  [
    'waiting', 'version_mismatch', 'stopped', 'ended', 'invite_used', 'invite_invalid', 'invite_lapsed',
    'client_outdated', 'key_unreadable',
  ]
/** Longest name this person gives a provider, in code points. */
const PROVIDER_NAME_MAX = 100

const placeOf = (invite: Invite): Place => ({
  room: base64UrlEncode(invite.room),
  sharerFingerprint: base64UrlEncode(invite.sharerFingerprint),
  knock: base64UrlEncode(invite.knock),
  inviteId: base64UrlEncode(invite.inviteId),
  redeemCode: base64UrlEncode(invite.redeemCode),
})

/** `step`, whose key problems then read as the other failures of a connection do. */
const withKey = <T>(step: Promise<T>): Promise<T> =>
  step.catch((error: unknown) => {
    throw error instanceof DeviceKeyError ? new LinkError(error.code) : error
  })

/** What may be the relay's word alone, and so says nothing for good; nor does a key that is not there to use. */
const isUnreached = (failure: SharedFailure): boolean =>
  failure === 'sharer_offline' || failure === 'relay_unreachable' || failure === 'paused' ||
  failure === 'key_unavailable' || isKeyFailure(failure)

function refusalOf(failure: LinkFailure): InviteRefusal {
  if (isKeyFailure(failure)) return failure
  switch (failure) {
    // Asking again may help, as with a locked one.
    case 'key_unavailable':
      return 'key_locked'
    case 'no_places_left':
    case 'invite_invalid':
    case 'name_needed':
    case 'info_needed':
    case 'relay_unreachable':
    case 'sharer_offline':
    case 'paused':
      return failure
    case 'version_mismatch':
    case 'version_differs':
      return 'version_mismatch'
    case 'revoked':
    case 'expired':
      return 'stopped'
    default:
      return 'invite_invalid'
  }
}

export function createSharedProvidersService(ports: SharedProvidersPorts): SharedProvidersService {
  const { store, keys } = ports
  const nowMs = ports.now ?? (() => Date.now())
  const nowSeconds = (): number => Math.floor(nowMs() / 1000)
  const log = ports.log ?? (() => {})
  const budget = ports.budget ?? createDialBudget()
  const connections = new Map<string, SharerConnection>()
  const ways = new Map<string, LinkWay>()
  const checks = new Map<string, Promise<CheckOutcome>>()
  const forgets = new Map<string, Promise<void>>()
  /** By the sharer's fingerprint: telling them that a place there was left. */
  const leaves = new Map<string, Promise<void>>()
  let changes: Promise<unknown> = Promise.resolve()
  let disposed = false

  /** Adding and replacing go one at a time, so that one invite is not redeemed twice at once. Only a removal (`always`) still begins once this ends. */
  const inTurn = <T>(step: () => Promise<T>, always = false): Promise<T> => {
    const next = changes.then(() => {
      if (disposed && !always) throw wireError('conflict', 'the shared providers are stopping')
      return step()
    })
    changes = next.catch(() => undefined)
    return next
  }

  const present = (): SharedProviderRecord[] => {
    const entries = ports.entries()
    return store.all().filter(({ id }) => entries.has(id))
  }
  /** What this process learned stays in effect when it cannot be saved. */
  const note = (id: string, patch: Partial<Omit<SharedProviderRecord, 'id'>>): void => {
    store.update(id, patch).catch(error => log(`[sharedProviders] saving failed: ${String(error)}`))
  }
  const noteReached = (id: string, status: SharedProviderStatus): void =>
    note(id, { status, checkedAt: nowMs(), onlineAt: nowMs() })
  const bases = createRequestBases()
  const spaces = createJoinedSpaces({ now: nowMs, log, ...(ports.spaces ? { kept: ports.spaces } : {}) })
  const dropRequests = (credentialId: string | null | undefined): void => bases.retain(person => person !== credentialId)

  /** Whose last try found no key to ask, which is said to whoever asked and kept nowhere. */
  const keyless = new Set<string>()
  const noteFailure = (id: string, failure: SharedFailure): void => {
    // Nothing was found out, neither about the key nor about the sharer.
    if (failure === 'key_unavailable') return void keyless.add(id)
    const status = statusOfFailure(failure)
    if (failure === 'revoked' || failure === 'expired') dropRequests(store.get(id)?.credentialId)
    note(id, { ...(status ? { status } : {}), checkedAt: nowMs(), ...(isUnreached(failure) ? {} : { onlineAt: nowMs() }) })
  }

  // ---- connections --------------------------------------------------------------

  const dial = (place: Pick<Place, 'room' | 'knock'>, onWhere?: (where: Record<string, unknown>) => void): Promise<SocketSurface> =>
    dialSharer({
      ...ports.relay,
      ...(onWhere ? { onWhere } : {}),
      room: place.room,
      knock: place.knock,
      ...(ports.timeouts?.openMs !== undefined ? { openTimeoutMs: ports.timeouts.openMs } : {}),
      ...(ports.timeouts?.pairMs !== undefined ? { pairTimeoutMs: ports.timeouts.pairMs } : {}),
    })

  /** This computer's key when the place of `record` was taken with it, else null. */
  const keyOfPlace = async (record: SharedProviderRecord): Promise<DeviceKey | null> => {
    const key = await withKey(keys.current())
    return key !== null && key.publicText === record.deviceKey ? key : null
  }

  const connectionOver = (
    { room, credentialId, knock }: Pick<SharedProviderRecord, 'room' | 'credentialId' | 'knock'>,
    read: () => SharedProviderRecord | undefined,
    onOffer: (offer: ModelShareOffer) => void,
    held?: {
      /** Whether each dial asks the relay where this computer connects from. */
      asksWhere(): boolean
      onPaired(where: Record<string, unknown> | undefined): void
      onWay(way: LinkWay | null): void
      keep(): boolean
      isAway(): boolean
      onUnreached(failure: LinkFailure): void
      enterSpace: EnterSpace
    },
  ): SharerConnection => {
    const place = credentialId ?? knock
    const current = (): SharedProviderRecord => {
      const record = read()
      if (!record) throw new LinkError('sharer_offline')
      return record
    }
    return createSharerConnection({
      dial: async () => {
        let where: Record<string, unknown> | undefined
        const socket = await dial(current(), held?.asksWhere() ? said => void (where = said) : undefined)
        held?.onPaired(where)
        return socket
      },
      pace: budget.guest(room, place),
      background: budget.background,
      identity: async () => {
        const record = current()
        const key = await keyOfPlace(record)
        if (record.credentialId === null) throw new LinkError('revoked')
        // A place that was taken with another key is not this computer's.
        if (!key) throw new LinkError('revoked')
        return {
          credentialId: record.credentialId,
          key,
          sharerFingerprint: record.sharerFingerprint,
          clientId: record.clientId,
        }
      },
      onOffer,
      now: nowMs,
      // Only a connection somebody keeps is worth it.
      ...(held ? { ...held, openDirect: () => (read()?.direct ? (ports.openDirect?.() ?? null) : null) } : {}),
      ...(ports.timeouts?.directSteps !== undefined ? { directMs: ports.timeouts.directSteps } : {}),
      ...(ports.timeouts?.dialSteps !== undefined ? { dialMs: ports.timeouts.dialSteps } : {}),
      ...(ports.timeouts?.directAnswerMs !== undefined ? { directAnswerTimeoutMs: ports.timeouts.directAnswerMs } : {}),
      ...(ports.timeouts?.lookMs !== undefined ? { lookMs: ports.timeouts.lookMs } : {}),
      ...(ports.timeouts?.idleMs !== undefined ? { idleMs: ports.timeouts.idleMs } : {}),
      ...(ports.timeouts?.offerMs !== undefined ? { offerTimeoutMs: ports.timeouts.offerMs } : {}),
      ...(ports.timeouts?.aliveMs !== undefined ? { aliveMs: ports.timeouts.aliveMs } : {}),
    })
  }

  let activeAt = nowMs()
  const isAway = (): boolean => ports.onPersonActive !== undefined && nowMs() - activeAt >= AWAY_MS

  const isKept = (id: string): boolean => {
    const record = store.get(id)
    return record !== undefined && record.credentialId !== null && record.usedAt !== null &&
      nowMs() - record.usedAt < KEEP_FOR_MS && !NOT_KEPT.includes(record.status) && ports.entries().has(id)
  }
  const holdAll = (returned = false): void => {
    if (isAway()) return
    for (const { id } of present()) if (isKept(id)) connection(id).hold(returned)
  }
  const used = (id: string): void => {
    const record = store.get(id)
    if (record && nowMs() - (record.usedAt ?? 0) >= USED_STEP_MS) note(id, { usedAt: nowMs() })
  }

  const connection = (id: string): SharerConnection => {
    if (disposed) throw new LinkError('sharer_offline')
    let made = connections.get(id)
    if (!made) {
      const place = store.get(id)
      if (!place) throw new LinkError('sharer_offline')
      made = connectionOver(place, () => store.get(id), offer => {
        note(id, {
          offer,
          prices: agreedPrices(store.get(id)?.prices ?? {}, offer),
          sharerName: offer.sharerName,
          status: statusOfOffer(offer),
          checkedAt: nowMs(),
          onlineAt: nowMs(),
        })
        bills.offered(id, offer)
        void tellToForget(id)
        void renewal.reached(id)
      }, {
        asksWhere: () => renewal.asksWhere(id),
        onPaired: where => renewal.paired(id, where),
        onWay: way => {
          // One that was dropped has no say any more.
          if (connections.get(id) !== made) return
          if (way) ways.set(id, way)
          else ways.delete(id)
          ports.onChange()
        },
        keep: () => isKept(id),
        isAway,
        onUnreached: failure => noteFailure(id, failure),
        enterSpace: async first => {
          const record = store.get(id)
          const key = record && (await keyOfPlace(record))
          if (!record || !key || connections.get(id) !== made) return null
          const joined = await spaces.enter(id, record.sharerFingerprint, key, first)
          const space = joined?.node.space
          // What is signed for from now on names it.
          if (space !== undefined && store.get(id)?.space !== space) await store.update(id, { space }).catch(error => log(`[sharedProviders] saving failed: ${String(error)}`))
          return joined
        },
      })
      connections.set(id, made)
    }
    return made
  }

  const drop = (id: string): void => {
    connections.get(id)?.close()
    connections.delete(id)
    ways.delete(id)
  }

  // ---- redeeming -----------------------------------------------------------------

  /**
   * Takes the place and puts it into the record. A lost answer is found again by asking once more: the key is the same.
   * `renewsInfo`: they agreed to its being kept up to date.
   * `asks`: what the person agreed to tell. Nothing of it leaves unless all of it is there; a country the relay cannot tell goes as unknown.
   */
  const redeem = async (id: string, place: Place, name: string | undefined, asks: readonly ShareAsk[], renewsInfo: boolean, pressed: boolean): Promise<Redeemed> => {
    const record = store.get(id)
    if (!record) return { ok: false, failure: 'sharer_offline' }
    const pace = budget.guest(place.room, place.knock)
    let isPaired = false
    // The word that this computer left would end the place it is about to get back.
    await leaves.get(place.sharerFingerprint)
    const said: Record<string, unknown> = {
      system: asks.includes('system') ? ports.system?.() : null,
      device: asks.includes('device') ? await ports.device?.codeFor(place.sharerFingerprint) : null,
    }
    const fromRelay = asks.some(ask => ask === 'country' || ask === 'ip')
    try {
      const key = await withKey(keys.obtain())
      const held = pace.held(pressed)
      if (held) return { ok: false, failure: held }
      // Without it the place is taken all the same, as by somebody who is not signed in. The sharer does not wait for it.
      const user = await ports.userStatement?.(true).catch(() => null)
      // Meanwhile the key may have gone out of use, and a place taken with it would be nobody's.
      if (disposed) throw wireError('conflict', 'the shared providers are stopping')
      await withKey(keys.obtain())
      const socket = await dial(place, fromRelay ? where => Object.assign(said, whereFrom(where)) : undefined).catch((error: unknown) => {
        if (error instanceof LinkError) pace.failed(error.failure, false, error.ofPlace)
        else pace.failed('sharer_offline', false)
        throw error
      })
      isPaired = true
      const info = readShareInfo(said, asks)
      if (!isComplete(info, asks)) {
        socket.close(1000)
        return { ok: false, failure: 'info_needed' }
      }
      const reply = await redeemOver(socket, {
        ...place,
        key,
        request: {
          ...(name !== undefined ? { name } : {}),
          ...(user ? { user } : {}),
          ...toldOf(info),
        },
        ...(ports.timeouts?.replyMs !== undefined ? { replyTimeoutMs: ports.timeouts.replyMs } : {}),
      })
      // Busy is no answer to the invite: it is asked again later, as if the sharer were not there.
      if (!reply.ok) return { ok: false, failure: reply.refusal === 'busy' ? 'sharer_offline' : reply.refusal }
      const { redeemCode: _spent, ...reached } = place
      // What failed with the place before says nothing about this one, which can have the same credential.
      pace.stood()
      budget.guest(place.room, reply.credentialId).stood()
      drop(id)
      await store.update(id, {
        ...reached,
        knock: reply.knock,
        credentialId: reply.credentialId,
        deviceKey: key.publicText,
        waiting: null,
        told: asks,
        renewsInfo,
        tellToForget: false,
        // The bill was with the last place, and so were its prices.
        bills: NEW_BOOK,
        prices: {},
        // Nothing is signed for until the sharer names the space of this one.
        space: null,
        status: 'online',
        checkedAt: nowMs(),
        onlineAt: nowMs(),
      })
      return { ok: true, status: 'online' }
    } catch (error) {
      if (!(error instanceof LinkError)) throw error
      if (isPaired) pace.failed(error.failure, true)
      return { ok: false, failure: error.failure }
    }
  }

  const redeemWaiting = async (record: SharedProviderRecord, pressed: boolean): Promise<Redeemed> => {
    const waiting = record.waiting!
    const { room, sharerFingerprint, knock, inviteId } = record
    const place = { room, sharerFingerprint, knock, inviteId, redeemCode: waiting.redeemCode }
    const redeemed = await redeem(record.id, place, waiting.name, record.told, record.renewsInfo, pressed)
    if (redeemed.ok) return redeemed
    const { failure } = redeemed
    const lapsed = nowSeconds() > waiting.useBy && (isUnreached(failure) || failure === 'invite_invalid')
    if (failure === 'key_unavailable' && !lapsed) {
      keyless.add(record.id)
      return redeemed
    }
    const status: SharedProviderStatus = lapsed
      ? 'invite_lapsed'
      : failure === 'sharer_offline'
        ? 'waiting'
        : failure === 'relay_unreachable' || isKeyFailure(failure)
          ? failure
          : statusOfRedeemRefusal(failure as ShareRefusal)
    note(record.id, { status, checkedAt: nowMs(), ...(isUnreached(failure) ? {} : { onlineAt: nowMs() }) })
    return redeemed
  }

  // ---- checking ------------------------------------------------------------------

  /** Asks for the offer; a connection found dead is replaced: the direct one, then the relay's. */
  const readOffer = async (id: string, pressed: boolean): Promise<void> => {
    for (let replaced = 0; ; replaced += 1) {
      let sure = true
      try {
        await connection(id).use(async (live, made) => {
          sure = made && live.way === 'relay'
          try {
            const isReached = !made && (await live.ping())
            const offer = await live.offer
            if (isReached) noteReached(id, statusOfOffer(store.get(id)?.offer ?? offer))
          } catch (error) {
            throw new LinkError(live.failureOf(error))
          }
        }, pressed)
        return
      } catch (error) {
        const failure = error instanceof LinkError ? error.failure : 'sharer_offline'
        if (!(error instanceof LinkError)) log(`[sharedProviders] a check failed: ${String(error)}`)
        if (failure === 'sharer_offline' && !sure && replaced < 2) continue
        return noteFailure(id, failure)
      }
    }
  }

  const bills = createBillKeeper({
    record: id => store.get(id),
    save: (id, book) => note(id, { bills: book }),
    key: keyOfPlace,
    now: nowSeconds,
    log,
    ...(ports.enforceBills !== undefined ? { enforce: ports.enforceBills } : {}),
    ...(ports.history ? { history: ports.history } : {}),
  })

  const sendForget = async (id: string): Promise<void> => {
    const knock = store.get(id)?.knock
    try {
      await connection(id).use(async live => {
        try {
          await live.request(MODEL_SHARE_FORGET_INFO_ACTION, null, { timeoutMs: INFO_TIMEOUT_MS })
        } catch (error) {
          // A sharer that does not know the action never asked for anything.
          if (live.failureOf(error) !== 'version_mismatch') throw error
        }
      })
    } catch {
      return
    }
    // A new invite taken meanwhile has settled it already. The person can be the same one, the knock value cannot.
    if (store.get(id)?.knock === knock) note(id, { told: [], tellToForget: false })
  }

  const renewal = createInfoRenewal({
    record: id => store.get(id),
    system: () => ports.system?.() ?? null,
    send: (id, info) => connection(id).use(async live => {
      // Nobody waits for it, and nothing else on the connection may end because of it.
      await live.request(MODEL_SHARE_RENEW_INFO_ACTION, info, { timeoutMs: INFO_TIMEOUT_MS, mayWait: true })
    }),
  })

  /** Has the sharer delete what this person took back, if they did and the sharer can be reached. */
  const tellToForget = (id: string): Promise<void> => {
    if (!store.get(id)?.tellToForget) return Promise.resolve()
    let running = forgets.get(id)
    if (!running) {
      running = sendForget(id).finally(() => forgets.delete(id))
      forgets.set(id, running)
    }
    return running
  }

  const runCheck = async (id: string, pressed: boolean): Promise<CheckOutcome> => {
    keyless.delete(id)
    const { status } = await runCheckNow(id, pressed)
    return { status: keyless.delete(id) ? 'key_locked' : status }
  }
  const runCheckNow = async (id: string, pressed: boolean): Promise<CheckOutcome> => {
    const record = store.get(id)
    if (record?.waiting) {
      const redeemed = await inTurn(async () => {
        const now = store.get(id)
        return now?.waiting ? redeemWaiting(now, pressed) : null
      })
      if (redeemed && !redeemed.ok) return { status: store.get(id)?.status ?? 'waiting' }
    }
    if (store.get(id)) await readOffer(id, pressed)
    if (!['offline', 'relay_unreachable'].includes(store.get(id)?.status ?? 'offline')) await tellToForget(id)
    return { status: store.get(id)?.status ?? 'stopped' }
  }

  const check = (id: string, pressed = false): Promise<CheckOutcome> => {
    if (disposed || !store.get(id)) return Promise.reject(wireError('not_found', `no shared provider '${id}'`))
    let running = checks.get(id)
    if (!running) {
      running = runCheck(id, pressed).finally(() => {
        checks.delete(id)
        ports.onChange()
      })
      checks.set(id, running)
      ports.onChange()
    }
    return running
  }

  // ---- invites -------------------------------------------------------------------

  type Usable = { ok: true; invite: Invite; place: Place }
  const read = async (text: string, replacing?: string): Promise<Usable | Extract<InvitePreview, { ok: false }>> => {
    const found = await readInvite(text, nowSeconds())
    if (found.result !== 'ok') return { ok: false, problem: found.result }
    const { invite } = found
    const place = placeOf(invite)
    const about = { sharerName: invite.snapshot.sharerName, useBy: invite.snapshot.useBy }
    const own = await withKey(keys.current()).catch((error: unknown) => {
      if (error instanceof LinkError) return refusalOf(error.failure) as KeyFailure
      throw error
    })
    if (typeof own === 'string') return { ok: false, problem: own, ...about }
    if (own?.fingerprint === place.sharerFingerprint) return { ok: false, problem: 'own_invite', ...about }
    const holder = present().find(record => record.inviteId === place.inviteId)
    // Pasting the invite again that a provider already holds changes nothing, unless its place is gone.
    const isGone = holder !== undefined && (holder.credentialId === null || holder.deviceKey !== own?.publicText)
    if (holder && !(holder.id === replacing && isGone)) {
      return { ok: false, problem: 'already_added', providerId: holder.id, ...about }
    }
    if (found.expired) return { ok: false, problem: 'past_deadline', ...about }
    return { ok: true, invite, place }
  }

  /** The name to redeem with, or null when one is needed and none that will do was given. */
  const nameFor = (invite: Invite, name: string | undefined): { name?: string } | null => {
    const given = name?.trim()
    if (isDisplayText(given, SHARE_NAME_MAX)) return { name: given }
    return invite.snapshot.places === 1 ? {} : null
  }

  const forget = async (record: SharedProviderRecord): Promise<void> => {
    drop(record.id)
    await store.remove(record.id)
    await spaces.drop(record.id, record.sharerFingerprint)
  }

  const newId = (): string =>
    SHARED_PROVIDER_ID_PREFIX + Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('')

  const add = async (
    text: string, name: string | undefined, displayName: string | undefined, riskAccepted: boolean, infoAgreed: boolean, direct: boolean,
  ): Promise<AddOutcome> => {
    const usable = await read(text)
    if (!usable.ok) {
      return { ok: false, refusal: usable.problem, ...(usable.providerId !== undefined ? { providerId: usable.providerId } : {}) }
    }
    const { invite, place } = usable
    const { sharerName, useBy, asks } = invite.snapshot
    if (needsAgreement(asks) && !infoAgreed) return { ok: false, refusal: 'info_not_agreed' }
    const named = nameFor(invite, name)
    if (!named) return { ok: false, refusal: 'name_needed' }
    // One left without its settings entry may hold the place of this very invite.
    let leftOver = store.all().find(record => record.inviteId === place.inviteId)
    if (leftOver && leftOver.credentialId !== null && !(await keyOfPlace(leftOver))) {
      await forget(leftOver)
      leftOver = undefined
    }
    const { redeemCode, ...reached } = place
    const id = leftOver?.id ?? newId()
    const waiting = { redeemCode, useBy, several: invite.snapshot.places > 1, ...named }
    if (!leftOver) {
      await store.put({
        id,
        ...reached,
        clientId: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
        deviceKey: null,
        credentialId: null,
        space: null,
        waiting,
        sharerName,
        offer: null,
        status: 'waiting',
        checkedAt: null,
        onlineAt: null,
        usedAt: nowMs(),
        autoRunAccepted: riskAccepted,
        direct,
        told: asks,
        renewsInfo: true,
        tellToForget: false,
        bills: NEW_BOOK,
        prices: {},
      })
    } else {
      await store.update(id, {
        ...(riskAccepted ? { autoRunAccepted: true } : {}),
        direct,
        usedAt: nowMs(),
        // A link made anew has the same invite id, but other secrets and another date.
        // Without a redeem to come nothing is sent any more, and the knock value is the place's own.
        ...(leftOver.waiting ? { ...reached, waiting, sharerName, told: asks, renewsInfo: true } : {}),
      })
    }
    const record = store.get(id)!
    if (record.waiting) {
      const redeemed = await redeemWaiting(record, true)
      if (!redeemed.ok && redeemed.failure !== 'sharer_offline') {
        const now = store.get(id)
        // A left-over record may hold the place already.
        if (now && !(leftOver && isUnreached(redeemed.failure))) await forget(now)
        return { ok: false, refusal: refusalOf(redeemed.failure) }
      }
    }
    const given = displayName?.trim()
    await ports.writeEntry(id, isDisplayText(given, PROVIDER_NAME_MAX) ? given : sharerName)
    ports.onChange()
    return { ok: true, id, status: store.get(id)?.status ?? 'waiting' }
  }

  const replaceInvite = async (id: string, text: string, name: string | undefined, infoAgreed: boolean): Promise<AddOutcome> => {
    const record = store.get(id)
    if (!record) throw wireError('not_found', `no shared provider '${id}'`)
    const usable = await read(text, id)
    if (!usable.ok) {
      return { ok: false, refusal: usable.problem, ...(usable.providerId !== undefined ? { providerId: usable.providerId } : {}) }
    }
    const { invite, place } = usable
    if (place.sharerFingerprint !== record.sharerFingerprint) return { ok: false, refusal: 'other_sharer' }
    const { asks } = invite.snapshot
    if (needsAgreement(asks) && !infoAgreed) return { ok: false, refusal: 'info_not_agreed' }
    const named = nameFor(invite, name)
    if (!named) return { ok: false, refusal: 'name_needed' }
    const redeemed = await redeem(id, place, named.name, asks, true, true)
    if (!redeemed.ok) return { ok: false, refusal: refusalOf(redeemed.failure) }
    // The old place would count toward the sharer's people for good.
    if (record.credentialId !== null && store.get(id)?.credentialId !== record.credentialId) {
      dropRequests(record.credentialId)
      leave(record)
    }
    return { ok: true, id, status: redeemed.status }
  }

  /** The models are asked for once the place is taken, so that they are there when the person looks. */
  const withModels = async (work: Promise<AddOutcome>): Promise<AddOutcome> => {
    const outcome = await work
    if (!outcome.ok || disposed || store.get(outcome.id)?.credentialId === null) return outcome
    const { status } = await check(outcome.id, true)
    return { ...outcome, status }
  }

  const sayLeft = async (record: SharedProviderRecord): Promise<void> => {
    const last = connectionOver(record, () => record, () => undefined)
    try {
      await last.use(live => live.request(MODEL_SHARE_LEAVE_ACTION, null, { timeoutMs: LEAVE_TIMEOUT_MS }), true)
    } catch {
      // The sharer still sees this device until they remove it.
    } finally {
      last.close()
    }
  }
  const leave = (record: SharedProviderRecord): void => {
    const { sharerFingerprint: sharer } = record
    const said = Promise.all([leaves.get(sharer), sayLeft(record)]).then(() => {
      if (leaves.get(sharer) === said) leaves.delete(sharer)
    })
    leaves.set(sharer, said)
  }

  // Those the sharer could not be told while this ran last.
  for (const { id } of store.all()) void tellToForget(id)
  holdAll()
  const stopReturns = ports.onReturn?.(() => holdAll(true))
  const stopPages = ports.onPageThere?.(() => holdAll())
  const stopActive = ports.onPersonActive?.(() => {
    const wasAway = isAway()
    activeAt = nowMs()
    if (wasAway) holdAll(true)
  })

  return {
    present,
    isChecking: id => checks.has(id),
    wayOf: id => ways.get(id) ?? null,
    setDirect: async (id, on) => {
      const saved = store.update(id, { direct: on })
      if (!on) connections.get(id)?.leaveDirect()
      else if (isKept(id)) connection(id).hold()
      await saved
    },
    source: createSharedSource({
      ...(ports.timeouts?.silentMs !== undefined ? { silentMs: ports.timeouts.silentMs } : {}),
      ...(ports.timeouts?.resumeAgainMs !== undefined ? { resumeAgainMs: ports.timeouts.resumeAgainMs } : {}),
      record: id => (ports.entries().has(id) ? store.get(id) : undefined),
      nameOf: id => ports.entries().get(id) ?? store.get(id)?.sharerName ?? '',
      connection: id => {
        used(id)
        return connection(id)
      },
      bases,
      bills,
      ...(ports.userStatement ? { userStatement: ports.userStatement } : {}),
      ended(id, failure) {
        if (failure !== null) return noteFailure(id, failure)
        const offer = store.get(id)?.offer
        noteReached(id, offer ? statusOfOffer(offer) : 'online')
      },
    }),
    async preview(text) {
      const usable = await read(text)
      if (!usable.ok) return usable
      const { snapshot } = usable.invite
      const system = snapshot.asks.includes('system') ? ports.system?.() ?? null : null
      return {
        ok: true,
        sharerName: snapshot.sharerName,
        modelNames: [...snapshot.modelNames],
        modelCount: snapshot.modelCount,
        perDay: snapshot.dailyAllowance,
        isFixed: snapshot.isFixed === true,
        isBudget: snapshot.isBudget === true,
        useBy: snapshot.useBy,
        sharingEnds: snapshot.sharingEnds,
        nameNeeded: snapshot.places > 1,
        asks: [...snapshot.asks],
        cannotTell: snapshot.asks.filter(ask =>
          (ask === 'device' && ports.device?.available() !== true) || (ask === 'system' && !system)),
        system,
        sameSharer: present().filter(record => record.sharerFingerprint === usable.place.sharerFingerprint).map(({ id }) => id),
      }
    },
    add: (text, name, displayName, riskAccepted = false, infoAgreed = false, direct = true) =>
      withModels(inTurn(() => add(text, name, displayName, riskAccepted, infoAgreed, direct))),
    replaceInvite: (id, text, name, infoAgreed = false) => withModels(inTurn(() => replaceInvite(id, text, name, infoAgreed))),
    check,
    takeBackInfo: async id => {
      await inTurn(async () => {
        const record = store.get(id)
        // A waiting invite is not redeemed without it: only removing it stops that.
        if (record && record.credentialId !== null && record.told.length > 0) await store.update(id, { tellToForget: true })
      })
      await tellToForget(id)
    },
    acceptBill: id => bills.accept(id),
    acceptAutoRun: id => store.update(id, { autoRunAccepted: true }),
    removed: id =>
      inTurn(async () => {
        const record = store.get(id)
        if (!record) return
        await forget(record)
        dropRequests(record.credentialId)
        if (record.credentialId !== null) leave(record)
      }, true),
    settled: () => changes.then(() => undefined),
    dispose() {
      disposed = true
      bills.dispose()
      stopReturns?.()
      stopPages?.()
      stopActive?.()
      for (const made of connections.values()) made.close()
      connections.clear()
      ways.clear()
      bases.clear()
      void spaces.close()
    },
  }
}
