/**
 * Contract: serves `modelShare.streamStart`, `streamRead` and `streamCancel`
 * (F-47). A request passes, in this order: who asks and whether they may now;
 * its turn, one of a person at a time; the sending rate; the request rate; the
 * whole request, its format and size (`requestIntake`); its model; a place to
 * run in; the two limits; a spot. Only then is it built and sent, on the
 * same path as this person's own requests. A refused one leaves nothing
 * reserved.
 *
 * A stream belongs to the connection that started it: no other can read or
 * cancel it, and it is cancelled when the connection ends or nobody reads it.
 * However it ends, its cost is counted once and one usage row is written; for
 * a router's model, one row per send, each at the price of the model it went to.
 * The same is one line of the person's bill, which the last read or the cancel
 * is answered with. While too much of that is not signed, nothing is served.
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
import { BILLS_ENFORCED, isSignedBy, type BillPart, type BillStatement, type SignedBill } from '../bill/bill'
import { utf8 } from '../bytes'
import {
  isStreamStartPiece,
  readStreamStart,
  type ModelShareChunk,
  type ModelShareReplyPart,
  type ModelShareStreamCancelReply,
  type ModelShareStreamReadReply,
  type ModelShareStreamStartAnswer,
  type ModelShareStreamStartReply,
  type ModelShareUsage,
  type ShareRefusal,
} from '../wire'
import { createPace, type Rate } from './pace'
import { billed, changeLedger, UNSIGNED_LINES, isSignatureDue, statementOf, takeBill as withBill } from './ledger'
import { readFailure, replyBytes, restoreSignatures, shareChunk, type SignatureOrigin, type StreamFailure } from './replyFilter'
import { createRequestGate, type RequestGateLimits } from './requestGate'
import { createRequestIntake, type RequestIntakeLimits } from './requestIntake'
import type { ShareRequest } from './requestReader'
import { allowedTiers, liveModel, tierFor, type LiveModel, type ModelSource } from './sharedModels'
import { markUsed, shareOf, standingOf, type Standing } from './people'
import { randomBase64Url } from './shareStore'
import { identityOf, type ShareCredential, type ShareRules, type ShareState } from './shareState'
import { addCost, costMicros, limitReached, reserve, type EffectivePrice, type TokenCounts } from './spending'

export type ShareRequestLimits = RequestGateLimits & RequestIntakeLimits & {
  /** How long a start waits for the same person's last one to be answered. */
  lineWaitMs: number
  /** Longest the answer to a start and to a read is held back for the rate. All waits of a start together stay well under what the consumer waits. */
  startHoldMs: number
  readHoldMs: number
  /** How fast one person may send and receive; absent: no limit. */
  upload?: Rate
  download?: Rate
  /** Longest a read stays open. */
  readWaitMs: number
  /** How long chunks are collected after a first one. */
  gatherMs: number
  /** Between two parts of a reply through the relay, which counts messages and not bytes. */
  relayedPartMs: number
  /** Bytes of JSON one read pushes. */
  pushBytes: number
  /** A stream nobody has read for this long is cancelled. */
  unreadMs: number
  /** UTF-8 bytes of reply kept for a slow reader before the provider is read no further. */
  bufferBytes: number
}

export const SHARE_REQUEST_LIMITS: ShareRequestLimits = {
  perMinute: 60,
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
  readWaitMs: 20_000,
  gatherMs: 50,
  relayedPartMs: 250,
  pushBytes: 128 * 1024,
  unreadMs: 30_000,
  bufferBytes: 1024 * 1024,
}

/** What a shared request is filed under in the usage log. */
export const SHARED_SOURCE = 'shared'
/** Longest a cancelled stream may take to stop before its cost is counted anyway. */
const STOP_WAIT_MS = 2_000
/** What a reply without a usage report is charged by. */
const BYTES_PER_TOKEN = 3
const BUSY_RETRY_SECONDS = 5
/** Longest the end of a reply is held back for its bill. */
const BILL_WAIT_MS = 200
/** Longest an answer to a cancel waits for its use to be counted. */
const COUNT_WAIT_MS = 3_000

export type ShareRequestPorts = {
  state(): ShareState
  credential(id: string): ShareCredential | undefined
  /** Applies a change that cannot be refused, and saves it. */
  apply(step: (state: ShareState) => ShareState): Promise<void>
  /** The same for a change that nobody else sees. */
  keep(step: (state: ShareState) => ShareState): Promise<void>
  /** The fingerprint of this sharer's key, base64url. */
  fingerprint(): Promise<string>
  models: ModelSource
  /** The path this person's own model requests take, or null while the host is away. */
  send(): BrowserBridgeTransport | null
  record(row: RequestLogRow, via: BrowserBridgeTransport): void
  takeSpot(credentialId: string, reply: string, modelName: string): boolean
  endReply(credentialId: string, reply: string): void
  /** The sharer's own account at this provider was turned away, or answered again. */
  providerAnswered(provider: { id: string; label: string }, refused: boolean): void
  /** How parts of a reply are pushed to a connection; null: it does not take them. */
  reader?(connectionId: string): { relayed: boolean; push(part: ModelShareReplyPart): void } | null
  /** Ends the connection of someone whose access is over, once the answer is out. */
  endAccess(credentialId: string, refusal: Extract<Standing, 'revoked' | 'expired'>): void
  now(): number
  log(message: string): void
  /** `BILLS_ENFORCED` unless said otherwise. */
  enforceBills?: boolean
}

export type Caller = { connectionId: string; credentialId: string; signal: AbortSignal }

export type ShareRequests = {
  start(caller: Caller, payload: unknown): Promise<ModelShareStreamStartAnswer>
  read(caller: Caller, payload: unknown): Promise<ModelShareStreamReadReply>
  cancel(caller: Caller, payload: unknown): Promise<ModelShareStreamCancelReply>
  connectionEnded(connectionId: string): void
  /** Someone's access may be over: what is kept of their requests goes. */
  peopleChanged(): void
  /** Cancels everything; resolves when all of it is counted. */
  dispose(): Promise<void>
}

/** `members`: where the model's router may send it; null for a model of any other provider. */
type AskedModel = LiveModel & { members: ReadonlySet<string> | null }

type Ending = Pick<RequestLogRow, 'outcome' | 'failureKind' | 'httpStatus'>

type Stream = {
  id: string
  identity: string
  credentialId: string
  connectionId: string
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
  halt(): void
  reading: boolean
  /** When its last part went out. */
  sentAt: number
  unread: ReturnType<typeof setTimeout> | undefined
  /** Wakes the reader and the pump. */
  changed: Set<() => void>
  replyBytes: number
  usage: ModelShareUsage | null
  /** A router's sends that are over. */
  sends: RequestLogRow[]
  counted: Promise<void>
}

const NO_USAGE: ModelShareUsage = {
  input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
}

const mergeUsage = (before: ModelShareUsage | null, reported: ModelShareUsage): ModelShareUsage => {
  const known = before ?? NO_USAGE
  // A later report replaces a figure only when it carries one.
  return {
    input_tokens: reported.input_tokens || known.input_tokens,
    output_tokens: reported.output_tokens || known.output_tokens,
    cache_read_input_tokens: reported.cache_read_input_tokens || known.cache_read_input_tokens,
    cache_creation_input_tokens: reported.cache_creation_input_tokens || known.cache_creation_input_tokens,
  }
}

/** What the provider's replay signatures name for a request to this provider and model. */
const originOf = ({ providerId = '', model = '' }: Pick<BridgeModelRequestPayload, 'providerId' | 'model'>): SignatureOrigin =>
  ({ providerId, modelId: resolveModelId(providerId, model) })

const usageOf = (tokens: TokenCounts): RequestLogRow['usage'] =>
  ({ inputTokens: tokens.input, outputTokens: tokens.output, cacheReadTokens: tokens.cacheRead, cacheWriteTokens: tokens.cacheWrite })

/** Its last chunk is here, and only the count of it can still follow. */
const isAtEnd = ({ over, buffer }: Stream): boolean =>
  over || buffer.some(({ type }) => type === 'message_delta' || type === 'error')

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

const isStreamRef = (value: unknown, keys: readonly string[]): value is { stream: string; waitMs?: number } => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { stream, waitMs } = value as { stream?: unknown; waitMs?: unknown }
  return typeof stream === 'string' && Object.keys(value).every(key => keys.includes(key)) &&
    (waitMs === undefined || (typeof waitMs === 'number' && Number.isFinite(waitMs) && waitMs >= 0))
}

export function createShareRequests(ports: ShareRequestPorts, limits: ShareRequestLimits = SHARE_REQUEST_LIMITS): ShareRequests {
  const enforceBills = ports.enforceBills ?? BILLS_ENFORCED
  const gate = createRequestGate(limits, () => ports.now())
  const streams = new Map<string, Stream>()
  /** Reserved by requests still running, by identity. */
  const held = new Map<string, { share: string; micros: number }>()
  /** One made-up session per person: nothing of the consumer's own ids reaches a provider. */
  const sessions = new Map<string, string>()
  /** By row: the price of the model a router last sent it to, to reserve the next request at. */
  const routedPrices = new Map<string, EffectivePrice>()
  const counting = new Set<Promise<void>>()
  const line = createRequestGate({ perMinute: Infinity, perPerson: 1, total: Infinity, waiting: 1, waitMs: limits.lineWaitMs }, () => ports.now())
  const sending = createPace(limits.upload, limits.startHoldMs, () => ports.now())
  const receiving = createPace(limits.download, limits.readHoldMs, () => ports.now())
  let disposed = false

  const hold = (identity: string, share: string, micros: number): (() => void) => {
    held.set(identity, { share, micros: (held.get(identity)?.micros ?? 0) + micros })
    return () => {
      const left = held.get(identity)!.micros - micros
      if (left > 0) held.set(identity, { share, micros: left })
      else held.delete(identity)
    }
  }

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
    if (chunk.type === 'message_delta') stream.usage = mergeUsage(stream.usage, chunk.usage)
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
          await untilChanged(stream, limits.unreadMs)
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

  const tokensOf = (stream: Stream, request: ShareRequest, complete: boolean): TokenCounts => {
    const usage = stream.usage ?? NO_USAGE
    const input = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
    const reported = usage.output_tokens > 0
    const estimated = Math.ceil(stream.replyBytes / BYTES_PER_TOKEN)
    return {
      input: input > 0 ? usage.input_tokens : request.estimatedInputTokens,
      cacheRead: usage.cache_read_input_tokens,
      cacheWrite: usage.cache_creation_input_tokens,
      // A reply cut short has no final count, only what was already passed on.
      output: complete && reported ? usage.output_tokens : Math.max(usage.output_tokens, estimated),
    }
  }

  /** A router's sends as usage rows. What the reply used is the last one's; an earlier one has what it reported before it failed. */
  const routedRows = (row: string, person: string, sends: readonly RequestLogRow[], replied: RequestLogRow['usage']): Promise<{ row: RequestLogRow; part: BillPart }[]> =>
    Promise.all(sends.map(async (send, at) => {
      const last = at === sends.length - 1
      const usage = (last ? replied : send.usage) ?? {}
      const price = await ports.models.priceAt(send.provider, send.model)
      if (last) routedPrices.set(row, price)
      const { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage
      const tokens = { input: inputTokens, output: outputTokens, cacheRead: cacheReadTokens, cacheWrite: cacheWriteTokens }
      return { row: { ...send, usage, person, costMicros: costMicros(price, tokens) }, part: { price, tokens } }
    }))

  const stop = (stream: Stream): void => {
    clearTimeout(stream.unread)
    streams.delete(stream.id)
    if (stream.stopping || stream.ended) return
    stream.stopping = true
    stream.halt()
    wake(stream)
  }

  const armUnread = (stream: Stream): void => {
    clearTimeout(stream.unread)
    stream.unread = setTimeout(() => stop(stream), limits.unreadMs)
  }

  const own = (caller: Caller, id: string): Stream | null => {
    const stream = streams.get(id)
    return stream && stream.connectionId === caller.connectionId ? stream : null
  }

  const billOf = (credentialId: string): BillStatement | null => statementOf(ports.credential(credentialId)?.ledger ?? null)
  /** The bill the person has to sign before anything is served; null when nothing is due. */
  const billDue = (credentialId: string): BillStatement | null => {
    const credential = ports.credential(credentialId)
    if (!credential || !isSignatureDue(credential.ledger, credential.dailyAllowance)) return null
    if (enforceBills) return billOf(credentialId)
    ports.log(`[modelShare] bill: ${credential.ledger!.lines.length} replies are not signed; a request would wait here`)
    return null
  }
  const saved = (work: Promise<void>): void =>
    void work.catch(error => ports.log(`[modelShare] saving a bill failed: ${String(error)}`))

  /** Security: a signature that does not check out is dropped, and what it was for stays unsigned. */
  const checkBill = async (credentialId: string, bill: SignedBill): Promise<void> => {
    const consumer = ports.credential(credentialId)?.deviceKey
    if (!consumer || !(await isSignedBy({ consumer, sharer: await ports.fingerprint() }, bill))) return
    // Another computer may have taken the place while that was checked.
    if (ports.credential(credentialId)?.deviceKey !== consumer) return
    const { ledger } = ports.credential(credentialId)!
    if (!ledger) ports.log('[modelShare] bill: signed, and not known here')
    if (!ledger && !enforceBills) return
    const step = (state: ShareState): ShareState => withBill(state, credentialId, bill)
    // That it is lost is shown in the list.
    saved(ledger ? ports.keep(step) : ports.apply(step))
    const { signed = null } = ports.credential(credentialId)?.ledger ?? {}
    if (ledger && signed !== ledger.signed) ports.log(`[modelShare] bill: signed up to reply ${bill.seq}, ${bill.micros} millionths of a dollar`)
    else if (ledger && bill.seq > (ledger.signed?.seq ?? 0)) ports.log(`[modelShare] bill: the total signed for reply ${bill.seq} is not the one here`)
  }
  /** One whose check fails counts as not signed. */
  const takeBill = (credentialId: string, bill: SignedBill): Promise<void> =>
    checkBill(credentialId, bill).catch(error => ports.log(`[modelShare] bill: could not be checked: ${String(error)}`))

  /** One start of a person at a time; of the next, one waits and the others are turned away unread. */
  const start = async (caller: Caller, payload: unknown): Promise<ModelShareStreamStartAnswer> => {
    const first = checkCaller(caller.credentialId)
    if ('refusal' in first) return refuse(first.refusal)
    const asked = readStreamStart(payload)
    if (!asked) throw wireError('bad_payload', 'not a shared model request')
    const { request } = asked
    const identity = identityOf(first.credential)
    const received = (): void => {
      if (limits.upload) sending.spend(identity, utf8(JSON.stringify(payload)).byteLength)
    }
    const leaveLine = await line.admit(identity, caller.signal)
    if (!leaveLine) {
      received()
      return refuse('busy')
    }
    try {
      const tooSoonMs = await sending.wait(identity, caller.signal)
      if (tooSoonMs > 0 || disposed || caller.signal.aborted) return refuse('busy', tooSoonMs)
      received()
      const now = checkCaller(caller.credentialId)
      if ('refusal' in now) return refuse(now.refusal)
      // Before the payload is read or rebuilt: that is the costly part of refusing it.
      const goesOn = isStreamStartPiece(request) && request.piece > 1
      if (!goesOn && !gate.countRequest(identity)) return refuse('busy')
      const taken = await intake.take(caller.credentialId, request)
      if ('answer' in taken) {
        const waitSeconds = Math.ceil(sending.owedMs(identity) / 1000)
        // Refused as too fast, the next piece would have the whole request start again.
        return 'more' in taken.answer && waitSeconds > 0 ? { ...taken.answer, waitSeconds } : taken.answer
      }
      if ('refusal' in taken) return refuse(taken.refusal)
      const kept = taken.kept ? { kept: true as const } : {}
      if (asked.signed) {
        await takeBill(caller.credentialId, asked.signed)
        const known = checkCaller(caller.credentialId)
        if ('refusal' in known) return refuse(known.refusal)
      }
      const unsigned = billDue(caller.credentialId)
      if (unsigned) return { ok: false, signFirst: true, bill: unsigned, ...kept }
      return { ...(await serve(caller, identity, asked.id, taken.request)), ...kept }
    } finally {
      leaveLine()
    }
  }

  const serve = async (caller: Caller, identity: string, billId: string, request: ShareRequest): Promise<ModelShareStreamStartReply> => {
    const device = ports.credential(caller.credentialId)?.deviceKey
    if (!(await findModel(caller.credentialId, request.row))) return refuse('model_not_shared')

    const leaveGate = await gate.admit(identity, caller.signal)
    if (!leaveGate) return refuse('busy')

    const undo: (() => void)[] = [leaveGate]
    const release = (): void => {
      for (const step of undo.splice(0).reverse()) step()
    }
    let asked: { id: string; label: string } | null = null
    try {
      const live = await findModel(caller.credentialId, request.row)
      const via = ports.send()
      // Things may have changed while it waited; from here to the send nothing else runs.
      const now = checkCaller(caller.credentialId)
      const refusal: ShareRefusal | null =
        'refusal' in now ? now.refusal : !live ? 'model_not_shared' : !via || disposed || caller.signal.aborted ? 'busy' : null
      if (refusal || 'refusal' in now || !live || !via) {
        release()
        return refuse(refusal ?? 'busy')
      }
      const { credential, share } = now
      const together = Array.from(held.values()).reduce((sum, one) => (one.share === credential.share ? sum + one.micros : sum), 0)
      const reserved = reserve(ports.state(), ports.now(), { person: held.get(identity)?.micros ?? 0, share: together }, {
        share,
        identity,
        dailyAllowance: credential.dailyAllowance,
        price: routedPrices.get(live.model.row) ?? live.price,
        inputTokens: request.estimatedInputTokens,
        maxOutputTokens: Math.min(request.maxOutputTokens ?? live.facts.defaultOutputTokens, live.facts.maxOutputTokens),
      })
      if (!reserved.ok) {
        release()
        return refuse(reserved.refusal)
      }
      undo.push(hold(identity, credential.share, reserved.micros))
      const id = crypto.randomUUID()
      if (!ports.takeSpot(caller.credentialId, id, live.facts.displayName)) {
        release()
        return refuse('busy')
      }
      undo.push(() => ports.endReply(caller.credentialId, id))

      const startedMs = ports.now()
      const provider = { id: live.model.providerId, label: live.facts.providerLabel }
      asked = provider
      const sends: RequestLogRow[] = []
      const outgoing = buildPayload(caller.credentialId, share, request, live, reserved.maxOutputTokens, sends)
      const { streamId } = (await ask(via, 'streamStart', outgoing)) as { streamId: string }
      let halt!: () => void
      const stopped = new Promise<null>(resolve => { halt = () => resolve(null) })
      const stream: Stream = {
        id, identity, stopped, halt, credentialId: caller.credentialId, connectionId: caller.connectionId, row: request.row, origin: originOf(outgoing), via, upstream: streamId,
        buffer: [], buffered: 0, over: false, ended: false, stopping: false, reading: false, sentAt: 0, unread: undefined, changed: new Set(),
        replyBytes: 0, usage: null, sends, counted: Promise.resolve(),
      }

      const finish = async (): Promise<void> => {
        // Settles as soon as either the reply ends or someone stops it.
        const { ending, unanswered, refused } = await pump(stream)
        stream.over = true
        if (refused || ending.outcome === 'ok') ports.providerAnswered(provider, refused)
        if (ending.outcome === 'aborted') {
          await Promise.race([ask(via, 'streamCancel', { streamId }).catch(() => undefined), pause(STOP_WAIT_MS)])
        }
        const tokens = tokensOf(stream, request, ending.outcome === 'ok')
        // Turned away, or never sent: the provider charges nothing for it.
        const usage = unanswered ? {} : usageOf(tokens)
        const { sessionId, purpose, querySource } = outgoing.requestContext!
        const routed = live.members ? await routedRows(live.model.row, identity, stream.sends, usage) : null
        const parts: BillPart[] = routed?.map(({ part }) => part) ?? (unanswered ? [] : [{ price: live.price, tokens }])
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
          usage,
          ...ending,
          ...timingColumns(startedMs, takeStreamTimings(streamId)),
        }]
        const micros = rows.reduce((sum, row) => sum + row.costMicros!, 0)
        release()
        // In the turn that gives the reservation back, so nothing slips in between.
        const counted = ports.apply(state =>
          changeLedger(
            markUsed(addCost(state, ports.now(), identity, micros), Math.floor(ports.now() / 1000), caller.credentialId),
            caller.credentialId,
            // Not on the bill of a computer that took this one's place. While nobody has to sign, the statement is not to grow for ever.
            ledger => ports.credential(caller.credentialId)?.deviceKey !== device || (!enforceBills && (ledger?.lines.length ?? 0) >= UNSIGNED_LINES) ? ledger : billed(ledger, ports.now(), { id: billId, row: request.row, parts }),
          ))
        stream.ended = true
        wake(stream)
        for (const row of rows) ports.record(row, via)
        await counted
      }
      streams.set(id, stream)
      stream.counted = finish().catch(error => ports.log(`[modelShare] counting a request failed: ${String(error)}`))
      counting.add(stream.counted)
      void stream.counted.then(() => counting.delete(stream.counted))
      // The connection went while the provider was being asked: nobody will read this.
      if (caller.signal.aborted || disposed) stop(stream)
      else armUnread(stream)
      return { ok: true, stream: id }
    } catch (error) {
      release()
      // No key to send with is the account's; a host that went away says nothing about the provider.
      if (asked && readFailure({ type: 'provider_error', message: String(error) }).chunk.error.code === 'provider_refused') {
        ports.providerAnswered(asked, true)
      }
      ports.log(`[modelShare] a shared request could not be sent: ${String(error)}`)
      return refuse('provider_refused')
    }
  }

  return {
    start,
    async read(caller, payload) {
      if (!isStreamRef(payload, ['stream', 'waitMs'])) throw wireError('bad_payload', 'streamRead wants { stream, waitMs? }')
      const stream = own(caller, payload.stream)
      if (!stream) throw wireError('not_found', 'no such stream')
      if (stream.reading) throw wireError('conflict', 'the stream is already being read')
      stream.reading = true
      clearTimeout(stream.unread)
      let late = false
      let waited: ReturnType<typeof setTimeout> | undefined
      let pushed = 0
      let pushedBytes = 0
      const isOver = (): boolean => stream.ended || stream.stopping || caller.signal.aborted
      try {
        waited = setTimeout(() => {
          late = true
          wake(stream)
        }, Math.min(payload.waitMs ?? limits.readWaitMs, limits.readWaitMs))
        for (;;) {
          if ((await receiving.wait(stream.identity, caller.signal)) > 0) return { chunks: [], pushed, done: false }
          while (stream.buffer.length === 0 && !late && !isOver()) await untilChanged(stream, limits.readWaitMs, caller.signal)
          const reader = ports.reader?.(caller.connectionId) ?? null
          if (stream.buffer.length > 0) {
            const now = Date.now()
            const sendAt = Math.max(now + limits.gatherMs, reader?.relayed ? stream.sentAt + limits.relayedPartMs : 0)
            // The end waits for nothing more to come.
            for (let left = sendAt - now; left > 0 && !isAtEnd(stream) && !isOver(); left = sendAt - Date.now()) {
              await untilChanged(stream, left, caller.signal)
            }
          }
          // The end of a reply waits a moment for its bill, which would take an answer of its own.
          const billBy = Date.now() + BILL_WAIT_MS
          while (isAtEnd(stream) && !isOver() && Date.now() < billBy) await untilChanged(stream, BILL_WAIT_MS, caller.signal)
          // An answer nobody gets must not take the chunks with it.
          if (caller.signal.aborted) return { chunks: [], pushed, done: false }
          const chunks = stream.buffer
          const done = stream.ended || stream.stopping
          const goesOn = reader !== null && chunks.length > 0 && !late && !done && !isAtEnd(stream)
          const bytes = goesOn || limits.download ? utf8(JSON.stringify(chunks)).byteLength : 0
          stream.buffer = []
          stream.buffered = 0
          stream.sentAt = Date.now()
          if (limits.download) receiving.spend(stream.identity, bytes)
          wake(stream)
          if (goesOn && pushedBytes + bytes <= limits.pushBytes) {
            pushed += 1
            pushedBytes += bytes
            reader.push({ stream: stream.id, chunks })
            continue
          }
          if (!done) return { chunks, pushed, done }
          streams.delete(stream.id)
          const bill = billOf(stream.credentialId)
          return { chunks, pushed, done, ...(bill ? { bill } : {}) }
        }
      } finally {
        clearTimeout(waited)
        stream.reading = false
        if (streams.has(stream.id)) armUnread(stream)
      }
    },
    async cancel(caller, payload) {
      if (!isStreamRef(payload, ['stream'])) throw wireError('bad_payload', 'streamCancel wants { stream }')
      const stream = own(caller, payload.stream)
      if (stream) {
        stop(stream)
        // Not for ever: whoever cancelled takes a sharer that does not answer for gone.
        await Promise.race([stream.counted, pause(COUNT_WAIT_MS)])
      }
      return { bill: billOf(caller.credentialId) }
    },
    connectionEnded(connectionId) {
      for (const stream of Array.from(streams.values())) if (stream.connectionId === connectionId) stop(stream)
    },
    peopleChanged: () => intake.peopleChanged(),
    async dispose() {
      disposed = true
      intake.dispose()
      for (const stream of Array.from(streams.values())) stop(stream)
      while (counting.size > 0) await Promise.all(counting)
    },
  }
}
