/** The page's mirror of the runtime's model speeds (`models/speed`) and its refresh request (P-3). */
import { useEffect, useSyncExternalStore } from 'react'
import type { RouteKey } from '../runtimeProtocol'
import type { RuntimeConnection } from '../runtimeClient/RuntimeConnection'
import {
  MODEL_SPEED_CAPABILITY,
  MODEL_SPEED_TOPIC,
  modelSpeedKey,
  readModelSpeed,
  SPEED_READ_EVERY_MS,
  type ModelSpeed,
  type ModelSpeedState,
} from '../../models/usage/modelSpeed'

let state: ModelSpeedState = {}
const listeners = new Set<() => void>()
let connection: (() => Promise<RuntimeConnection>) | null = null
let unsubscribe: (() => void) | null = null

function replace(value: unknown): void {
  const next: ModelSpeedState = {}
  for (const [key, entry] of Object.entries(value && typeof value === 'object' ? value : {})) {
    const speed = readModelSpeed(entry)
    if (speed) next[key] = speed
  }
  state = next
  for (const listener of Array.from(listeners)) listener()
}

/** Boot: mirror the runtime's table over the page's connection. */
export function attachModelSpeedStore(open: () => Promise<RuntimeConnection>): void {
  unsubscribe?.()
  unsubscribe = null
  connection = open
  void open()
    .then(live => {
      if (connection === open) unsubscribe = live.subscribe(MODEL_SPEED_TOPIC, event => replace(event.payload))
    })
    .catch(error => console.warn('[modelSpeed] subscribe failed:', error))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** One model's figures. Asks the runtime to re-read when the model or `refreshKey` changes, and then as it falls due. */
export function useModelSpeed(
  providerId: string | undefined,
  modelId: string | undefined,
  refreshKey?: unknown,
): ModelSpeed | undefined {
  const table = useSyncExternalStore(subscribe, () => state, () => state)
  useEffect(() => {
    if (!providerId) return
    const route = `${MODEL_SPEED_CAPABILITY}.refresh` as RouteKey
    // Refused or failed: the topic's last state stands.
    const ask = (): void => void connection?.().then(live => live.request(route, {})).catch(() => {})
    ask()
    // A second over, so a timer that fires early does not miss the runtime's turn.
    const timer = setInterval(ask, SPEED_READ_EVERY_MS + 1_000)
    return () => clearInterval(timer)
  }, [providerId, modelId, refreshKey])
  return providerId && modelId ? table[modelSpeedKey(providerId, modelId)] : undefined
}
