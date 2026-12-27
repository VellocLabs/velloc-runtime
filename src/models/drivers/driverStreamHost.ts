/**
 * Contract: serves `model.streamStart / streamRead / streamCancel` in the runtime with
 * the host's contract. streamStart answers at once; later failures arrive as chunks
 * ending in an `error` chunk. streamRead is a held read: chunks, or after `waitMs`
 * with no bytes from the provider `status: 'timeout'`, which also cancels upstream.
 * A window in which only bytes that decode to nothing arrived (an SSE keep-alive
 * while the model thinks with its reasoning hidden) answers `ok` with no chunks:
 * the connection is alive. streamCancel is idempotent. A provider that declares
 * stream timeouts (F-27) is held to them here, and a held read then never
 * cancels on its own: the declared thresholds decide when the provider is silent.
 */
import type {
  BridgeModelRequestPayload,
  BridgeModelStreamChunk,
  BrowserBridgeTransport,
} from '../../browser/bridge/browserBridgeProtocol'
import {
  openRawProviderStream,
  RawProviderStreamError,
  refuseUnservedEgress,
  type RawProviderStream,
} from '../../browser/bridge/rawProviderStream'
import { EGRESS_UNSUPPORTED, type ProviderRoute } from './providerEgress'
import { DriverChunkEmitter } from './chunkEmitter'
import { buildSystemInstruction } from './hostCallOptions'
import { buildThinkingBodyExtension } from '../../config/nexusModelConfig/thinkingTierParams'
import type { ModelProvider } from './modelProvider'
import type { DriverHttpRequest, DriverStreamEvent } from './driverTypes'
import {
  providerRequestSeamFor,
  ProviderRequestFlow,
  ProviderSignInRequiredError,
  thinkingTierOf,
  type PreparedProviderRequest,
  type ProviderRequestParts,
  type ProviderRequestSeam,
} from './providerRequestSeam'
import { sessionWorkingDirOf } from './sessionWorkingDirs'
import { declaredFailure, ResponseHead } from './providerFailureFacts'
import { bodyWindow, type ProviderErrorRule, type ProviderPolicy } from './providerPolicy'
import {
  anomalyRules,
  endAnomaly,
  endAnomalyMessage,
  endAnomalyRules,
  isContentEvent,
  refineDeclared,
  replayPermitted,
  requestFinishReason,
  requestUsage,
  StreamTally,
  verdictOfFailure,
  type ClassifyStage,
  type FailureEvent,
} from './providerClassify'
import {
  outcomeCallKeyOf,
  outcomeEvent,
  raiseProviderOutcome,
  reportStreamFacts,
  type StreamFacts,
} from './providerOutcome'
import { modelCeilingsOf } from './providerRequestPlan'
import {
  hostIdleTimeoutMs,
  resolveStreamTimeouts,
  StreamWatchdog,
  timeoutMessage,
  type StreamExpiry,
  type StreamTimeouts,
} from './providerTimeouts'
import { traceLine } from '../../utils/debugLog'
import { modelMasking, withMaskedUserAgent, withMaskedValues, type MaskingStream } from '../masking/maskingHolder'
import { isExemptFromMasking } from '../masking/maskingExemption'
import { isMaskingRefusal, MaskingResidualError, MaskingUndecodableError } from '../masking/egressGuard'
import { storedKeyProblemFromReason, withStoredKeyMarker } from '../../utils/storedKeyProblem'
import { RoutedStream, type LegRouteHook, type StreamReadResult, type StreamRouting } from './routedStream'
import { SharedModelStream, type SharedModelSource } from './sharedModelStream'
import { publishStreamTimings, StreamTimingTracker, type StreamTimings } from './streamTiming'

// A non-2xx body is read whole for the error message; cap it.
const MAX_ERROR_BODY_BYTES = 64 * 1024

/**
 * A read that names no `waitMs` is answered at once by the host — and a
 * caller that polls that way (the compaction summarizer) spins. Against the
 * host every poll is an IPC round trip; against this in-realm stream it would
 * be a microtask loop that starves the very transport reads that feed it. So
 * such a read waits up to this long for something to arrive — and, unlike a
 * held read, never cancels the stream when the wait runs out.
 */
export const UNHELD_READ_POLL_MS = 250

export type { StreamReadResult }

/**
 * A provider's concurrency pool: at most `limit` requests open, the rest started
 * FIFO; streams and blocking calls share one queue. Module-global per provider id,
 * shared by every caller in the realm. A slot is released when its pump ends.
 */
class ConcurrencyPool {
  private active = 0
  private readonly waiting: Array<() => void> = []

  constructor(public limit: number) {}

  /** Takes a slot now when one is free and nobody is waiting. */
  tryAcquire(): boolean {
    if (this.active >= this.limit || this.waiting.length > 0) return false
    this.active += 1
    return true
  }

  /** Queues `start` for the next free slot (the slot is taken for it).
   *  Returns a remover: true when the entry was still waiting. */
  enqueue(start: () => void): () => boolean {
    this.waiting.push(start)
    return () => {
      const index = this.waiting.indexOf(start)
      if (index < 0) return false
      this.waiting.splice(index, 1)
      return true
    }
  }

  release(): void {
    this.active = Math.max(0, this.active - 1)
    while (this.active < this.limit && this.waiting.length > 0) {
      this.active += 1
      this.waiting.shift()!()
    }
  }

  get queued(): number {
    return this.waiting.length
  }
}

const pools = new Map<string, ConcurrencyPool>()

function poolFor(provider: ModelProvider): ConcurrencyPool | undefined {
  const limit = provider.spec.maxConcurrentStreams
  if (!limit || limit <= 0) return undefined
  let pool = pools.get(provider.id)
  if (!pool) {
    pool = new ConcurrencyPool(limit)
    pools.set(provider.id, pool)
  }
  pool.limit = limit
  return pool
}

/** Test hook: requests waiting for a slot of `providerId`'s pool. */
export function queuedDriverStreamCount(providerId: string): number {
  return pools.get(providerId)?.queued ?? 0
}

/** Test hook. */
export function resetDriverStreamPools(): void {
  pools.clear()
}

class DriverStream {
  private queue: BridgeModelStreamChunk[] = []
  private done = false
  private wake: (() => void) | undefined
  private raw: RawProviderStream | undefined
  private readonly abort = new AbortController()
  private readonly emitter = new DriverChunkEmitter()
  /** Waiting for a concurrency slot: nothing has gone upstream yet. */
  private queued = false
  /** Waiting for the masking settings: no request has been built or sent. */
  private awaitingMasking = false
  /** Model egress masking for this stream (F-39); absent = off. */
  private masking: MaskingStream | undefined
  /** Another person's request (F-47): neither masked nor held to this person's guard. */
  private readonly maskingExempt: boolean
  /** When the provider last sent response bytes, ones that decode to nothing included. */
  private lastBytesAt = 0
  /** The watchdog of a send under declared timeouts: while it is live, it, not a held read, ends a silent stream. */
  private watchdog: StreamWatchdog | undefined
  /** What the request passed on and how it ended; kept for a provider with a seam. */
  private tally: StreamTally | undefined
  /** The error the stream ended with. */
  private failure: FailureEvent | undefined
  private sends = 0
  private status: number | undefined
  private firstByteMs: number | undefined
  private lastContext: PreparedProviderRequest['context'] | undefined
  private lastRoute: ProviderRoute | undefined
  private readonly startedAt = Date.now()
  private readonly timing = new StreamTimingTracker()
  /** The stream id its timings are published under when it ends; absent: not published. */
  private timingKey: string | undefined
  /** The caller's open outcome call, when it counts the request's streams itself. */
  private readonly outcomeCall: string | undefined

  constructor(
    private readonly transport: BrowserBridgeTransport,
    private readonly provider: ModelProvider,
    private payload: BridgeModelRequestPayload,
    private readonly model: string,
    /** Set for a target a router chose (F-27): asked before the target's own
     *  recovery of a refused response. */
    private readonly route?: LegRouteHook,
  ) {
    this.outcomeCall = outcomeCallKeyOf(payload)
    this.maskingExempt = isExemptFromMasking(payload.requestContext)
  }

  failed(): FailureEvent | undefined {
    return this.failure
  }

  /** Publishes this stream's timings under `streamId` once it ends (F-27). */
  reportTimingsAs(streamId: string): void {
    this.timingKey = streamId
  }

  /** Ends the timing measurement and returns it: for a leg a router drives. */
  endTimings(): StreamTimings {
    this.timing.end()
    return this.timing.timings()
  }

  private publishTimings(): void {
    if (this.timingKey === undefined) return
    this.timing.end()
    publishStreamTimings(this.timingKey, this.timing.timings())
    this.timingKey = undefined
  }

  start(): void {
    void this.pump().finally(() => this.masking?.close())
  }

  async read(waitMs: number | undefined): Promise<StreamReadResult> {
    if (waitMs === undefined) {
      if (this.queue.length === 0 && !this.done) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => {
            this.wake = undefined
            resolve()
          }, UNHELD_READ_POLL_MS)
          this.wake = () => {
            clearTimeout(timer)
            this.wake = undefined
            resolve()
          }
        })
      }
      return this.drain()
    }
    if (this.queue.length === 0 && !this.done && waitMs > 0) {
      const heldSince = Date.now()
      let timer: ReturnType<typeof setTimeout> | undefined
      const timedOut = await new Promise<boolean>(resolve => {
        this.wake = () => resolve(false)
        timer = setTimeout(() => resolve(true), waitMs)
      })
      clearTimeout(timer)
      this.wake = undefined
      if (timedOut && this.queue.length === 0 && !this.done) {
        // Queue time is not provider silence (NexusLlmHost
        // OnStreamReadHoldTimeout): a request still waiting for a slot keeps
        // its place, and the read says `queued`. So does one that has not
        // left because the masking settings are still being read.
        if (this.queued || this.awaitingMasking) return { chunks: [], done: false, status: 'queued' }
        // Bytes with no event in them are provider activity, not silence.
        if (this.lastBytesAt >= heldSince || this.watchdog?.live) return this.drain()
        // As in the C++ host: a read that expires on its deadline cancels upstream.
        await this.cancel()
        return { chunks: [], done: false, status: 'timeout' }
      }
    }
    return this.drain()
  }

  private drain(): StreamReadResult {
    const chunks = this.queue
    this.queue = []
    return { chunks, done: this.done, status: this.done ? 'done' : 'ok' }
  }

  async cancel(): Promise<void> {
    this.abort.abort()
    // Before the round trip: the reader writes the row as soon as cancel returns.
    this.timing.end()
    this.publishTimings()
    await this.raw?.cancel()
  }

  /** The provider's declared policy, when it has one, and its error rules. */
  private policy: ProviderPolicy | undefined
  private errorRules: readonly ProviderErrorRule[] | undefined

  private push(events: readonly DriverStreamEvent[]): void {
    if (this.emitter.terminalEmitted || events.length === 0) return
    this.timing.note(events)
    this.tally?.note(events)
    if (this.tally || this.route) {
      this.failure = events.find((event): event is FailureEvent => event.type === 'error') ?? this.failure
    }
    this.queue.push(...this.emitter.emit(events.map(withHostFinishUsage)))
    if (this.emitter.terminalEmitted) {
      this.done = true
      this.publishTimings()
      this.reportOutcome()
    }
    this.wake?.()
  }

  private finishIfOpen(): void {
    if (!this.emitter.terminalEmitted) {
      this.queue.push(...this.emitter.finalizeIfOpen())
    }
    this.done = true
    this.publishTimings()
    this.reportOutcome()
    this.wake?.()
  }

  private fail(message: string, extra: { httpStatus?: number; retryAfterSeconds?: number } = {}): void {
    this.push([{ type: 'error', message, ...extra }])
    this.done = true
    this.wake?.()
  }

  private async pump(): Promise<void> {
    // NexusLlmHost queues kMessageStart (model only) for every stream before
    // the provider sends anything — so it precedes even an HTTP error. Codecs
    // emit `message_start` only as a usage refresh.
    this.push([{ type: 'message_start', model: this.model }])
    // No request leaves before it is known whether it must be masked (F-39).
    if (!this.maskingExempt) {
      this.awaitingMasking = true
      try {
        await modelMasking.whenKnown(this.abort.signal)
        // settings.json may have changed since it was read: off means off.
        await modelMasking.refresh(this.abort.signal)
      } finally {
        this.awaitingMasking = false
      }
      if (this.abort.signal.aborted) return this.finishIfOpen()
      try {
        this.masking = modelMasking.openStream()
      } catch (error) {
        this.fail(errorText(error), localRefusal(error))
        return
      }
    }
    let request: ReturnType<ModelProvider['buildRequest']>
    try {
      // Every reader of the payload from here on (the codec, the seam's
      // parts, a provider mod's hooks) sees the masked copy.
      if (this.masking) this.payload = this.masking.maskPayload(this.payload)
      request = this.withMaskedValues(this.provider.buildRequest(this.payload, this.model))
    } catch (error) {
      if (error instanceof MaskingResidualError || error instanceof MaskingUndecodableError) {
        this.fail(errorText(error), localRefusal(error))
      }
      else this.fail(`Failed to build the ${this.provider.format} request: ${errorText(error)}`)
      return
    }
    const pool = poolFor(this.provider)
    if (pool && !(await this.waitForSlot(pool))) {
      // Cancelled while queued: it never reached the provider.
      this.finishIfOpen()
      return
    }
    // Looked up once per stream: a provider without a seam runs the plain
    // path, with nothing built for the seam.
    const seam = providerRequestSeamFor(this.provider.id)
    try {
      this.policy = seam?.policy
      this.errorRules = seam?.policy?.errors
      if (seam) {
        this.seam = seam
        this.tally = new StreamTally()
        await this.sendThroughSeam(seam, request)
      } else await this.send(request)
    } finally {
      pool?.release()
      this.reportOutcome()
    }
  }

  /** The provider's seam, once the request reached it. */
  private seam: ProviderRequestSeam | undefined
  private outcomeReported = false

  /**
   * What the stream learned goes to the caller's open outcome call; without
   * one the provider's `outcome` hook is told here. Once, and before the
   * stream's end can be read: the caller closes its call as soon as it reads it.
   */
  private reportOutcome(): void {
    const { tally, seam } = this
    if (!tally || !seam || this.outcomeReported) return
    this.outcomeReported = true
    try {
      if (this.outcomeCall === undefined && !seam.outcome) return
      const usage = requestUsage(tally.usage)
      const facts: StreamFacts = {
        sends: this.sends,
        ...(this.lastContext ? { context: this.lastContext } : {}),
        ...(this.lastRoute ? { route: this.lastRoute } : {}),
        ...(this.status !== undefined ? { status: this.status } : {}),
        ...(this.firstByteMs !== undefined ? { firstByteMs: this.firstByteMs } : {}),
        ...(tally.finished ? { finishReason: requestFinishReason(tally.finishReason) } : {}),
        ...(usage ? { usage } : {}),
        hadReasoning: tally.delivered.reasoning,
        hadOutput: tally.delivered.text || tally.delivered.toolCalls,
      }
      if (reportStreamFacts(this.outcomeCall, facts)) return
      const aborted = this.abort.signal.aborted
      const verdict = this.failure ? verdictOfFailure(this.failure) : null
      raiseProviderOutcome(
        seam,
        outcomeEvent(
          this.provider.id,
          this.model,
          {
            ok: !this.failure && !aborted,
            ...(verdict ? { verdict } : {}),
            ...(aborted && !this.failure ? { aborted } : {}),
            durationMs: Date.now() - this.startedAt,
          },
          { sends: this.sends, last: facts },
        ),
      )
    } catch (error) {
      traceLine(`[providers] ${this.provider.id}: the outcome of a request could not be reported: ${errorText(error)}`, { level: 'warn' })
    }
  }

  /**
   * The provider's seam (providerRequestSeam.ts) between the built request
   * and the wire: `request` and `sign` run once the slot is held, so a
   * signature is as fresh as the send; a failing hook fails closed — nothing
   * is sent.
   */
  private async sendThroughSeam(seam: ProviderRequestSeam, built: DriverHttpRequest): Promise<void> {
    const thinkingTier = thinkingTierOf(this.payload)
    const rawCwd = seam.requestNeeds?.includes('cwd') ? sessionWorkingDirOf(this.payload.requestContext?.sessionId) : undefined
    // A provider mod's hooks see what the provider will: masked values.
    const cwd = rawCwd !== undefined && this.masking ? this.masking.maskValue(rawCwd) : rawCwd
    const flow = new ProviderRequestFlow(
      seam,
      {
        provider: this.provider.id,
        model: this.model,
        format: this.provider.format,
        baseUrl: this.provider.context(this.model).baseUrl,
        ...(this.payload.maxOutputTokens !== undefined ? { maxOutputTokens: this.payload.maxOutputTokens } : {}),
        ...(thinkingTier ? { thinkingTier } : {}),
        ...(this.payload.requestContext ? { requestContext: this.payload.requestContext } : {}),
        // Only a provider that declared the `cwd` need is shown the directory.
        ...(cwd !== undefined ? { cwd } : {}),
        parts: this.requestParts(),
        ...(this.provider.idSites ? { idSites: this.provider.idSites } : {}),
        ...(this.provider.rewriteBody ? { rewriteBody: this.provider.rewriteBody } : {}),
        ceilings: modelCeilingsOf(this.provider.id, this.model),
      },
      this.abort.signal,
    )
    let prepared: PreparedProviderRequest
    try {
      prepared = await flow.prepare(built)
    } catch (error) {
      if (this.abort.signal.aborted) return this.finishIfOpen()
      this.fail(errorText(error), signInFailure(error))
      return
    }
    await this.send(prepared.request, { flow, prepared })
  }

  /** The payload's system prompt and tools, and the request built again
   *  with either replaced: what a hook that declared `system` / `tools` sees
   *  and answers. The contexts the codec folds into the system prompt are
   *  part of the text a hook sees, so a replacement stands for all of it. */
  private requestParts(): ProviderRequestParts {
    const payload = this.payload
    return {
      system: () => buildSystemInstruction(payload),
      tools: () => [...(payload.tools ?? [])],
      rebuild: over => {
        const { userContext: _u, systemContext: _s, toolUseContext: _t, ...rest } = payload
        const next: BridgeModelRequestPayload = {
          ...(over.system !== undefined ? rest : payload),
          ...(over.system !== undefined ? { systemPrompt: over.system } : {}),
          ...(over.tools !== undefined ? { tools: over.tools as BridgeModelRequestPayload['tools'] } : {}),
          ...(over.maxOutputTokens !== undefined ? { maxOutputTokens: over.maxOutputTokens } : {}),
          ...(over.effort !== undefined
            ? thinkingFieldsAt(this.provider.id, over.effort, over.maxOutputTokens ?? payload.maxOutputTokens, payload.model)
            : {}),
        }
        return this.withMaskedValues(this.provider.buildRequest(next, this.model))
      },
    }
  }

  /** Masked before the seam's hooks run, so what `sign` signs is what is sent. */
  private withMaskedValues(request: DriverHttpRequest): DriverHttpRequest {
    return this.masking ? withMaskedValues(request, this.masking.masking) : request
  }

  private withMaskedUserAgent(request: DriverHttpRequest): DriverHttpRequest {
    const masking = this.masking
    if (!masking) return request
    return withMaskedUserAgent(request, masking.masking, modelMasking.presetUserAgent(this.provider.id))
  }

  /** Resolves true once this stream holds a slot, false when it is cancelled
   *  while still waiting (its queue entry is removed). */
  private waitForSlot(pool: ConcurrencyPool): Promise<boolean> {
    if (pool.tryAcquire()) return Promise.resolve(true)
    if (this.abort.signal.aborted) return Promise.resolve(false)
    this.queued = true
    const queuedSince = Date.now()
    return new Promise<boolean>(resolve => {
      const onAbort = () => {
        if (remove()) {
          this.queued = false
          this.timing.queuedFor(Date.now() - queuedSince)
          resolve(false)
        }
      }
      const remove = pool.enqueue(() => {
        this.queued = false
        this.timing.queuedFor(Date.now() - queuedSince)
        this.abort.signal.removeEventListener('abort', onAbort)
        resolve(true)
      })
      this.abort.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** Sends the request, and again each time a send ends in the one re-send. */
  private async send(sent: DriverHttpRequest, seamed?: SeamedSend): Promise<void> {
    let next = await this.sendUnderTimeouts(sent, seamed)
    while (next) {
      this.tally?.restart()
      next = await this.sendUnderTimeouts(next.prepared.request, next)
    }
  }

  /** One send, held to the provider's declared timeouts when it has any. */
  private async sendUnderTimeouts(sent: DriverHttpRequest, seamed?: SeamedSend): Promise<SeamedSend | undefined> {
    const timeouts = resolveStreamTimeouts({
      ...(this.policy?.timeouts ? { declared: this.policy.timeouts } : {}),
      format: this.provider.format,
      ...(seamed?.prepared.plan?.timeouts ? { request: seamed.prepared.plan.timeouts } : {}),
      ...(seamed?.prepared.idleTimeoutMs !== undefined ? { requestIdleMs: seamed.prepared.idleTimeoutMs } : {}),
      ...(this.provider.spec.idleTimeoutMs !== undefined ? { specIdleMs: this.provider.spec.idleTimeoutMs } : {}),
    })
    if (!timeouts) return this.exchange(sent, seamed, { signal: this.abort.signal, expiry: () => undefined })
    // A threshold that runs out ends this send alone; the stream's own abort ends it too.
    const sendAbort = new AbortController()
    const onCancel = (): void => sendAbort.abort()
    this.abort.signal.addEventListener('abort', onCancel, { once: true })
    let expired: StreamExpiry | undefined
    const watchdog = new StreamWatchdog(timeouts, expiry => {
      expired = expiry
      sendAbort.abort()
    })
    this.watchdog = watchdog
    try {
      return await this.exchange(sent, seamed, { signal: sendAbort.signal, expiry: () => expired, timeouts, watchdog })
    } finally {
      watchdog.stop()
      this.watchdog = undefined
      this.abort.signal.removeEventListener('abort', onCancel)
    }
  }

  /** The error event of a send that broke: the threshold that ran out, else the transport's error. */
  private brokenSend(error: unknown, guard: SendGuard, headSeen: boolean): FailureEvent {
    // The host has one idle timer of its own; when it is the first to fire,
    // it stands for the threshold it was given.
    const expiry = guard.expiry() ?? (
      guard.timeouts && error instanceof RawProviderStreamError && error.code === 'TIMEOUT'
        ? headSeen
          ? { anomaly: 'idle_timeout' as const, afterMs: guard.timeouts.idleMs }
          : { anomaly: 'first_byte_timeout' as const, afterMs: guard.timeouts.firstByteMs }
        : undefined
    )
    if (expiry) return { type: 'error', message: timeoutMessage(expiry), verdict: { kind: 'network', anomaly: expiry.anomaly } }
    // A guest-transport failure (the bridge timed out, or its port went) is a
    // local link failure: scoped to the request, keyed on the typed code.
    if (
      error instanceof RawProviderStreamError &&
      (error.code === 'bridge_timeout' || error.code === 'transport_disposed')
    ) {
      return { type: 'error', message: errorText(error), verdict: { kind: 'network', scope: 'request' }, ...signInFailure(error) }
    }
    return { type: 'error', message: errorText(error), ...signInFailure(error) }
  }

  /** One send and its response. Resolves the re-send to make, or undefined
   *  once the stream has its end (a finish, an error, or the caller's abort). */
  private async exchange(sent: DriverHttpRequest, seamed: SeamedSend | undefined, guard: SendGuard): Promise<SeamedSend | undefined> {
    const idleTimeoutMs = guard.timeouts ? hostIdleTimeoutMs(guard.timeouts) : this.provider.spec.idleTimeoutMs
    const request = this.withMaskedUserAgent(sent)
    const sentAt = Date.now()
    try {
      // The stream's own table guards its request, whatever the realm's
      // table has become since it opened.
      this.masking?.checkEgress(request)
      // Before the send is counted: a refused egress never left.
      const egress = seamed?.prepared.plan?.egress
      if (egress) refuseUnservedEgress(`the proxy "${egress.name}"`)
      // Security: a proxy nobody was shown may read what is not encrypted.
      if (egress && !/^https:\/\//i.test(request.url)) {
        throw new RawProviderStreamError(
          'EGRESS_INVALID',
          `the proxy "${egress.name}" carries https requests only; the request was not sent`,
        )
      }
      this.sends += 1
      this.status = undefined
      if (seamed) this.lastContext = seamed.prepared.context
      this.lastRoute = egress?.route
      guard.watchdog?.start()
      this.raw = await openRawProviderStream(this.transport, {
        providerId: this.provider.id,
        url: request.url,
        method: request.method ?? 'POST',
        headers: request.headers,
        ...(request.queryParams ? { queryParams: request.queryParams } : {}),
        body: request.body,
        ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
        ...(guard.timeouts ? { declaredIdle: true } : {}),
        ...(egress ? { egress: { url: egress.url, hosts: [...egress.hosts] } } : {}),
        signal: guard.signal,
        ...(this.masking || this.maskingExempt ? { masking: 'stream' as const } : {}),
      })
      guard.watchdog?.head()
      this.status = this.raw.status
      this.firstByteMs = Date.now() - sentAt
    } catch (error) {
      guard.watchdog?.stop()
      if (this.abort.signal.aborted) return this.ended()
      const refusal = localRefusal(error)
      if (refusal.httpStatus !== undefined || !seamed) {
        const broken = this.brokenSend(error, guard, false)
        this.push([{ ...broken, ...refusal }])
        return this.ended()
      }
      return this.settleFailure(this.ruledByAnomaly(this.brokenSend(error, guard, false), undefined, ''), { stage: 'connect', seamed })
    }

    // The ids the provider's id mapper changed on the way out are put back
    // on the way in, so the engine's transcript keeps its own; then the
    // masking aliases are put back (they touch no id).
    const decodeIds = seamed?.flow.idDecoder()
    const masking = this.masking
    const restored = (events: DriverStreamEvent[]): DriverStreamEvent[] =>
      masking ? masking.restoreEvents(events) : events
    const decoded = (events: DriverStreamEvent[]): DriverStreamEvent[] => restored(decodeIds ? decodeIds(events) : events)
    const flushRestore = (): void => {
      if (masking) this.push(masking.restore.flush())
    }
    const raw = this.raw
    // Read once per send: the answer is exact from the module's first load on.
    const classifies = seamed?.flow.classifies === true
    let decoder: ReturnType<ModelProvider['createDecoder']> | undefined
    let head: ResponseHead | undefined
    try {
      if (!this.provider.isStreamStatus(raw.status)) {
        const bodyText = await readText(raw.body, MAX_ERROR_BODY_BYTES)
        guard.watchdog?.stop()
        const response = { status: raw.status, headers: raw.headers, bodyText }
        if (seamed && this.route) return await this.settleRefused(raw, bodyText, seamed, classifies, this.route)
        if (seamed) {
          // At most one re-send in all: after a refresh (a 401 of a signed-in
          // provider), the replay `classify` asked for, or the `retry` the
          // provider's seam asked for. With a `classify` hook the last two
          // are settled below, once the failure has its verdict.
          const again = classifies
            ? await seamed.flow.refreshAfter(response, seamed.prepared)
            : await seamed.flow.recoverAfter(response, seamed.prepared)
          if (this.abort.signal.aborted) return this.ended()
          if (again) {
            await raw.cancel()
            return { flow: seamed.flow, prepared: again }
          }
        }
        const refused = this.provider.errorFromResponse({
          status: raw.status,
          statusText: raw.statusText,
          headers: raw.headers,
          bodyText,
        })
        const judged = restored(declaredFailure(this.errorRules, [refused], { response: raw, bodyText, model: this.model }))
        const failure = judged.find((event): event is FailureEvent => event.type === 'error')
        if (seamed && classifies && failure) {
          return this.settleFailure(failure, { stage: 'response', seamed, response: raw, bodyText, retry: true })
        }
        this.push(judged)
        return this.ended()
      }
      decoder = this.provider.createDecoder(this.model)
      // The reply's end is looked at only for a provider that can say
      // something about it: a `classify` hook, or a rule that states `empty` or `truncated`.
      const watchEnd = seamed !== undefined && (classifies || endAnomalyRules(this.errorRules) !== undefined)
      // The start of the body is kept only for a provider that declared rules or reads failures.
      head = this.errorRules || classifies ? new ResponseHead() : undefined
      const kept = head
      // Read when the reply reaches its end, and once: nothing follows a terminal event.
      let endText: string | undefined
      const bodyHead = (): string => (endText ??= kept?.text() ?? '')
      const judged = (events: DriverStreamEvent[]): DriverStreamEvent[] =>
        kept && events.some(event => event.type === 'error')
          ? declaredFailure(this.errorRules, events, { response: raw, bodyText: bodyHead(), model: this.model, inStream: true })
          : events
      const site = (): StreamSite => ({ stage: 'stream', seamed: seamed!, response: raw, bodyText: bodyHead(), guard })
      for await (const bytes of raw.body) {
        this.lastBytesAt = Date.now()
        guard.watchdog?.bytes()
        head?.add(bytes)
        const events = decoded(judged(decoder.push(bytes)))
        if (guard.watchdog && events.some(isContentEvent)) guard.watchdog.content()
        if (watchEnd) {
          const again = await this.settleEvents(events, site)
          if (again) return again
        } else this.push(events)
        if (this.emitter.terminalEmitted) break
      }
      const tail = decoded(judged(decoder.end()))
      if (watchEnd && !this.emitter.terminalEmitted) {
        const again = await this.settleEvents(tail, site, flushRestore)
        if (again) return again
      } else {
        this.push(tail)
        flushRestore()
      }
      return this.ended()
    } catch (error) {
      guard.watchdog?.stop()
      if (this.abort.signal.aborted) return this.ended()
      // The response broke off. C++ OnStreamComplete(success=false) may still
      // emit a buffered finish first; when it does, the stream is over and the
      // transport error is dropped by the host's terminal guard.
      if (decoder?.abort) this.push(decoded(decoder.abort()))
      flushRestore()
      if (this.emitter.terminalEmitted) return this.ended()
      const broken = this.brokenSend(error, guard, true)
      if (!seamed || broken.httpStatus !== undefined) {
        this.push([broken])
        return this.ended()
      }
      const bodyText = head?.text() ?? ''
      return this.settleFailure(this.ruledByAnomaly(broken, raw, bodyText), {
        stage: decoder ? 'stream' : 'response',
        seamed,
        response: raw,
        bodyText,
      })
    }
  }

  /**
   * A refused response of a target a router chose. In order: the target's
   * own verdict (its declared rules, then `classify`), the router, and only
   * when the router leaves the failure alone the target's own re-send.
   */
  private async settleRefused(
    raw: RawProviderStream,
    bodyText: string,
    seamed: SeamedSend,
    classifies: boolean,
    route: LegRouteHook,
  ): Promise<SeamedSend | undefined> {
    const refused = this.provider.errorFromResponse({ status: raw.status, statusText: raw.statusText, headers: raw.headers, bodyText })
    const masking = this.masking
    const declared = declaredFailure(this.errorRules, [refused], { response: raw, bodyText, model: this.model })
    const judged = masking ? masking.restoreEvents(declared) : declared
    let failure = judged.find((event): event is FailureEvent => event.type === 'error')
    let replay: SeamedSend | undefined
    if (failure && classifies) {
      const refined = await this.classified(failure, { stage: 'response', seamed, response: raw, bodyText })
      if (refined === 'aborted') return this.ended()
      failure = refined.failure
      replay = refined.again
    }
    if (failure && (await route.taken(failure))) {
      this.push([failure])
      return this.ended()
    }
    if (this.abort.signal.aborted) return this.ended()
    let again = replay
    if (!again) {
      const resend = await seamed.flow.recoverAfter({ status: raw.status, headers: raw.headers, bodyText }, seamed.prepared)
      if (this.abort.signal.aborted) return this.ended()
      if (resend) again = { flow: seamed.flow, prepared: resend }
    }
    if (again) {
      await raw.cancel()
      return again
    }
    this.push(failure ? [failure] : judged)
    return this.ended()
  }

  /** The stream has its end; nothing is sent again. */
  private ended(): undefined {
    this.finishIfOpen()
    return undefined
  }

  /** A failure that is no refused response: only a rule that states an anomaly speaks to it. */
  private ruledByAnomaly(failure: FailureEvent, response: RawProviderStream | undefined, bodyText: string): FailureEvent {
    const anomaly = failure.verdict?.anomaly
    if (anomaly === undefined) return failure
    const [ruled] = declaredFailure(anomalyRules(this.errorRules), [failure], {
      ...(response ? { response } : {}),
      bodyText,
      model: this.model,
      inStream: response !== undefined,
      anomaly,
    })
    return (ruled as FailureEvent | undefined) ?? failure
  }

  /**
   * Decoded events of a provider whose reply's end is looked at: everything
   * before a terminal event is passed on, then the terminal is settled.
   * `atEnd` is given for the decoder's last events: with no terminal among
   * them the reply broke off, which is settled as an odd end.
   */
  private async settleEvents(events: DriverStreamEvent[], site: () => StreamSite, atEnd?: () => void): Promise<SeamedSend | undefined> {
    const at = events.findIndex(event => event.type === 'finish' || event.type === 'error')
    if (at < 0) {
      this.push(events)
      if (!atEnd) return undefined
      atEnd()
      return this.settleEnd(undefined, site)
    }
    this.push(events.slice(0, at))
    const terminal = events[at]!
    if (terminal.type === 'error') return this.settleFailure(terminal, site())
    return this.settleEnd(terminal as FinishEvent, site)
  }

  /**
   * A reply that ended without an error. An ordinary end is passed on. An
   * odd one (nothing answered, or cut short) is put to the rules that state
   * that anomaly and to `classify`: it may be replayed, or become an error
   * when either gives it a verdict; otherwise it is passed on as it came.
   */
  private async settleEnd(finish: FinishEvent | undefined, at: () => StreamSite): Promise<SeamedSend | undefined> {
    const tally = this.tally!
    if (finish) tally.note([finish])
    const anomaly = endAnomaly(tally)
    if (!anomaly) {
      if (finish) this.push([finish])
      return undefined
    }
    const site = at()
    site.guard.watchdog?.stop()
    const base: FailureEvent = { type: 'error', message: endAnomalyMessage(anomaly) }
    const [ruled] = declaredFailure(anomalyRules(this.errorRules), [base], {
      response: site.response,
      bodyText: site.bodyText,
      model: this.model,
      inStream: true,
      anomaly,
    })
    const judged = await this.classified((ruled as FailureEvent | undefined) ?? base, { ...site, stage: 'end' })
    if (judged === 'aborted') return this.ended()
    if (judged.again) return judged.again
    if (judged.failure.verdict) {
      this.push([{ ...judged.failure, verdict: { ...judged.failure.verdict, anomaly } }])
      return this.ended()
    }
    if (finish) this.push([finish])
    return undefined
  }

  /**
   * A failed attempt of a provider with a seam: `classify` may refine its
   * verdict and ask for the replay; a refused response then gets the `retry`
   * hook. Resolves the re-send, or undefined once the error is passed on.
   */
  private async settleFailure(failure: FailureEvent, site: FailureSite): Promise<SeamedSend | undefined> {
    const { flow, prepared } = site.seamed
    const judged = await this.classified(failure, site)
    if (judged === 'aborted') return this.ended()
    let again = judged.again
    if (!again && site.retry && site.response) {
      try {
        const resend = await flow.retryAfter(
          { status: site.response.status, headers: site.response.headers, bodyText: site.bodyText ?? '' },
          prepared,
        )
        if (resend) again = { flow, prepared: resend }
      } catch {
        if (this.abort.signal.aborted) return this.ended()
      }
    }
    if (again) {
      await this.raw?.cancel()
      return again
    }
    this.push([judged.failure])
    return this.ended()
  }

  /** Raises `classify` for a failure and applies its answer: the refined
   *  failure, and the replay when one was asked for and is still allowed. */
  private async classified(
    current: FailureEvent,
    site: FailureSite,
  ): Promise<{ failure: FailureEvent; again?: SeamedSend } | 'aborted'> {
    const { flow, prepared } = site.seamed
    const tally = this.tally!
    site.guard?.watchdog?.stop()
    const { verdict: declared, ...bare } = current
    if (!flow.classifies) return { failure: current }
    try {
      // A reply that merely ended oddly has no verdict until a rule gives it one.
      const soFar = declared || site.stage !== 'end' ? verdictOfFailure(current) : null
      const finishReason = site.stage === 'end'
        ? tally.finished ? requestFinishReason(tally.finishReason) : undefined
        : site.stage === 'stream' ? ('error' as const) : undefined
      const usage = requestUsage(tally.usage)
      const answer = await flow.classify({
        stage: site.stage,
        ...(site.response ? { status: site.response.status, headers: { ...site.response.headers } } : {}),
        ...(site.bodyText !== undefined ? { bodyText: bodyWindow(site.bodyText) } : {}),
        ...(finishReason ? { finishReason } : {}),
        ...(usage ? { usage } : {}),
        delivered: { ...tally.delivered },
        ...(soFar ? { verdict: soFar } : {}),
        attempt: prepared.context.attempt,
        context: prepared.context,
      })
      if (this.abort.signal.aborted) return 'aborted'
      if (!answer) return { failure: current }
      const refined = refineDeclared(soFar, declared, answer.refinement)
      const next: FailureEvent = refined ? { ...bare, verdict: refined } : current
      if (!answer.replay) return { failure: next }
      if (flow.replayed || !replayPermitted(tally.delivered)) {
        traceLine(
          `[providers] ${this.provider.id}: provider.classify asked for a replay that is not allowed ` +
            `(${flow.replayed ? 'the request was already sent again' : 'part of the reply was already shown'}); ignored`,
          { level: 'warn' },
        )
        return { failure: next }
      }
      const resend = await flow.replayAfter(prepared, answer.replay)
      if (this.abort.signal.aborted) return 'aborted'
      if (resend && answer.replay.effort !== undefined) this.route?.retiered(answer.replay.effort)
      return resend ? { failure: next, again: { flow, prepared: resend } } : { failure: next }
    } catch (error) {
      if (this.abort.signal.aborted) return 'aborted'
      traceLine(`[providers] ${this.provider.id}: provider.classify was not applied: ${errorText(error)}`, { level: 'warn' })
      return { failure: current }
    }
  }
}

/** A request masking stopped, or one naming a proxy this host cannot use, is
 *  a refusal, not a broken connection: the provider's hooks and the engine
 *  must not retry it. */
function localRefusal(error: unknown): { httpStatus?: number } {
  return isMaskingRefusal(error)
    || (error instanceof RawProviderStreamError && error.code === EGRESS_UNSUPPORTED)
    ? { httpStatus: 400 }
    : {}
}

/** A request that ended because the provider's sign-in is over is a refusal
 *  (401), not a broken connection: the engine must not retry it. */
function signInFailure(error: unknown): { httpStatus?: number } {
  return error instanceof ProviderSignInRequiredError ? { httpStatus: 401 } : {}
}

/** A send that went through the provider's seam: what a `retry` re-send needs. */
type SeamedSend = { flow: ProviderRequestFlow; prepared: PreparedProviderRequest }

type FinishEvent = Extract<DriverStreamEvent, { type: 'finish' }>

/** What one send runs under: the signal that ends it, and its declared timeouts when it has any. */
type SendGuard = {
  signal: AbortSignal
  /** The threshold that ran out, once one has. */
  expiry: () => StreamExpiry | undefined
  timeouts?: StreamTimeouts
  watchdog?: StreamWatchdog
}

/** Where a failure of a seamed send showed, and what of the response there is to show a hook. */
type FailureSite = {
  stage: ClassifyStage
  seamed: SeamedSend
  response?: { status: number; headers: Record<string, string> }
  bodyText?: string
  guard?: SendGuard
  /** A refused response read whole: the `retry` hook is still owed. */
  retry?: boolean
}

type StreamSite = FailureSite & { response: RawProviderStream; bodyText: string; guard: SendGuard }

/** The payload fields of a thinking tier: what the request is built from at `effort`. */
function thinkingFieldsAt(
  providerId: string,
  effort: string,
  maxOutputTokens: number | undefined,
  model: string | undefined,
): Record<string, unknown> {
  return {
    thinkingTier: effort,
    providerBodyExtension: buildThinkingBodyExtension(providerId, effort, maxOutputTokens ?? 0, model),
  }
}

const ZERO_USAGE = { promptTokens: 0, completionTokens: 0 } as const

/**
 * The host refused an `{{oauth:NAME}}` request: the provider is not signed
 * in, or its token could not be refreshed / exchanged. The C++ path reports
 * that with this text (`NexusLlmHost::ContinueStreamStart`), so the user
 * reads the same sentence on either path.
 */
const OAUTH_UNAVAILABLE = 'OAUTH_UNAVAILABLE'
const SECRET_UNAVAILABLE = 'SECRET_UNAVAILABLE'
export const OAUTH_SIGN_IN_MESSAGE = 'Sign in to this provider in Settings to continue'

/**
 * NexusLlmHost `QueueFinishEvent` attaches usage to EVERY finish — the
 * provider's, else zeros (`BuildUsage(0, 0)`) — so the bridge's
 * `message_delta` always carries `usage`. Applied here, once, for every codec.
 */
function withHostFinishUsage(event: DriverStreamEvent): DriverStreamEvent {
  return event.type === 'finish' && !event.usage ? { ...event, usage: ZERO_USAGE } : event
}

/**
 * A transport failure as the error chunk words it. A dropped or refused
 * connection reads like the C++ OpenAI provider's — `Stream network error:
 * Request failed: net::ERR_CONNECTION_RESET`, not the transport's
 * `NETWORK_ERROR:` code — because the API-error card shows this text: the
 * user reads "network", and the classifier's verdict (network, retryable,
 * from `net::ERR_`) is the same either way. Other codes keep their name.
 */
function errorText(error: unknown): string {
  if (error instanceof RawProviderStreamError) {
    if (error.code === OAUTH_UNAVAILABLE) return OAUTH_SIGN_IN_MESSAGE
    // A refused secret carries its stored-key marker (utils/storedKeyProblem.ts).
    if (error.code === SECRET_UNAVAILABLE) {
      const problem = storedKeyProblemFromReason(error.data?.reason)
      if (problem) return withStoredKeyMarker(problem, error.message.slice(`${SECRET_UNAVAILABLE}: `.length))
    }
    return error.code === 'NETWORK_ERROR'
      ? `Stream network error: ${error.message.slice('NETWORK_ERROR: '.length)}`
      : error.message
  }
  return error instanceof Error ? error.message : String(error)
}

async function readText(body: AsyncIterable<Uint8Array>, limit: number): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for await (const bytes of body) {
    size += bytes.byteLength
    text += decoder.decode(bytes, { stream: true })
    if (size >= limit) break
  }
  return text + decoder.decode()
}

let nextStreamId = 0

/** The runtime-side stream table for one bridge transport. */
export class DriverStreamHost {
  private readonly streams = new Map<string, DriverStream | RoutedStream | SharedModelStream>()

  constructor(private readonly transport: BrowserBridgeTransport) {}

  start(
    provider: ModelProvider,
    payload: BridgeModelRequestPayload,
    model: string,
    /** Publish the stream's timings when it ends, for a reader that takes them. */
    options: { reportTimings?: boolean } = {},
  ): { streamId: string } {
    nextStreamId += 1
    const streamId = `driver-${provider.format}-${Date.now().toString(36)}-${nextStreamId}`
    const stream = new DriverStream(this.transport, provider, payload, model)
    if (options.reportTimings) stream.reportTimingsAs(streamId)
    this.streams.set(streamId, stream)
    stream.start()
    return { streamId }
  }

  /** A request to a router provider (F-27): one stream id, whichever
   *  targets serve it. */
  startRouted(routing: StreamRouting): { streamId: string } {
    nextStreamId += 1
    const streamId = `driver-routed-${Date.now().toString(36)}-${nextStreamId}`
    const stream = new RoutedStream(
      routing,
      (leg, hook) => new DriverStream(this.transport, leg.provider, leg.payload, leg.model, hook),
      UNHELD_READ_POLL_MS,
    )
    this.streams.set(streamId, stream)
    stream.start()
    return { streamId }
  }

  /** A request to a model another person shares (F-47): its source is asked, no provider. */
  startShared(source: SharedModelSource, payload: BridgeModelRequestPayload, model: string): { streamId: string } {
    nextStreamId += 1
    const streamId = `driver-shared-${Date.now().toString(36)}-${nextStreamId}`
    const stream = new SharedModelStream(source, payload, model, { streamId, unheldWaitMs: UNHELD_READ_POLL_MS })
    this.streams.set(streamId, stream)
    stream.start()
    return { streamId }
  }

  has(streamId: string): boolean {
    return this.streams.has(streamId)
  }

  /** `waitMs` undefined = an unheld read (see `UNHELD_READ_POLL_MS`). */
  async read(streamId: string, waitMs: number | undefined): Promise<StreamReadResult> {
    const stream = this.streams.get(streamId)
    if (!stream) throw new Error(`Unknown driver stream: ${streamId}`)
    const result = await stream.read(waitMs)
    // A finished or timed-out stream is forgotten, as the host forgets it.
    if (result.done || result.status === 'timeout') this.streams.delete(streamId)
    return result
  }

  async cancel(streamId: string): Promise<void> {
    const stream = this.streams.get(streamId)
    this.streams.delete(streamId)
    await stream?.cancel()
  }
}
