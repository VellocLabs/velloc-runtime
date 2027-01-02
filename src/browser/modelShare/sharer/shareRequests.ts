/**
 * Contract: serves `modelShare.streamStart` and `streamCancel` (F-47). A request
 * passes, in this order: who asks and whether they may now; its turn, one of a
 * person at a time; the sending rate; the request rate; the
 * whole request, its format and size (`requestIntake`); its model; a place to
 * run in; the two limits; a spot. Only then is it built and sent, on the
 * same path as this person's own requests. A refused one leaves nothing
 * reserved.
 *
 * The reply is pushed in parts to the connection that asked, to its end. No
 * other computer gets it or can cancel it. When that connection ends it is
 * cancelled, unless the request said that it `resumes`: then it goes on being
 * read for `holdMs`, and a `streamResume` from the same computer, over any of
 * its connections, gets the parts from the one it names on. So the parts that
 * went out are kept, the last `keptBytes` of them, and a reply that is out to
 * its end for as long, three times that at most however often it is asked
 * for. One that nobody asks for again in that time is cancelled as before,
 * and so is one of a computer whose access ended, at once.
 * However it ends, its cost is counted once and one usage row is written; for
 * a router's model, one row per send, each at the price of the model it went to.
 * The same is one line of the person's bill, which goes out with the last
 * part or the answer to a cancel. While too much of that is not signed, nothing
 * is served.
 *
 * Security: of what the consumer sent only a `ShareRequest` goes on. Provider,
 * model, body fields and request context are this side's own, and what comes
 * back passes `shareChunk`. A router is held to the providers this person set up,
 * and the consumer is not told where it sent.
 */
import { resolveCustomProviderRequest } from '../../../config/customProviderRegistry'
import { resolveModelId } from '../../../config/nexusModelConfig/modelEntryResolution'
import { resolveModelRequestFields } from '../../../engine/turn/modelRequestFields'
import { routeCallOf } from '../../../models/drivers/providerRouteCall'
import { setRouteTerms } from '../../../models/drivers/routeTerms'
import { takeStreamTimings, timingColumns } from '../../../models/drivers/streamTiming'
import { exemptFromMasking } from '../../../models/masking/maskingExemption'
import type { RequestLogRow } from '../../../models/usage/requestLogStore'
import { createBridgeRoute, type BrowserBridgeTransport } from '../../bridge/browserBridgeProtocol'
import type { BridgeModelRequestContext, BridgeModelRequestPayload, BridgeModelStreamChunk } from '../../bridge/protocol/nexus_llm'
import { wireError } from '../../runtimeProtocol'
import { isBillId, partsMicros, routedParts, type BillPart } from '../bill/bill'
import type { ShareHistory } from '../bill/history'
import { replyBytes } from '../bill/replySize'
import { WAY_DIRECT, WAY_RELAY, createReplyCount, type ReplyCount } from '../bill/trace'
import { utf8 } from '../bytes'
import { noteSharingUsed } from '../sharingUse'
import {
  isStreamStartPiece,
  readSlips,
  readStreamResume,
  readStreamStart,
  type ModelShareChunk,
  type ModelShareReplyPart,
  type ModelShareStreamCancelReply,
  type ModelShareStreamStartAnswer,
  type ModelShareStreamResumeReply,
  type ModelShareStreamStartReply,
  type ModelShareUsage,
  type ShareRefusal,
} from '../wire'
import { createPace, type Rate } from './pace'
import { billed, changeLedger, UNSIGNED_LINES, type ShareLedger } from './ledger'
import { mergeUsage, NO_USAGE, tokensOf } from './replyUsage'
import { readFailure, restoreSignatures, shareChunk, type SignatureOrigin, type StreamFailure } from './replyFilter'
import { FIRST_WORDS_MS } from './limits'
import { countKey, createRequestBills, type OwnCount } from './requestBills'
import { createRequestGate, type RequestGateLimits } from './requestGate'
import { createRequestIntake, type RequestIntakeLimits } from './requestIntake'
import type { ShareRequest } from './requestReader'
import { allowedTiers, liveModel, tierFor, type LiveModel, type ModelSource } from './sharedModels'
import { markUsed, shareOf, standingOf, type Standing } from './people'
import { identityOf, personKeyOf, type ShareCredential, type ShareRules, type SharedModel, type ShareState } from './shareState'
import { MICROS_PER_UNIT, addCost, costMicros, limitReached, rateOf, rateText, reserve, type ModelPrice, type TokenCounts } from './spending'
import type { SaidByOthers } from '../space/ledger'
import { roomOf } from '../space/ofShare'
import { withHeld } from './budgets'

export type ShareRequestLimits = RequestGateLimits & RequestIntakeLimits & {
  /** Further pieces of large requests one person may send in a minute. */
  piecesPerMinute: number
  /** How long a start waits for the same person's last one to be answered. */
  lineWaitMs: number
  /** Longest the answer to a start is held back for the rate, and how long a part of a reply waits for it at a time. All waits of a start together stay well under what the consumer waits. */
  startHoldMs: number
  readHoldMs: number
  /** How fast one person may send and receive; absent: no limit. */
  upload?: Rate
  download?: Rate
  /** How long chunks are collected after a first one. */
  gatherMs: number
  /** The same through the relay, which counts messages and not bytes: a reply that is over goes out at once, of any other what there is after this long. */
  relayedPartMs: number
  /** But its first text, and its first thinking, wait only this long: somebody sits before an empty page. */
  firstWordsMs: number
  /** UTF-8 bytes of reply kept for a slow reader before the provider is read no further. */
  bufferBytes: number
  /** How long a reply that `resumes` is kept when its connection ended, or after its end went out. */
  holdMs: number
  /** Bytes of such a reply's parts that are kept once they went out; the last part is kept whatever its size. */
  keptBytes: number
  /** The same of all replies together. Beyond it the oldest lose parts first. */
  keptBytesInAll: number
  /** How often one reply is taken up again: each time may send all that is kept of it. */
  resumesPerReply: number
}

export const SHARE_REQUEST_LIMITS: ShareRequestLimits = {
  perMinute: 60,
  piecesPerMinute: 600,
  perPerson: 4,
  total: 8,
  waiting: 1,
  waitMs: 15_000,
  lineWaitMs: 15_000,
  startHoldMs: 10_000,
  readHoldMs: 10_000,
  requestBytes: 12 * 1024 * 1024,
  piecesBytes: 32 * 1024 * 1024,
  pieceIdleMs: 300_000,
  gatherMs: 50,
  relayedPartMs: 30_000,
  firstWordsMs: FIRST_WORDS_MS,
  bufferBytes: 1024 * 1024,
  holdMs: 60_000,
  keptBytes: 2 * 1024 * 1024,
  keptBytesInAll: 32 * 1024 * 1024,
  resumesPerReply: 40,
}

/** What a shared request is filed under in the usage log. */
export const SHARED_SOURCE = 'shared'
/** Longest a cancelled stream may take to stop before its cost is counted anyway. */
const STOP_WAIT_MS = 2_000
/** How often a wait looks again at what does not tell of its changes. */
const BEHIND_LOOK_MS = 50
const CHANGE_WAIT_MS = 30_000
const BUSY_RETRY_SECONDS = 5
/** Requests whose counts are kept until their slips come. */
const COUNTS_MAX = 400
/** Longest the end of a reply is held back for its bill. */
const BILL_WAIT_MS = 200
/** Longest that is waited for slips to be taken, which are on disk then. */
const SLIPS_WAIT_MS = 2_000
/** Longest an answer to a cancel waits for its use to be counted. */
const COUNT_WAIT_MS = 3_000
/** The length, as JSON, up to which kept parts go through the relay as one: it counts messages. */
const JOINED_LENGTH = 256 * 1024

export type ReplyPath = {
  relayed: boolean
  /** What went out has not left this computer yet: more has to wait. */
  isBehind(): boolean
  push(part: ModelShareReplyPart): void
}

export type ShareRequestPorts = {
  state(): ShareState
  credential(id: string): ShareCredential | undefined
  /** What others who share in the same space say this person used and earned there; absent: nobody does. */
  saidOf?(credentialId: string): SaidByOthers
  /** Applies a change that cannot be refused, and saves it. */
  apply(step: (state: ShareState) => ShareState): Promise<void>
  /** The same for a change that nobody else sees. */
  keep(step: (state: ShareState) => ShareState): Promise<void>
  /** Takes the statement of which user id the caller's computer has. One that does not check out changes nothing. */
  identify(credentialId: string, statement: string): Promise<void>
  /** The fingerprint of this sharer's key, base64url. */
  readonly fingerprint: string
  models: ModelSource
  /** The path this person's own model requests take, or null while the host is away. */
  send(): BrowserBridgeTransport | null
  record(row: RequestLogRow, via: BrowserBridgeTransport): void
  takeSpot(credentialId: string, reply: string, modelName: string): boolean
  endReply(credentialId: string, reply: string): void
  /** The sharer's own account at this provider was turned away, or answered again. */
  providerAnswered(provider: { id: string; label: string }, refused: boolean): void
  /** How a reply gets to a connection; null: it does not take one. */
  replyPath(connectionId: string): ReplyPath | null
  /** Ends the connection of someone whose access is over, once the answer is out. */
  endAccess(credentialId: string, refusal: Extract<Standing, 'revoked' | 'expired'>): void
  now(): number
  log(message: string): void
  /** `BILLS_ENFORCED` unless said otherwise. */
  enforceBills?: boolean
  /** Where lines are kept with their slips; absent: nowhere. */
  history?: ShareHistory
}

export type Caller = { connectionId: string; credentialId: string; signal: AbortSignal }

export type ShareRequests = {
  start(caller: Caller, payload: unknown): Promise<ModelShareStreamStartAnswer>
  cancel(caller: Caller, payload: unknown): Promise<ModelShareStreamCancelReply>
  /** Has a reply that is kept go on over the caller's connection, from the part it names. */
  resume(caller: Caller, payload: unknown): Promise<ModelShareStreamResumeReply>
  /** Takes slips that come by themselves. One that does not check out is dropped without a word. */
  sign(caller: Caller, payload: unknown): Promise<null>
  /** A person's bill ended outside of a request: its lines, which get no slip any more, are kept as that. `consumer`: the key of the computer it was with. */
  gaveUp(credentialId: string, consumer: string | null, ledger: ShareLedger): void
  /** Whether a reply is on its way to this connection: one that is out to its end is not. */
  isServing(connectionId: string): boolean
  connectionEnded(connectionId: string): void
  /** Someone's access may be over: what is kept of their requests goes. */
  peopleChanged(): void
  /** Cancels everything; resolves when all of it is counted. */
  dispose(): Promise<void>
}

/** `members`: where the model's router may send it; null for a model of any other provider. */
type AskedModel = LiveModel & { members: ReadonlySet<string> | null }

type Ending = Pick<RequestLogRow, 'outcome' | 'failureKind' | 'httpStatus'>

/** A part as it went out, but for its bill, and the length of its chunks as JSON. `isFixed`: it may be on its way through the relay or to somebody who took the reply up, so its number stays. */
type MadePart = { part: Omit<ModelShareReplyPart, 'bill'>; bytes: number; isFixed?: boolean }

type Stream = {
  /** By place and request id. */
  key: string
  /** The request's. */
  id: string
  /** The person's, for the pace; the computer's is recorded. */
  person: string
  credentialId: string
  /** Where the reply goes now; null: nowhere, until the computer that asked takes it up again. */
  connectionId: string | null
  path: ReplyPath | null
  /** The key of the computer that asked. */
  device: string | null
  /** It is kept when its connection ends. */
  resumes: boolean
  /** The parts that went out, the last of them; `keptFrom` is the number of the first one here. */
  kept: MadePart[]
  keptFrom: number
  keptBytes: number
  /** How many parts are made, and the number of the next one to go to `path`. */
  cut: number
  pushed: number
  /** The last part is made. */
  whole: boolean
  /** Ends it when nobody took it up again. */
  lapse: ReturnType<typeof setTimeout> | undefined
  /** How often it was taken up again. */
  resumed: number
  /** When its last part first went out, by the clock of the timers; 0 until then. */
  outAt: number
  row: string
  /** Who the provider's replay signatures say they are from. */
  origin: SignatureOrigin
  via: BrowserBridgeTransport
  upstream: string
  buffer: ModelShareChunk[]
  buffered: number
  /** The provider's reply is over: nothing is added to `buffer`. */
  over: boolean
  /** It is counted too. */
  ended: boolean
  stopping: boolean
  /** Resolves with null once `stopping` is set. */
  stopped: Promise<null>
  /** Aborts with it. */
  stop: AbortController
  /** Wakes the delivery and the pump. */
  changed: Set<() => void>
  replyBytes: number
  /** What a trace says of the reply. */
  count: ReplyCount
  /** The kinds of words that came so far. */
  words: Set<'text' | 'thinking'>
  usage: ModelShareUsage | null
  /** The provider's last figures are in `usage`. */
  told: boolean
  /** A router's sends that are over. */
  sends: RequestLogRow[]
  counted: Promise<void>
}

/** What the provider's replay signatures name for a request to this provider and model. */
const originOf = ({ providerId = '', model = '' }: Pick<BridgeModelRequestPayload, 'providerId' | 'model'>): SignatureOrigin =>
  ({ providerId, modelId: resolveModelId(providerId, model) })

const usageOf = (tokens: TokenCounts): RequestLogRow['usage'] =>
  ({ inputTokens: tokens.input, outputTokens: tokens.output, cacheReadTokens: tokens.cacheRead, cacheWriteTokens: tokens.cacheWrite })

/** Its last chunk is here, and only the count of it can still follow. */
const isAtEnd = ({ over, buffer }: Stream): boolean =>
  over || buffer.some(({ type }) => type === 'message_delta' || type === 'error')

/** Which kind of words `chunk` has that a person can read, if any. */
function wordsIn(chunk: ModelShareChunk): 'text' | 'thinking' | null {
  const part = chunk.type === 'content_block_delta' ? chunk.delta : chunk.type === 'content_block_start' ? chunk.content_block : null
  if (part && 'text' in part && part.text !== '') return 'text'
  return part && 'thinking' in part && part.thinking !== '' ? 'thinking' : null
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const isCancel = (value: unknown): value is { id: string } =>
  typeof value === 'object' && value !== null && Object.keys(value).length === 1 && isBillId((value as { id?: unknown }).id)

/** Security: by the place, which a connection has proven, so no other person's request can be named. */
const keyOf = ({ credentialId }: Caller, id: string): string => `${credentialId} ${id}`

/** Every part of it went to where it goes now. */
const isOut = ({ whole, pushed, cut }: Stream): boolean => whole && pushed === cut

export function createShareRequests(ports: ShareRequestPorts, limits: ShareRequestLimits = SHARE_REQUEST_LIMITS): ShareRequests {
  /** By place and request id: what was counted of a request that has its line, until its slip comes. The oldest go first. */
  const counts = new Map<string, OwnCount>()
  const bills = createRequestBills(ports, counts)
  /** Whose computer it was that a person was named by, as things are now. */
  const personNow = (identity: string): string => {
    const credential = ports.state().credentials.find(one => identityOf(one) === identity)
    return credential ? personKeyOf(credential) : identity
  }
  const gate = createRequestGate(limits, () => ports.now(), personNow)
  /** Pieces of a request after its first, which `gate` counts. */
  const pieces = createRequestGate({ ...limits, perMinute: limits.piecesPerMinute }, () => ports.now())
  const streams = new Map<string, Stream>()
  /** Reserved by requests still running, by computer: whose it is may be found out while they run. */
  const held = new Map<string, { share: string; micros: number }>()
  /** One made-up session per person: nothing of the consumer's own ids reaches a provider. */
  const sessions = new Map<string, string>()
  /** By row: the price of the model a router last sent it to, to reserve the next request at. */
  const routedPrices = new Map<string, ModelPrice>()
  const counting = new Set<Promise<void>>()
  /** Requests the file holds something for, until they are refused or counted as `counting`. */
  const starting = new Set<Promise<void>>()
  const line = createRequestGate({ perMinute: Infinity, perPerson: 1, total: Infinity, waiting: 1, waitMs: limits.lineWaitMs }, () => ports.now())
  const sending = createPace(limits.upload, limits.startHoldMs, () => ports.now())
  const receiving = createPace(limits.download, limits.readHoldMs, () => ports.now())
  let disposed = false

  const hold = (credentialId: string, share: string, micros: number): (() => void) => {
    held.set(credentialId, { share, micros: (held.get(credentialId)?.micros ?? 0) + micros })
    return () => {
      const left = held.get(credentialId)!.micros - micros
      if (left > 0) held.set(credentialId, { share, micros: left })
      else held.delete(credentialId)
    }
  }
  /** By all computers of the person together, and by all that use the same budget. */
  const heldBy = ({ person, budget }: ShareCredential): number =>
    Array.from(held).reduce((sum, [id, { micros }]) => {
      const other = ports.credential(id)
      return other && (other.person === person || (budget !== null && other.budget === budget)) ? sum + micros : sum
    }, 0)
  /** Keeps in the file what a request that uses a budget may cost, so that it counts also when the app ends before the reply does. */
  const keepHeld = (credentialId: string, micros: number): Promise<void> => ports.keep(state => withHeld(state, credentialId, micros))

  const refuse = (refusal: ShareRefusal, busyMs = 0): ModelShareStreamStartReply =>
    ({ ok: false, refusal, ...(refusal === 'busy' ? { retryAfterSeconds: Math.max(BUSY_RETRY_SECONDS, Math.ceil(busyMs / 1000)) } : {}) })

  /** The caller's credential and the rules of its share, or why it may not ask for anything now. */
  const checkCaller = (credentialId: string): { credential: ShareCredential; share: ShareRules } | { refusal: ShareRefusal } => {
    const credential = ports.credential(credentialId)
    const standing = credential ? standingOf(ports.state(), credential, Math.floor(ports.now() / 1000)) : 'revoked'
    if (standing === 'revoked' || standing === 'expired') ports.endAccess(credentialId, standing)
    if (!credential || standing !== 'usable') return { refusal: standing === 'usable' ? 'revoked' : standing }
    const share = shareOf(ports.state(), credential.share)
    return !share || limitReached(share) ? { refusal: 'paused' } : { credential, share }
  }

  /** For a request whose reservation is held already: the rules and the model as they are now, or why it may not be sent any more. */
  const stillAllowed = (caller: Caller, device: string | null, asked: SharedModel, via: BrowserBridgeTransport): { share: ShareRules; model: SharedModel } | { refusal: ShareRefusal } => {
    const now = checkCaller(caller.credentialId)
    if ('refusal' in now) return now
    const { credential, share } = now
    if (credential.deviceKey !== device) return { refusal: 'revoked' }
    const model = share.models.find(({ row }) => row === asked.row)
    if (!model) return { refusal: 'model_not_shared' }
    const together = Array.from(held.values()).reduce((sum, one) => (one.share === credential.share ? sum + one.micros : sum), 0)
    const fits = roomOf(ports.state(), credential, ports.now()) >= heldBy(credential) && share.totalLimit * MICROS_PER_UNIT - share.spent >= together
    const isSame = model.providerId === asked.providerId && model.modelId === asked.modelId && ports.send() === via
    // Asked again, it is looked at anew.
    return fits && isSame && !disposed && !caller.signal.aborted ? { share, model } : { refusal: 'busy' }
  }

  const hasAccess = (credentialId: string): boolean => {
    const credential = ports.credential(credentialId)
    const standing = credential ? standingOf(ports.state(), credential, Math.floor(ports.now() / 1000)) : 'revoked'
    return standing !== 'revoked' && standing !== 'expired'
  }

  const intake = createRequestIntake(limits, hasAccess)

  /** Security: only among the models of this person's own share. */
  const findModel = async (credentialId: string, row: string): Promise<AskedModel | null> => {
    const chosen = (): LiveModel['model'] | undefined => {
      const credential = ports.credential(credentialId)
      return credential && shareOf(ports.state(), credential.share)?.models.find(model => model.row === row)
    }
    const model = chosen()
    const facts = model ? await ports.models.find(model.providerId, model.modelId) : null
    const members = model && facts?.router ? await ports.models.membersOf(model.providerId) : null
    // Taken out or changed while its facts were read: the state now is what counts.
    const current = chosen()
    const live = current ? liveModel(current, facts) : null
    return live && { ...live, members }
  }

  const buildPayload = (
    credentialId: string, share: ShareRules, request: ShareRequest, live: AskedModel, maxOutputTokens: number, sends: RequestLogRow[],
  ): BridgeModelRequestPayload => {
    const { facts, model } = live
    const custom = resolveCustomProviderRequest(model.providerId)
    const providerId = custom?.providerId ?? model.providerId
    const fields = resolveModelRequestFields({
      model: model.modelId,
      providerId: model.providerId,
      ...(custom ? { thinkingProviderId: custom.thinkingProviderId } : {}),
      thinkingTier: tierFor(allowedTiers(share, model, facts), facts, request.thinkingTier),
      maxOutputTokensOverride: maxOutputTokens,
    })
    let sessionId = sessions.get(credentialId)
    if (!sessionId) sessions.set(credentialId, (sessionId = crypto.randomUUID()))
    const requestContext: BridgeModelRequestContext = { sessionId, purpose: 'other', querySource: SHARED_SOURCE }
    exemptFromMasking(requestContext)
    if (live.members) {
      const keepsTier = share.effortCapped || model.highestTier !== null
      setRouteTerms(requestContext, { providers: live.members, keepsTier, sent: row => sends.push(row) })
    }
    const payload: BridgeModelRequestPayload & { thinkingTier?: string } = {
      messages: restoreSignatures(request.messages, originOf({ providerId, model: model.modelId }), request.row),
      ...(request.system.length > 0 ? { systemPrompt: request.system } : {}),
      ...(request.tools.length > 0 ? { tools: request.tools } : {}),
      providerId,
      model: model.modelId,
      maxOutputTokens: fields.maxOutputTokens,
      ...(fields.thinkingTier ? { thinkingTier: fields.thinkingTier } : {}),
      ...(fields.providerBodyExtension ? { providerBodyExtension: fields.providerBodyExtension } : {}),
      requestContext,
    }
    if (live.members) routeCallOf(payload).contextTokens = request.estimatedInputTokens
    return payload
  }

  const wake = (stream: Stream): void => {
    for (const listener of Array.from(stream.changed)) listener()
  }

  const untilChanged = (stream: Stream, ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise(resolve => {
      const finish = (): void => {
        clearTimeout(timer)
        stream.changed.delete(finish)
        signal?.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, ms)
      stream.changed.add(finish)
      signal?.addEventListener('abort', finish)
    })

  const ask = async (via: BrowserBridgeTransport, action: 'streamStart' | 'streamRead' | 'streamCancel', payload: unknown): Promise<unknown> => {
    const response = await via.request({ id: crypto.randomUUID(), route: createBridgeRoute('model', action), payload } as never)
    if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`)
    return response.result
  }

  const add = (stream: Stream, chunk: ModelShareChunk): void => {
    stream.buffer.push(chunk)
    const length = replyBytes(chunk)
    stream.buffered += length
    stream.replyBytes += length
    stream.count.add(chunk)
    const words = wordsIn(chunk)
    if (words) stream.words.add(words)
    if (chunk.type === 'message_delta') {
      stream.usage = mergeUsage(stream.usage, chunk.usage)
      stream.told ||= chunk.usage.output_tokens > 0
    }
    if (chunk.type === 'message_start' && chunk.message.usage) stream.usage = mergeUsage(stream.usage, chunk.message.usage)
  }

  /** Reads the provider's reply to its end, whoever reads the buffer. */
  const pump = async (stream: Stream): Promise<{ ending: Ending; unanswered: boolean; refused: boolean }> => {
    const failed = ({ verdict, httpStatus, chunk }: StreamFailure): { ending: Ending; unanswered: boolean; refused: boolean } => {
      add(stream, chunk)
      return {
        ending: { outcome: 'failed', failureKind: verdict?.kind ?? 'error', ...(httpStatus !== undefined ? { httpStatus } : {}) },
        unanswered: stream.replyBytes === 0 && Object.values(stream.usage ?? NO_USAGE).every(count => count === 0),
        refused: chunk.error.code === 'provider_refused',
      }
    }
    try {
      while (!stream.stopping) {
        if (stream.buffered > limits.bufferBytes) {
          await untilChanged(stream, CHANGE_WAIT_MS)
          continue
        }
        // A quiet provider answers no read for a long time; stopping does not wait for it.
        const read = (await Promise.race([ask(stream.via, 'streamRead', { streamId: stream.upstream }), stream.stopped])) as {
          chunks?: BridgeModelStreamChunk[]
          done?: boolean
        } | null
        if (stream.stopping || !read) break
        for (const chunk of read.chunks ?? []) {
          if (chunk.type === 'error') return failed(readFailure(chunk.error ?? { type: 'provider_error', message: '' }))
          const shared = shareChunk(chunk, stream.row, stream.origin)
          if (shared) add(stream, shared)
        }
        wake(stream)
        if (read.done) return { ending: { outcome: 'ok' }, unanswered: false, refused: false }
      }
    } catch (error) {
      if (!stream.stopping) return failed(readFailure({ type: 'provider_error', message: String(error) }))
    }
    return { ending: { outcome: 'aborted' }, unanswered: false, refused: false }
  }

  /** A router's sends as usage rows. What the reply used is the last one's; an earlier one has what it reported before it failed. */
  const routedRows = ({ model: { row }, price: fallback }: AskedModel, person: string, sends: readonly RequestLogRow[], replied: RequestLogRow['usage']): Promise<{ row: RequestLogRow; part: BillPart }[]> =>
    Promise.all(sends.map(async (send, at) => {
      const last = at === sends.length - 1
      const usage = (last ? replied : send.usage) ?? {}
      const price = await ports.models.priceAt(send.provider, send.model).catch(error => {
        ports.log(`[modelShare] the price of ${send.provider}/${send.model} could not be read: ${String(error)}`)
        return fallback
      })
      if (last) routedPrices.set(row, price)
      const { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage
      const tokens = { input: inputTokens, output: outputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens }
      return { row: { ...send, usage, person, costMicros: costMicros(price, tokens), rate: rateText(price, tokens) }, part: { price: rateOf(price, tokens), tokens } }
    }))

  /** Also ends the delivery of a reply that is over and has not gone out. */
  const stop = (stream: Stream): void => {
    streams.delete(stream.key)
    clearTimeout(stream.lapse)
    if (stream.stopping) return
    stream.stopping = true
    stream.stop.abort()
    wake(stream)
  }

  /** One start of a person at a time; of the next, one waits and the others are turned away unread. */
  const start = async (caller: Caller, payload: unknown): Promise<ModelShareStreamStartAnswer> => {
    const first = checkCaller(caller.credentialId)
    if ('refusal' in first) return refuse(first.refusal)
    const person = personKeyOf(first.credential)
    const received = (): void => {
      if (limits.upload) sending.spend(person, utf8(JSON.stringify(payload)).byteLength)
    }
    const asked = readStreamStart(payload)
    if (!asked) {
      // It took the way here and the reading all the same.
      received()
      if (!gate.countRequest(person)) return refuse('busy')
      throw wireError('bad_payload', 'not a shared model request')
    }
    const { request } = asked
    const leaveLine = await line.admit(person, caller.signal)
    if (!leaveLine) {
      received()
      return refuse('busy')
    }
    try {
      const tooSoonMs = await sending.wait(person, caller.signal)
      if (tooSoonMs > 0 || disposed || caller.signal.aborted) return refuse('busy', tooSoonMs)
      received()
      const now = checkCaller(caller.credentialId)
      if ('refusal' in now) return refuse(now.refusal)
      // Before the payload is read or rebuilt: that is the costly part of refusing it.
      const goesOn = isStreamStartPiece(request) && request.piece > 1
      if (!(goesOn ? pieces : gate).countRequest(person)) return refuse('busy')
      const taken = await intake.take(caller.credentialId, request)
      if ('answer' in taken) {
        const waitSeconds = Math.ceil(sending.owedMs(person) / 1000)
        // Refused as too fast, the next piece would have the whole request start again.
        return 'more' in taken.answer && waitSeconds > 0 ? { ...taken.answer, waitSeconds } : taken.answer
      }
      if ('refusal' in taken) return refuse(taken.refusal)
      const kept = taken.kept ? { kept: true as const } : {}
      const slips = asked.signed ? bills.take(caller.credentialId, asked.signed) : Promise.resolve()
      if (bills.enforced && asked.signed) {
        await Promise.race([slips, pause(SLIPS_WAIT_MS)])
        const known = checkCaller(caller.credentialId)
        if ('refusal' in known) return refuse(known.refusal)
      }
      if (asked.user !== undefined && ports.credential(caller.credentialId)?.user === null) {
        await ports.identify(caller.credentialId, asked.user)
        const known = checkCaller(caller.credentialId)
        if ('refusal' in known) return refuse(known.refusal)
      }
      // While nothing is refused for it, the reply does not wait for the slips: that is as long as the disk needs.
      if (!bills.enforced) void slips.then(() => bills.due(caller.credentialId))
      const unsigned = bills.enforced ? bills.due(caller.credentialId) : null
      if (unsigned) return { ok: false, signFirst: true, bill: unsigned, ...kept }
      return { ...(await serve(caller, asked.id, taken.request, taken.hash, taken.counted, asked.resumes === true)), ...kept }
    } finally {
      leaveLine()
    }
  }

  /** Ends a reply unless the computer that asked takes it up again in time. One whose end went out is kept for three such times at most, however often it is asked for. */
  const lapseLater = (stream: Stream): void => {
    clearTimeout(stream.lapse)
    const left = stream.outAt === 0 ? limits.holdMs : Math.min(limits.holdMs, stream.outAt + 3 * limits.holdMs - Date.now())
    stream.lapse = setTimeout(() => stop(stream), Math.max(0, left))
  }

  /** Whether the computer that asked may still have the reply: its place may be used and is still that computer's. */
  const mayTake = (stream: Stream): boolean =>
    hasAccess(stream.credentialId) && ports.credential(stream.credentialId)?.deviceKey === stream.device

  /**
   * Of the replies of `latest`'s place that are over and went out or are taken by nobody, only so many are kept. The
   * first that went out go first, then those that nobody has whole, and `latest` stays.
   */
  const trim = (latest: Stream): void => {
    const rank = (stream: Stream): number => (isOut(stream) ? stream.outAt : Infinity)
    const others = Array.from(streams.values())
      .filter(stream => stream !== latest && stream.credentialId === latest.credentialId && stream.resumes && stream.ended && (stream.path === null || isOut(stream)))
      .sort((a, b) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0))
    for (const old of others.slice(0, Math.max(0, others.length + 1 - limits.perPerson))) stop(old)
  }

  /** As many other replies of its place as this are on their way again at most, since none of their parts can be dropped. */
  const isResending = (asked: Stream): boolean =>
    Array.from(streams.values()).filter(stream => stream !== asked && stream.credentialId === asked.credentialId && stream.ended && stream.path !== null && !isOut(stream)).length >= 2 * limits.perPerson

  /** Makes the parts from `seq` on, none of which arrived, into few that carry the same chunks. Not where one may be on its way still. */
  const joinFrom = (stream: Stream, seq: number): void => {
    if (stream.kept.some(({ part, isFixed }) => part.seq >= seq && isFixed)) return
    const parts = stream.kept.splice(seq - stream.keptFrom)
    const joined: MadePart[] = []
    for (const { part, bytes } of parts) {
      const last = joined.at(-1)
      if (last && last.bytes + bytes <= JOINED_LENGTH) {
        last.part = { ...last.part, chunks: [...last.part.chunks, ...part.chunks], done: part.done }
        last.bytes += bytes
      } else joined.push({ part: { ...part, seq: seq + joined.length }, bytes })
    }
    stream.kept.push(...joined)
    stream.cut = seq + joined.length
  }

  /** By place and request id: requests that were cancelled, or whose reply was asked for again, before they were here, and when. Nobody waits for those. */
  const givenUp = new Map<string, number>()
  const giveUp = (key: string): void => {
    if (givenUp.size >= COUNTS_MAX) givenUp.delete(givenUp.keys().next().value!)
    givenUp.set(key, Date.now())
  }

  /** The bytes that gives back. */
  const dropFirst = (stream: Stream): number => {
    const { bytes } = stream.kept.shift()!
    stream.keptBytes -= bytes
    stream.keptFrom += 1
    return bytes
  }

  const keep = (stream: Stream, made: MadePart): void => {
    stream.kept.push(made)
    stream.keptBytes += made.bytes
    while (stream.kept.length > 1 && stream.keptBytes > limits.keptBytes) dropFirst(stream)
    let inAll = Array.from(streams.values()).reduce((sum, one) => sum + one.keptBytes, 0)
    for (const old of streams.values()) {
      // Never the last one, nor one that is still to go out.
      while (inAll > limits.keptBytesInAll && old.kept.length > 1 && old.keptFrom < old.pushed) inAll -= dropFirst(old)
    }
  }

  const push = (stream: Stream, path: ReplyPath, made: MadePart): void => {
    const { part } = made
    if (path.relayed || stream.resumed > 0) made.isFixed = true
    // The bill as it is now, also for an end that goes out a second time.
    const bill = part.done ? bills.of(stream.credentialId) : null
    if (limits.download) receiving.spend(stream.person, utf8(JSON.stringify(part.chunks)).byteLength)
    noteSharingUsed()
    path.push({ ...part, ...(bill ? { bill } : {}) })
    stream.pushed = part.seq + 1
    if (!part.done) return
    if (!stream.resumes) {
      streams.delete(stream.key)
      return
    }
    // Whether it arrived is not known here.
    if (stream.outAt === 0) stream.outAt = Date.now()
    lapseLater(stream)
    trim(stream)
  }

  /** Passes the reply on, to where it goes at the time, until its end is out and kept no longer, or it is stopped. */
  const deliver = async (stream: Stream): Promise<void> => {
    const isOver = (): boolean => stream.ended || stream.stopping
    /** Kinds of words that went out. */
    let shown = 0
    while (!stream.stopping && streams.get(stream.key) === stream) {
      const path = stream.path
      /** It still goes the same way. */
      const isHere = (): boolean => stream.path === path && !stream.stopping
      // Nobody takes it, or all of it is out: until it is taken up again.
      if (!path || isOut(stream)) {
        await untilChanged(stream, CHANGE_WAIT_MS)
        continue
      }
      if (stream.pushed < stream.cut) {
        // What went out before, to a connection that asks for it again.
        while (isHere() && (await receiving.wait(stream.person, stream.stop.signal)) > 0);
        while (isHere() && path.isBehind()) await pause(BEHIND_LOOK_MS)
        if (isHere() && stream.pushed < stream.cut) push(stream, path, stream.kept[stream.pushed - stream.keptFrom]!)
        continue
      }
      while (stream.buffer.length === 0 && !isOver() && isHere()) await untilChanged(stream, CHANGE_WAIT_MS)
      while (isHere() && (await receiving.wait(stream.person, stream.stop.signal)) > 0);
      let sendAt = Date.now() + (path.relayed ? limits.relayedPartMs : limits.gatherMs)
      // The end waits for nothing more to come, and a full buffer holds up the provider.
      const mayGrow = (): boolean => !isAtEnd(stream) && !isOver() && isHere() && stream.buffered <= limits.bufferBytes
      let noticed = shown
      for (;;) {
        if (path.relayed && stream.words.size > noticed) {
          noticed = stream.words.size
          sendAt = Math.min(sendAt, Date.now() + limits.firstWordsMs)
        }
        const left = sendAt - Date.now()
        if (left <= 0 || !mayGrow()) break
        await untilChanged(stream, left)
      }
      // It waits a moment for its bill, which otherwise comes with the next reply.
      const billBy = Date.now() + BILL_WAIT_MS
      while (isAtEnd(stream) && !isOver() && isHere() && Date.now() < billBy) await untilChanged(stream, BILL_WAIT_MS)
      // Right before the push: what is pushed to a connection far behind is dropped.
      while (isHere() && path.isBehind()) await pause(BEHIND_LOOK_MS)
      // Another connection took it up meanwhile, or none has it now: the part is made for that one.
      if (!isHere()) continue
      const made: MadePart = { part: { id: stream.id, seq: stream.cut, chunks: stream.buffer, done: stream.ended }, bytes: stream.resumes ? JSON.stringify(stream.buffer).length : 0 }
      shown = stream.words.size
      stream.buffer = []
      stream.buffered = 0
      stream.cut += 1
      stream.whole = made.part.done
      if (stream.resumes) keep(stream, made)
      push(stream, path, made)
      wake(stream)
    }
  }

  /** `hash`: that of the request's JSON, which its line on the bill names. `requestCount`: what a trace counts of the request. */
  const serve = async (caller: Caller, billId: string, request: ShareRequest, hash: string, requestCount: readonly number[], resumes: boolean): Promise<ModelShareStreamStartReply> => {
    const asking = ports.credential(caller.credentialId)
    if (!asking) return refuse('revoked')
    const device = asking.deviceKey
    const identity = identityOf(asking)
    const key = keyOf(caller, billId)
    const path = ports.replyPath(caller.connectionId)
    if (!path || streams.has(key)) throw wireError('bad_payload', path ? 'this request is running' : 'the connection does not take replies')
    if (!(await findModel(caller.credentialId, request.row))) return refuse('model_not_shared')

    const leaveGate = await gate.admit(personKeyOf(asking), caller.signal)
    if (!leaveGate) return refuse('busy')

    const undo: (() => void)[] = [leaveGate]
    const release = (): void => {
      for (const step of undo.splice(0).reverse()) step()
    }
    let asked: { id: string; label: string } | null = null
    /** What the file holds for this request. */
    let kept = 0
    let isStarted = (): void => undefined
    try {
      const live = await findModel(caller.credentialId, request.row)
      const via = ports.send()
      // Things may have changed while it waited; from here to the send nothing else runs, but for the write of what a budget holds.
      const now = checkCaller(caller.credentialId)
      const refusal: ShareRefusal | null =
        'refusal' in now ? now.refusal : !live ? 'model_not_shared' : !via || disposed || caller.signal.aborted ? 'busy' : null
      if (refusal || 'refusal' in now || !live || !via) {
        release()
        return refuse(refusal ?? 'busy')
      }
      const { credential, share } = now
      // A model reads no more than its window holds; what a router's model does is not known here.
      const inputTokens = live.members ? request.estimatedInputTokens : Math.min(request.estimatedInputTokens, live.facts.contextLength)
      const together = Array.from(held.values()).reduce((sum, one) => (one.share === credential.share ? sum + one.micros : sum), 0)
      const reserved = reserve({ person: heldBy(credential), share: together }, {
        share,
        room: roomOf(ports.state(), credential, ports.now(), ports.saidOf?.(credential.id)),
        price: routedPrices.get(live.model.row) ?? live.price,
        inputTokens,
        maxOutputTokens: Math.min(request.maxOutputTokens ?? live.facts.defaultOutputTokens, live.facts.maxOutputTokens),
      })
      if (!reserved.ok) {
        release()
        return refuse(reserved.refusal)
      }
      undo.push(hold(credential.id, credential.share, reserved.micros))
      const startedMs = ports.now()
      const provider = { id: live.model.providerId, label: live.facts.providerLabel }
      asked = provider
      const sends: RequestLogRow[] = []
      let terms: { share: ShareRules; model: SharedModel } = { share, model: live.model }
      if (credential.budget !== null) {
        kept = reserved.micros
        undo.push(() => {
          if (kept > 0) keepHeld(credential.id, -kept).catch(error => ports.log(`[modelShare] giving back what a request held failed: ${String(error)}`))
        })
        const start = new Promise<void>(resolve => { isStarted = resolve })
        starting.add(start)
        void start.then(() => starting.delete(start))
        try {
          await keepHeld(credential.id, kept)
        } catch (error) {
          // Not sent: an app that ends now would forget what it costs.
          release()
          ports.log(`[modelShare] saving what a request may cost failed: ${String(error)}`)
          return refuse('busy')
        }
        // The sharer may have changed anything while it was written.
        const still = stillAllowed(caller, device, live.model, via)
        if ('refusal' in still) {
          release()
          return refuse(still.refusal)
        }
        terms = still
      }
      // Only now: a place is kept for a while after its reply, and a request that is not sent has none.
      const spot = crypto.randomUUID()
      if (!ports.takeSpot(caller.credentialId, spot, live.facts.displayName)) {
        release()
        return refuse('busy')
      }
      undo.push(() => ports.endReply(caller.credentialId, spot))

      noteSharingUsed()
      const outgoing = buildPayload(caller.credentialId, terms.share, request, { ...live, model: terms.model }, reserved.maxOutputTokens, sends)
      const { streamId } = (await ask(via, 'streamStart', outgoing)) as { streamId: string }
      const stopper = new AbortController()
      const stopped = new Promise<null>(resolve => stopper.signal.addEventListener('abort', () => resolve(null)))
      const stream: Stream = {
        key, id: billId, person: personKeyOf(credential), stopped, stop: stopper, credentialId: caller.credentialId, connectionId: caller.connectionId, path, device, resumes,
        kept: [], keptFrom: 0, keptBytes: 0, cut: 0, pushed: 0, whole: false, lapse: undefined, resumed: 0, outAt: 0, row: request.row, origin: originOf(outgoing), via, upstream: streamId,
        buffer: [], buffered: 0, over: false, ended: false, stopping: false, changed: new Set(),
        replyBytes: 0, count: createReplyCount(), words: new Set(), usage: null, told: false, sends, counted: Promise.resolve(),
      }

      const settle = async (): Promise<void> => {
        // Settles as soon as either the reply ends or someone stops it.
        const { ending, unanswered, refused } = await pump(stream)
        const ranMs = ports.now() - startedMs
        stream.over = true
        if (refused || ending.outcome === 'ok') ports.providerAnswered(provider, refused)
        if (ending.outcome === 'aborted') {
          await Promise.race([ask(via, 'streamCancel', { streamId }).catch(() => undefined), pause(STOP_WAIT_MS)])
        }
        // Which model a router's request went to is not looked at: it may think.
        const thinks = live.members !== null || live.facts.thinkingTiers.length > 0
        const tokens = tokensOf({
          usage: stream.usage,
          replyBytes: stream.replyBytes,
          complete: ending.outcome === 'ok',
          estimatedInputTokens: inputTokens,
          thinking: ending.outcome === 'aborted' && !stream.told && thinks ? { ranMs, maxOutputTokens: reserved.maxOutputTokens } : null,
        })
        // Turned away, or never sent: the provider charges nothing for it.
        const usage = unanswered ? {} : usageOf(tokens)
        const { sessionId, purpose, querySource } = outgoing.requestContext!
        const routed = live.members ? await routedRows(live, identity, stream.sends, usage) : null
        const sent = routed?.map(({ part }) => part)
        const parts: BillPart[] = sent ? routedParts(sent) : unanswered ? [] : [{ price: rateOf(live.price, tokens), tokens }]
        if (sent && partsMicros(parts) !== partsMicros(sent)) ports.log(`[modelShare] bill: a router's reply is stated at ${partsMicros(parts)} millionths of a dollar of ${partsMicros(sent)}, the most its line may`)
        const rows: RequestLogRow[] = routed?.map(({ row }) => row) ?? [{
          startedMs,
          durationMs: ports.now() - startedMs,
          sessionId,
          provider: live.model.providerId,
          model: live.model.modelId,
          purpose,
          source: querySource,
          person: identity,
          costMicros: unanswered ? 0 : costMicros(live.price, tokens),
          ...(unanswered ? {} : { rate: rateText(live.price, tokens) }),
          usage,
          ...ending,
          ...timingColumns(startedMs, takeStreamTimings(streamId)),
        }]
        const micros = rows.reduce((sum, row) => sum + row.costMicros!, 0)
        if (counts.size >= COUNTS_MAX) counts.delete(counts.keys().next().value!)
        counts.set(countKey(caller.credentialId, billId), { request: requestCount, reply: stream.count.numbers(ending.outcome === 'ok'), way: path.relayed ? WAY_RELAY : WAY_DIRECT })
        // Given back in the same write that counts the cost.
        const back = kept
        kept = 0
        release()
        /** The bill that made way for a new one in the change below. */
        const gone: { ledger: ShareLedger | null } = { ledger: null }
        // In the turn that gives the reservation back, so nothing slips in between.
        const counted = ports.apply(state =>
          changeLedger(
            markUsed(addCost(withHeld(state, caller.credentialId, -back), ports.now(), identity, micros), Math.floor(ports.now() / 1000), caller.credentialId),
            caller.credentialId,
            ledger => {
              // Not on the bill of a computer that took this one's place.
              if (ports.credential(caller.credentialId)?.deviceKey !== device) return ledger
              // While nobody has to sign, a bill whose lines get no slips makes way for a new one, so that no statement grows for ever.
              gone.ledger = !bills.enforced && ledger && ledger.lines.length >= UNSIGNED_LINES ? ledger : null
              return billed(gone.ledger ? null : ledger, Math.max(ports.now(), (ledger?.created ?? 0) + 1), { id: billId, row: request.row, parts, started: startedMs, ended: ports.now(), request: hash, reply: stream.replyBytes })
            },
          ))
        if (gone.ledger) bills.gaveUp(caller.credentialId, device, gone.ledger)
        stream.ended = true
        wake(stream)
        for (const row of rows) ports.record(row, via)
        await counted
      }
      streams.set(key, stream)
      stream.counted = settle()
        .catch(error => ports.log(`[modelShare] counting a request failed: ${String(error)}`))
        .finally(() => {
          // Whatever went wrong: the person's place is free and the reply has an end.
          release()
          stream.over = true
          stream.ended = true
          wake(stream)
        })
      counting.add(stream.counted)
      void stream.counted.then(() => counting.delete(stream.counted))
      const at = givenUp.get(key)
      givenUp.delete(key)
      // The connection went while the provider was being asked, or the rest was asked for and refused meanwhile: nobody will read this.
      if (caller.signal.aborted || disposed || (at !== undefined && Date.now() - at <= limits.holdMs)) stop(stream)
      else {
        void deliver(stream).catch(error => {
          ports.log(`[modelShare] passing a reply on failed: ${String(error)}`)
          stop(stream)
        })
      }
      return { ok: true }
    } catch (error) {
      release()
      ports.log(`[modelShare] a shared request could not be sent: ${String(error)}`)
      // No key to send with is the account's; a host that went away says nothing about the provider, and may be back in a moment.
      const { code } = readFailure({ type: 'provider_error', message: String(error) }).chunk.error
      if (asked && code === 'provider_refused') ports.providerAnswered(asked, true)
      return refuse(!asked || code === 'provider_failed' || code === 'provider_busy' ? 'busy' : 'provider_refused')
    } finally {
      isStarted()
    }
  }

  return {
    start,
    gaveUp: bills.gaveUp,
    async sign(caller, payload) {
      const signed = readSlips((payload as { signed?: unknown } | null)?.signed)
      if (!signed) throw wireError('bad_payload', 'sign wants { signed }')
      await Promise.race([bills.take(caller.credentialId, signed), pause(SLIPS_WAIT_MS)])
      return null
    },
    async cancel(caller, payload) {
      if (!isCancel(payload)) throw wireError('bad_payload', 'streamCancel wants { id }')
      const key = keyOf(caller, payload.id)
      const stream = streams.get(key)
      // It may be on its way here still, over a connection that is gone.
      if (!stream && hasAccess(caller.credentialId) && !disposed) giveUp(key)
      // Security: not by a computer that took the place of the one that asked.
      if (stream && ports.credential(caller.credentialId)?.deviceKey === stream.device) {
        stop(stream)
        // Not for ever: whoever cancelled takes a sharer that does not answer for gone.
        await Promise.race([stream.counted, pause(COUNT_WAIT_MS)])
      }
      return { bill: bills.of(caller.credentialId) }
    },
    async resume(caller, payload) {
      const asked = readStreamResume(payload)
      if (!asked) throw wireError('bad_payload', 'streamResume wants { id, seq }')
      const key = keyOf(caller, asked.id)
      const stream = streams.get(key)
      // It may be on its way here still: once it is, it is not served for somebody who was told that it is gone.
      if (!stream && hasAccess(caller.credentialId) && !disposed) giveUp(key)
      // Security: only the computer that sent the request, while its place is one that may be used.
      if (!stream || !stream.resumes || !mayTake(stream) || disposed) return { ok: false }
      const path = ports.replyPath(caller.connectionId)
      if (!path) throw wireError('bad_payload', 'the connection does not take replies')
      const isLate = stream.outAt > 0 && Date.now() > stream.outAt + 2 * limits.holdMs
      const isTooOften = isResending(stream) || stream.resumed >= limits.resumesPerReply || !pieces.countRequest(stream.person)
      if (asked.seq < stream.keptFrom || asked.seq > stream.cut || isLate || isTooOften) {
        // Not kept any more, or never made, or asked for too often: nobody takes the rest.
        stop(stream)
        return { ok: false }
      }
      stream.resumed += 1
      // While a connection has it, it does not end between two parts; its last one going out again says how long it is kept.
      clearTimeout(stream.lapse)
      if (stream.ended) trim(stream)
      stream.connectionId = caller.connectionId
      stream.path = path
      if (path.relayed) joinFrom(stream, asked.seq)
      stream.pushed = asked.seq
      wake(stream)
      return { ok: true }
    },
    isServing: connectionId => Array.from(streams.values()).some(stream => stream.connectionId === connectionId && !isOut(stream)),
    connectionEnded(connectionId) {
      for (const stream of Array.from(streams.values())) {
        if (stream.connectionId !== connectionId) continue
        // A computer whose access ended cannot take it up again.
        if (!stream.resumes || !mayTake(stream)) {
          stop(stream)
          continue
        }
        stream.connectionId = null
        stream.path = null
        lapseLater(stream)
        wake(stream)
        if (stream.ended) trim(stream)
      }
    },
    peopleChanged() {
      intake.peopleChanged()
      // What is kept for a computer that cannot take it up any more.
      for (const stream of Array.from(streams.values())) if ((stream.path === null || isOut(stream)) && !mayTake(stream)) stop(stream)
    },
    async dispose() {
      disposed = true
      intake.dispose()
      for (const stream of Array.from(streams.values())) stop(stream)
      // Not for ever: a host that does not answer leaves it counted as spent.
      if (starting.size > 0) await Promise.race([Promise.all(starting), pause(STOP_WAIT_MS)])
      while (counting.size > 0) await Promise.all(counting)
      // The bills go on with what the disk took meanwhile, before they are saved for the last time.
      await Promise.race([bills.settled(), pause(STOP_WAIT_MS)])
    },
  }
}
