import { afterEach, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../branding/updateChannels'
import { registerModelShareGate } from '../../browser/modelShare/modelShareGate'
import { dropOldShareState } from '../../browser/modelShare/oldShareState'
import { CapabilityRegistry, TopicBroker } from '../../browser/runtimeHub'
import type { RuntimeContext } from '../../browser/runtimeHub/types'
import { mint } from './sharer/fixtures'

afterEach(() => __setUiChannelForTest(null))

const KEYS = '/home/u/.velloc/keys'
const [USED, OTHER] = [mint(32), mint(32)]
const OLD = [
  `${KEYS}/${USED}/model-sharing.json`, `${KEYS}/${USED}/model-sharing.json.tmp`, `${KEYS}/${USED}/model-sharing.unreadable-1798700000000.json`,
  `${KEYS}/${OTHER}/model-sharing.json`,
]
const KEPT = [
  ...['account.json', 'shared-providers.json', 'spaces.json', 'spaces.unreadable-1798700000000.json', 'share-history/sharer-2027-01-01-1.jsonl', 'spaces/a.json',
    'model-sharing.json.bak', 'my-model-sharing.json', 'model-sharing.unreadable-x.json', 'share-history/model-sharing.json'].map(name => `${KEYS}/${USED}/${name}`),
  `${KEYS}/not-a-key/model-sharing.json`, `${KEYS}/model-sharing.json`,
]

/** A host with these files; `refuses` says which calls fail. */
const hostWith = (names: readonly string[], refuses: (action: string, path: string) => boolean = () => false) => {
  const disk = new Set(names)
  const removals: unknown[] = []
  const under = (dir: string) => [...disk].filter(one => one.startsWith(`${dir}/`))
  const request = async ({ action }: { action: string }, payload: { path: string }) => {
    const { path } = payload
    if (refuses(action, path)) return { ok: false as const, error: { code: 'EBUSY', message: 'in use' } }
    if (action === 'exists') return { ok: true as const, result: disk.has(path) || under(path).length > 0 }
    if (action === 'readdir') return { ok: true as const, result: [...new Set(under(path).map(one => one.slice(path.length + 1).split('/')[0]))].map(name => ({ name })) }
    if (action !== 'rm') throw new Error(`asked for ${action}`)
    removals.push(payload)
    disk.delete(path)
    return { ok: true as const, result: null }
  }
  return { disk, removals, context: () => ({ homeDir: '/home/u', host: { request } }) as unknown as RuntimeContext }
}

it('removes the old file, its temporary file by name and its copies from the folder of every key, and nothing else', async () => {
  const { disk, removals, context } = hostWith([...OLD, ...KEPT])
  const log = vi.fn()
  await dropOldShareState(context, log)
  expect([...disk]).toEqual(KEPT)
  expect(removals).toEqual(OLD.map(path => ({ path, force: true })))
  expect(log).not.toHaveBeenCalled()
})

it('does nothing where there is no such file, or no folder of a key', async () => {
  const log = vi.fn()
  for (const names of [KEPT, []]) {
    const { disk, removals, context } = hostWith(names)
    await dropOldShareState(context, log)
    expect([[...disk], removals]).toEqual([names, []])
  }
  expect(log).not.toHaveBeenCalled()
})

it('removes the others when one file is locked or one folder cannot be read, and that one the next time', async () => {
  for (const trouble of [['rm', OLD[0]], ['readdir', `${KEYS}/${USED}`]]) {
    let isLocked = true
    const { disk, context } = hostWith([...OLD, ...KEPT], (action, path) => isLocked && action === trouble[0] && path === trouble[1])
    const log = vi.fn()
    await dropOldShareState(context, log)
    expect([...disk]).toEqual([...(trouble[0] === 'rm' ? OLD.slice(0, 1) : OLD.slice(0, 3)), ...KEPT])
    expect(log).toHaveBeenCalledTimes(1)
    isLocked = false
    await dropOldShareState(context, log)
    expect([...disk]).toEqual(KEPT)
  }
})

it('does not reject when the host is away or the folders cannot be listed', async () => {
  const log = vi.fn()
  await dropOldShareState(() => ({ homeDir: '/home/u', host: null }) as unknown as RuntimeContext, log)
  await dropOldShareState(hostWith(OLD, () => true).context, log)
  expect(log).toHaveBeenCalledTimes(2)
})

const gateOver = (context: () => RuntimeContext) => registerModelShareGate(new CapabilityRegistry(), new TopicBroker(), {
  readOn: async () => false, writeOn: async () => undefined, context, runtimeVersion: 't',
})

it.each(['stable', 'beta'] as const)('runs when the app starts, on %s and with sharing off', async channel => {
  __setUiChannelForTest(channel)
  const { disk, context } = hostWith([...OLD, ...KEPT])
  const gate = gateOver(context)
  await gate.boot()
  await vi.waitFor(() => expect([...disk]).toEqual(KEPT))
  gate.dispose()
})

it('holds up no start, whether a removal fails or never ends', async () => {
  __setUiChannelForTest('beta')
  const failing = gateOver(hostWith(OLD, () => true).context)
  const hanging = gateOver(() => ({ homeDir: '/home/u', host: { request: () => new Promise(() => {}) } }) as unknown as RuntimeContext)
  for (const gate of [failing, hanging]) {
    await gate.boot()
    expect(gate.status()).toEqual({ on: false, phase: 'off' })
    gate.dispose()
  }
})
