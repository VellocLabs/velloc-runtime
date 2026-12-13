// @vitest-environment happy-dom
import { createElement, type ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'

import type { BridgeConfinementBackend } from '../browser/bridge/protocol/confinement'
import { ShellSandboxSettings } from '../browser/webview/shellSandbox/ShellSandboxSettings'
import { ShellSandboxSessionNotice } from '../browser/webview/shellSandbox/ShellSandboxSessionNotice'
import {
  ShellSandboxContext,
  sandboxOverrideOf,
  type ShellSandboxActions,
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

function actions(overrides: Partial<ShellSandboxActions> = {}): ShellSandboxActions {
  return {
    setEnabled: vi.fn(() => Promise.resolve()),
    prepare: vi.fn(() => Promise.resolve()),
    cancelPrepare: vi.fn(() => Promise.resolve()),
    revoke: vi.fn(() => Promise.resolve()),
    ...overrides,
  }
}

function withSandbox(value: ShellSandboxContextValue | null, child: ReactElement) {
  return render(createElement(ShellSandboxContext.Provider, { value }, child))
}

function state(overrides: Partial<ShellSandboxState> = {}): ShellSandboxState {
  return { enabled: false, backend: backend(), workspaces: [], ...overrides }
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`)
const slots = (name: string) => [...document.querySelectorAll(`[data-slot="${name}"]`)]
const toggle = () => document.querySelector('[data-testid="shell-sandbox-enabled"]') as HTMLButtonElement
const row = (root: string) => slots('shell-sandbox-workspace').find(el => el.getAttribute('data-root') === root)

describe('the sandbox settings group', () => {
  it('renders nothing without sandbox state', () => {
    withSandbox(null, createElement(ShellSandboxSettings))
    expect(document.querySelector('[data-testid="settings-shell-sandbox"]')).toBeNull()
  })

  it('says what is limited, what is left open and which shell tool goes away, from the description', () => {
    withSandbox({ state: state(), actions: actions() }, createElement(ShellSandboxSettings))
    expect(slot('shell-sandbox-limits')?.textContent).toContain('It limits where a command can write.')
    expect(slot('shell-sandbox-limits')?.textContent).toContain('It does not limit reading')
    expect(slot('shell-sandbox-limits')?.textContent).toContain('It does not limit the network')
    const gaps = [...document.querySelectorAll('[data-gap]')].map(el => el.getAttribute('data-gap'))
    expect(gaps).toEqual(['other-prepared-workspaces', 'shared-low-trust-folders', 'hard-links'])
    expect(slot('shell-sandbox-hidden-shell')?.textContent).toBe(
      'While this is on, the Bash tool is not offered, because its commands cannot be sandboxed.',
    )
    expect(document.querySelector('[data-testid="shell-sandbox-persistent-notice"]')).not.toBeNull()
  })

  it('names a gap id it has no words for instead of dropping it', () => {
    withSandbox(
      { state: state({ backend: backend({ gaps: ['future-gap'] }) }) },
      createElement(ShellSandboxSettings),
    )
    expect(document.querySelector('[data-gap="future-gap"]')?.textContent).toContain('future-gap')
  })

  it('lists no gaps for a full backend, and no notice or projects when preparation is instant', () => {
    withSandbox(
      {
        state: state({
          backend: backend({ enforcement: 'full', preparation: 'instant', unsupportedShells: [], confines: { writes: true, reads: false, network: true } }),
          workspaces: [{ root: 'C:\\p', state: 'ready' }],
        }),
      },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-gaps')).toBeNull()
    expect(slot('shell-sandbox-hidden-shell')).toBeNull()
    expect(slot('shell-sandbox-limits')?.textContent).toContain('It limits network access.')
    expect(document.querySelector('[data-testid="shell-sandbox-persistent-notice"]')).toBeNull()
    expect(slot('shell-sandbox-workspace')).toBeNull()
  })

  it('turns the setting on through the action', async () => {
    const acts = actions()
    withSandbox({ state: state(), actions: acts }, createElement(ShellSandboxSettings))
    await act(async () => {
      fireEvent.click(toggle())
    })
    expect(acts.setEnabled).toHaveBeenCalledWith(true)
  })

  it('says when the setting could not be saved', async () => {
    const acts = actions({ setEnabled: vi.fn(() => Promise.reject(new Error('x'))) })
    withSandbox({ state: state(), actions: acts }, createElement(ShellSandboxSettings))
    await act(async () => {
      fireEvent.click(toggle())
    })
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('The setting could not be saved.')
  })

  it('cannot be turned on when the backend is not available, and says why', () => {
    withSandbox(
      { state: state({ backend: backend({ available: false, unavailableReason: 'start-refused' }) }), actions: actions() },
      createElement(ShellSandboxSettings),
    )
    expect(toggle().disabled).toBe(true)
    expect(slot('shell-sandbox-unavailable')?.textContent).toContain(
      'the system or a policy refuses to start sandboxed commands.',
    )
    expect(slot('shell-sandbox-hidden-shell')).toBeNull()
    expect(slot('shell-sandbox-gaps')).toBeNull()
    expect(document.querySelector('[data-testid="shell-sandbox-persistent-notice"]')).toBeNull()
  })

  it('keeps the prepared projects and Revoke when the backend becomes unavailable', () => {
    withSandbox(
      {
        state: state({ backend: backend({ available: false, unavailableReason: 'start-refused' }), workspaces: [{ root: 'C:\\p', state: 'ready' }] }),
        actions: actions(),
      },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-revoke')).not.toBeNull()
  })

  it('treats a missing description as not available', () => {
    withSandbox({ state: state({ backend: null }), actions: actions() }, createElement(ShellSandboxSettings))
    expect(toggle().disabled).toBe(true)
    expect(slot('shell-sandbox-unavailable')?.textContent).toContain('there is no sandbox for this platform.')
  })

  it('lets a setting that is on with no backend be turned off, and says what that means', async () => {
    const acts = actions()
    withSandbox(
      { state: state({ enabled: true, backend: backend({ available: false, unavailableReason: 'unsupported-os-version' }) }), actions: acts },
      createElement(ShellSandboxSettings),
    )
    expect(toggle().disabled).toBe(false)
    expect(slot('shell-sandbox-on-unavailable')).not.toBeNull()
    await act(async () => {
      fireEvent.click(toggle())
    })
    expect(acts.setEnabled).toHaveBeenCalledWith(false)
  })

  it('is read-only without actions', () => {
    withSandbox(
      { state: state({ workspaces: [{ root: 'C:\\p', state: 'ready' }] }) },
      createElement(ShellSandboxSettings),
    )
    expect(toggle().disabled).toBe(true)
    expect(slot('shell-sandbox-revoke')).toBeNull()
  })
})

describe('the prepared projects', () => {
  const workspaces: ShellSandboxWorkspace[] = [
    { root: 'C:\\ready', state: 'ready' },
    { root: 'C:\\busy', state: 'preparing', progress: { done: 1200, failed: 0 } },
    { root: 'C:\\partly', state: 'preparing', progress: { done: 40, failed: 3 } },
    { root: 'C:\\', state: 'failed', error: 'too-wide' },
    { root: 'D:\\other', state: 'failed', error: 'workspace-busy' },
    { root: 'D:\\gone', state: 'failed', error: 'unavailable' },
    { root: 'D:\\weird', state: 'failed', error: 'apply-failed' },
    { root: 'E:\\revoked', state: 'unprepared', revoked: true },
  ]
  const status = (root: string) =>
    row(root)?.querySelector('[data-slot="shell-sandbox-workspace-status"]')?.textContent

  it('shows each project with its readiness and progress', () => {
    withSandbox({ state: state({ workspaces }), actions: actions() }, createElement(ShellSandboxSettings))
    expect(slots('shell-sandbox-workspace')).toHaveLength(workspaces.length)
    expect(status('C:\\ready')).toBe('Prepared')
    expect(status('C:\\busy')).toBe('Preparing… 1200 items done')
    expect(status('C:\\partly')).toBe('Preparing… 40 items done, 3 could not be changed')
    expect(status('C:\\')).toContain('too broad')
    expect(status('D:\\other')).toContain('still running')
    expect(status('D:\\gone')).toContain('not available')
    expect(status('D:\\weird')).toContain('apply-failed')
    expect(status('E:\\revoked')).toContain('Access revoked')
  })

  it('offers Revoke when prepared, Cancel while preparing, Try again after a failure', async () => {
    const acts = actions()
    withSandbox({ state: state({ workspaces }), actions: acts }, createElement(ShellSandboxSettings))
    const click = async (root: string, name: string) => {
      const button = row(root)?.querySelector(`[data-slot="${name}"]`) as HTMLButtonElement
      expect(button).not.toBeNull()
      await act(async () => {
        fireEvent.click(button)
      })
    }
    await click('C:\\ready', 'shell-sandbox-revoke')
    await click('C:\\busy', 'shell-sandbox-cancelPrepare')
    await click('C:\\', 'shell-sandbox-prepare')
    await click('E:\\revoked', 'shell-sandbox-prepare')
    expect(acts.revoke).toHaveBeenCalledWith('C:\\ready')
    expect(acts.cancelPrepare).toHaveBeenCalledWith('C:\\busy')
    expect(acts.prepare).toHaveBeenCalledWith('C:\\')
    expect(acts.prepare).toHaveBeenCalledWith('E:\\revoked')
    expect(row('C:\\ready')?.querySelector('[data-slot="shell-sandbox-revoke"]')?.getAttribute('aria-label')).toBe(
      'Revoke sandbox access for C:\\ready',
    )
  })

  it('says why a revoke was refused', async () => {
    const acts = actions({ revoke: vi.fn(() => Promise.reject(new Error('workspace-busy'))) })
    withSandbox(
      { state: state({ workspaces: [{ root: 'C:\\ready', state: 'ready' }] }), actions: acts },
      createElement(ShellSandboxSettings),
    )
    await act(async () => {
      fireEvent.click(slot('shell-sandbox-revoke') as HTMLButtonElement)
    })
    expect(slot('shell-sandbox-action-error')?.textContent).toBe(
      'That did not work: another operation on this folder is still running; try again in a moment',
    )
  })

  it('drops a refused action\'s error once the project moves on', async () => {
    const acts = actions({ revoke: vi.fn(() => Promise.reject(new Error('workspace-busy'))) })
    const view = (ws: ShellSandboxWorkspace) =>
      createElement(ShellSandboxContext.Provider, { value: { state: state({ workspaces: [ws] }), actions: acts } }, createElement(ShellSandboxSettings))
    const { rerender } = render(view({ root: 'C:\\ready', state: 'ready' }))
    await act(async () => {
      fireEvent.click(slot('shell-sandbox-revoke') as HTMLButtonElement)
    })
    expect(slot('shell-sandbox-action-error')).not.toBeNull()
    rerender(view({ root: 'C:\\ready', state: 'unprepared', revoked: true }))
    expect(slot('shell-sandbox-action-error')).toBeNull()
  })

  it('words a failure that carries no cause', () => {
    withSandbox(
      { state: state({ workspaces: [{ root: 'C:\\x', state: 'failed' }] }) },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-workspace-status')?.textContent).toBe('Preparation failed: the folder could not be changed')
  })

  it('says when no project is prepared yet', () => {
    withSandbox({ state: state(), actions: actions() }, createElement(ShellSandboxSettings))
    expect(slot('shell-sandbox-projects-empty')).not.toBeNull()
  })
})

describe('the session notice', () => {
  const waiting = (workspace: Partial<ShellSandboxWorkspace>) =>
    state({ enabled: true, workspaces: [{ root: 'C:\\p', state: 'preparing', waitingSessions: ['s1'], ...workspace }] })

  it('shows progress and the lasting change while this session waits', () => {
    withSandbox({ state: waiting({ progress: { done: 7, failed: 0 } }) }, createElement(ShellSandboxSessionNotice, { sessionId: 's1' }))
    const notice = slot('shell-sandbox-session-notice')
    expect(notice?.getAttribute('data-state')).toBe('preparing')
    expect(notice?.textContent).toContain('7 items done')
    expect(notice?.textContent).toContain('Stop ends the wait')
    expect(notice?.textContent).toContain('lasting change')
  })

  it('names the folder and the cause when preparation failed', () => {
    withSandbox({ state: waiting({ state: 'failed', error: 'too-wide' }) }, createElement(ShellSandboxSessionNotice, { sessionId: 's1' }))
    expect(slot('shell-sandbox-session-notice')?.textContent).toContain('C:\\p could not be prepared')
    expect(slot('shell-sandbox-session-notice')?.textContent).toContain('too broad to prepare')
  })

  it('shows nothing for a session that is not waiting', () => {
    withSandbox({ state: waiting({}) }, createElement(ShellSandboxSessionNotice, { sessionId: 's2' }))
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
