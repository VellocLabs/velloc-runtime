// @vitest-environment happy-dom
import { createElement, type ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'

import type { BridgeConfinementBackend } from '../browser/bridge/protocol/confinement'
import { ShellSandboxSessionNotice } from '../browser/webview/shellSandbox/ShellSandboxSessionNotice'
import {
  ShellSandboxContext,
  sandboxOverrideOf,
  type ShellSandboxContextValue,
  type ShellSandboxState,
  type ShellSandboxWorkspace,
} from '../browser/webview/shellSandbox/shellSandboxView'
import { PermissionAskContext } from '../components/assistant-ui/permission-ask-context'
import { PermissionAskFooterControl } from '../components/assistant-ui/permission-ask-footer-control'

vi.mock('../glic/unsavedEditsGate', () => ({ useUnsavedEditsGate: () => {} }))

afterEach(cleanup)

/** A description shaped like the first-phase backend, written for the test. */
function backend(overrides: Partial<BridgeConfinementBackend> = {}): BridgeConfinementBackend {
  return {
    id: 'test-backend',
    available: true,
    unavailableReason: '',
    levels: ['workspace-write'],
    unsupportedShells: ['bash'],
    enforcement: 'partial',
    confines: { writes: true, reads: false, network: false },
    preparation: 'persistent',
    gaps: ['other-prepared-workspaces', 'shared-low-trust-folders', 'hard-links'],
    denialSignatures: [],
    modelNotes: [],
    tempVariables: [],
    ...overrides,
  }
}

function withSandbox(value: ShellSandboxContextValue | null, child: ReactElement) {
  return render(createElement(ShellSandboxContext.Provider, { value }, child))
}

function state(overrides: Partial<ShellSandboxState> = {}): ShellSandboxState {
  return { enabled: false, backend: backend(), confinement: { shape: 'fence', options: [] }, workspaces: [], ...overrides }
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`)

describe('the session notice', () => {
  const project = (workspace: Partial<ShellSandboxWorkspace>, overrides: Partial<ShellSandboxState> = {}) =>
    state({ enabled: true, workspaces: [{ root: 'C:\\p', state: 'preparing', sessions: ['s1'], ...workspace }], ...overrides })
  const show = (value: ShellSandboxState, sessionId = 's1') =>
    withSandbox({ state: value }, createElement(ShellSandboxSessionNotice, { sessionId }))

  it('shows progress and the lasting change while this session\'s project is prepared', () => {
    show(project({ progress: { done: 7, failed: 0 } }))
    const notice = slot('shell-sandbox-session-notice')
    expect(notice?.getAttribute('data-state')).toBe('preparing')
    expect(notice?.textContent).toContain('Preparing this project for the shell sandbox: 7 items done.')
    expect(notice?.textContent).toContain('lasting change')
    expect(slot('shell-sandbox-session-waiting')).toBeNull()
    expect(slot('shell-sandbox-session-dismiss')).toBeNull()
  })

  it('does not repeat the lasting change for a folder prepared before', () => {
    show(project({ progress: { done: 2, failed: 0 }, preparedBefore: true }))
    const notice = slot('shell-sandbox-session-notice')
    expect(notice?.textContent).toContain('Preparing this project for the shell sandbox: 2 items done.')
    expect(notice?.textContent).not.toContain('lasting change')
  })

  it('says that Stop ends the wait while a command of this session waits', () => {
    show(project({ waitingSessions: ['s1'] }))
    expect(slot('shell-sandbox-session-waiting')?.textContent).toBe(
      'A command is waiting until the project is ready; Stop ends the wait.',
    )
  })

  it('shows for a session that only waits, and not the waiting line to another session of the project', () => {
    show(project({ sessions: undefined, waitingSessions: ['s1'] }))
    expect(slot('shell-sandbox-session-waiting')).not.toBeNull()
    cleanup()
    show(project({ sessions: ['s1', 's2'], waitingSessions: ['s2'] }))
    expect(slot('shell-sandbox-session-notice')).not.toBeNull()
    expect(slot('shell-sandbox-session-waiting')).toBeNull()
  })

  it('leaves the lasting change unsaid for a backend whose preparation is instant', () => {
    show(project({}, { backend: backend({ preparation: 'instant' }) }))
    expect(slot('shell-sandbox-session-notice')?.textContent).not.toContain('lasting change')
  })

  it('names the folder and the cause when preparation failed, and what that means', () => {
    show(project({ state: 'failed', error: 'too-wide' }))
    const notice = slot('shell-sandbox-session-notice')
    expect(notice?.textContent).toContain('C:\\p could not be prepared')
    expect(notice?.textContent).toContain('too broad to prepare')
    expect(notice?.textContent).toContain('Shell commands in this project run and ask as they do without the sandbox.')
  })

  it.each([['state-dir-inside-workspace'], ['record-unavailable']])('has words for the failure %s', cause => {
    show(project({ state: 'failed', error: cause }))
    expect(slot('shell-sandbox-session-notice')?.textContent).not.toContain(cause)
  })

  it('goes away when the failure is dismissed', async () => {
    show(project({ state: 'failed', error: 'too-wide' }))
    const dismiss = slot('shell-sandbox-session-dismiss') as HTMLButtonElement
    expect(dismiss.getAttribute('aria-label')).toBe('Dismiss')
    await act(async () => {
      fireEvent.click(dismiss)
    })
    expect(slot('shell-sandbox-session-notice')).toBeNull()
  })

  it('shows nothing for another session, a prepared project, or with the setting off', () => {
    show(project({}), 's2')
    expect(slot('shell-sandbox-session-notice')).toBeNull()
    cleanup()
    show(project({ state: 'ready' }))
    expect(slot('shell-sandbox-session-notice')).toBeNull()
    cleanup()
    show(project({ state: 'unprepared', revoked: true }))
    expect(slot('shell-sandbox-session-notice')).toBeNull()
    cleanup()
    show(project({}, { enabled: false }))
    expect(slot('shell-sandbox-session-notice')).toBeNull()
  })
})

describe('the escalation ask', () => {
  function renderAsk(request: Record<string, unknown>) {
    render(
      createElement(
        PermissionAskContext.Provider,
        {
          value: {
            pending: {
              toolCallId: 'tc-1',
              request: { toolName: 'PowerShell', suggestedRule: 'PowerShell', shell: { command: 'npm i -g x' }, ...request },
            } as never,
            resolve: vi.fn(),
          },
        },
        createElement(PermissionAskFooterControl),
      ),
    )
  }

  it('is visibly a sandbox escalation, with the denied line and the model reason', () => {
    renderAsk({
      reason: 'sandboxOverride',
      sandbox: { unconfinedReason: 'Installs a global package.', deniedLine: 'EPERM: operation not permitted' },
    })
    const banner = slot('permission-banner')
    expect(banner?.getAttribute('data-reason')).toBe('sandboxOverride')
    expect(banner?.textContent).toContain('Run PowerShell outside the sandbox?')
    expect(slot('sandbox-override-effect')?.textContent).toContain('runs without the sandbox')
    expect(slot('sandbox-override-denied')?.textContent).toBe('EPERM: operation not permitted')
    expect(slot('sandbox-override-reason')?.textContent).toBe('Installs a global package.')
    expect(slot('permission-command')?.textContent).toBe('npm i -g x')
    expect(slot('permission-allow-once')).not.toBeNull()
    expect(slot('permission-deny')).not.toBeNull()
  })

  it('shows the reason as text, never as markup', () => {
    renderAsk({ reason: 'sandboxOverride', sandbox: { unconfinedReason: '<b>trust me</b>' } })
    expect(slot('sandbox-override-reason')?.querySelector('b')).toBeNull()
    expect(slot('sandbox-override-denied')).toBeNull()
  })

  it('keeps the escalation details on an ask without shell detail', () => {
    renderAsk({ shell: undefined, reason: 'sandboxOverride', sandbox: { unconfinedReason: 'Needs the global cache.' } })
    expect(slot('permission-banner')?.getAttribute('data-reason')).toBe('sandboxOverride')
    expect(slot('permission-banner')?.textContent).toContain('Run PowerShell outside the sandbox?')
    expect(slot('sandbox-override-reason')?.textContent).toBe('Needs the global cache.')
  })

  it('leaves an ordinary shell ask as it was', () => {
    renderAsk({})
    expect(slot('permission-banner')?.getAttribute('data-reason')).toBeNull()
    expect(slot('sandbox-override')).toBeNull()
    expect(slot('permission-banner')?.textContent).toContain('Allow PowerShell to run?')
  })

  it('reads escalation details only for the sandboxOverride reason', () => {
    expect(sandboxOverrideOf({ reason: 'repository-config', sandbox: { unconfinedReason: 'x' } })).toBeNull()
    expect(sandboxOverrideOf({ reason: 'sandboxOverride' })).toEqual({ unconfinedReason: '', detailsWithheld: true })
    expect(sandboxOverrideOf({ reason: 'sandboxOverride', sandbox: {} })).toEqual({ unconfinedReason: '' })
    expect(sandboxOverrideOf(null)).toBeNull()
  })
})
