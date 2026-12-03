// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { shouldGateBypassStartup } from '../browser/webview/BypassPermissionsDialog'
import { useBypassPermissionsGate } from '../browser/webview/useBypassPermissionsGate'
import { AgentPermissionCoordinator } from '../browser/worker/AgentPermissionCoordinator'

afterEach(() => cleanup())

describe('shouldGateBypassStartup', () => {
  it('gates a session opened in bypass when the warning is known unaccepted', () => {
    expect(shouldGateBypassStartup({ current: 'bypassPermissions', skipFlag: false })).toBe(true)
  })

  it('does not gate while the acknowledgment is still unknown', () => {
    expect(shouldGateBypassStartup({ current: 'bypassPermissions', skipFlag: undefined })).toBe(
      false,
    )
  })

  it('does not gate once accepted, or outside bypass', () => {
    expect(shouldGateBypassStartup({ current: 'bypassPermissions', skipFlag: true })).toBe(false)
    expect(shouldGateBypassStartup({ current: 'default', skipFlag: false })).toBe(false)
  })
})

type GateProps = {
  sessionId: string
  skip: boolean | undefined
}

function renderGate(initial: GateProps) {
  const setPermissionMode = vi.fn()
  const setSkipDangerousMode = vi.fn()
  return renderHook(
    ({ sessionId, skip }: GateProps) =>
      useBypassPermissionsGate({
        state: {
          snapshot: {
            sessionId,
            ...(skip === undefined ? {} : { skipDangerousModePermissionPrompt: skip }),
          },
        } as never,
        permissionMode: 'bypassPermissions',
        isForegroundSession: true,
        setPermissionMode,
        setSkipDangerousMode,
      }),
    { initialProps: initial },
  )
}

describe('useBypassPermissionsGate startup warning', () => {
  it('reopening an accepted bypass session never shows the warning', () => {
    // Boot order: the first snapshot carries the restored mode before the
    // acknowledgment is read, then the loaded `true` arrives.
    const hook = renderGate({ sessionId: 'reopen-accepted', skip: undefined })
    expect(hook.result.current.bypassPending).toBeNull()
    hook.rerender({ sessionId: 'reopen-accepted', skip: true })
    expect(hook.result.current.bypassPending).toBeNull()
  })

  it('warns once the acknowledgment is read as not given', () => {
    const hook = renderGate({ sessionId: 'reopen-unaccepted', skip: undefined })
    expect(hook.result.current.bypassPending).toBeNull()
    hook.rerender({ sessionId: 'reopen-unaccepted', skip: false })
    expect(hook.result.current.bypassPending).toEqual({ revertTo: 'default' })
  })
})

describe('AgentPermissionCoordinator acknowledgment state', () => {
  // A distinct home per test: settings reads are cached by path.
  function coordinatorWithSettings(homeDir: string, text: string) {
    const coordinator = new AgentPermissionCoordinator({ emitState: () => {}, emitError: () => {} })
    coordinator.bindRuntime({
      options: { settingsHomeDir: homeDir },
      installedFs: { readFile: vi.fn(async () => text) },
    } as never)
    return coordinator
  }

  it('reports the acknowledgment as unknown until it is loaded', async () => {
    const coordinator = coordinatorWithSettings(
      '/home/ack-given',
      '{"version":1,"skipDangerousModePermissionPrompt":true}',
    )
    expect(coordinator.snapshot().skipDangerousModePermissionPrompt).toBeUndefined()
    await coordinator.loadSkipDangerousMode()
    expect(coordinator.snapshot().skipDangerousModePermissionPrompt).toBe(true)
  })

  it('reset returns the acknowledgment to unknown', async () => {
    const coordinator = coordinatorWithSettings('/home/ack-absent', '{"version":1}')
    await coordinator.loadSkipDangerousMode()
    expect(coordinator.snapshot().skipDangerousModePermissionPrompt).toBe(false)
    coordinator.reset()
    expect(coordinator.snapshot().skipDangerousModePermissionPrompt).toBeUndefined()
  })
})
