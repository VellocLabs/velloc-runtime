import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../branding/updateChannels'
import {
  HALF_ACTIONS, MODEL_SHARE_RELAY, createModelShareGate, registerModelShareGate, relayBaseFrom, type ModelShareGateDeps,
} from '../../browser/modelShare/modelShareGate'
import { SPACES_FILE, isKeyLost, shareFilesOver, startSharerHalf, startSharingOver } from '../../browser/modelShare/sharer/sharerHalf'
import { NEW_BOOK } from '../../browser/modelShare/consumer/billBook'
import { SharedProviderStore, type SharedProviderRecord } from '../../browser/modelShare/consumer/sharedProviders'
import { addCost } from '../../browser/modelShare/sharer/spending'
import { CapabilityRegistry, TopicBroker } from '../../browser/runtimeHub'
import type { RuntimeContext } from '../../browser/runtimeHub/types'
import { MODEL_SHARING_TOPIC } from '../../browser/modelShare/modelSharingState'
import type { SharerView } from '../../browser/modelShare/sharer/sharerView'
import { configureRuntimeProviders, resetRuntimeProviders, setRuntimeProviderConfigs } from '../../models/drivers/runtimeProviders'
import { normalizeSettings } from '../../settings/settingsNormalize'
import { makeRig } from '../_helpers/runtimeHubRig'
import { memoryDeviceKeys, memoryKeySlots, newDeviceKey } from '../deviceKey/memoryKeys'
import { credential, deviceKeyText, freshState, mint, shared, sourceOf } from './sharer/fixtures'
import { dayOf } from '../../browser/modelShare/sharer/spending'
import { SRC, staticClosure, staticImportPath, stripComments } from '../_helpers/staticImportGraph'

const keys = memoryDeviceKeys()

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => __setUiChannelForTest(null))

const rig = (saved: boolean, patch: Partial<ModelShareGateDeps> = {}) => {
  const half = { dispose: vi.fn(async () => undefined) }
  const deps = {
    readOn: vi.fn(async () => saved),
    writeOn: vi.fn(async (_on: boolean) => undefined),
    start: vi.fn(async () => half),
    ...patch,
  }
  return { half, deps, gate: createModelShareGate(deps) }
}

describe('when the sharer\u2019s half runs', () => {
  it('starts with the runtime when sharing was left on', async () => {
    const { gate, deps } = rig(true)
    await gate.boot()
    await gate.boot()
    expect(gate.status()).toEqual({ on: true, phase: 'running' })
    expect(deps.start).toHaveBeenCalledTimes(1)
  })

  it('hands on a Full name that was changed while it started', async () => {
    const nameChanged = vi.fn()
    let loaded = (): void => {}
    const start = vi.fn(async () => {
      await new Promise<void>(resolve => { loaded = resolve })
      return { dispose: async () => undefined, nameChanged }
    })
    const { gate } = rig(true, { start })
    // Told before, it is what the half reads itself.
    gate.nameChanged('Mira')
    const started = gate.boot()
    await vi.waitFor(() => expect(start).toHaveBeenCalled())
    gate.nameChanged('Mira C.')
    loaded()
    await started
    expect(nameChanged.mock.calls).toEqual([['Mira C.']])
  })

  it('loads nothing when sharing is off', async () => {
    const { gate, deps } = rig(false)
    await gate.boot()
    expect(gate.status()).toEqual({ on: false, phase: 'off' })
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('neither reads nor starts anything off beta, and starts once back on it', async () => {
    __setUiChannelForTest('stable')
    const { gate, deps } = rig(true)
    await gate.boot()
    expect(deps.readOn).not.toHaveBeenCalled()
    expect(deps.start).not.toHaveBeenCalled()
    await expect(gate.setOn(true)).rejects.toMatchObject({ code: 'conflict' })
    expect(deps.writeOn).not.toHaveBeenCalled()
    __setUiChannelForTest('beta')
    await gate.boot()
    expect(gate.status().phase).toBe('running')
  })

  it('reads the switch again after a read that failed', async () => {
    const readOn = vi.fn(async () => true).mockRejectedValueOnce(new Error('no host yet'))
    const { gate } = rig(true, { readOn })
    await gate.boot()
    expect(gate.status()).toEqual({ on: false, phase: 'off' })
    await gate.boot()
    expect(gate.status()).toEqual({ on: true, phase: 'running' })
  })
})

describe('a key that is lost while sharing runs', () => {
  it('is told from a host that is away', async () => {
    const computer = memoryDeviceKeys(await newDeviceKey())
    const { fingerprint } = computer.key!
    const lost = [await isKeyLost(computer, fingerprint)]
    for (const problem of ['key_unavailable', 'key_locked', 'key_unreadable'] as const) {
      computer.problem = problem
      lost.push(await isKeyLost(computer, fingerprint))
    }
    computer.problem = null
    computer.key = null
    lost.push(await isKeyLost(computer, fingerprint))
    expect(lost).toEqual([false, false, true, true, true])
  })

  it('ends the running half, and the new start says why', async () => {
    const half = { dispose: vi.fn(async () => undefined) }
    let lose!: () => void
    const start = vi.fn<ModelShareGateDeps['start']>(async (_changed, lost) => {
      lose = lost
      return half
    })
    const { gate } = rig(true, { start })
    await gate.boot()
    start.mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'key_locked' }))
    lose()
    await gate.settled()
    expect(half.dispose).toHaveBeenCalledTimes(1)
    expect(gate.state()).toMatchObject({ on: true, phase: 'failed', problem: 'key_locked' })
  })
})

describe('the switch', () => {
  it('answers once saved, before the half has started', async () => {
    let finish!: () => void
    const { gate, half } = rig(false, { start: () => new Promise(resolve => { finish = () => resolve(half) }) })
    expect(await gate.setOn(true)).toEqual({ on: true, phase: 'starting' })
    await vi.waitFor(() => expect(finish).toBeDefined())
    finish()
    await gate.settled()
    expect(gate.status().phase).toBe('running')
  })

  it('stops the half at once', async () => {
    const { gate, half } = rig(true)
    await gate.boot()
    expect(await gate.setOn(false)).toEqual({ on: false, phase: 'off' })
    expect(half.dispose).toHaveBeenCalledTimes(1)
  })

  it('ends in the last choice when switched quickly', async () => {
    const start = vi.fn(async () => half)
    const { gate, half } = rig(false, { start })
    await Promise.all([gate.setOn(true), gate.setOn(false), gate.setOn(true), gate.setOn(false)])
    await gate.settled()
    expect(gate.status()).toEqual({ on: false, phase: 'off' })
    expect(half.dispose).toHaveBeenCalledTimes(start.mock.calls.length)
  })

  it('changes nothing when it could not be saved', async () => {
    const { gate, deps } = rig(false, { writeOn: async () => { throw new Error('disk full') } })
    await expect(gate.setOn(true)).rejects.toThrow('disk full')
    expect(gate.status()).toEqual({ on: false, phase: 'off' })
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('reports a half that did not start', async () => {
    const { gate } = rig(true, { start: async () => { throw new Error('chunk') } })
    await gate.boot()
    expect(gate.status()).toEqual({ on: true, phase: 'failed' })
  })

  it('starts a half that failed when it is turned on once more', async () => {
    const start = vi.fn(async () => half).mockRejectedValueOnce(new Error('chunk'))
    const { gate, half } = rig(true, { start })
    await gate.boot()
    await gate.setOn(true)
    await gate.settled()
    expect(gate.status().phase).toBe('running')
  })

  it('says when what is stored cannot be read, and starts over only when told to', async () => {
    let broken = true
    const start = vi.fn(async () => {
      if (broken) throw Object.assign(new Error('odd'), { code: 'state_unreadable' })
      return half
    })
    const startOver = vi.fn(async () => { broken = false })
    const { gate, half } = rig(true, { start, startOver })
    await gate.boot()
    expect(gate.state()).toMatchObject({ on: true, phase: 'failed', problem: 'state_unreadable', sharing: null })
    await gate.setOn(true)
    await gate.settled()
    expect(startOver).not.toHaveBeenCalled()
    expect(await gate.startOver()).toMatchObject({ phase: 'running', problem: null })
    await expect(gate.startOver()).rejects.toMatchObject({ code: 'conflict' })
    expect(startOver).toHaveBeenCalledTimes(1)
  })

  it.each([['state_unreadable', true], ['key_unreadable', true], ['key_locked', false], ['client_outdated', false], ['key_unavailable', null]] as const)(
    'passes on the problem %s, and starts over only where that helps', async (code, helps) => {
      const startOver = vi.fn(async () => undefined)
      const { gate } = rig(true, { start: async () => { throw Object.assign(new Error('odd'), { code }) }, startOver })
      await gate.boot()
      expect(gate.state()).toMatchObject({ phase: 'failed', problem: helps === null ? null : code })
      if (helps) await gate.startOver()
      else await expect(gate.startOver()).rejects.toMatchObject({ code: 'conflict' })
      expect(startOver).toHaveBeenCalledTimes(helps ? 1 : 0)
    })

  it('forgets a problem when turned off, and starts nothing over then', async () => {
    const startOver = vi.fn(async () => undefined)
    const { gate } = rig(true, { start: async () => { throw Object.assign(new Error('odd'), { code: 'state_unreadable' }) }, startOver })
    await gate.boot()
    await gate.setOn(false)
    expect(gate.state()).toMatchObject({ on: false, phase: 'off', problem: null })
    await expect(gate.startOver()).rejects.toMatchObject({ code: 'conflict' })
    expect(startOver).not.toHaveBeenCalled()
    await gate.setOn(true)
    await gate.settled()
    expect(gate.state()).toMatchObject({ phase: 'failed', problem: 'state_unreadable' })
  })

  it('runs the half of the key in use, and only that', async () => {
    const [ended, opened]: [string[], string[]] = [[], []]
    let inUse = 'a'
    let during: (() => void) | null = null
    const start = vi.fn(async () => {
      const keyId = inUse
      opened.push(keyId)
      during?.()
      return { keyId, dispose: async () => { ended.push(keyId) } }
    })
    const { gate } = rig(true, { start })
    const use = async (next: string) => {
      inUse = next
      gate.keyInUse(next)
      await gate.settled()
    }
    gate.keyInUse('a')
    expect(start).not.toHaveBeenCalled()
    await gate.boot()
    await use('a')
    expect([opened, ended]).toEqual([['a'], []])
    await use('b')
    expect([opened, ended, gate.status().phase]).toEqual([['a', 'b'], ['a'], 'running'])
    // It changes once more while the half of the next one is being started.
    during = () => {
      during = null
      inUse = 'd'
      gate.keyInUse('d')
    }
    await use('c')
    await vi.waitFor(() => expect([opened, ended]).toEqual([['a', 'b', 'c', 'd'], ['a', 'b', 'c']]))
    expect(gate.status().phase).toBe('running')
    await gate.setOn(false)
    await use('a')
    expect(opened).toHaveLength(4)
  })

  it('tries again with another key what failed with the last one', async () => {
    const start = vi.fn(async () => ({ keyId: 'b', dispose: async () => undefined })).mockRejectedValueOnce(Object.assign(new Error('odd'), { code: 'key_unreadable' }))
    const { gate } = rig(true, { start })
    await gate.boot()
    expect(gate.state().problem).toBe('key_unreadable')
    gate.keyInUse('b')
    await gate.settled()
    expect(gate.state()).toMatchObject({ phase: 'running', problem: null })
  })

  it('says nothing of the last key\u2019s problem while the half of the next one starts', async () => {
    let go!: () => void
    const start = vi.fn(async () => {
      await new Promise<void>(resolve => { go = resolve })
      return { keyId: 'b', dispose: async () => undefined }
    }).mockRejectedValueOnce(Object.assign(new Error('odd'), { code: 'key_unreadable' }))
    const { gate } = rig(true, { start })
    await gate.boot()
    gate.keyInUse('b')
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2))
    expect(gate.state().problem).toBeNull()
    go()
    await gate.settled()
  })

  it('starts again only after the last half has written its state', async () => {
    let wrote!: () => void
    const { gate, half, deps } = rig(true)
    half.dispose.mockImplementation(() => new Promise(resolve => { wrote = () => resolve(undefined) }))
    await gate.boot()
    await gate.setOn(false)
    expect(await gate.setOn(true)).toEqual({ on: true, phase: 'starting' })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(deps.start).toHaveBeenCalledTimes(1)
    wrote()
    await gate.settled()
    expect(deps.start).toHaveBeenCalledTimes(2)
    expect(gate.status().phase).toBe('running')
  })

  it('stops a half that finished starting after the runtime went away', async () => {
    let finish!: () => void
    const { gate, half } = rig(true, { start: () => new Promise(resolve => { finish = () => resolve(half) }) })
    const booting = gate.boot()
    await vi.waitFor(() => expect(finish).toBeDefined())
    gate.dispose()
    finish()
    await booting
    expect(half.dispose).toHaveBeenCalledTimes(1)
  })

  it('is worked by one action that only this machine\u2019s own window may call', () => {
    const registry = new CapabilityRegistry()
    registerModelShareGate(registry, new TopicBroker(), {
      readOn: async () => false, writeOn: async () => undefined, context: () => ({}) as RuntimeContext, runtimeVersion: 't',
    })
    const { spec } = registry.resolve('modelSharing', 'setOn')!
    expect(spec.scope).toBe('full')
    const conn = {} as never
    expect([{ on: true }, { on: 'yes' }, {}, null].map(payload => spec.guard!(payload, conn, conn))).toEqual([true, false, false, false])
    expect([true, 1].map(noticeRead => spec.guard!({ on: true, noticeRead }, conn, conn))).toEqual([true, false])
  })

  it('is refused to a connection below full', async () => {
    const hub = makeRig()
    const writeOn = vi.fn(async () => undefined)
    registerModelShareGate(hub.registry, hub.broker, { readOn: async () => false, writeOn, context: () => hub.context, runtimeVersion: 't' })
    await hub.client.hello({ scopeCeiling: 'manager' })
    expect(await hub.client.request('modelSharing.setOn', { on: true })).toMatchObject({ ok: false, error: { code: 'forbidden_scope' } })
    expect(writeOn).not.toHaveBeenCalled()
  })

  it('is kept in the settings only as yes or no', () => {
    expect(normalizeSettings({ modelSharing: true } as never).modelSharing).toBe(true)
    expect(normalizeSettings({ modelSharing: 'on' } as never)).not.toHaveProperty('modelSharing')
    expect(normalizeSettings({ accountService: 'http://127.0.0.1:1' } as never).accountService).toBe('http://127.0.0.1:1')
  })
})

describe('what the window asks of the running half', () => {
  it('reaches it while it runs, and is a conflict otherwise', async () => {
    const act = vi.fn(async () => 'answer')
    const { gate } = rig(false, { start: async () => ({ dispose: async () => undefined, act }) })
    await expect(gate.act('listModels', null)).rejects.toMatchObject({ code: 'conflict' })
    await gate.setOn(true)
    await gate.settled()
    expect(await gate.act('listModels', null)).toBe('answer')
    expect(act).toHaveBeenCalledWith('listModels', null)
  })

  it('is refused with sharing off, every action of it, whichever window asks, and nothing is loaded for it', async () => {
    const hub = makeRig()
    const gate = registerModelShareGate(hub.registry, hub.broker, {
      readOn: async () => false, writeOn: async () => undefined, context: () => hub.context, runtimeVersion: 't',
    })
    await gate.boot()
    await hub.client.hello()
    for (const action of [...HALF_ACTIONS, 'startOver']) {
      expect(await hub.client.request(`modelSharing.${action}`, {}), action).toMatchObject({ ok: false, error: { code: 'conflict' } })
    }
    expect(await hub.client.request('modelSharing.show', {})).toMatchObject({ ok: true, result: { on: false, sharing: null } })
    gate.dispose()
  })

  it('is refused again once sharing was turned off, and works when it is back on', async () => {
    const act = vi.fn(async () => 'answer')
    const { gate } = rig(true, { start: async () => ({ dispose: async () => undefined, act }) })
    await gate.boot()
    await gate.setOn(false)
    await expect(gate.act('createShare', {})).rejects.toMatchObject({ code: 'conflict' })
    expect(act).not.toHaveBeenCalled()
    await gate.setOn(true)
    await gate.settled()
    expect(await gate.act('createShare', {})).toBe('answer')
  })

  it('needs the full scope, every action of it', () => {
    const registry = new CapabilityRegistry()
    registerModelShareGate(registry, new TopicBroker(), {
      readOn: async () => false, writeOn: async () => undefined, context: () => ({}) as RuntimeContext, runtimeVersion: 't',
    })
    for (const action of HALF_ACTIONS) expect(registry.resolve('modelSharing', action)!.spec.scope, action).toBe('full')
  })
})

describe('what a window sees', () => {
  const view = (name: string) => ({ rules: { sharerName: name } }) as unknown as SharerView
  it('is each phase as it comes, and every change of the running half', async () => {
    const states: unknown[] = []
    const gate = createModelShareGate({
      readOn: async () => false,
      writeOn: async () => undefined,
      onState: () => states.push([gate.state().on, gate.state().phase, gate.state().sharing !== null]),
      start: async changed => {
        setTimeout(changed, 0)
        return { dispose: async () => undefined, view: () => view('Sam') }
      },
    })
    await gate.setOn(true)
    await gate.settled()
    await vi.waitFor(() => expect(states).toEqual([[true, 'starting', false], [true, 'running', true], [true, 'running', true]]))
    await gate.setOn(false)
    expect(states.at(-1)).toEqual([false, 'off', false])
  })

  it('reaches a window with the full scope, and no other', async () => {
    const hub = makeRig()
    const gate = registerModelShareGate(hub.registry, hub.broker, {
      readOn: async () => false, writeOn: async () => undefined, context: () => hub.context, runtimeVersion: 't',
    })
    await hub.client.hello()
    await hub.client.request('topics.subscribe', { topics: [{ topic: MODEL_SHARING_TOPIC }] })
    const [first] = await hub.client.eventsFor(MODEL_SHARING_TOPIC, 1)
    expect(first!.payload).toEqual({ on: false, phase: 'off', noticeRead: false, problem: null, resumed: [], sharing: null })
    await hub.client.request('modelSharing.setOn', { on: false, noticeRead: true })
    const events = await hub.client.eventsFor(MODEL_SHARING_TOPIC, 2)
    expect(events.at(-1)!.payload).toMatchObject({ on: false, noticeRead: true })
    const low = { scope: { mode: 'manager', sessions: 'all' } } as never
    expect(hub.broker.authorize(MODEL_SHARING_TOPIC, low)).toBe('forbidden')
    gate.dispose()
  })

  it('is told once that the person read what sharing means, which is kept', async () => {
    const writeNotice = vi.fn(async () => undefined)
    const { gate } = rig(false, { readNotice: async () => false, writeNotice })
    await gate.boot()
    expect(gate.state().noticeRead).toBe(false)
    await gate.setOn(true)
    expect(writeNotice).not.toHaveBeenCalled()
    await gate.setOn(true, true)
    await gate.setOn(true, true)
    expect([gate.state().noticeRead, writeNotice.mock.calls.length]).toEqual([true, 1])
    const again = rig(false, { readNotice: async () => true }).gate
    await again.boot()
    expect(again.state().noticeRead).toBe(true)
    expect(normalizeSettings({ modelSharingNoticeRead: true } as never).modelSharingNoticeRead).toBe(true)
  })
})

describe('which relay is used', () => {
  it('is the built-in one unless the setting names this machine', () => {
    expect(relayBaseFrom('ws://127.0.0.1:8787')).toBe('ws://127.0.0.1:8787')
    expect(relayBaseFrom('ws://localhost:8787')).toBe('ws://localhost:8787')
    for (const other of [
      undefined, 5, '', 'wss://evil.example', 'ws://127.0.0.1.evil.example:1', 'ws://localhost:1@evil.example', 'ws://localhost:1/x',
      'ws://localhost:1\n.evil.example',
    ]) expect(relayBaseFrom(other), String(other)).toBe(MODEL_SHARE_RELAY)
  })
})

const SHARED: SharedProviderRecord = {
  id: 'shared.0a1b2c3d4e5f', room: mint(32), sharerFingerprint: mint(32), knock: mint(16), inviteId: mint(16), clientId: mint(16), deviceKey: mint(65),
  credentialId: mint(16), space: mint(16), waiting: null, sharerName: 'Sam', offer: null, status: 'online', checkedAt: 5, onlineAt: null, usedAt: null,
  autoRunAccepted: false, direct: true, told: [], renewsInfo: false, tellToForget: false, bills: NEW_BOOK, prices: {},
}

describe('the stored file', () => {
  const hostFiles = () => {
    const disk = new Map<string, Uint8Array>()
    const dirs = new Set<string>()
    const inPlace: string[] = []
    const request = async (route: { action: string }, payload: unknown) => {
      const { path, content, atomic } = payload as { path: string; content?: Uint8Array; atomic?: boolean }
      if (route.action === 'writeFile' && !atomic) inPlace.push(path)
      if (route.action === 'mkdir') dirs.add(path)
      if (route.action === 'writeFile') disk.set(path, content!)
      const result = route.action === 'exists' ? dirs.has(path) || disk.has(path) : route.action === 'readFile' ? disk.get(path) : null
      return { ok: true as const, result }
    }
    return { disk, dirs, inPlace, context: () => ({ homeDir: 'C:\\Users\\ada', host: { request } }) as unknown as RuntimeContext }
  }

  it('lives in the runtime\u2019s folder under the home, which is made when missing', async () => {
    const { disk, dirs, inPlace, context } = hostFiles()
    const { fingerprint } = await keys.obtain()
    expect(await shareFilesOver(context)(fingerprint).read()).toBeNull()
    expect(() => shareFilesOver(context)('..')).toThrow()
    const first = await startSharerHalf(context, { runtimeVersion: 't', keys })
    await first.dispose()
    expect(dirs.size).toBe(1)
    expect([...disk.keys()]).toEqual([expect.stringMatching(new RegExp(`\\.velloc.keys.${fingerprint}.${SPACES_FILE.replace('.', '\\.')}$`))])
    const second = await startSharerHalf(context, { runtimeVersion: 't', keys })
    await second.dispose()
    expect(second.state()).toEqual(first.state())
    // Written over in place, half a file could be left.
    expect(inPlace).toEqual([])
  })

  it('gives back the places an earlier version kept taken, once sharing starts', async () => {
    const { disk, context } = hostFiles()
    await (await startSharerHalf(context, { runtimeVersion: 't', keys })).dispose()
    const [name] = [...disk.keys()]
    const made = shared(await freshState({ keyFingerprint: (await keys.obtain()).fingerprint }), { places: 2 })
    const old = {
      ...made.state,
      placesBack: undefined,
      invites: made.state.invites.map(invite => ({ ...invite, used: 2 })),
      credentials: [credential(made.value.id), credential(made.value.id, { status: 'revoked', endedAt: 1, hidden: true })],
    }
    disk.set(name!, new TextEncoder().encode(JSON.stringify(old)))
    const half = await startSharerHalf(context, { runtimeVersion: 't', keys })
    await half.dispose()
    expect(half.state().invites[0]).toMatchObject({ places: 2, used: 1 })
    expect(JSON.parse(new TextDecoder().decode(disk.get(name!)))).toMatchObject({ placesBack: true, invites: [{ used: 1 }] })
  })

  it('says the Full name of the profile in its invites, but none that no invite could say', async () => {
    const { context } = hostFiles()
    let fullName = 'Mira Chen'
    const profileName = { read: async () => fullName, write: vi.fn(async (name: string) => { fullName = name }) }
    const half = await startSharerHalf(context, { runtimeVersion: 't', keys, profileName })
    expect(half.state().sharerName).toBe('Mira Chen')
    half.nameChanged('Mira C.')
    await vi.waitFor(() => expect(half.state().sharerName).toBe('Mira C.'))
    half.nameChanged('  ')
    half.nameChanged('a\u202Eb')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(half.state().sharerName).toBe('Mira C.')
    await half.dispose()
  })

  it('is kept beside a new one when it cannot be read', async () => {
    const { disk, context } = hostFiles()
    await (await startSharerHalf(context, { runtimeVersion: 't', keys })).dispose()
    const [name] = [...disk.keys()]
    const odd = new TextEncoder().encode('{ odd')
    disk.set(name!, odd)
    await expect(startSharerHalf(context, { runtimeVersion: 't', keys })).rejects.toMatchObject({ code: 'state_unreadable' })
    expect(disk.get(name!)).toBe(odd)
    await startSharingOver(context, keys)
    const kept = [...disk].filter(([path]) => /spaces\.unreadable-\d+\.json$/.test(path))
    expect(kept.map(([, bytes]) => bytes)).toEqual([odd])
    await (await startSharerHalf(context, { runtimeVersion: 't', keys })).dispose()
  })

  it('stays when the person gave up its key, without what others shared with it', async () => {
    const { disk, context } = hostFiles()
    const { fingerprint } = await keys.obtain()
    await (await startSharerHalf(context, { runtimeVersion: 't', keys })).dispose()
    const [name] = [...disk.keys()]
    const consumer = `C:\\Users\\ada\\.velloc\\keys\\${fingerprint}\\shared-providers.json`
    expect(name).toBe(consumer.replace('shared-providers', 'spaces'))
    const removed: string[] = []
    configureRuntimeProviders({ removeProviderConfig: async (id: string) => { removed.push(id) } } as never)
    setRuntimeProviderConfigs({ [SHARED.id]: { source: 'shared' }, 'shared.ffffffffffff': { source: 'shared' } } as never)
    try {
      await (await SharedProviderStore.open({ read: async () => null, write: async bytes => { disk.set(consumer, bytes) }, setAside: async () => {} })).put(SHARED)
      await startSharingOver(context, keys)
      expect(removed).toEqual([])
      keys.problem = 'key_unreadable'
      await startSharingOver(context, keys)
      expect(await keys.inUse()).not.toBe(fingerprint)
      expect([removed, disk.has(name!), disk.has(consumer)]).toEqual([[SHARED.id], true, true])
    } finally {
      resetRuntimeProviders()
    }
  })

  it.each([[false, ['shared.ffffffffffff']], [true, []]] as const)('takes what was shared with a key nobody can name out of the settings, and nothing of another key (its file is damaged: %s)', async (isDamaged, gone) => {
    const { disk, context } = hostFiles()
    const slots = memoryKeySlots()
    const other = await slots.obtain('acc1')
    const path = `C:\\Users\\ada\\.velloc\\keys\\${other.fingerprint}\\shared-providers.json`
    await (await SharedProviderStore.open({ read: async () => null, write: async bytes => { disk.set(path, bytes) }, setAside: async () => {} })).put(SHARED)
    if (isDamaged) disk.set(path, new TextEncoder().encode('{ odd'))
    const before = disk.get(path)
    const removed: string[] = []
    configureRuntimeProviders({ removeProviderConfig: async (id: string) => { removed.push(id) } } as never)
    setRuntimeProviderConfigs({ [SHARED.id]: { source: 'shared' }, 'shared.ffffffffffff': { source: 'shared' }, acme: { source: 'custom' } } as never)
    keys.key = null
    keys.problem = 'key_unreadable'
    try {
      await startSharingOver(context, keys, slots)
      expect([removed, disk.get(path)]).toEqual([gone, before])
    } finally {
      resetRuntimeProviders()
    }
  })

  it('keeps a lost record of the day\u2019s costs missing while the usage log cannot be read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const files = hostFiles()
      await (await startSharerHalf(files.context, { runtimeVersion: 't', keys })).dispose()
      const [name] = [...files.disk.keys()]
      files.disk.set(name!, new TextEncoder().encode(JSON.stringify({ ...(await freshState({ keyFingerprint: (await keys.obtain()).fingerprint })), spending: null })))
      const log = vi.fn()
      const starting = startSharerHalf(files.context, { runtimeVersion: 't', keys, log })
      await vi.advanceTimersByTimeAsync(6_000)
      const half = await starting
      expect(half.state().spending).toBeNull()
      const usage = expect(half.act('usage', { days: 7 })).rejects.toThrow('the usage log could not be opened')
      await vi.advanceTimersByTimeAsync(6_000)
      await usage
      expect(log).toHaveBeenCalledWith(expect.stringContaining('the usage log could not be opened (transport_disposed)'))
      await half.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks the usage log again at a start after costs were counted without it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      for (const isPartial of [true, false]) {
        const files = hostFiles()
        await (await startSharerHalf(files.context, { runtimeVersion: 't', keys })).dispose()
        const [name] = [...files.disk.keys()]
        const spending = { day: dayOf(Date.now()), people: { a: 5 }, ...(isPartial ? { partial: true as const } : {}) }
        files.disk.set(name!, new TextEncoder().encode(JSON.stringify({ ...(await freshState({ keyFingerprint: (await keys.obtain()).fingerprint })), spending })))
        const log = vi.fn()
        const starting = startSharerHalf(files.context, { runtimeVersion: 't', keys, log })
        await vi.advanceTimersByTimeAsync(6_000)
        const half = await starting
        expect(log.mock.calls.some(([line]) => String(line).includes('rebuilding the day'))).toBe(isPartial)
        expect(half.state().spending).toEqual(spending)
        await half.dispose()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('copies through the host, and says so when the host cannot, never answers or is not there', async () => {
    const files = hostFiles()
    const write = vi.fn()
    let bridged = true
    const context = () => ({ ...files.context(), ...(bridged ? { webUiBridge: { directBridge: bridge } } : {}) }) as unknown as RuntimeContext
    const bridge = { request: write }
    const half = await startSharerHalf(context, { runtimeVersion: 't', keys, models: sourceOf() })
    write.mockReset()
    write.mockResolvedValueOnce({ ok: true, result: { ok: true } })
    expect(await half.act('copyText', { text: 'a link' })).toEqual({ ok: true, copied: true })
    expect(write.mock.calls[0]![0]).toMatchObject({ route: { capability: 'ui', action: 'writeClipboard' }, payload: { text: 'a link' } })
    write.mockResolvedValueOnce({ ok: false, error: { message: 'no' } })
    expect(await half.act('copyText', { text: 'a link' })).toMatchObject({ copied: false })
    write.mockRejectedValueOnce(new Error('gone'))
    expect(await half.act('copyText', { text: 'a link' })).toMatchObject({ copied: false })
    write.mockReturnValueOnce(new Promise(() => {}))
    expect(await half.act('copyText', { text: 'a link' })).toMatchObject({ copied: false })
    bridged = false
    expect(await half.act('copyText', { text: 'a link' })).toMatchObject({ copied: false })
    await half.dispose()
  })

  it('answers who is using the models, for as long as a reply of theirs runs', async () => {
    const files = hostFiles()
    await (await startSharerHalf(files.context, { runtimeVersion: 't', keys })).dispose()
    const made = shared(await freshState({ keyFingerprint: (await keys.obtain()).fingerprint }))
    const person = credential(made.value.id, { deviceKey: deviceKeyText(1), knock: mint(16), lastUsedAt: Math.floor(Date.now() / 1000) - 3600 })
    files.disk.set([...files.disk.keys()][0]!, new TextEncoder().encode(JSON.stringify({ ...made.state, credentials: [person] })))
    const half = await startSharerHalf(files.context, { runtimeVersion: 't', keys })
    expect(half.users()).toEqual([])
    expect(half.takeSpot(person.id, 'r1', 'Acme Large')).toBe(true)
    expect(half.users().map(({ id }) => id)).toEqual([person.id])
    await half.dispose()
  })

  it('tells several changes at once, only a view that differs, the end of a day, and nothing once stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date(2031, 4, 6, 23, 0) })
    try {
      const files = hostFiles()
      await (await startSharerHalf(files.context, { runtimeVersion: 't', keys })).dispose()
      const made = shared(await freshState({ keyFingerprint: (await keys.obtain()).fingerprint }))
      const person = credential(made.value.id)
      const used = addCost({ ...made.state, credentials: [person] }, Date.now(), `invite:${person.id}`, 500)
      files.disk.set([...files.disk.keys()][0]!, new TextEncoder().encode(JSON.stringify(used)))
      const seen: string[] = []
      const half = await startSharerHalf(files.context, {
        runtimeVersion: 't', keys, onView: () => seen.push(`${half.view().shares[0]!.label} ${half.view().roster[0]!.usedToday}`),
      })
      const { id, label } = half.view().shares[0]!
      await vi.advanceTimersByTimeAsync(60)
      const first = seen.length
      for (const next of ['B', 'Be', 'Bea']) await half.act('changeShare', { id, label: next })
      expect(seen).toHaveLength(first)
      await vi.advanceTimersByTimeAsync(60)
      expect(label).not.toBe('Bea')
      expect(seen.slice(first)).toEqual(['Bea 5'])
      await half.act('changeShare', { id, label: 'Bea' })
      await vi.advanceTimersByTimeAsync(60)
      expect(seen).toHaveLength(first + 1)
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(seen.slice(first)).toEqual(['Bea 5', 'Bea 0'])
      await half.act('changeShare', { id, label: 'Bo' })
      await half.dispose()
      await vi.advanceTimersByTimeAsync(25 * 3_600_000)
      expect(seen).toHaveLength(first + 2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what is loaded at start', () => {
  const RUNTIME = join(SRC, 'browser', 'worker', 'agentRuntimeBody.ts')
  const PAGE = join(SRC, 'glic', 'main.tsx')
  const DIR = join(SRC, 'browser', 'modelShare')
  const GATE = join(DIR, 'modelShareGate.ts')
  const CONSUMER_GATE = join(DIR, 'sharedProvidersGate.ts')
  const atStart = [GATE, CONSUMER_GATE, join(DIR, 'waitingInvite.ts'), join(DIR, 'usersToHost.ts'), join(DIR, 'servingToHost.ts'), join(DIR, 'direct', 'directPage.ts'), join(DIR, 'modelSharingState.ts'), join(DIR, 'consumer', 'sharedProvidersState.ts')]
  const others = (readdirSync(DIR, { recursive: true }) as string[])
    .filter(name => name.endsWith('.ts'))
    .map(name => join(DIR, name))
    .filter(file => !atStart.includes(file))

  it('is the two gates, the waiting invite, what tells the host that models are shared and who uses them, the way to the page that connects directly and nothing else of model sharing', () => {
    expect(others.length).toBeGreaterThan(10)
    for (const gate of [GATE, CONSUMER_GATE]) expect(staticClosure([RUNTIME]).has(gate)).toBe(true)
    for (const root of [RUNTIME, PAGE]) {
      const loaded = staticClosure([root])
      const paths = others.filter(file => loaded.has(file)).map(file => staticImportPath(root, file).join(' -> '))
      expect(paths).toEqual([])
    }
  }, 60_000)

  it('reaches each half through import()', () => {
    expect(stripComments(readFileSync(CONSUMER_GATE, 'utf8'))).toContain("import('./consumer/consumerHalf')")
    expect(stripComments(readFileSync(GATE, 'utf8'))).toContain("import('./sharer/sharerHalf')")
  })
})
