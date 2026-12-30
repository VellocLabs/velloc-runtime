/**
 * What the first screen remembers (F-17), mirrored from the runtime: one
 * mirror per settings bridge, shared by every thread of the window.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react'

import { createBridgeRoute } from '../bridge/browserBridgeProtocol'
import type { GettingStartedBridgeActionMap, GettingStartedValues } from '../bridge/protocol/gettingStarted'
import { useSettingsBridge, type NexusSettingsBridge } from './nexusSettingsBridge'

const NOTHING_REMEMBERED: GettingStartedValues = { hidden: false }

type Mirror = {
  get(): GettingStartedValues | null
  subscribe(listener: () => void): () => void
  set(patch: GettingStartedBridgeActionMap['setField']['payload']['patch']): Promise<void>
}

const mirrors = new WeakMap<NexusSettingsBridge, Mirror>()

const isValues = (value: unknown): value is GettingStartedValues =>
  typeof value === 'object' && value !== null
  && typeof (value as GettingStartedValues).hidden === 'boolean'

function createMirror(bridge: NexusSettingsBridge): Mirror {
  let values: GettingStartedValues | null = null
  let stop: (() => void) | null = null
  const listeners = new Set<() => void>()
  const take = (next: GettingStartedValues): void => {
    values = next
    for (const listener of [...listeners]) listener()
  }
  const start = (): void => {
    let heard = false
    stop = bridge.subscribeEvents(({ route, payload }) => {
      const { capability, action } = route as { capability: string; action: string }
      const changed = (payload as { values?: unknown } | undefined)?.values
      if (capability !== 'gettingStarted' || action !== 'changed' || !isValues(changed)) return
      heard = true
      take(changed)
    })
    // A read that fails leaves the steps shown: hiding them is the exception.
    bridge.request(createBridgeRoute('gettingStarted', 'snapshot'), {}).then(
      answer => { if (!heard) take(isValues(answer?.values) ? answer.values : NOTHING_REMEMBERED) },
      () => { if (!heard) take(NOTHING_REMEMBERED) },
    )
  }
  return {
    get: () => values,
    subscribe(listener) {
      listeners.add(listener)
      if (stop === null) start()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        stop?.()
        stop = null
      }
    },
    async set(patch) {
      const answer = await bridge.request(createBridgeRoute('gettingStarted', 'setField'), { patch })
      if (isValues(answer?.values)) take(answer.values)
    },
  }
}

function mirrorOf(bridge: NexusSettingsBridge): Mirror {
  let mirror = mirrors.get(bridge)
  if (!mirror) {
    mirror = createMirror(bridge)
    mirrors.set(bridge, mirror)
  }
  return mirror
}

const neverChanges = () => () => {}

export type GettingStarted = {
  /** Null until the runtime answered. */
  values: GettingStartedValues | null
  setHidden: (hidden: boolean) => Promise<void>
}

/** Without a settings bridge nothing is remembered. */
export function useGettingStarted(): GettingStarted {
  const bridge = useSettingsBridge()
  const mirror = bridge ? mirrorOf(bridge) : null
  const read = useCallback(() => (mirror ? mirror.get() : NOTHING_REMEMBERED), [mirror])
  const values = useSyncExternalStore(mirror?.subscribe ?? neverChanges, read, read)
  return useMemo(() => ({
    values,
    setHidden: async hidden => { await mirror?.set({ hidden: hidden ? true : null }) },
  }), [mirror, values])
}
