/**
 * Contract: sends one model request to a sharer and passes the reply on
 * (F-47). It is the consumer's end of `modelShare.streamStart` and
 * `streamCancel`. Once a request is taken its reply arrives in parts by itself,
 * and nothing is asked for again. A reply that breaks off or misses a part is
 * an error, never a short answer. A connection found dead before the request goes out is
 * replaced; a request that went out is never sent again, since the sharer may have
 * taken it, unless the sharer says that it did not (`sendRequest`). When a
 * direct connection is lost meanwhile, the error is one the engine tries again after.
 *
 * One person's requests go out one after the other, from every conversation:
 * the next when the sharer has answered the last one's start. Replies come
 * and are cancelled outside that line.
 *
 * Every request is billed under an id of its own (`billKeeper`). The bill comes
 * with the end of the reply, and the slips for its lines go back at once.
 *
 * Security: the request is written in the closed format, and the bytes of the
 * whole of it are what the egress check sees, also when only a change is sent.
 */
import type { SharedModelExchange, SharedModelSource } from '../../../models/drivers/sharedModelStream'
import type { RequestBases } from '../delta/requestBases'
import { requestBase } from '../delta/requestDelta'
import { noteSharingUsed } from '../sharingUse'
import { MODEL_SHARE_SIGN_ACTION, MODEL_SHARE_STREAM_CANCEL_ACTION } from '../wire'
import type { BilledRequest, BillKeeper } from './billKeeper'
import { failureEvent, type SharedFailure } from './failures'
import { billIn, readReplyPart } from './replyReader'
import { PiecesInterrupted, sendRequest, type Outgoing } from './requestSender'
import { writeShareRequest } from './requestWriter'
import { createSendingLine } from './sendingLine'
import { createReplyReader } from './sharedReply'
import { createSharedStarts } from './sharedStart'
import type { LiveConnection, SharerConnection } from './sharerConnection'
import { LinkError } from './relayDial'
import type { SharedProviderRecord } from './sharedProviders'

/** What the sharer accepts in one request; checked here so that a larger one is not sent for nothing. */
const REQUEST_BYTES_MAX = 12 * 1024 * 1024
/** Lost connections a request goes on after while nothing of it can have been taken. */
const RECONNECTS_MAX = 3
/** Times a request is asked again after signing: replies of other conversations may be billed meanwhile. */
const SIGNINGS_MAX = 3
const CANCEL_TIMEOUT_MS = 5_000
/** A reply is given up after this long without anything of it: the other computer can be gone without the relay knowing. */
const SILENT_MS = 10 * 60_000

export type SharedSourcePorts = {
  record(providerId: string): SharedProviderRecord | undefined
  /** What this person calls the sharer. */
  nameOf(providerId: string): string
  connection(providerId: string): SharerConnection
  /** The requests the sharers said they kept, by credential. */
  bases: RequestBases
  bills: BillKeeper
  /** The statement of this computer's user id, when there is one to show. */
  userStatement?(): Promise<string | null>
  /** A request ended: `null` when the sharer served it. */
  ended(providerId: string, failure: SharedFailure | null): void
  silentMs?: number
}

type Ending = { failure: SharedFailure; retryAfterSeconds?: number } | null
type BilledOutgoing = Outgoing & { providerId: string; billed: BilledRequest }

export function createSharedSource(ports: SharedSourcePorts): SharedModelSource {
  const inLine = createSendingLine()
  const { bills } = ports
  const starts = createSharedStarts()
  /** The statement each connection has brought to its sharer, who does not say what is wrong with one. */
  const shown = new WeakMap<LiveConnection, string>()
  const statementFor = async (live: LiveConnection, providerId: string): Promise<string | undefined> => {
    if (ports.record(providerId)?.offer?.userKnown !== false) return undefined
    const statement = await ports.userStatement?.().catch(() => null)
    return statement && shown.get(live) !== statement ? statement : undefined
  }

  /** Takes the bill that came with the end of a reply; the slips go back at once. */
  const settleBill = async (live: LiveConnection, providerId: string, answer: unknown): Promise<void> => {
    const statement = billIn(answer)
    await bills.take(providerId, statement)
    if (!statement || bills.isDisputed(providerId)) return
    const signed = await bills.toSend(providerId)
    // Those that do not arrive go with the next request.
    if (signed) await live.request(MODEL_SHARE_SIGN_ACTION, { signed }, { timeoutMs: CANCEL_TIMEOUT_MS, mayWait: true }).catch(() => undefined)
  }

  /**
   * Takes the reply from now on, so that no part can come before anyone waits
   * for it. `ending` rejects when the connection ends first.
   */
  const receive = (
    live: LiveConnection, { id, row, providerId, billed }: BilledOutgoing, exchange: SharedModelExchange,
  ): { ending: Promise<Ending>; expect(): void; isWhole(): boolean; stop(): void } => {
    const step = createReplyReader(row)
    let settle!: { resolve(ending: Ending): void; reject(error: unknown): void }
    const ending = new Promise<Ending>((resolve, reject) => (settle = { resolve, reject }))
    ending.catch(() => undefined)
    let expected = 0
    let silence: ReturnType<typeof setTimeout> | undefined
    const expect = (): void => {
      clearTimeout(silence)
      silence = setTimeout(() => lose(new LinkError('sharer_offline')), ports.silentMs ?? SILENT_MS)
    }
    let isOver = false
    let isWhole = false
    /** Its text is complete; only its bill can still follow. */
    let finished = false
    const end = (how: Ending): void => {
      isOver = true
      settle.resolve(how)
    }
    const lose = (error: unknown): void => {
      if (finished) end(null)
      else settle.reject(error)
    }
    const takePart = (raw: unknown): void => {
      if (isOver) return
      const part = readReplyPart(raw, row)
      if (!part) return end({ failure: 'version_mismatch' })
      // The reply has a hole.
      if (part.seq !== expected) return end({ failure: 'sharer_offline' })
      expected += 1
      // One that carries nothing is no sign that the reply goes on.
      if (part.done || part.chunks.length > 0) expect()
      noteSharingUsed()
      isWhole = part.done
      exchange.answered()
      let failed: Ending = null
      billed.got(part.chunks, part.done)
      for (const chunk of part.chunks) {
        const next = step(chunk)
        if ('failure' in next) {
          failed = next
          break
        }
        exchange.push(next.events)
        finished ||= chunk.type === 'message_delta'
      }
      if (part.done) void settleBill(live, providerId, raw)
      if (failed) end(failed)
      // Over without its end: cut off, not answered.
      else if (part.done) end(finished ? null : { failure: 'sharer_offline' })
    }
    const onAbort = (): void => end(null)
    exchange.signal.addEventListener('abort', onAbort)
    const stopTaking = live.onReply(id, {
      part(raw) {
        try {
          takePart(raw)
        } catch (error) {
          isOver = true
          settle.reject(error)
        }
      },
      ended: failure => lose(new LinkError(failure)),
    })
    return {
      ending,
      expect,
      isWhole: () => isWhole,
      stop() {
        clearTimeout(silence)
        stopTaking()
        exchange.signal.removeEventListener('abort', onAbort)
      },
    }
  }

  /** Sends the request with the slips the sharer has not taken; asked to sign first, does that and asks again. */
  const startSigned = async (live: LiveConnection, outgoing: BilledOutgoing, signal: AbortSignal) => {
    const { providerId } = outgoing
    // Asked again after signing it is the same request.
    const start = starts.measure(outgoing.person, outgoing.request)
    for (let signings = 0; ; signings += 1) {
      const signed = await bills.toSend(providerId)
      outgoing.user = await statementFor(live, providerId)
      if (signal.aborted) return null
      if (bills.isDisputed(providerId)) return { ok: false as const, refusal: 'bill_disputed' as const }
      if (signings > SIGNINGS_MAX) return { ok: false as const, refusal: 'busy' as const }
      outgoing.signed = signed
      if (signings === 0) outgoing.billed.sent(start.same, live.way)
      const answer = await sendRequest(live, outgoing, ports.bases, signal)
      if (outgoing.user !== undefined && answer && (!('ok' in answer) || answer.ok)) shown.set(live, outgoing.user)
      if (answer && 'ok' in answer && answer.ok) start.taken()
      if (!answer || !('signFirst' in answer)) return answer
      await bills.take(providerId, answer.signFirst)
    }
  }

  const exchangeOver = async (live: LiveConnection, fresh: boolean, outgoing: BilledOutgoing, exchange: SharedModelExchange): Promise<Ending | 'not_started' | 'interrupted'> => {
    const { signal } = exchange
    /** False once it is known that the sharer did not take it. */
    let isTaken = true
    const sent: { reply?: ReturnType<typeof receive> } = {}
    try {
      const started = await inLine(outgoing.person, signal, async () => {
        if (!fresh) {
          try {
            await live.ensureAlive()
          } catch (error) {
            const failure = live.failureOf(error)
            return failure === 'sharer_offline' ? 'not_started' : { ok: false as const, refusal: failure }
          }
          if (signal.aborted) return null
        }
        sent.reply = receive(live, outgoing, exchange)
        return startSigned(live, outgoing, signal)
      })
      if (signal.aborted && !started) return null
      if (started === 'not_started') return started
      if (!started) return { failure: 'version_mismatch' }
      if (!started.ok) {
        isTaken = false
        outgoing.billed.refused()
        const { refusal, retryAfterSeconds } = started as { refusal: SharedFailure; retryAfterSeconds?: number }
        return { failure: refusal, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) }
      }
      exchange.answered()
      sent.reply!.expect()
      return await sent.reply!.ending
    } catch (error) {
      if (error instanceof PiecesInterrupted) {
        isTaken = false
        return 'interrupted'
      }
      const failure = live.failureOf(error)
      // The sharer may well be there still: the engine asks again, through the relay if need be.
      return { failure: failure === 'sharer_offline' && live.way === 'direct' ? 'direct_lost' : failure }
    } finally {
      sent.reply?.stop()
      outgoing.billed.over()
      // Not received to its end: the sharer need not go on.
      if (isTaken && sent.reply && !sent.reply.isWhole()) {
        // Other conversations go on over the same connection, however long this takes.
        live.request(MODEL_SHARE_STREAM_CANCEL_ACTION, { id: outgoing.id }, { timeoutMs: CANCEL_TIMEOUT_MS, mayWait: true })
          .then(answer => settleBill(live, outgoing.providerId, answer), () => undefined)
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
      const billed = bills.begin(providerId, row, request, whole.hash, payload.requestContext?.querySource)
      if (!billed) return finish({ failure: 'bill_disputed' })
      const outgoing: BilledOutgoing = { person: record.credentialId, row, request, whole, id: billed.id, providerId, billed }

      noteSharingUsed()
      for (let reconnects = 0; ; reconnects += 1) {
        let ending: Ending | 'not_started' | 'interrupted'
        try {
          ending = await ports.connection(providerId).use((live, fresh) => exchangeOver(live, fresh, outgoing, exchange))
        } catch (error) {
          if (!(error instanceof LinkError)) throw error
          billed.refused()
          ending = { failure: error.failure }
        }
        if (ending !== 'not_started' && ending !== 'interrupted') return finish(ending)
        if (reconnects === RECONNECTS_MAX || exchange.signal.aborted) {
          billed.refused()
          return finish({ failure: 'sharer_offline' })
        }
      }
    },
  }
}
