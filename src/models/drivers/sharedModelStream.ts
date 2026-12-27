/**
 * Contract: one request to a model another person shares (F-47), with the
 * stream host's contract for its readers. The source reaches the sharer; this
 * holds what a driver stream would: model egress masking, the chunks and the
 * timings. Until the source says the sharer answered, a held read that runs
 * out reads `queued`, after that `ok`: the source alone decides that a sharer
 * has gone silent.
 */
import type { BridgeModelRequestPayload, BridgeModelStreamChunk } from '../../browser/bridge/browserBridgeProtocol'
import { isMaskingRefusal } from '../masking/egressGuard'
import { modelMasking, type MaskingStream } from '../masking/maskingHolder'
import { DriverChunkEmitter } from './chunkEmitter'
import type { DriverStreamEvent } from './driverTypes'
import type { StreamReadResult } from './routedStream'
import { publishStreamTimings, StreamTimingTracker } from './streamTiming'

export type SharedModelExchange = {
  signal: AbortSignal
  /** Security: throws when the request about to leave still holds something to be masked. */
  checkOutgoing(body: Uint8Array): void
  /** The sharer answered, with or without something to pass on. */
  answered(): void
  push(events: readonly DriverStreamEvent[]): void
}

export interface SharedModelSource {
  /** Runs one request to its end. What goes wrong at the sharer is pushed as an `error` event. */
  run(payload: BridgeModelRequestPayload, model: string, exchange: SharedModelExchange): Promise<void>
}

let current: SharedModelSource | undefined

/** Set while this runtime can use shared models at all. */
export function setSharedModelSource(source: SharedModelSource | undefined): void {
  current = source
}

export function sharedModelSource(): SharedModelSource | undefined {
  return current
}

export class SharedModelStream {
  private queue: BridgeModelStreamChunk[] = []
  private done = false
  private waiting = true
  private wake: (() => void) | undefined
  private readonly abort = new AbortController()
  private readonly emitter = new DriverChunkEmitter()
  private readonly timing = new StreamTimingTracker()
  private masking: MaskingStream | undefined

  constructor(
    private readonly source: SharedModelSource,
    private readonly payload: BridgeModelRequestPayload,
    private readonly model: string,
    private readonly options: { streamId: string; unheldWaitMs: number },
  ) {}

  start(): void {
    void this.run().finally(() => this.masking?.close())
  }

  async read(waitMs: number | undefined): Promise<StreamReadResult> {
    const holdMs = waitMs ?? this.options.unheldWaitMs
    if (this.queue.length === 0 && !this.done && holdMs > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await new Promise<void>(resolve => {
        this.wake = resolve
        timer = setTimeout(resolve, holdMs)
      })
      clearTimeout(timer)
      this.wake = undefined
    }
    const chunks = this.queue
    this.queue = []
    if (this.done) return { chunks, done: true, status: 'done' }
    return { chunks, done: false, status: chunks.length === 0 && this.waiting && waitMs !== undefined ? 'queued' : 'ok' }
  }

  async cancel(): Promise<void> {
    this.abort.abort()
    this.end()
  }

  private push(events: readonly DriverStreamEvent[]): void {
    if (this.done || events.length === 0) return
    this.timing.note(events)
    this.queue.push(...this.emitter.emit(events))
    if (this.emitter.terminalEmitted) this.end()
    else this.wake?.()
  }

  private end(): void {
    if (this.done) return
    this.queue.push(...this.emitter.finalizeIfOpen())
    this.done = true
    this.timing.end()
    publishStreamTimings(this.options.streamId, this.timing.timings())
    this.wake?.()
  }

  private async run(): Promise<void> {
    const { signal } = this.abort
    this.push([{ type: 'message_start', model: this.model }])
    try {
      // No request leaves before it is known whether it must be masked (F-39).
      await modelMasking.whenKnown(signal)
      await modelMasking.refresh(signal)
      if (signal.aborted) return
      const masking = modelMasking.openStream()
      this.masking = masking
      await this.source.run(masking ? masking.maskPayload(this.payload) : this.payload, this.model, {
        signal,
        checkOutgoing: body => masking?.checkEgress({ url: '', body }),
        answered: () => {
          this.waiting = false
        },
        push: events => this.push(masking ? masking.restoreEvents([...events]) : events),
      })
      if (masking) this.push(masking.restore.flush())
    } catch (error) {
      if (signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      this.push([{ type: 'error', message, ...(isMaskingRefusal(error) ? { httpStatus: 400 } : {}) }])
    } finally {
      this.end()
    }
  }
}
