// @vitest-environment happy-dom
/**
 * The composer's folder menu before the first message offers the saved
 * environments (F-9): a press moves the session to the environment's folder
 * and then binds it; its gear edits it; *New environment…* makes one and uses it.
 */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SettingsBridgeContext, type NexusSettingsBridge } from '../browser/webview/nexusSettingsBridge'
import { RuntimeCapabilitiesContext } from '../browser/webview/useCan'
import { getWorkspaceStore, WorkspaceStore, resetWorkspaceStoreForTests } from '../browser/webview/workspaceStore'
import { CurrentProjectFolderChip } from '../components/assistant-ui/project-folder-chip'
import { SessionRailContext, type SessionRail } from '../components/assistant-ui/session-rail-context'
import { ProjectFolderContext, type ProjectFolderControls } from '../components/assistant-ui/thread-contexts'
import { advertsForScope, queryFor } from './_helpers/capabilityQuery'

const ALPHA = 'D:\\work\\alpha'
const BETA = 'D:\\work\\beta'
const GAMMA = 'D:\\work\\gamma'

beforeEach(() => resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined)))
afterEach(() => {
  cleanup()
  resetWorkspaceStoreForTests()
})

const OWN = 'C:\\Users\\u\\.velloc\\shared-workspace\\agent'

function rig(
  options: { bound?: boolean; opens?: boolean; scope?: 'full' | 'control'; root?: string; ownWorkspaceRoot?: string } = {},
) {
  const calls: Array<[string, unknown]> = []
  let bound: string | null = options.bound ? 'a1' : null
  const bridge = {
    request: vi.fn(async (route: { action: string }, payload: { environmentId?: string | null }) => {
      if (route.action === 'sessionEnvironmentName') return { name: bound ? 'alpha dev' : null, environmentId: bound }
      if (route.action === 'environments') {
        return { environments: [{ id: 'a1', name: 'alpha dev', cwd: ALPHA }, { id: 'b1', name: 'beta prod', cwd: BETA }] }
      }
      calls.push([route.action, payload])
      if (route.action === 'bindSessionEnvironment') bound = payload.environmentId ?? null
      if (route.action === 'environment') {
        return { name: 'alpha dev', folders: [{ path: ALPHA, instructionFile: 'AGENTS.md', instructionExists: true }], env: {} }
      }
      return route.action === 'writeEnvironment' ? { id: 'a1' } : { ok: true }
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  const controls: ProjectFolderControls = {
    templateType: options.ownWorkspaceRoot ? 'agent' : 'code',
    canPick: true,
    projectRoot: options.root ?? ALPHA,
    ...(options.ownWorkspaceRoot ? { ownWorkspaceRoot: options.ownWorkspaceRoot } : {}),
    needsProjectFolder: false,
    locked: false,
    onSelectFolder: async path => {
      calls.push(['select', path])
      return options.opens !== false
    },
  }
  const rail: SessionRail = { sessionId: 's1', started: false, refreshKey: '1', projectRoot: ALPHA, pickFolder: async () => BETA }
  render(
    createElement(
      RuntimeCapabilitiesContext.Provider,
      { value: queryFor(advertsForScope(options.scope ?? 'full')) },
      createElement(
        SettingsBridgeContext.Provider,
        { value: bridge },
        createElement(
          ProjectFolderContext.Provider,
          { value: controls },
          createElement(SessionRailContext.Provider, { value: rail }, createElement(CurrentProjectFolderChip)),
        ),
      ),
    ),
  )
  return { calls, bridge, bindElsewhere: (id: string) => void (bound = id) }
}

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: /Project folder/ }))

describe('saved environments in the folder menu', () => {
  it('one in another folder moves the session there first, then binds it', async () => {
    const { calls } = rig()
    openMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'beta prod' }))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls).toEqual([
      ['select', BETA],
      ['bindSessionEnvironment', { sessionId: 's1', environmentId: 'b1' }],
    ])
  })

  it('one in the current folder is bound in place, and the chip takes its name', async () => {
    const { calls } = rig()
    openMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'alpha dev' }))
    await waitFor(() => expect(screen.getByRole('button', { name: /Project folder/ }).textContent).toBe('alpha dev'))
    expect(calls).toEqual([['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }]])
  })

  it('picking the plain folder drops the environment', async () => {
    const { calls } = rig({ bound: true })
    await waitFor(() => expect(screen.getByRole('button', { name: /Project folder/ }).textContent).toBe('alpha dev'))
    openMenu()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'alpha' }))
    await waitFor(() => expect(calls).toEqual([['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]]))
  })

  it('a folder that does not open binds nothing and says so', async () => {
    const { calls } = rig({ opens: false })
    openMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'beta prod' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not use the environment.')
    expect(calls).toEqual([['select', BETA]])
  })

  it('a plain folder that does not open says nothing about an environment', async () => {
    resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined))
    getWorkspaceStore().addRecentFolder(GAMMA)
    const { calls } = rig({ opens: false })
    openMenu()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'gamma' }))
    await waitFor(() => expect(calls).toEqual([['select', GAMMA]]))
    await Promise.resolve()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('New environment starts from the current folder, and the saved one is used', async () => {
    const { calls } = rig()
    openMenu()
    fireEvent.click(await screen.findByTestId('environment-menu-new'))
    const save = await screen.findByTestId('session-environment-save')
    await waitFor(() => expect(save.hasAttribute('disabled')).toBe(false))
    expect(screen.queryByTestId('session-environment-memory')).toBeNull()
    fireEvent.change(screen.getByTestId('session-environment-name'), { target: { value: 'alpha dev' } })
    fireEvent.click(save)
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls).toEqual([
      ['writeEnvironment', { name: 'alpha dev', env: {}, folders: [ALPHA] }],
      ['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }],
    ])
  })

  it('without its folder an environment cannot be saved', async () => {
    rig()
    openMenu()
    fireEvent.click(await screen.findByTestId('environment-menu-new'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove folder' }))
    expect(screen.getByTestId('session-environment-save').hasAttribute('disabled')).toBe(true)
  })

  it('editing one this session does not use leaves the session alone', async () => {
    const { calls } = rig()
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit alpha dev' }))
    await screen.findByTestId('session-environment-folder')
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    expect(calls.map(([action]) => action)).toEqual(['environment', 'writeEnvironment'])
  })

  it('editing the one this session uses copies it in again', async () => {
    const { calls } = rig({ bound: true })
    await waitFor(() => expect(screen.getByRole('button', { name: /Project folder/ }).textContent).toBe('alpha dev'))
    openMenu()
    expect(await screen.findByRole('searchbox', { name: 'Search folders and environments' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit alpha dev' }))
    await screen.findByTestId('session-environment-folder')
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(calls.at(-1)).toEqual(['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }]))
  })

  it('the menu checks what the session uses when it opens, also a copy made after the chip first read', async () => {
    const { bindElsewhere } = rig()
    await waitFor(() => expect(screen.getByRole('button', { name: /Project folder/ }).textContent).toBe('alpha'))
    bindElsewhere('a1')
    openMenu()
    await waitFor(() =>
      expect(screen.getByRole('menuitemradio', { name: 'alpha dev' }).getAttribute('aria-checked')).toBe('true'),
    )
    expect(screen.getByRole('menuitemradio', { name: 'alpha' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('button', { name: /Project folder/ }).textContent).toBe('alpha dev')
  })

  it('a plain folder is bound as no environment, the choice the next launch starts from', async () => {
    resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined))
    getWorkspaceStore().addRecentFolder(GAMMA)
    const { calls } = rig()
    openMenu()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'gamma' }))
    await waitFor(() =>
      expect(calls).toEqual([['select', GAMMA], ['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]]),
    )
  })

  it("offers the type's own workspace while the session is elsewhere, never as a recent folder", async () => {
    resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined))
    getWorkspaceStore().addRecentFolder(OWN)
    const { calls } = rig({ ownWorkspaceRoot: OWN })
    openMenu()
    expect(screen.queryByRole('menuitemradio', { name: 'agent' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default workspace' }))
    await waitFor(() =>
      expect(calls).toEqual([['select', OWN], ['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]]),
    )
    cleanup()
    rig({ ownWorkspaceRoot: OWN, root: OWN })
    openMenu()
    expect(screen.queryByRole('menuitemradio', { name: 'Default workspace' })).toBeNull()
  })

  it('a scoped page is offered none and asks for none', () => {
    const { bridge } = rig({ scope: 'control' })
    openMenu()
    expect(screen.queryByTestId('environment-menu-new')).toBeNull()
    expect(bridge.request).not.toHaveBeenCalled()
  })
})
