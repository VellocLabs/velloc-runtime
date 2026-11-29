/**
 * The background web-update switch (`browser/boot/webUpdatesSwitch.ts`): the desktop boot mirrors
 * settings.json `features["webUpdates.background"]` into the key the updater reads.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  syncWebUpdatesSwitch,
  WEB_UPDATES_FEATURE,
  WEB_UPDATES_PAUSED_KEY,
  WEB_UPDATES_SYNCED_AT_KEY,
  WEB_UPDATES_SYNCED_EVENT,
} from '../browser/boot/webUpdatesSwitch'
import type { RuntimeConnection } from '../browser/runtimeClient/RuntimeConnection'

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
  }
}

function answering(answer: () => Promise<unknown>) {
  const request = vi.fn(async (_route: string, _payload?: unknown) => answer())
  return {
    request,
    connection: async () => ({ request }) as unknown as Pick<RuntimeConnection, 'request'>,
  }
}

describe('syncWebUpdatesSwitch', () => {
  it('pauses updates when the profile sets the feature to false', async () => {
    const { request, connection } = answering(async () => ({ enabled: { [WEB_UPDATES_FEATURE]: false } }))
    const s = storage()
    expect(await syncWebUpdatesSwitch(connection, s)).toBe(true)
    expect(request).toHaveBeenCalledWith('features.snapshot', {})
    expect(s.data.get(WEB_UPDATES_PAUSED_KEY)).toBe('1')
  })

  it('clears the pause when the feature is absent or true', async () => {
    for (const enabled of [{}, { [WEB_UPDATES_FEATURE]: true }]) {
      const { connection } = answering(async () => ({ enabled }))
      const s = storage({ [WEB_UPDATES_PAUSED_KEY]: '1' })
      expect(await syncWebUpdatesSwitch(connection, s)).toBe(false)
      expect(s.data.has(WEB_UPDATES_PAUSED_KEY)).toBe(false)
    }
  })

  it('leaves the stored state alone when the read fails', async () => {
    const { connection } = answering(async () => { throw new Error('unreachable') })
    const s = storage({ [WEB_UPDATES_PAUSED_KEY]: '1' })
    expect(await syncWebUpdatesSwitch(connection, s)).toBeNull()
    expect(s.data.get(WEB_UPDATES_PAUSED_KEY)).toBe('1')
  })

  it('stamps the mirror and then tells the updater, so its first check can wait for it', async () => {
    const { connection } = answering(async () => ({ enabled: { [WEB_UPDATES_FEATURE]: false } }))
    const s = storage()
    const seen: Array<{ type: string; paused?: string; at?: string }> = []
    const target = {
      dispatchEvent: (event: Event) => {
        seen.push({
          type: event.type,
          paused: s.data.get(WEB_UPDATES_PAUSED_KEY),
          at: s.data.get(WEB_UPDATES_SYNCED_AT_KEY),
        })
        return true
      },
    }
    await syncWebUpdatesSwitch(connection, s, target, () => 1234)
    expect(seen).toEqual([{ type: WEB_UPDATES_SYNCED_EVENT, paused: '1', at: '1234' }])
  })

  it('signals nothing when the read fails', async () => {
    const { connection } = answering(async () => { throw new Error('unreachable') })
    const dispatchEvent = vi.fn(() => true)
    expect(await syncWebUpdatesSwitch(connection, storage(), { dispatchEvent })).toBeNull()
    expect(dispatchEvent).not.toHaveBeenCalled()
  })

  it('uses the keys and the event the updater reads', () => {
    const source = readFileSync(resolve(__dirname, '../glic/backgroundCacheUpdate.ts'), 'utf8')
    expect(source).toContain(`'${WEB_UPDATES_PAUSED_KEY}'`)
    expect(source).toContain(`'${WEB_UPDATES_SYNCED_AT_KEY}'`)
    expect(source).toContain(`'${WEB_UPDATES_SYNCED_EVENT}'`)
  })
})
