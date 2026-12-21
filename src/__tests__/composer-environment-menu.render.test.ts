// @vitest-environment happy-dom
/**
 * The composer's folder menu before the first message (F-9): what is checked is
 * what the session starts with, be it one folder, several, or a saved
 * environment, and every press changes both.
 */
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { placeSettled } from '../browser/webview/pendingSessionPlace'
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
  options: {
    bound?: boolean
    opens?: boolean
    scope?: 'full' | 'control' | 'observe'
    root?: string
    ownWorkspaceRoot?: string
    /** Holds the bind back until it settles. */
    binds?: Promise<void>
    /** Holds the list of saved environments back until it settles. */
    lists?: Promise<void>
    templateType?: string
  } = {},
) {
  const calls: Array<[string, unknown]> = []
  const unrecorded: string[] = []
  let bound: string | null = options.bound ? 'a1' : null
  let added: string[] = options.bound ? [BETA] : []
  const bridge = {
    request: vi.fn(async (route: { action: string }, payload: { environmentId?: string | null; folders?: string[] }) => {
      if (route.action === 'sessionEnvironmentName') return { name: bound ? 'alpha dev' : null, environmentId: bound, folders: added }
      if (route.action === 'environments') {
        await options.lists
        return {
          environments: [
            { id: 'a1', name: 'alpha dev', cwd: ALPHA, folders: [BETA], lastUsedAt: 2 },
            { id: 'b1', name: 'beta prod', cwd: BETA, folders: [], lastUsedAt: 1 },
          ],
        }
      }
      calls.push([route.action, payload])
      if (route.action === 'bindSessionEnvironment') {
        await options.binds
        bound = payload.environmentId ?? null
        added = bound === 'a1' ? [BETA] : payload.folders ?? []
      }
      if (route.action === 'addSessionFolders') added = [...added, ...(payload.folders ?? [])]
      if (route.action === 'environment') {
        const folders = [ALPHA, BETA].map(path => ({ path, instructionFile: 'AGENTS.md', instructionExists: true }))
        return { name: 'alpha dev', folders, env: {} }
      }
      return route.action === 'writeEnvironment' ? { id: 'a1' } : { ok: true }
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  const controls: ProjectFolderControls = {
    templateType: options.templateType ?? (options.ownWorkspaceRoot ? 'agent' : 'code'),
    canPick: true,
    projectRoot: options.root ?? ALPHA,
    ...(options.ownWorkspaceRoot ? { ownWorkspaceRoot: options.ownWorkspaceRoot } : {}),
    needsProjectFolder: false,
    locked: false,
    onSelectFolder: async (path, choice) => {
      calls.push(['select', path])
      if (choice?.notRecent) unrecorded.push(path)
      return options.opens !== false
    },
    onOpenFolder: () => void calls.push(['openFolder', null]),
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
  return { calls, unrecorded, bridge, bindElsewhere: (id: string) => void (bound = id) }
}

const chip = () => screen.getByRole('button', { name: /Project folder/ })
const openMenu = () => fireEvent.click(chip())
const openList = async (name: 'folders' | 'environments') => {
  openMenu()
  fireEvent.click(await screen.findByTestId(`folder-menu-${name}`))
}
/** The folder rows of the open Folders list: name, `✓` when checked, `•` when the main folder. */
const listed = () =>
  within(screen.getByTestId('folder-menu-list'))
    .getAllByTestId('folder-menu-item')
    .map(row => `${row.textContent}${row.getAttribute('aria-checked') === 'true' ? '✓' : ''}${within(row).queryByTestId('main-folder-dot') ? '•' : ''}`)

describe('the second menu and the chat template', () => {
  const hover = (el: Element) => fireEvent.pointerOver(el, { pointerType: 'mouse' })

  it('hovering Folders or Environments opens its list, hovering a row above closes it', async () => {
    rig()
    openMenu()
    hover(await screen.findByTestId('folder-menu-environments'))
    expect(screen.getByTestId('environment-menu-list')).toBeTruthy()
    hover(screen.getByTestId('folder-menu-folders'))
    expect(screen.queryByTestId('environment-menu-list')).toBeNull()
    expect(screen.getByTestId('folder-menu-list')).toBeTruthy()
    hover(screen.getByTestId('folder-menu-latest').firstElementChild!)
    expect(screen.queryByTestId('folder-menu-list')).toBeNull()
  })

  it('a touch on the row does not open the list before the press', async () => {
    rig()
    openMenu()
    fireEvent.pointerOver(await screen.findByTestId('folder-menu-environments'), { pointerType: 'touch' })
    expect(screen.queryByTestId('environment-menu-list')).toBeNull()
  })

  it('hovering Folders opens its list without stealing focus; a click focuses the search box', async () => {
    rig()
    openMenu()
    const row = await screen.findByTestId('folder-menu-folders')
    hover(row)
    const search = within(screen.getByTestId('folder-menu-list')).getByRole('searchbox')
    expect(search).not.toBe(document.activeElement)
    fireEvent.click(row)
    expect(search).toBe(document.activeElement)
  })

  it('a chat session has no folder chip', () => {
    rig({ templateType: 'chat' })
    expect(screen.queryByRole('button', { name: /Project folder/ })).toBeNull()
  })
})

describe('saved environments in the folder menu', () => {
  it('one in another folder moves the session there first, then binds it', async () => {
    const { calls, unrecorded } = rig()
    openMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'beta prod' }))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(unrecorded, 'the environment is recent, not its folder').toEqual([BETA])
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
    fireEvent.click(await screen.findByTestId('folder-menu-folders'))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /^alpha/ }))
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
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'gamma' }))
    await waitFor(() => expect(calls).toEqual([['select', GAMMA]]))
    await Promise.resolve()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('New environment starts from the current folder, and the saved one is used', async () => {
    const { calls } = rig()
    await openList('environments')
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
    await openList('environments')
    fireEvent.click(await screen.findByTestId('environment-menu-new'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove folder' }))
    expect(screen.getByTestId('session-environment-save').hasAttribute('disabled')).toBe(true)
  })

  it('editing one this session does not use leaves the session alone', async () => {
    const { calls } = rig()
    await openList('environments')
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
    fireEvent.click(screen.getByTestId('folder-menu-environments'))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit alpha dev' }))
    await screen.findByTestId('session-environment-folder')
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(calls.at(-1)).toEqual(['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }]))
  })

  it('editing one while its pick is still being applied copies it in again', async () => {
    let release = () => {}
    const { calls } = rig({ binds: new Promise<void>(resolve => (release = resolve)) })
    openMenu()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'alpha dev' }))
    await openList('environments')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit alpha dev' }))
    await screen.findByTestId('session-environment-folder')
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(calls.map(([action]) => action)).toContain('writeEnvironment'))
    release()
    await waitFor(() => expect(calls.filter(([action]) => action === 'bindSessionEnvironment')).toHaveLength(2))
    expect(calls.at(-1)).toEqual(['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }])
  })

  it('a press on the one the session uses closes the menu, also when it is no longer saved', async () => {
    const { calls, bindElsewhere } = rig()
    bindElsewhere('deleted')
    openMenu()
    const used = await waitFor(() => screen.getByRole('menuitemradio', { name: 'alpha dev', checked: true }))
    fireEvent.click(used)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(calls).toEqual([])
  })

  it('the menu checks what the session uses when it opens, also a copy made after the chip first read', async () => {
    const { bindElsewhere } = rig()
    await waitFor(() => expect(screen.getByRole('button', { name: /Project folder/ }).textContent).toBe('alpha'))
    bindElsewhere('a1')
    openMenu()
    await waitFor(() =>
      expect(screen.getByRole('menuitemradio', { name: 'alpha dev' }).getAttribute('aria-checked')).toBe('true'),
    )
    expect(screen.queryByRole('menuitemcheckbox', { name: /^alpha/ })).toBeNull()
    expect(within(chip()).queryByTestId('place-icon-environment')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Project folder/ }).textContent).toBe('alpha dev')
  })

  it('a plain folder is bound as no environment, the choice the next launch starts from', async () => {
    resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined))
    getWorkspaceStore().addRecentFolder(GAMMA)
    const { calls } = rig()
    openMenu()
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'gamma' }))
    await waitFor(() =>
      expect(calls).toEqual([['select', GAMMA], ['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]]),
    )
  })

  it("offers the type's own workspace first in the Folders list, never as a recent folder", async () => {
    resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined))
    getWorkspaceStore().addRecentFolder(OWN)
    const { calls } = rig({ ownWorkspaceRoot: OWN })
    openMenu()
    expect(screen.queryByRole('menuitemcheckbox', { name: /agent|Default workspace/ })).toBeNull()
    fireEvent.click(screen.getByTestId('folder-menu-folders'))
    expect(listed()[0]).toBe('Default workspace')
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Default workspace' }))
    await waitFor(() =>
      expect(calls).toEqual([['select', OWN], ['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]]),
    )
    cleanup()
    rig({ ownWorkspaceRoot: OWN, root: OWN })
    openMenu()
    expect(screen.getByRole('menuitemcheckbox', { name: /^Default workspace/ }).getAttribute('aria-checked')).toBe('true')
  })

  it('a control page, such as a remote one, is offered the environments', async () => {
    const { bridge } = rig({ scope: 'control' })
    openMenu()
    expect(screen.queryByTestId('folder-menu-environments')).not.toBeNull()
    await waitFor(() => expect(bridge.request).toHaveBeenCalled())
  })

  it('an observe page is offered none and asks for none', () => {
    const { bridge } = rig({ scope: 'observe' })
    openMenu()
    expect(screen.queryByTestId('folder-menu-environments')).toBeNull()
    expect(bridge.request).not.toHaveBeenCalled()
  })
})

describe('several folders before the first message', () => {
  it('+ adds a folder and keeps the main one; − takes it out again; the menu stays open', async () => {
    const { calls } = rig()
    await openList('folders')
    await waitFor(() => expect(listed()).toEqual(['alpha✓•', 'beta']))
    expect(within(chip()).queryByTestId('place-icon-folder')).not.toBeNull()
    expect(screen.queryByTestId('folder-menu-drop'), 'the last folder stays').toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add beta' }))
    expect(listed()).toEqual(['alpha✓•', 'beta✓'])
    await waitFor(() =>
      expect(calls).toEqual([['bindSessionEnvironment', { sessionId: 's1', environmentId: null, folders: [BETA] }]]),
    )
    expect(chip().textContent).toBe('alpha +1')
    expect(chip().getAttribute('title')).toBe(`${ALPHA}\n${BETA}`)
    fireEvent.click(screen.getByRole('button', { name: 'Remove beta from this session' }))
    expect(listed()).toEqual(['alpha✓•', 'beta'])
    await waitFor(() => expect(calls.at(-1)).toEqual(['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]))
  })

  it('a message waits until an added folder is the session\'s', async () => {
    let release = () => {}
    rig({ binds: new Promise<void>(resolve => (release = resolve)) })
    await openList('folders')
    fireEvent.click(await screen.findByRole('button', { name: 'Add beta' }))
    let settled = false
    const waiting = Promise.resolve(placeSettled('s1')).then(() => (settled = true))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(chip().textContent).toBe('alpha +1')
    expect(settled).toBe(false)
    release()
    await waiting
  })

  it('removing the main folder makes the next one main', async () => {
    const { calls } = rig()
    await openList('folders')
    fireEvent.click(await screen.findByRole('button', { name: 'Add beta' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Remove alpha from this session' }))
    expect(listed()).toEqual(['alpha', 'beta✓•'])
    await waitFor(() =>
      expect(calls.slice(1)).toEqual([['select', BETA], ['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]]),
    )
  })

  it('taking out a folder of an environment leaves the environment', async () => {
    const { calls } = rig({ bound: true })
    await waitFor(() => expect(chip().textContent).toBe('alpha dev'))
    await openList('folders')
    expect(listed()).toEqual(['alpha✓•', 'beta✓'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove beta from this session' }))
    expect(chip().textContent).toBe('alpha')
    expect(screen.getByRole('menuitemradio', { name: 'alpha dev' }).getAttribute('aria-checked')).toBe('false')
    await waitFor(() => expect(calls).toEqual([['bindSessionEnvironment', { sessionId: 's1', environmentId: null }]]))
  })

  it('a folder added to a chosen environment is the session\'s alone, and goes again without leaving it', async () => {
    getWorkspaceStore().addRecentFolder(GAMMA)
    const { calls } = rig({ bound: true })
    await waitFor(() => expect(chip().textContent).toBe('alpha dev'))
    await openList('folders')
    fireEvent.click(await screen.findByRole('button', { name: 'Add gamma' }))
    await waitFor(() => expect(calls).toEqual([['addSessionFolders', { sessionId: 's1', folders: [GAMMA] }]]))
    expect(chip().textContent).toBe('alpha dev')
    await waitFor(() => expect(listed()).toEqual(['gamma✓', 'alpha✓•', 'beta✓']))
    fireEvent.click(screen.getByRole('button', { name: 'Remove gamma from this session' }))
    await waitFor(() => expect(calls.slice(1)).toEqual([['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }]]))
    expect(chip().textContent).toBe('alpha dev')
  })

  it('adding or taking out a session folder before the environments are listed keeps the environment', async () => {
    getWorkspaceStore().addRecentFolder(GAMMA)
    let release = () => {}
    const { calls } = rig({ bound: true, lists: new Promise<void>(resolve => (release = resolve)) })
    await waitFor(() => expect(chip().textContent).toBe('alpha dev'))
    await openList('folders')
    fireEvent.click(await screen.findByRole('button', { name: 'Add gamma' }))
    await waitFor(() => expect(calls).toEqual([['addSessionFolders', { sessionId: 's1', folders: [GAMMA] }]]))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove gamma from this session' }))
    expect(placeSettled('s1'), 'a message waits for the removal').not.toBeNull()
    release()
    await waitFor(() => expect(calls.slice(1)).toEqual([['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }]]))
    expect(chip().textContent).toBe('alpha dev')
  })

  it('a message waits until a folder taken out is out', async () => {
    let release = () => {}
    const { calls } = rig({ bound: true, binds: new Promise<void>(resolve => (release = resolve)) })
    await waitFor(() => expect(chip().textContent).toBe('alpha dev'))
    await openList('folders')
    await waitFor(() => expect(listed()).toEqual(['alpha✓•', 'beta✓']))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove beta from this session' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    let settled = false
    const waiting = Promise.resolve(placeSettled('s1')).then(() => (settled = true))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(settled).toBe(false)
    release()
    await waiting
    expect(placeSettled('s1')).toBeNull()
  })

  it('editing the chosen environment keeps the folders this session added', async () => {
    getWorkspaceStore().addRecentFolder(GAMMA)
    const { calls } = rig({ bound: true })
    await waitFor(() => expect(chip().textContent).toBe('alpha dev'))
    await openList('folders')
    fireEvent.click(await screen.findByRole('button', { name: 'Add gamma' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    fireEvent.click(chip())
    await openList('environments')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit alpha dev' }))
    await screen.findByTestId('session-environment-folder')
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() =>
      expect(calls.slice(-2)).toEqual([
        ['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }],
        ['addSessionFolders', { sessionId: 's1', folders: [GAMMA] }],
      ]),
    )
  })

  it('a set of folders can be saved as an environment, which the session then uses', async () => {
    const { calls } = rig()
    await openList('folders')
    fireEvent.click(await screen.findByRole('button', { name: 'Add beta' }))
    fireEvent.click(screen.getByTestId('folder-menu-environments'))
    fireEvent.click(await screen.findByTestId('environment-menu-save-as'))
    const save = await screen.findByTestId('session-environment-save')
    await waitFor(() => expect(save.hasAttribute('disabled')).toBe(false))
    fireEvent.click(save)
    await waitFor(() => expect(calls.at(-1)).toEqual(['bindSessionEnvironment', { sessionId: 's1', environmentId: 'a1' }]))
    expect(calls).toContainEqual(['writeEnvironment', { name: '', env: {}, folders: [ALPHA, BETA] }])
  })

  it('the + of Open folder adds the picked folder', async () => {
    const { calls } = rig()
    openMenu()
    await screen.findByRole('menuitemradio', { name: 'alpha dev' })
    fireEvent.click(screen.getByTestId('folder-menu-open-add'))
    await waitFor(() =>
      expect(calls).toEqual([['bindSessionEnvironment', { sessionId: 's1', environmentId: null, folders: [BETA] }]]),
    )
    expect(chip().textContent).toBe('alpha +1')
    expect(getWorkspaceStore().getState().recentFolders.map(folder => folder.path)).toEqual([BETA])
  })

  it('a folder added from the list is recent once the menu closes, and the rows stay in place until then', async () => {
    getWorkspaceStore().addRecentFolder(BETA)
    getWorkspaceStore().addRecentFolder(GAMMA)
    const { calls } = rig()
    const recent = () => getWorkspaceStore().getState().recentFolders.map(folder => folder.path)
    await openList('folders')
    await waitFor(() => expect(listed()).toEqual(['gamma', 'beta', 'alpha✓•']))
    fireEvent.click(screen.getByRole('button', { name: 'Add beta' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(listed()).toEqual(['gamma', 'beta✓', 'alpha✓•'])
    expect(recent()).toEqual([GAMMA, BETA])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(recent()).toEqual([BETA, GAMMA])
  })

  it('× takes a recent folder or environment off the list and changes nothing else', async () => {
    getWorkspaceStore().addRecentFolder(GAMMA)
    const { calls } = rig()
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove alpha dev from recent' }))
    await waitFor(() => expect(calls).toEqual([['forgetEnvironmentUse', { id: 'a1' }]]))
    fireEvent.click(screen.getByRole('button', { name: 'Remove gamma from recent' }))
    expect(getWorkspaceStore().getState().recentFolders).toEqual([])
    expect(calls).toHaveLength(1)
  })
})
