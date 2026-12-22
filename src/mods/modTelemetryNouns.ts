/** The `$.telemetry` noun table (F-25): entry checks for `telemetry.log` and `telemetry.mark`. */

import { VOID, isRecord } from './modNounKit'
import type { NounMethod } from './modNouns'

export const TELEMETRY_NOUNS: Record<string, Record<string, NounMethod>> = Object.assign(Object.create(null), {
  // `$.telemetry` — the contract: "A plugin's analytics, queued … and sent
  // in batches". Velloc sends no analytics, so core checks the entry —
  // "resolves once queued, rejects a malformed entry" — and queues nothing; the two events are raised, hooked by name alone
  // (`eventPattern.ts`), so a plugin can still read them.
  telemetry: Object.assign(Object.create(null), {
    log: { ...VOID, run: (e: unknown) => void telemetryLogEntry(e) },
    mark: { ...VOID, run: (e: unknown) => void telemetryMarkEntry(e) },
  }),
})

/** "The event's name, a snake_case token". */
const TELEMETRY_TOKEN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/
/** A TelemetryChoice member: "a lowercase token of letters, digits, `_` and
 *  `-`, which may start with a digit, at most 32 of them". */
const TELEMETRY_CHOICE = /^[a-z0-9_-]{1,32}$/

/** "A value is a finite number, a boolean or a TelemetryChoice; free text is
 *  refused", by snake_case key. */
function telemetryProps(value: unknown, call: string): void {
  if (value === undefined) return
  if (!isRecord(value)) throw new TypeError(`$.telemetry.${call}: props must be an object`)
  for (const [key, prop] of Object.entries(value)) {
    if (!TELEMETRY_TOKEN.test(key)) {
      throw new TypeError(`$.telemetry.${call}: prop "${key}" is not a snake_case key`)
    }
    if (typeof prop === 'boolean' || (typeof prop === 'number' && Number.isFinite(prop))) continue
    const choice = isRecord(prop) && Array.isArray(prop.of) ? (prop as { value?: unknown; of: unknown[] }) : undefined
    if (
      !choice ||
      !choice.of.every(member => typeof member === 'string' && TELEMETRY_CHOICE.test(member)) ||
      typeof choice.value !== 'string' ||
      !choice.of.includes(choice.value)
    ) {
      throw new TypeError(
        `$.telemetry.${call}: prop "${key}" must be a finite number, a boolean or { value, of } with value one of of — free text is refused`,
      )
    }
  }
}

/** `$.telemetry.log`'s `{ to?, event, props? }`. */
function telemetryLogEntry(e: unknown): void {
  if (!isRecord(e)) throw new TypeError('$.telemetry.log takes { event, props? }')
  if (e.to !== undefined && e.to !== 'anthropic' && e.to !== 'collector') {
    throw new TypeError('$.telemetry.log: to must be "anthropic" or "collector"')
  }
  if (typeof e.event !== 'string' || !TELEMETRY_TOKEN.test(e.event)) {
    throw new TypeError('$.telemetry.log: event must be a snake_case token')
  }
  telemetryProps(e.props, 'log')
}

/** `$.telemetry.mark`'s `{ feature, kind, reason?, props? }`: `reason`
 *  "required there [sad or bad] and refused on ok". */
function telemetryMarkEntry(e: unknown): void {
  if (!isRecord(e)) throw new TypeError('$.telemetry.mark takes { feature, kind, reason?, props? }')
  if (typeof e.feature !== 'string' || !TELEMETRY_TOKEN.test(e.feature)) {
    throw new TypeError('$.telemetry.mark: feature must be a snake_case token')
  }
  if (e.kind !== 'ok' && e.kind !== 'sad' && e.kind !== 'bad') {
    throw new TypeError('$.telemetry.mark: kind must be "ok", "sad" or "bad"')
  }
  if (e.kind === 'ok' ? e.reason !== undefined : typeof e.reason !== 'string' || e.reason === '') {
    throw new TypeError(
      e.kind === 'ok'
        ? '$.telemetry.mark: an ok mark takes no reason'
        : `$.telemetry.mark: a ${e.kind} mark needs a reason`,
    )
  }
  telemetryProps(e.props, 'mark')
}
