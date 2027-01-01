/**
 * The runtime's table of model speeds: what its own log says, and for the
 * models of a shared provider what the sharer says in their place.
 */
import { traceLine } from '../../utils/debugLog'
import { modelSpeedKey, SPEED_WINDOW_MS, type ModelSpeed, type ModelSpeedState } from './modelSpeed'
import { readRequestLog } from './requestLogWriter'

/** The log is read again at most this often. */
const READ_EVERY_MS = 5 * 60_000

type Port = Parameters<typeof readRequestLog>[0]

let own: ModelSpeedState = {}
/** By shared provider id, then model id. Such a provider has no figures of its own. */
const given = new Map<string, Record<string, ModelSpeed>>()
const listeners = new Set<(state: ModelSpeedState) => void>()
let readAt = Number.NEGATIVE_INFINITY
let reading: Promise<void> | null = null
let told = '{}'

export function modelSpeedState(): ModelSpeedState {
  const state: ModelSpeedState = {}
  for (const [key, speed] of Object.entries(own)) {
    if (!given.has(key.slice(0, key.indexOf('\n')))) state[key] = speed
  }
  for (const [provider, models] of given) {
    for (const [model, speed] of Object.entries(models)) state[modelSpeedKey(provider, model)] = speed
  }
  return state
}

export function modelSpeedOf(provider: string, model: string): ModelSpeed | undefined {
  return modelSpeedState()[modelSpeedKey(provider, model)]
}

export function onModelSpeeds(listener: (state: ModelSpeedState) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function tell(): void {
  const state = modelSpeedState()
  const text = JSON.stringify(state)
  if (text === told) return
  told = text
  for (const listener of Array.from(listeners)) listener(state)
}

/** Replaces what a sharer said of one shared provider's models; null: the provider is gone. */
export function putSharedModelSpeeds(provider: string, models: Record<string, ModelSpeed> | null): void {
  if (models) given.set(provider, models)
  else given.delete(provider)
  tell()
}

/** Reads the log again when the last read is old enough. A failed read keeps what was there. */
export function refreshModelSpeeds(port: Port, now: number = Date.now()): Promise<void> {
  if (reading) return reading
  if (now - readAt < READ_EVERY_MS) return Promise.resolve()
  readAt = now
  reading = readRequestLog(port, log => log.speeds(now - SPEED_WINDOW_MS, now))
    .then(state => {
      own = state
      tell()
    })
    .catch(error => traceLine(`[modelSpeed] the usage log was not read: ${String(error)}`, { level: 'warn' }))
    .finally(() => {
      reading = null
    })
  return reading
}

export function resetModelSpeedsForTests(): void {
  own = {}
  given.clear()
  listeners.clear()
  readAt = Number.NEGATIVE_INFINITY
  reading = null
  told = '{}'
}
