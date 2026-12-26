// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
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
  mode?: string
  foreground?: boolean
}

function renderGate(initial: GateProps, setPermissionMode = vi.fn()) {
  const setSkipDangerousMode = vi.fn()
  return renderHook(
    ({ sessionId, skip, mode, foreground }: GateProps) =>
      useBypassPermissionsGate({
        state: {
          snapshot: {
            sessionId,
            ...(skip === undefined ? {} : { skipDangerousModePermissionPrompt: skip }),
          },
        } as never,
        permissionMode: mode ?? 'bypassPermissions',
        isForegroundSession: foreground ?? true,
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

describe('useBypassPermissionsGate pick made before the acknowledgment is read', () => {
  const booting = { sessionId: 'early-pick', skip: undefined, mode: 'default' }

  function pickWhileBooting() {
    const setPermissionMode = vi.fn()
    const hook = renderGate(booting, setPermissionMode)
    act(() => hook.result.current.handleSetPermissionMode('bypassPermissions'))
    // Neither warned about nor applied yet.
    expect(hook.result.current.bypassPending).toBeNull()
    expect(setPermissionMode).not.toHaveBeenCalled()
    return { hook, setPermissionMode }
  }

  it('applies once, without a warning, when the warning turns out accepted', () => {
    const { hook, setPermissionMode } = pickWhileBooting()
    hook.rerender({ ...booting, skip: true })
    hook.rerender({ ...booting, skip: true })
    expect(hook.result.current.bypassPending).toBeNull()
    expect(setPermissionMode.mock.calls).toEqual([['bypassPermissions']])
  })

  it('warns, and applies nothing, when the warning turns out unaccepted', () => {
    const { hook, setPermissionMode } = pickWhileBooting()
    hook.rerender({ ...booting, skip: false })
    expect(hook.result.current.bypassPending).toEqual({ revertTo: null })
    expect(setPermissionMode).not.toHaveBeenCalled()
  })

  it('a later pick of another mode replaces it', () => {
    const { hook, setPermissionMode } = pickWhileBooting()
    act(() => hook.result.current.handleSetPermissionMode('plan'))
    hook.rerender({ ...booting, skip: true })
    expect(setPermissionMode.mock.calls).toEqual([['plan']])
  })

  it('is dropped when the session leaves the screen', () => {
    const { hook, setPermissionMode } = pickWhileBooting()
    hook.rerender({ ...booting, foreground: false })
    hook.rerender({ ...booting, skip: true })
    expect(hook.result.current.bypassPending).toBeNull()
    expect(setPermissionMode).not.toHaveBeenCalled()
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
