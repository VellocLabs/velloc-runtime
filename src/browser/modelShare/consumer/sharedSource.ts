/**
 * Contract: sends one model request to a sharer and passes the reply on
 * (F-47). It is the consumer's end of `modelShare.streamStart` and
 * `streamCancel`. Once a request is taken its reply arrives in parts by itself,
 * and nothing is asked for again. A reply that breaks off or misses a part is
 * an error, never a short answer. A connection found dead before the request goes out is
 * replaced; a request that went out is never sent again, since the sharer may have
 * taken it, unless the sharer says that it did not (`sendRequest`).
 *
 * When the connection ends before the reply does, a sharer whose offer says
 * that it keeps replies (`resumeSeconds`) is asked for the rest over whichever
 * connection there is then, with `streamResume` and the number of the first
 * part that did not come. Nothing is sent or billed a second time. When that
 * sharer has it no more, cannot be reached in time, or keeps none, the reply
 * is an error: after a lost direct connection one the engine tries again after.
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
import { MODEL_SHARE_SIGN_ACTION, MODEL_SHARE_STREAM_CANCEL_ACTION, MODEL_SHARE_STREAM_RESUME_ACTION } from '../wire'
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
/** Times the rest of one reply is asked for and given; each takes a connection that ended. */
const RESUMES_MAX = 8
/** Tries to ask that reached nobody, in a row, each after twice the wait of the one before: half a minute in all. */
const UNREACHED_MAX = 5
const RESUME_TIMEOUT_MS = 15_000
/** Connections a cancel is tried over after the reply's own. */
const CANCELS_MAX = 2
const RESUME_AGAIN_MS = 2_000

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
  resumeAgainMs?: number
}

type Ending = { failure: SharedFailure; retryAfterSeconds?: number } | null
type BilledOutgoing = Outgoing & { providerId: string; billed: BilledRequest }
/** One reply as it comes, over one connection after the other. */
type Reply = {
  /** Takes the parts that come over `live` from now on. Resolves when the reply is over; rejects when the connection ends first. */
  attach(live: LiveConnection): Promise<Ending>
  /** Takes none until it is attached again. */
  detach(): void
  /** Something of it has to come within the time a sharer may be silent. */
  expect(): void
  isWhole(): boolean
  /** Nothing ended it yet but, at most, its connection. */
  isOpen(): boolean
  /** How it ended, when something other than a connection ended it. */
  ended(): { how: Ending } | null
  /** The number of the first part that did not come. */
  next(): number
  stop(): void
}
/** The connection ended before the reply did, and the sharer may still have it. `failure`: what that is when the rest cannot be had. */
type Lost = { lost: Reply; failure: SharedFailure }
const isLost = (value: unknown): value is Lost => typeof value === 'object' && value !== null && 'lost' in value

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise(resolve => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
    if (signal.aborted) done()
  })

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

  /** The reply to `outgoing`, which takes nothing before it is attached to a connection. */
  const receive = (outgoing: BilledOutgoing, exchange: SharedModelExchange): Reply => {
    const { id, row, providerId, billed } = outgoing
    /** Not while the sharer turned out to keep none. */
    const resumes = (): boolean => outgoing.resumes === true
    const step = createReplyReader(row)
    let live: LiveConnection | null = null
    let settle: { resolve(ending: Ending): void; reject(error: unknown): void } | null = null
    let stopTaking = (): void => undefined
    let expected = 0
    let silence: ReturnType<typeof setTimeout> | undefined
    /** Given up for a sharer that went silent: the rest is not asked for. */
    let isSilent = false
    const expect = (): void => {
      clearTimeout(silence)
      silence = setTimeout(() => {
        isSilent = true
        lose(new LinkError('sharer_offline'))
      }, ports.silentMs ?? SILENT_MS)
    }
    /** How it ended, once it did. */
    let over: { how: Ending } | null = null
    let isWhole = false
    /** Its text is complete; only its bill can still follow. */
    let finished = false
    const end = (how: Ending): void => {
      over ??= { how }
      settle?.resolve(over.how)
    }
    const lose = (error: unknown): void => {
      if (finished) end(null)
      else settle?.reject(error)
    }
    const takePart = (raw: unknown): void => {
      if (over || !live) return
      const part = readReplyPart(raw, row)
      if (!part) return end({ failure: 'version_mismatch' })
      // One that came before, sent again to a connection that asked for the rest.
      if (resumes() && part.seq < expected) return
      // The reply has a hole: the rest is asked for again where the sharer keeps it.
      if (part.seq !== expected) return resumes() ? lose(new LinkError('sharer_offline')) : end({ failure: 'sharer_offline' })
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
    const detach = (): void => {
      clearTimeout(silence)
      stopTaking()
      stopTaking = () => undefined
      live = null
      settle = null
    }
    return {
      attach(next) {
        detach()
        live = next
        let own!: { resolve(ending: Ending): void; reject(error: unknown): void }
        const ending = new Promise<Ending>((resolve, reject) => (own = { resolve, reject }))
        ending.catch(() => undefined)
        settle = own
        if (over) own.resolve(over.how)
        stopTaking = next.onReply(id, {
          part(raw) {
            try {
              takePart(raw)
            } catch (error) {
              // Not a lost connection: the rest is not asked for.
              over ??= { how: { failure: 'sharer_offline' } }
              own.reject(error)
            }
          },
          ended: failure => lose(new LinkError(failure)),
        })
        return ending
      },
      detach,
      expect,
      isWhole: () => isWhole,
      isOpen: () => over === null && !isSilent,
      ended: () => over,
      next: () => expected,
      stop() {
        detach()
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

  const sendCancel = async (live: LiveConnection, { id, providerId }: BilledOutgoing): Promise<void> => {
    const answer = await live.request(MODEL_SHARE_STREAM_CANCEL_ACTION, { id }, { timeoutMs: CANCEL_TIMEOUT_MS, mayWait: true })
    void settleBill(live, providerId, answer).catch(() => undefined)
  }

  /** The same over whichever connection there is; once more when that one turns out to be dead. */
  const cancelAnywhere = async (outgoing: BilledOutgoing): Promise<void> => {
    for (let tries = 0; tries < CANCELS_MAX; tries += 1) {
      try {
        return await ports.connection(outgoing.providerId).use(async (live, fresh) => {
          if (!fresh) await live.ensureAlive()
          await sendCancel(live, outgoing)
        })
      } catch {
        // Not reached: the sharer ends it when nobody asks for the rest.
      }
    }
  }

  /**
   * Has the sharer stop a request whose reply is not wanted to its end. Other conversations go on over the same
   * connection, however long this takes. A sharer that keeps the reply goes on with it after the connection ended, so
   * it is told over another one then.
   */
  const cancelOver = (live: LiveConnection, outgoing: BilledOutgoing): void => {
    sendCancel(live, outgoing).catch(() => (outgoing.resumes ? cancelAnywhere(outgoing) : undefined)).catch(() => undefined)
  }

  const exchangeOver = async (live: LiveConnection, fresh: boolean, outgoing: BilledOutgoing, exchange: SharedModelExchange): Promise<Ending | Lost | 'not_started' | 'interrupted'> => {
    const { signal } = exchange
    /** False once it is known that the sharer did not take it. */
    let isTaken = true
    /** The reply goes on over another connection. */
    let goesOn = false
    const sent: { reply?: Reply; ending?: Promise<Ending> } = {}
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
        // From now on, so that no part can come before anyone waits for it.
        sent.reply = receive(outgoing, exchange)
        sent.ending = sent.reply.attach(live)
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
      return await sent.ending!
    } catch (error) {
      if (error instanceof PiecesInterrupted) {
        isTaken = false
        return 'interrupted'
      }
      const lost = live.failureOf(error) === 'sharer_offline'
      // The sharer may well be there still: the engine asks again, through the relay if need be.
      const failure = lost && live.way === 'direct' ? 'direct_lost' : live.failureOf(error)
      if (lost && outgoing.resumes && sent.reply?.isOpen() && !signal.aborted) {
        goesOn = true
        sent.reply.detach()
        return { lost: sent.reply, failure }
      }
      return { failure }
    } finally {
      if (!goesOn) {
        sent.reply?.stop()
        outgoing.billed.over()
        // Not received to its end: the sharer need not go on.
        if (isTaken && sent.reply && !sent.reply.isWhole()) cancelOver(live, outgoing)
      }
    }
  }

  /**
   * Asks for the rest of a reply whose connection ended, over whichever connection there is, and takes it to its end;
   * again when that one ends too. Gives up with what the lost connection meant when the sharer does not have the reply
   * any more, keeps none, or is not reached while it would.
   */
  const resumed = async ({ lost: reply, failure: first }: Lost, outgoing: BilledOutgoing, exchange: SharedModelExchange): Promise<Ending> => {
    const { providerId, id } = outgoing
    const { signal } = exchange
    const keptMs = (ports.record(providerId)?.offer?.resumeSeconds ?? 0) * 1000
    let failure = first
    let lostAt = Date.now()
    /** The sharer may still be at work on it. */
    let isKept = true
    let given = 0
    try {
      for (let unreached = 0; ; ) {
        if (signal.aborted) return null
        // The person removed the share.
        if (!ports.record(providerId)) return { failure }
        if (given === RESUMES_MAX || unreached === UNREACHED_MAX || Date.now() - lostAt > keptMs) return { failure }
        let outcome: Ending | 'lost' | 'gone' | 'unreached'
        try {
          outcome = await ports.connection(providerId).use(async (live, fresh): Promise<Ending | 'lost' | 'gone' | 'unreached'> => {
            if (!fresh) {
              try {
                // One that is dead is ended by this, and not by a request that others on it would pay for.
                await live.ensureAlive()
              } catch (error) {
                return live.failureOf(error) === 'sharer_offline' ? 'unreached' : { failure: live.failureOf(error) }
              }
              if (signal.aborted) return null
            }
            const ending = reply.attach(live)
            /** The sharer said that the rest comes. */
            let isGiven = false
            try {
              const answer = await live.request(MODEL_SHARE_STREAM_RESUME_ACTION, { id, seq: reply.next() }, { timeoutMs: RESUME_TIMEOUT_MS, signal, mayWait: true })
              if ((answer as { ok?: unknown } | null)?.ok !== true) return 'gone'
              isGiven = true
              given += 1
              unreached = 0
              exchange.answered()
              reply.expect()
              const how = await ending
              if (!reply.isWhole()) cancelOver(live, outgoing)
              isKept = false
              return how
            } catch (error) {
              if (signal.aborted) return null
              // It came to an end while this was asked for: parts that were on their way may have said that one was missing.
              const ended = reply.ended()
              if (ended) {
                if (!reply.isWhole()) cancelOver(live, outgoing)
                isKept = false
                return ended.how
              }
              const lost = live.failureOf(error) === 'sharer_offline'
              // The request for it got no answer: nothing was learnt of the reply.
              if (!isGiven) return lost ? 'unreached' : 'gone'
              failure = lost && live.way === 'direct' ? 'direct_lost' : live.failureOf(error)
              if (lost && reply.isOpen()) {
                lostAt = Date.now()
                return 'lost'
              }
              // Given up on, or it cannot be read: the sharer need not go on.
              cancelOver(live, outgoing)
              return 'gone'
            } finally {
              reply.detach()
            }
          })
        } catch (error) {
          if (!(error instanceof LinkError)) throw error
          // The sharer's own word ends it; anything else may be over in a moment.
          if (error.failure !== 'sharer_offline' && error.failure !== 'relay_unreachable') return { failure: error.failure }
          outcome = 'unreached'
        }
        if (outcome === 'gone') {
          isKept = false
          return { failure }
        }
        if (outcome === 'lost') continue
        if (outcome !== 'unreached') return outcome
        unreached += 1
        if (unreached === UNREACHED_MAX || !ports.record(providerId)) continue
        // A try before the relay may be dialled again would be none.
        let heldMs: number
        try {
          heldMs = ports.connection(providerId).heldMs()
        } catch (error) {
          // There are no connections any more.
          if (error instanceof LinkError) return { failure }
          throw error
        }
        const waitMs = Math.max((ports.resumeAgainMs ?? RESUME_AGAIN_MS) * 2 ** (unreached - 1), heldMs)
        if (Date.now() + waitMs - lostAt > keptMs) return { failure }
        await pause(waitMs, signal)
      }
    } finally {
      reply.stop()
      outgoing.billed.over()
      // Given up while the sharer, who can be reached as far as is known, may go on with it.
      if (isKept && (signal.aborted || given === RESUMES_MAX)) void cancelAnywhere(outgoing)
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
      const resumes = (record.offer?.resumeSeconds ?? 0) > 0
      const outgoing: BilledOutgoing = { person: record.credentialId, row, request, whole, id: billed.id, providerId, billed, resumes }

      noteSharingUsed()
      for (let reconnects = 0; ; reconnects += 1) {
        let ending: Ending | Lost | 'not_started' | 'interrupted'
        try {
          ending = await ports.connection(providerId).use((live, fresh) => exchangeOver(live, fresh, outgoing, exchange))
        } catch (error) {
          if (!(error instanceof LinkError)) throw error
          billed.refused()
          ending = { failure: error.failure }
        }
        if (isLost(ending)) ending = await resumed(ending, outgoing, exchange)
        if (ending !== 'not_started' && ending !== 'interrupted') return finish(ending)
        if (reconnects === RECONNECTS_MAX || exchange.signal.aborted) {
          billed.refused()
          return finish({ failure: 'sharer_offline' })
        }
      }
    },
  }
}
