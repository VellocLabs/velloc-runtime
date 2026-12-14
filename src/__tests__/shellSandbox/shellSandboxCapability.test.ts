/**
 * The shell sandbox on the runtime protocol (F-44): the status topic and the
 * four actions, their scopes and payload guards.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { CapabilityRegistry } from '../../browser/runtimeHub/CapabilityRegistry'
import { TopicBroker } from '../../browser/runtimeHub/TopicBroker'
import { registerShellSandboxCapability } from '../../browser/runtimeHub/shellSandboxCapability'
import type { ConnectionInfo } from '../../browser/runtimeHub/types'
import {
  configureShellSandboxService,
  currentShellSandboxService,
  onShellSandboxServiceChanged,
} from '../../shellSandbox/shellSandboxHolder'
import type { ShellSandboxService } from '../../shellSandbox/ShellSandboxService'
import {
  SHELL_SANDBOX_ACTION_SCOPES,
  SHELL_SANDBOX_OFF,
  SHELL_SANDBOX_STATUS_TOPIC,
  isSetEnabledPayload,
  isWorkspaceRootPayload,
  readShellSandboxState,
  type ShellSandboxState,
} from '../../shellSandbox/shellSandboxProtocol'

const ROOT = 'D:\\work\\project'
const ON: ShellSandboxState = {
  enabled: true,
  backend: {
    id: 'test-backend',
    available: true,
    levels: ['workspace-write'],
    unsupportedShells: ['bash'],
    enforcement: 'partial',
    gaps: ['hard-links'],
    confines: { writes: true, reads: false, network: false },
    preparation: 'persistent',
  },
  confinement: { shape: 'fence', options: [] },
  workspaces: [{ root: ROOT, state: 'preparing', progress: { done: 3, failed: 0 } }],
}

function fakeService(initial: ShellSandboxState) {
  let state = initial
  const listeners = new Set<(s: ShellSandboxState) => void>()
  const calls: string[] = []
  const service = {
    getState: () => state,
    onStateChange: (listener: (s: ShellSandboxState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setEnabled: async (enabled: boolean) => {
      calls.push(`setEnabled ${enabled}`)
    },
    knows: (root: string) => root === ROOT,
    prepare: (root: string) => void calls.push(`prepare ${root}`),
    revoke: (root: string) => void calls.push(`revoke ${root}`),
    cancelPrepare: async (root: string) => void calls.push(`cancelPrepare ${root}`),
  } as unknown as ShellSandboxService
  const set = (next: ShellSandboxState) => {
    state = next
    for (const listener of listeners) listener(next)
  }
  return { service, calls, set }
}

const conn = (mode: 'observe' | 'manager' | 'full' = 'full') =>
  ({ connectionId: 'c', clientId: 'c', kind: 'cli', scope: { mode, sessions: 'all' }, transport: 'message-port' }) as ConnectionInfo

function rig(getService: () => ShellSandboxService | null, onServiceChanged = (_l: () => void) => () => {}) {
  const registry = new CapabilityRegistry()
  const broker = new TopicBroker()
  const reg = registerShellSandboxCapability(registry, broker, { getService, onServiceChanged })
  const events: ShellSandboxState[] = []
  const subscribe = (c = conn('manager')) =>
    broker.subscribe(
      { conn: c, send: evt => events.push((evt as unknown as { payload: ShellSandboxState }).payload), bufferedBytes: () => 0 },
      SHELL_SANDBOX_STATUS_TOPIC,
    )
  const act = (action: string, payload: unknown) => {
    const entry = registry.resolve('shellSandbox', action)!
    expect(entry.spec.guard?.(payload, conn(), {} as never) ?? true).toBe(true)
    return entry.handle({ id: '1', route: { cap: 'shellSandbox', act: action }, payload, conn: conn() } as never, {} as never)
  }
  return { registry, broker, reg, events, subscribe, act }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(() => configureShellSandboxService(null))

describe('shellSandbox capability', () => {
  it('declares every action at full scope', () => {
    const { registry } = rig(() => null)
    for (const action of ['setEnabled', 'prepare', 'revoke', 'cancelPrepare'] as const) {
      expect(SHELL_SANDBOX_ACTION_SCOPES[action]).toBe('full')
      expect(registry.resolve('shellSandbox', action)!.spec.scope).toBe('full')
    }
  })

  it('takes exactly the payload of each action', () => {
    expect(isSetEnabledPayload({ enabled: true })).toBe(true)
    expect(isSetEnabledPayload({ enabled: 'true' })).toBe(false)
    expect(isSetEnabledPayload({ enabled: true, root: ROOT })).toBe(false)
    expect(isSetEnabledPayload(null)).toBe(false)
    expect(isWorkspaceRootPayload({ root: ROOT })).toBe(true)
    expect(isWorkspaceRootPayload({ root: '' })).toBe(false)
    expect(isWorkspaceRootPayload({ root: 'x'.repeat(5000) })).toBe(false)
    expect(isWorkspaceRootPayload({ root: ROOT, level: 'none' })).toBe(false)
    expect(isWorkspaceRootPayload([ROOT])).toBe(false)
    const { registry } = rig(() => null)
    expect(registry.resolve('shellSandbox', 'prepare')!.spec.guard?.({ root: 7 }, conn(), {} as never)).toBe(false)
    expect(registry.resolve('shellSandbox', 'setEnabled')!.spec.guard?.({}, conn(), {} as never)).toBe(false)
  })

  it('without a service the topic says off and every action is host_unavailable', async () => {
    const r = rig(() => null)
    r.subscribe()
    await settle()
    expect(r.events).toEqual([SHELL_SANDBOX_OFF])
    await expect(r.act('setEnabled', { enabled: true })).rejects.toMatchObject({ code: 'host_unavailable' })
    await expect(r.act('prepare', { root: ROOT })).rejects.toMatchObject({ code: 'host_unavailable' })
  })

  it('refuses the topic to an observer and gives it to a manager', async () => {
    const fake = fakeService(ON)
    const r = rig(() => fake.service)
    expect(r.broker.authorize(SHELL_SANDBOX_STATUS_TOPIC, conn('observe'))).toBe('forbidden')
    expect(r.broker.authorize(SHELL_SANDBOX_STATUS_TOPIC, conn('manager'))).toBe('ok')
    expect(r.broker.authorize(SHELL_SANDBOX_STATUS_TOPIC, conn('full'))).toBe('ok')
    r.subscribe(conn('manager'))
    await settle()
    expect(r.events).toEqual([ON])
  })

  it('publishes every state change as the whole state', async () => {
    const fake = fakeService(SHELL_SANDBOX_OFF)
    const r = rig(() => fake.service)
    r.subscribe()
    await settle()
    fake.set(ON)
    expect(r.events.at(-1)).toEqual(ON)
  })

  it('hands each action to the service', async () => {
    const fake = fakeService(ON)
    const r = rig(() => fake.service)
    await expect(r.act('setEnabled', { enabled: false })).resolves.toEqual({ ok: true })
    await expect(r.act('prepare', { root: ROOT })).resolves.toEqual({ ok: true })
    await expect(r.act('revoke', { root: ROOT })).resolves.toEqual({ ok: true })
    await expect(r.act('cancelPrepare', { root: ROOT })).resolves.toEqual({ ok: true })
    expect(fake.calls).toEqual([
      'setEnabled false',
      `prepare ${ROOT}`,
      `revoke ${ROOT}`,
      `cancelPrepare ${ROOT}`,
    ])
  })

  it('takes a root only when it is one the runtime lists', async () => {
    const fake = fakeService(ON)
    const r = rig(() => fake.service)
    for (const action of ['prepare', 'revoke', 'cancelPrepare'] as const) {
      await expect(r.act(action, { root: 'C:\\Users' })).rejects.toMatchObject({ code: 'not_found' })
    }
    expect(fake.calls).toEqual([])
  })

  it('writes the setting where the host cannot confine too', async () => {
    const fake = fakeService(SHELL_SANDBOX_OFF)
    const r = rig(() => fake.service)
    await r.act('setEnabled', { enabled: true })
    await r.act('setEnabled', { enabled: false })
    expect(fake.calls).toEqual(['setEnabled true', 'setEnabled false'])
  })

  it('follows the holder: a service configured later is published and watched', async () => {
    const r = rig(currentShellSandboxService, onShellSandboxServiceChanged)
    r.subscribe()
    await settle()
    const fake = fakeService(SHELL_SANDBOX_OFF)
    configureShellSandboxService(fake.service)
    expect(r.events.at(-1)).toEqual(SHELL_SANDBOX_OFF)
    fake.set(ON)
    expect(r.events.at(-1)).toEqual(ON)
    r.reg.dispose()
  })

  it('the client reader accepts the published shape and rejects others', () => {
    expect(readShellSandboxState(ON)).toEqual(ON)
    expect(readShellSandboxState(SHELL_SANDBOX_OFF)).toEqual(SHELL_SANDBOX_OFF)
    expect(
      readShellSandboxState({
        enabled: true,
        backend: null,
        confinement: { shape: 'relaxed', options: [] },
        workspaces: [{ root: ROOT, state: 'failed', error: { reason: 'too-wide', systemError: 5 }, revoked: true }],
      }),
    ).toEqual({
      enabled: true,
      backend: null,
      confinement: { shape: 'relaxed', options: [] },
      workspaces: [{ root: ROOT, state: 'failed', error: { reason: 'too-wide', systemError: 5 }, revoked: true }],
    })
    expect(readShellSandboxState({ enabled: true, backend: null })).toBeNull()
    // A runtime that publishes no shape is read as the default one, not dropped.
    expect(readShellSandboxState({ enabled: true, backend: null, workspaces: [] })?.confinement).toEqual({
      shape: 'fence',
      options: [],
    })
    expect(readShellSandboxState({ enabled: true, backend: null, confinement: { shape: 'open' }, workspaces: [] })).toBeNull()
    expect(readShellSandboxState({ enabled: 'yes', backend: null, workspaces: [] })).toBeNull()
    expect(readShellSandboxState({ enabled: true, backend: { id: 'x' }, workspaces: [] })).toBeNull()
    expect(readShellSandboxState({ enabled: true, backend: null, workspaces: [{ root: ROOT, state: 'melting' }] })).toBeNull()
  })
})
