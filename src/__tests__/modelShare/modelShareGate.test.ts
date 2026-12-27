import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../branding/updateChannels'
import {
  HALF_ACTIONS, MODEL_SHARE_RELAY, createModelShareGate, registerModelShareGate, relayBaseFrom, type ModelShareGateDeps,
} from '../../browser/modelShare/modelShareGate'
import { MODEL_SHARING_FILE, shareFilesOver, startSharerHalf } from '../../browser/modelShare/sharer/sharerHalf'
import { CapabilityRegistry } from '../../browser/runtimeHub'
import type { RuntimeContext } from '../../browser/runtimeHub/types'
import { normalizeSettings } from '../../settings/settingsNormalize'
import { makeRig } from '../_helpers/runtimeHubRig'
import { SRC, staticClosure, staticImportPath, stripComments } from '../_helpers/staticImportGraph'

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
    registerModelShareGate(registry, {
      readOn: async () => false, writeOn: async () => undefined, context: () => ({}) as RuntimeContext, runtimeVersion: 't',
    })
    const { spec } = registry.resolve('modelSharing', 'setOn')!
    expect(spec.scope).toBe('full')
    const conn = {} as never
    expect([{ on: true }, { on: 'yes' }, {}, null].map(payload => spec.guard!(payload, conn, conn))).toEqual([true, false, false, false])
  })

  it('is refused to a connection below full', async () => {
    const hub = makeRig()
    const writeOn = vi.fn(async () => undefined)
    registerModelShareGate(hub.registry, { readOn: async () => false, writeOn, context: () => hub.context, runtimeVersion: 't' })
    await hub.client.hello({ scopeCeiling: 'manager' })
    expect(await hub.client.request('modelSharing.setOn', { on: true })).toMatchObject({ ok: false, error: { code: 'forbidden_scope' } })
    expect(writeOn).not.toHaveBeenCalled()
  })

  it('is kept in the settings only as yes or no', () => {
    expect(normalizeSettings({ modelSharing: true } as never).modelSharing).toBe(true)
    expect(normalizeSettings({ modelSharing: 'on' } as never)).not.toHaveProperty('modelSharing')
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

  it('needs the full scope, every action of it', () => {
    const registry = new CapabilityRegistry()
    registerModelShareGate(registry, {
      readOn: async () => false, writeOn: async () => undefined, context: () => ({}) as RuntimeContext, runtimeVersion: 't',
    })
    for (const action of HALF_ACTIONS) expect(registry.resolve('modelSharing', action)!.spec.scope, action).toBe('full')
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

describe('the stored file', () => {
  it('lives in the runtime\u2019s folder under the home, which is made when missing', async () => {
    const disk = new Map<string, Uint8Array>()
    const dirs = new Set<string>()
    const request = async (route: { action: string }, payload: unknown) => {
      const { path, content } = payload as { path: string; content?: Uint8Array }
      if (route.action === 'mkdir') dirs.add(path)
      if (route.action === 'writeFile') disk.set(path, content!)
      const result = route.action === 'exists' ? dirs.has(path) || disk.has(path) : route.action === 'readFile' ? disk.get(path) : null
      return { ok: true as const, result }
    }
    const context = () => ({ homeDir: 'C:\\Users\\ada', host: { request } }) as unknown as RuntimeContext
    expect(await shareFilesOver(context).read()).toBeNull()
    const first = await startSharerHalf(context, { runtimeVersion: 't' })
    await first.dispose()
    expect(dirs.size).toBe(1)
    expect([...disk.keys()]).toEqual([expect.stringMatching(new RegExp(`\\.velloc.*${MODEL_SHARING_FILE.replace('.', '\\.')}$`))])
    const second = await startSharerHalf(context, { runtimeVersion: 't' })
    await second.dispose()
    expect(second.state()).toEqual(first.state())
  })
})

describe('what is loaded at start', () => {
  const RUNTIME = join(SRC, 'browser', 'worker', 'agentRuntimeBody.ts')
  const PAGE = join(SRC, 'glic', 'main.tsx')
  const DIR = join(SRC, 'browser', 'modelShare')
  const GATE = join(DIR, 'modelShareGate.ts')
  const CONSUMER_GATE = join(DIR, 'sharedProvidersGate.ts')
  const atStart = [GATE, CONSUMER_GATE, join(DIR, 'consumer', 'sharedProvidersState.ts')]
  const others = (readdirSync(DIR, { recursive: true }) as string[])
    .filter(name => name.endsWith('.ts'))
    .map(name => join(DIR, name))
    .filter(file => !atStart.includes(file))

  it('is the two gates and nothing else of model sharing', () => {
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
