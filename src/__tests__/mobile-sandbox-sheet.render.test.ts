// @vitest-environment happy-dom
/**
 * The phone shell's shell sandbox sheet (F-44): the switch and the prepared projects, reachable
 * from the session drawer where the runtime reports a sandbox; read-only without actions.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement, type ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BridgeConfinementBackend } from '../browser/bridge/protocol/confinement'
import { I18nProvider } from '../browser/webview/i18n'
import {
  ShellSandboxContext,
  workspaceAction,
  type ShellSandboxActions,
  type ShellSandboxContextValue,
  type ShellSandboxState,
  type ShellSandboxWorkspace,
} from '../browser/webview/shellSandbox/shellSandboxView'
import { MobileDrawer } from '../mobile/MobileDrawer'
import { MobileSandboxSheet } from '../mobile/MobileSandboxSheet'

afterEach(cleanup)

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
    gaps: [],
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

const state = (over: Partial<ShellSandboxState> = {}): ShellSandboxState => ({
  enabled: true,
  backend: backend(),
  confinement: { shape: 'fence', options: [] },
  workspaces: [],
  ...over,
})

function renderWith(value: ShellSandboxContextValue | null, child: ReactElement) {
  return render(
    createElement(
      I18nProvider,
      { locale: 'en' as const },
      createElement(ShellSandboxContext.Provider, { value }, child),
    ),
  )
}

const sheet = () => createElement(MobileSandboxSheet, { open: true, onOpenChange: vi.fn() })
const ROOT = 'C:\\work\\project'

describe('MobileSandboxSheet', () => {
  it('renders nothing without a sandbox context', () => {
    renderWith(null, sheet())
    expect(screen.queryByTestId('mobile-sandbox-sheet')).toBeNull()
  })

  it('shows the switch on, what the sandbox does and the lasting-change notice', () => {
    renderWith({ state: state(), actions: actions() }, sheet())
    expect(screen.getByTestId('mobile-sandbox-enabled').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('mobile-sandbox-description').textContent).toContain('In Accept edits mode')
    expect(screen.getByTestId('mobile-sandbox-sheet').textContent).toContain('It does not limit reading')
    expect(screen.getByTestId('mobile-sandbox-persistent-notice').textContent).toContain('lasting change')
    expect(screen.getByTestId('mobile-sandbox-projects-empty')).toBeTruthy()
  })

  it('offers the shape and the LocalLow option only for a host that lists shapes, and saves through the action', async () => {
    renderWith({ state: state(), actions: actions() }, sheet())
    expect(screen.queryByTestId('mobile-sandbox-shape')).toBeNull()
    cleanup()
    const setConfinement = vi.fn(() => Promise.resolve())
    const shapes = backend({ shapes: ['fence', 'relaxed', 'strict'], defaultShape: 'fence', options: ['deny-local-low'] })
    renderWith({ state: state({ backend: shapes }), actions: actions({ setConfinement }) }, sheet())
    expect(screen.getByTestId('mobile-sandbox-shape').textContent).toContain('Fence (default)')
    await act(async () => {
      fireEvent.click(screen.getByTestId('mobile-sandbox-deny-local-low'))
    })
    expect(setConfinement).toHaveBeenCalledWith({ shape: 'fence', options: ['deny-local-low'] })
  })

  it('turns the setting off through the switch, and says when it could not be saved', async () => {
    const setEnabled = vi.fn(() => Promise.reject(new Error('host-error')))
    renderWith({ state: state(), actions: actions({ setEnabled }) }, sheet())
    await act(async () => {
      fireEvent.click(screen.getByTestId('mobile-sandbox-enabled'))
    })
    expect(setEnabled).toHaveBeenCalledWith(false)
    expect(screen.getByRole('alert').textContent).toBe('The setting could not be saved.')
  })

  it('with the setting off shows the switch off and the projects, without the description', () => {
    const ready: ShellSandboxWorkspace = { root: ROOT, state: 'ready' }
    renderWith({ state: state({ enabled: false, workspaces: [ready] }), actions: actions() }, sheet())
    expect(screen.getByTestId('mobile-sandbox-enabled').getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByTestId('mobile-sandbox-description')).toBeNull()
    expect(screen.getByTestId('mobile-sandbox-project').getAttribute('data-root')).toBe(ROOT)
  })

  it('says why the sandbox is unavailable, and that commands then run as without it', () => {
    renderWith(
      { state: state({ backend: backend({ available: false, unavailableReason: 'start-refused' }) }), actions: actions() },
      sheet(),
    )
    expect(screen.getByTestId('mobile-sandbox-unavailable').textContent).toContain('not available on this computer')
    expect(screen.getByTestId('mobile-sandbox-sheet').textContent).toContain('run and ask as they do without the sandbox')
  })

  it.each<[ShellSandboxWorkspace, 'cancelPrepare' | 'prepare' | 'revoke', string]>([
    [{ root: ROOT, state: 'preparing', progress: { done: 12, failed: 0 } }, 'cancelPrepare', '12'],
    [{ root: ROOT, state: 'ready' }, 'revoke', 'Prepared'],
    [{ root: ROOT, state: 'unprepared', revoked: true }, 'prepare', 'Access revoked'],
    [{ root: ROOT, state: 'failed', error: 'too-wide' }, 'prepare', 'too broad'],
  ])('a project that is %j offers %s', async (workspace, request, status) => {
    const acts = actions()
    renderWith({ state: state({ workspaces: [workspace] }), actions: acts }, sheet())
    expect(screen.getByTestId('mobile-sandbox-project-status').textContent).toContain(status)
    await act(async () => {
      fireEvent.click(screen.getByTestId(`mobile-sandbox-${workspaceAction(workspace)}`))
    })
    expect(acts[request]).toHaveBeenCalledWith(ROOT)
  })

  it('names the cause when a project action is refused', async () => {
    const revoke = vi.fn(() => Promise.reject(new Error('workspace-busy')))
    renderWith({ state: state({ workspaces: [{ root: ROOT, state: 'ready' }] }), actions: actions({ revoke }) }, sheet())
    await act(async () => {
      fireEvent.click(screen.getByTestId('mobile-sandbox-revoke'))
    })
    expect(screen.getByTestId('mobile-sandbox-action-error').textContent).toContain('another operation on this folder')
  })

  it('is read-only without actions: the switch is disabled and a project has no button', () => {
    renderWith({ state: state({ workspaces: [{ root: ROOT, state: 'ready' }] }) }, sheet())
    expect((screen.getByTestId('mobile-sandbox-enabled') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByTestId('mobile-sandbox-revoke')).toBeNull()
  })
})

describe('the session drawer and the shell sandbox', () => {
  const drawer = (onShellSandbox?: () => void) =>
    createElement(MobileDrawer, {
      open: true,
      onOpenChange: vi.fn(),
      sessions: [],
      running: new Set<string>(),
      needsAnswer: new Set<string>(),
      activeSessionId: '',
      onSelectSession: vi.fn(),
      onSessionMenu: vi.fn(),
      onNewSession: vi.fn(),
      onDesktopView: vi.fn(() => 'switched' as const),
      ...(onShellSandbox ? { onShellSandbox } : {}),
    })

  it('offers the sheet where the runtime reports a sandbox', () => {
    const open = vi.fn()
    renderWith({ state: state() }, drawer(open))
    const entry = screen.getByTestId('mobile-drawer-shell-sandbox')
    expect(entry.textContent).toBe('Shell sandbox')
    fireEvent.click(entry)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('has no entry without a sandbox context', () => {
    renderWith(null, drawer(vi.fn()))
    expect(screen.queryByTestId('mobile-drawer-shell-sandbox')).toBeNull()
  })
})
