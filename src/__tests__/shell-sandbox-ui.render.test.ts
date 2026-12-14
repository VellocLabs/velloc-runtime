// @vitest-environment happy-dom
import { createElement, type ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'

import type { BridgeConfinementBackend } from '../browser/bridge/protocol/confinement'
import { ShellSandboxSettings } from '../browser/webview/shellSandbox/ShellSandboxSettings'
import { ShellSandboxSessionNotice } from '../browser/webview/shellSandbox/ShellSandboxSessionNotice'
import { ShellSandboxSwitch } from '../browser/webview/shellSandbox/ShellSandboxSwitch'
import { DebugSection } from '../browser/webview/settings/sections/DebugSection'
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
    setConfinement: vi.fn(() => Promise.resolve()),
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
  return { enabled: false, backend: backend(), confinement: { shape: 'fence', options: [] }, workspaces: [], ...overrides }
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`)
const slots = (name: string) => [...document.querySelectorAll(`[data-slot="${name}"]`)]
const toggle = () => document.querySelector('[data-testid="shell-sandbox-enabled"]') as HTMLButtonElement
const row = (root: string) => slots('shell-sandbox-workspace').find(el => el.getAttribute('data-root') === root)

describe('the sandbox settings group', () => {
  const on = (overrides: Partial<ShellSandboxState> = {}) => state({ enabled: true, ...overrides })

  it('renders nothing without sandbox state', () => {
    withSandbox(null, createElement(ShellSandboxSettings))
    expect(document.querySelector('[data-testid="settings-shell-sandbox"]')).toBeNull()
  })

  it('has no switch of its own', () => {
    withSandbox({ state: on(), actions: actions() }, createElement(ShellSandboxSettings))
    expect(document.querySelector('[data-testid="settings-shell-sandbox"]')).not.toBeNull()
    expect(toggle()).toBeNull()
  })

  it('says what it does in Accept edits, what is limited, what is left open and which shell tool goes away', () => {
    withSandbox({ state: on(), actions: actions() }, createElement(ShellSandboxSettings))
    expect(slot('shell-sandbox-description')?.textContent).toContain('In Accept edits mode, shell commands run without asking, inside a sandbox')
    expect(slot('shell-sandbox-description')?.textContent).toContain('Deny and ask rules still apply.')
    expect(slot('shell-sandbox-limits')?.textContent).toContain('It limits where a command can write.')
    expect(slot('shell-sandbox-limits')?.textContent).toContain('It does not limit reading')
    expect(slot('shell-sandbox-limits')?.textContent).toContain('It does not limit the network')
    const gaps = [...document.querySelectorAll('[data-gap]')].map(el => el.getAttribute('data-gap'))
    expect(gaps).toEqual(['other-prepared-workspaces', 'shared-low-trust-folders', 'hard-links'])
    expect(slot('shell-sandbox-hidden-shell')?.textContent).toBe(
      'While the sandbox is in use for a project, the Bash tool is not offered there, because its commands cannot be sandboxed.',
    )
    expect(document.querySelector('[data-testid="shell-sandbox-persistent-notice"]')?.textContent).toContain(
      'When you open a project, its folder is prepared for the sandbox.',
    )
    expect(slot('shell-sandbox-off')).toBeNull()
  })

  it('says AppData\\LocalLow is closed only while the fence takes the LocalLow option', () => {
    const lowTrust = () => document.querySelector('[data-gap="shared-low-trust-folders"]')?.textContent ?? ''
    const offering = backend({ shapes: ['fence', 'relaxed'], options: ['deny-local-low'] })
    withSandbox(
      { state: on({ backend: offering, confinement: { shape: 'fence', options: ['deny-local-low'] } }) },
      createElement(ShellSandboxSettings),
    )
    expect(lowTrust()).toContain('AppData\\LocalLow is closed to sandboxed commands')
    cleanup()
    withSandbox(
      { state: on({ backend: offering, confinement: { shape: 'fence', options: [] } }) },
      createElement(ShellSandboxSettings),
    )
    expect(lowTrust()).toContain('such as AppData\\LocalLow')
    cleanup()
    withSandbox(
      { state: on({ backend: offering, confinement: { shape: 'relaxed', options: ['deny-local-low'] } }) },
      createElement(ShellSandboxSettings),
    )
    expect(lowTrust()).toContain('such as AppData\\LocalLow')
    cleanup()
    withSandbox(
      { state: on({ backend: backend(), confinement: { shape: 'fence', options: ['deny-local-low'] } }) },
      createElement(ShellSandboxSettings),
    )
    expect(lowTrust()).toContain('such as AppData\\LocalLow')
  })

  it('names a gap id it has no words for instead of dropping it', () => {
    withSandbox(
      { state: on({ backend: backend({ gaps: ['future-gap'] }) }) },
      createElement(ShellSandboxSettings),
    )
    expect(document.querySelector('[data-gap="future-gap"]')?.textContent).toContain('future-gap')
  })

  it('lists no gaps for a full backend, and no notice or projects when preparation is instant', () => {
    withSandbox(
      {
        state: on({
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

  it('says where to turn it on while it is off, and keeps the prepared projects with Revoke', () => {
    withSandbox(
      { state: state({ workspaces: [{ root: 'C:\\p', state: 'ready' }] }), actions: actions() },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-off')?.textContent).toBe('The sandbox is switched off. You can turn it on in Settings → Debug.')
    expect(slot('shell-sandbox-description')).toBeNull()
    expect(slot('shell-sandbox-limits')).toBeNull()
    expect(slot('shell-sandbox-gaps')).toBeNull()
    expect(slot('shell-sandbox-hidden-shell')).toBeNull()
    expect(document.querySelector('[data-testid="shell-sandbox-persistent-notice"]')).toBeNull()
    expect(slot('shell-sandbox-revoke')).not.toBeNull()
  })

  it('says why the backend is not available, and that commands then run as without the sandbox', () => {
    withSandbox(
      { state: on({ backend: backend({ available: false, unavailableReason: 'start-refused' }) }), actions: actions() },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-unavailable')?.textContent).toContain(
      'the system or a policy refuses to start sandboxed commands.',
    )
    expect(slot('shell-sandbox-on-unavailable')?.textContent).toBe(
      'Until it is available, shell commands run and ask as they do without the sandbox.',
    )
    expect(slot('shell-sandbox-description')).toBeNull()
    expect(slot('shell-sandbox-hidden-shell')).toBeNull()
    expect(slot('shell-sandbox-gaps')).toBeNull()
    expect(document.querySelector('[data-testid="shell-sandbox-persistent-notice"]')).toBeNull()
  })

  it('keeps the prepared projects and Revoke when the backend becomes unavailable', () => {
    withSandbox(
      {
        state: on({ backend: backend({ available: false, unavailableReason: 'start-refused' }), workspaces: [{ root: 'C:\\p', state: 'ready' }] }),
        actions: actions(),
      },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-revoke')).not.toBeNull()
  })

  it('treats a missing description as not available', () => {
    withSandbox({ state: on({ backend: null }), actions: actions() }, createElement(ShellSandboxSettings))
    expect(slot('shell-sandbox-unavailable')?.textContent).toContain('there is no sandbox for this platform.')
    expect(slot('shell-sandbox-on-unavailable')).not.toBeNull()
  })

  it('is read-only without actions', () => {
    withSandbox(
      { state: on({ workspaces: [{ root: 'C:\\p', state: 'ready' }] }) },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-revoke')).toBeNull()
  })
})

describe('the sandbox switch on the Debug page', () => {
  it('renders nothing without sandbox state', () => {
    withSandbox(null, createElement(ShellSandboxSwitch))
    expect(toggle()).toBeNull()
  })

  it('is the Debug page\'s one control', () => {
    withSandbox({ state: state({ enabled: true }), actions: actions() }, createElement(DebugSection))
    const page = document.querySelector('[data-testid="settings-debug"]')
    expect(page).not.toBeNull()
    expect(page?.contains(toggle())).toBe(true)
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(toggle().getAttribute('aria-label')).toBe('Shell sandbox')
    expect(page?.textContent).toContain('On by default.')
    expect(page?.textContent).toContain('Settings → General')
  })

  it('turns the setting off and on through the action', async () => {
    const acts = actions()
    const { rerender } = withSandbox({ state: state({ enabled: true }), actions: acts }, createElement(ShellSandboxSwitch))
    await act(async () => {
      fireEvent.click(toggle())
    })
    expect(acts.setEnabled).toHaveBeenLastCalledWith(false)
    rerender(
      createElement(ShellSandboxContext.Provider, { value: { state: state(), actions: acts } }, createElement(ShellSandboxSwitch)),
    )
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      fireEvent.click(toggle())
    })
    expect(acts.setEnabled).toHaveBeenLastCalledWith(true)
  })

  it('says when the setting could not be saved', async () => {
    const acts = actions({ setEnabled: vi.fn(() => Promise.reject(new Error('x'))) })
    withSandbox({ state: state(), actions: acts }, createElement(ShellSandboxSwitch))
    await act(async () => {
      fireEvent.click(toggle())
    })
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('The setting could not be saved.')
  })

  it('works when the backend is not available or missing, and says why it changes nothing', async () => {
    const acts = actions()
    withSandbox(
      { state: state({ backend: backend({ available: false, unavailableReason: 'start-refused' }) }), actions: acts },
      createElement(ShellSandboxSwitch),
    )
    expect(toggle().disabled).toBe(false)
    expect(slot('shell-sandbox-unavailable')?.textContent).toContain(
      'the system or a policy refuses to start sandboxed commands.',
    )
    await act(async () => {
      fireEvent.click(toggle())
    })
    expect(acts.setEnabled).toHaveBeenCalledWith(true)
    cleanup()
    withSandbox({ state: state({ enabled: true, backend: null }), actions: acts }, createElement(ShellSandboxSwitch))
    expect(toggle().disabled).toBe(false)
    expect(slot('shell-sandbox-unavailable')?.textContent).toContain('there is no sandbox for this platform.')
  })

  it('says nothing more with an available backend', () => {
    withSandbox({ state: state({ enabled: true }), actions: actions() }, createElement(ShellSandboxSwitch))
    expect(slot('shell-sandbox-unavailable')).toBeNull()
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it('is read-only without actions', () => {
    withSandbox({ state: state({ enabled: true }) }, createElement(ShellSandboxSwitch))
    expect(toggle().disabled).toBe(true)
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

describe('the Debug override of the shape', () => {
  const shapeHost = backend({
    shapes: ['fence', 'relaxed', 'strict'],
    defaultShape: 'fence',
    options: ['deny-local-low'],
  })
  const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null

  it('is not offered by a host that lists no shapes', () => {
    withSandbox({ state: state({ enabled: true }), actions: actions() }, createElement(ShellSandboxSwitch))
    expect(byTestId('shell-sandbox-shape')).toBeNull()
    expect(byTestId('shell-sandbox-deny-local-low')).toBeNull()
  })

  it('shows the chosen shape and saves the LocalLow option through the action', async () => {
    const acts = actions()
    withSandbox({ state: state({ enabled: true, backend: shapeHost }), actions: acts }, createElement(ShellSandboxSwitch))
    expect(byTestId('shell-sandbox-shape')?.textContent).toContain('Fence (default)')
    await act(async () => {
      fireEvent.click(byTestId('shell-sandbox-deny-local-low') as HTMLButtonElement)
    })
    expect(acts.setConfinement).toHaveBeenLastCalledWith({ shape: 'fence', options: ['deny-local-low'] })
  })

  it('takes the LocalLow option only with the fence shape, and is read-only without actions', () => {
    withSandbox(
      { state: state({ enabled: true, backend: shapeHost, confinement: { shape: 'relaxed', options: [] } }), actions: actions() },
      createElement(ShellSandboxSwitch),
    )
    expect(byTestId('shell-sandbox-shape')?.textContent).toContain('Relaxed')
    expect(byTestId('shell-sandbox-deny-local-low')?.disabled).toBe(true)
    cleanup()
    withSandbox({ state: state({ enabled: true, backend: shapeHost }) }, createElement(ShellSandboxSwitch))
    expect(byTestId('shell-sandbox-shape')?.disabled).toBe(true)
  })

  it('names the fence limit in its own sentence in Settings → General', () => {
    withSandbox(
      { state: state({ enabled: true, backend: backend({ gaps: ['hard-links', 'edited-permissions-close-workspace'] }) }) },
      createElement(ShellSandboxSettings),
    )
    expect(slot('shell-sandbox-limit-gap')?.textContent).toContain('prepared again')
    expect(document.querySelector('[data-gap="edited-permissions-close-workspace"]')?.tagName).toBe('P')
  })
})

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
