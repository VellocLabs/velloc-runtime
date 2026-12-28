/**
 * Contract: sends one model request to a sharer and passes the reply on
 * (F-47). It is the consumer's end of `modelShare.streamStart`, `streamRead`
 * and `streamCancel`. A reply that breaks off is an error, never a short
 * answer. A connection found dead before the request goes out is replaced
 * once; a request that went out is never sent again, since the sharer may have
 * taken it. The one exception is a change the sharer says it did not take: the
 * whole request follows, once.
 *
 * Security: the request is written in the closed format, and the bytes of the
 * whole of it are what the egress check sees, also when only a change is sent.
 */
import type { SharedModelExchange, SharedModelSource } from '../../../models/drivers/sharedModelStream'
import { isRuntimeRequestError } from '../../runtimeClient'
import type { RequestBase, RequestBases } from '../delta/requestBases'
import { requestBase, writeDelta } from '../delta/requestDelta'
import {
  MODEL_SHARE_STREAM_CANCEL_ACTION,
  MODEL_SHARE_STREAM_READ_ACTION,
  MODEL_SHARE_STREAM_START_ACTION,
  type ModelShareStreamStartReply,
} from '../wire'
import { failureEvent, type SharedFailure } from './failures'
import { isNeedFull, readStartReply, readStreamReply } from './replyReader'
import { writeShareRequest } from './requestWriter'
import { createReplyReader } from './sharedReply'
import type { LiveConnection, SharerConnection } from './sharerConnection'
import { LinkError } from './relayDial'
import type { SharedProviderRecord } from './sharedProviders'

/** What the sharer accepts in one request; checked here so that a larger one is not sent for nothing. */
const REQUEST_BYTES_MAX = 12 * 1024 * 1024
/** Longer than a sharer lets a request wait for its turn. */
const START_TIMEOUT_MS = 60_000
const READ_WAIT_MS = 15_000
const READ_TIMEOUT_MS = 40_000
const CANCEL_TIMEOUT_MS = 5_000

export type SharedSourcePorts = {
  record(providerId: string): SharedProviderRecord | undefined
  /** What this person calls the sharer. */
  nameOf(providerId: string): string
  connection(providerId: string): SharerConnection
  /** The requests the sharers said they kept, by credential. */
  bases: RequestBases
  /** A request ended: `null` when the sharer served it. */
  ended(providerId: string, failure: SharedFailure | null): void
  readTimeoutMs?: number
}

type Outgoing = { person: string; row: string; request: Record<string, unknown>; whole: RequestBase }
type Ending = { failure: SharedFailure; retryAfterSeconds?: number } | null

export function createSharedSource(ports: SharedSourcePorts): SharedModelSource {
  /** Reads the reply to its end. */
  const readReply = async (live: LiveConnection, stream: string, row: string, exchange: SharedModelExchange): Promise<Ending> => {
    const step = createReplyReader(row)
    const timeoutMs = ports.readTimeoutMs ?? READ_TIMEOUT_MS
    let finished = false
    for (;;) {
      const answer = await live.request(MODEL_SHARE_STREAM_READ_ACTION, { stream, waitMs: READ_WAIT_MS }, { timeoutMs, signal: exchange.signal })
      const reply = readStreamReply(answer, row)
      if (!reply) return { failure: 'version_mismatch' }
      exchange.answered()
      for (const chunk of reply.chunks) {
        const next = step(chunk)
        if ('failure' in next) return next
        exchange.push(next.events)
        finished ||= chunk.type === 'message_delta'
      }
      if (finished) return null
      // Over without its end: cut off, not answered.
      if (reply.done) return { failure: 'sharer_offline' }
    }
  }

  /** Sends the request, as a change where the sharer has one to change. Null: an answer nobody understands. */
  const begin = async (live: LiveConnection, { person, request, whole }: Outgoing, signal: AbortSignal): Promise<ModelShareStreamStartReply | null> => {
    const send = (payload: unknown): Promise<unknown> => live.request(MODEL_SHARE_STREAM_START_ACTION, payload, { timeoutMs: START_TIMEOUT_MS, signal })
    const delta = writeDelta(ports.bases.of(person), whole, request)
    let answer: unknown = null
    if (delta) {
      try {
        answer = await send(delta)
      } catch (error) {
        // A sharer that went back to a version without changes.
        if (!isRuntimeRequestError(error) || error.code !== 'bad_payload') throw error
        answer = { ok: false, needFull: true }
      }
      if (isNeedFull(answer)) ports.bases.drop(person, delta.base)
    }
    if (!delta || isNeedFull(answer)) answer = await send(request)
    const reply = readStartReply(answer)
    if (reply?.kept) ports.bases.keep(person, whole)
    return reply
  }

  const exchangeOver = async (live: LiveConnection, fresh: boolean, outgoing: Outgoing, exchange: SharedModelExchange): Promise<Ending | 'not_started'> => {
    const { signal } = exchange
    const { row } = outgoing
    let stream: string | null = null
    let ending: Ending | undefined
    if (!fresh) {
      try {
        await live.ensureAlive()
      } catch (error) {
        const failure = live.failureOf(error)
        return failure === 'sharer_offline' ? 'not_started' : { failure }
      }
      if (signal.aborted) return null
    }
    try {
      const started = await begin(live, outgoing, signal)
      if (!started) return { failure: 'version_mismatch' }
      if (!started.ok) {
        const { refusal, retryAfterSeconds } = started
        return { failure: refusal, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) }
      }
      stream = started.stream
      exchange.answered()
      ending = await readReply(live, stream, row, exchange)
      return ending
    } catch (error) {
      return { failure: live.failureOf(error) }
    } finally {
      // Not read to its end: the sharer need not go on.
      if (stream !== null && ending !== null) {
        void live.request(MODEL_SHARE_STREAM_CANCEL_ACTION, { stream }, { timeoutMs: CANCEL_TIMEOUT_MS }).catch(() => undefined)
      }
    }
  }

  return {
    async run(payload, row, exchange) {
      const providerId = payload.providerId ?? ''
      const record = ports.record(providerId)
      if (!record) throw new Error(`provider_error: the shared provider ${providerId} is not set up`)
      const finish = (ending: Ending): void => {
        if (exchange.signal.aborted) return
        ports.ended(providerId, ending && ending.failure)
        if (!ending) return
        const now = ports.record(providerId) ?? record
        const model = now.offer?.models.find(offered => offered.row === row)?.displayName
        exchange.push([failureEvent(ending.failure, {
          sharer: ports.nameOf(providerId),
          offer: now.offer,
          ...(model !== undefined ? { model } : {}),
          ...(ending.retryAfterSeconds !== undefined ? { retryAfterSeconds: ending.retryAfterSeconds } : {}),
        })])
      }
      if (record.credentialId === null) {
        const waiting = record.status === 'invite_used' || record.status === 'invite_invalid' || record.status === 'invite_lapsed'
        return finish({ failure: waiting ? 'invite_invalid' : 'sharer_offline' })
      }
      const text = JSON.stringify(writeShareRequest(payload, row))
      const body = new TextEncoder().encode(text)
      exchange.checkOutgoing(body)
      if (body.byteLength > REQUEST_BYTES_MAX) return finish({ failure: 'request_too_large' })
      // A copy: the session goes on changing what the payload refers to.
      const request = JSON.parse(text) as Record<string, unknown>
      const whole = await requestBase(body)
      if (exchange.signal.aborted) return
      const outgoing: Outgoing = { person: record.credentialId, row, request, whole }

      for (let last = false; ; last = true) {
        let ending: Ending | 'not_started'
        let fresh = true
        try {
          ending = await ports.connection(providerId).use((live, made) => {
            fresh = made
            return exchangeOver(live, made, outgoing, exchange)
          })
        } catch (error) {
          if (!(error instanceof LinkError)) throw error
          ending = { failure: error.failure }
        }
        if (ending !== 'not_started') return finish(ending)
        if (fresh || last || exchange.signal.aborted) return finish({ failure: 'sharer_offline' })
      }
    },
  }
}
