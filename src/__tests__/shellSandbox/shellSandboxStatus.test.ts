import { describe, expect, it } from 'vitest'

import {
  holdShellSandboxStatus,
  shellSandboxActions,
  shellSandboxRefusalReason,
  shellSandboxViewState,
} from '../../browser/webview/shellSandbox/shellSandboxStatus'
import { SHELL_SANDBOX_STATUS_TOPIC, type ShellSandboxState } from '../../shellSandbox/shellSandboxProtocol'

const BACKEND = {
  id: 'test-backend',
  available: true,
  levels: ['workspace-write'],
  unsupportedShells: ['bash'],
  enforcement: 'partial' as const,
  gaps: ['hard-links'],
  confines: { writes: true, reads: false, network: false },
  preparation: 'persistent' as const,
}

const PUBLISHED: ShellSandboxState = {
  enabled: true,
  backend: BACKEND,
  confinement: { shape: 'fence', options: [] },
  workspaces: [
    { root: 'D:/work/a', state: 'preparing', progress: { done: 3, failed: 0 }, waitingSessions: ['s1'] },
    { root: 'D:/work/b', state: 'failed', error: { reason: 'state-dir-inside-workspace', systemError: 5 } },
    { root: 'D:/work/c', state: 'unprepared', revoked: true },
    { root: 'D:/work/d', state: 'preparing', sessions: ['s2', 's3'] },
  ],
}

type Handler = (event: { payload: unknown }) => void

function fakeConnection() {
  const handlers = new Set<Handler>()
  const topics: string[] = []
  return {
    topics,
    handlers,
    subscribe: ((topic: string, handler: Handler) => {
      topics.push(topic)
      handlers.add(handler)
      return () => handlers.delete(handler)
    }) as never,
    emit(payload: unknown) {
      for (const handler of [...handlers]) handler({ payload })
    },
  }
}

describe('shell sandbox status for the page', () => {
  it('gives the UI its shape and passes reason ids through unchanged', () => {
    const view = shellSandboxViewState(PUBLISHED)
    expect(view.enabled).toBe(true)
    expect(view.backend).toMatchObject({ ...BACKEND, unavailableReason: '' })
    expect(view.workspaces).toEqual([
      { root: 'D:/work/a', state: 'preparing', progress: { done: 3, failed: 0 }, waitingSessions: ['s1'] },
      { root: 'D:/work/b', state: 'failed', error: 'state-dir-inside-workspace' },
      { root: 'D:/work/c', state: 'unprepared', revoked: true },
      { root: 'D:/work/d', state: 'preparing', sessions: ['s2', 's3'] },
    ])
    expect(
      shellSandboxViewState({ enabled: false, backend: null, confinement: { shape: 'strict', options: [] }, workspaces: [] }),
    ).toEqual({
      enabled: false,
      backend: null,
      confinement: { shape: 'strict', options: [] },
      workspaces: [],
    })
  })

  it('shares one subscription per connection and replays the latest state to a later reader', () => {
    const connection = fakeConnection()
    const first: ShellSandboxState[] = []
    const second: ShellSandboxState[] = []
    const releaseFirst = holdShellSandboxStatus(connection, state => first.push(state))
    connection.emit({ nonsense: true })
    connection.emit(PUBLISHED)
    const releaseSecond = holdShellSandboxStatus(connection, state => second.push(state))
    expect(connection.topics).toEqual([SHELL_SANDBOX_STATUS_TOPIC])
    expect(first).toEqual([PUBLISHED])
    expect(second).toEqual([PUBLISHED])
    releaseFirst()
    expect(connection.handlers.size).toBe(1)
    releaseSecond()
    expect(connection.handlers.size).toBe(0)
  })

  it('sends each request on its route and rejects with a reason id', async () => {
    const sent: Array<[string, unknown]> = []
    let failure: unknown = null
    const actions = shellSandboxActions(async () => ({
      request: (async (route: string, payload: unknown) => {
        sent.push([route, payload])
        if (failure) throw failure
        return { ok: true }
      }) as never,
    }))
    await actions.setEnabled(true)
    await actions.prepare('D:/work/a')
    await actions.cancelPrepare('D:/work/a')
    await actions.revoke('D:/work/a')
    expect(sent).toEqual([
      ['shellSandbox.setEnabled', { enabled: true }],
      ['shellSandbox.prepare', { root: 'D:/work/a' }],
      ['shellSandbox.cancelPrepare', { root: 'D:/work/a' }],
      ['shellSandbox.revoke', { root: 'D:/work/a' }],
    ])
    failure = Object.assign(new Error('shellSandbox.setEnabled: conflict'), { code: 'conflict' })
    await expect(actions.setEnabled(true)).rejects.toThrow(/^conflict$/)
    failure = Object.assign(new Error('x'), { code: 'forbidden' })
    await expect(actions.prepare('D:/work/a')).rejects.toThrow(/^forbidden$/)
    expect(shellSandboxRefusalReason(new Error('lost'))).toBe('host-error')
  })
})
