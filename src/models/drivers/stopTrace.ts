/**
 * The raw end of a Chat Completions stream that finished with `stop` and no
 * tool call: the last few `data:` payloads and the provider's usage object as
 * sent. Kept on the reply so an early end of turn can be told apart: the model
 * stopped, or a gateway dropped or renamed what came after (P-4).
 *
 * Security: the payloads are the response bytes as received, so masked values
 * stay masked; each payload is clipped, so a trace stays a few KB.
 */
export type StopTrace = {
  /** The last `data:` payloads, oldest first, each clipped. */
  tail: string[]
  /** The provider's `usage` object, unnormalized (`completion_tokens_details` included). */
  usage?: Record<string, unknown>
}

export const STOP_TRACE_TAIL_LENGTH = 4
const CLIP_HEAD = 600
const CLIP_TAIL = 400

/** Keeps the head and the end of a long payload; the end is where a finish or usage field sits. */
export function clipStopTracePayload(payload: string): string {
  if (payload.length <= CLIP_HEAD + CLIP_TAIL) return payload
  const dropped = payload.length - CLIP_HEAD - CLIP_TAIL
  return `${payload.slice(0, CLIP_HEAD)}…[${dropped} chars]…${payload.slice(-CLIP_TAIL)}`
}

/** Collects one response's trace; `take` yields it only for a bare `stop`. */
export class StopTraceRecorder {
  private readonly tail: string[] = []
  private usage: Record<string, unknown> | undefined
  private toolCallSeen = false

  noteData(payload: string): void {
    if (this.tail.length === STOP_TRACE_TAIL_LENGTH) this.tail.shift()
    this.tail.push(clipStopTracePayload(payload))
  }

  /** `payload` is a chunk that carries `usage`; its object is kept as sent. */
  noteUsage(payload: string): void {
    try {
      const text = payload.startsWith('\uFEFF') ? payload.slice(1) : payload
      const usage = (JSON.parse(text) as { usage?: unknown }).usage
      if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
        this.usage = usage as Record<string, unknown>
      }
    } catch {
      // A payload the JSON parser refuses keeps no usage; its text is in the tail.
    }
  }

  noteToolCall(): void {
    this.toolCallSeen = true
  }

  /** The trace for a response whose parsed finish reason is `finishReason`, or undefined when none is kept. */
  take(finishReason: string): StopTrace | undefined {
    if (finishReason !== 'stop' || this.toolCallSeen) return undefined
    return { tail: [...this.tail], ...(this.usage ? { usage: this.usage } : {}) }
  }
}
