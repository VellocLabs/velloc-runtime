// @vitest-environment happy-dom
/**
 * The session rail's Environment card (F-9): drawn only once the first
 * message is sent, folded by default, what it shows, the Edit environment
 * dialog, and the composer's folder chip once the session has started. The rail draws no
 * Context card: the window's breakdown lives in the composer context popover.
 */
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { SessionCardStack, SessionCardsPopoverContext } from '@/components/assistant-ui/session-card-stack'
import { SessionRailContext, type SessionRail } from '@/components/assistant-ui/session-rail-context'
import { ProjectFolderContext, type ProjectFolderControls } from '@/components/assistant-ui/thread-contexts'
import { CurrentProjectFolderChip } from '@/components/assistant-ui/project-folder-chip'
import { TokenUsageProvider, type TokenUsageContextValue } from '@/browser/webview/TokenUsageIndicator'
import type { ContextPanelFigures } from '@/engine/contextPanel'
import { SettingsBridgeContext, type NexusSettingsBridge } from '@/browser/webview/nexusSettingsBridge'
import type { MemoryBridgeActionMap } from '@/browser/bridge/protocol'
import type { RuntimeConnection } from '@/browser/runtimeClient/RuntimeConnection'
import { RuntimeCapabilitiesContext, type CapabilityQuery } from '@/browser/webview/useCan'
import { advertsForScope, queryFor } from './_helpers/capabilityQuery'

const memoryStorage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => memoryStorage.get(k) ?? null,
  setItem: (k: string, v: string) => void memoryStorage.set(k, String(v)),
  removeItem: (k: string) => void memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
})

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const FIGURES: ContextPanelFigures = {
  windowTokens: 400_000,
  modelWindowTokens: 400_000,
  autoThresholdTokens: 367_000,
  usedTokens: 97_000,
  rows: [
    { category: 'mcpTools', tokens: 22_000 },
    { category: 'systemTools', tokens: 21_000 },
    { category: 'messages', tokens: 20_000 },
    { category: 'memoryFiles', tokens: 12_000 },
    { category: 'systemPrompt', tokens: 10_000 },
    { category: 'skills', tokens: 8_000 },
    { category: 'mcpInstructions', tokens: 4_000 },
  ],
  freeTokens: 303_000,
  deferredMcpTokens: 168_000,
  deferredSystemTokens: 22_000,
  mcpTools: [{ name: 'mcp__docs__search', serverName: 'docs', tokens: 1_000 }],
  deferredMcpTools: [{ name: 'mcp__docs__fetch', serverName: 'docs', tokens: 300 }],
  memoryFiles: [{ path: '/work/AGENTS.md', tokens: 500 }, { path: '/home/u/.velloc/AGENTS.md', tokens: 300 }],
  skills: [{ name: 'review', tokens: 20 }],
}

const FOLDER: ProjectFolderControls = {
  templateType: 'code',
  canPick: true,
  projectRoot: 'D:\\work\\velloc',
  branch: 'main',
  needsProjectFolder: false,
  locked: false,
  onSelectFolder: () => {},
  onRevealFolder: () => {},
}

function tree(
  rail: Partial<SessionRail>,
  usage: Partial<TokenUsageContextValue> = {},
  folder = FOLDER,
  bridge: NexusSettingsBridge | null = null,
  capabilities?: CapabilityQuery,
): ReactNode {
  const value: SessionRail = { sessionId: 's1', started: true, refreshKey: '1', projectRoot: folder.projectRoot, branch: folder.branch, ...rail }
  const stack = createElement(
    SessionCardsPopoverContext.Provider,
    { value: { docked: true, open: false, onClose: () => {} } },
    createElement(TokenUsageProvider, {
      value: { messages: [], liveEvents: [], modelId: 'model-a', isStreaming: false, ...usage },
      children: createElement(
        ProjectFolderContext.Provider,
        { value: folder },
        createElement(SessionRailContext.Provider, { value }, createElement(SessionCardStack, { history: null })),
      ),
    }),
  )
  const withBridge = createElement(SettingsBridgeContext.Provider, { value: bridge }, stack)
  return capabilities
    ? createElement(RuntimeCapabilitiesContext.Provider, { value: capabilities }, withBridge)
    : withBridge
}

const unfold = (id: string) => fireEvent.click(screen.getByTestId(`session-card-${id}-header`))

type Environment = MemoryBridgeActionMap['sessionEnvironment']['result']

const ENVIRONMENT: Environment = {
  projectRoot: 'D:\\work\\velloc',
  environmentId: 'e1',
  name: 'velloc-bootstrap',
  folders: [
    { path: 'D:\\work\\velloc', instructionFile: 'AGENTS.md', instructionExists: true },
    { path: 'D:\\work\\docs', instructionFile: 'AGENTS.md', instructionExists: false },
  ],
  memoryCount: 3,
  env: { API_BASE: 'http://localhost:8080' },
}

/** `saved`: the stored environment, when it differs from the session's copy. */
function environmentBridge(
  environment: Environment = ENVIRONMENT,
  { saved = environment, names = [], instructions = true }: { saved?: Environment; names?: string[]; instructions?: boolean } = {},
) {
  const writes: unknown[] = []
  const files = { instructions }
  const bridge = {
    request: vi.fn(async (route: { capability: string; action: string }, payload: unknown) => {
      if (route.action === 'sessionEnvironment') return environment
      if (route.action === 'sessionEnvironmentName') {
        return { name: environment.name, environmentId: environment.environmentId, folders: environment.folders.slice(1).map(folder => folder.path) }
      }
      if (route.action === 'environment') return { name: saved.name, folders: saved.folders, env: saved.env }
      if (route.action === 'environments') return { environments: names.map(name => ({ id: name, name, cwd: '', lastUsedAt: 0 })) }
      if (route.action === 'projectInstructions') {
        return { path: 'D:\\work\\velloc\\AGENTS.md', realPath: null, content: '', exists: files.instructions, readable: true, linked: false }
      }
      if (route.action === 'writeSessionEnvironment') {
        const { name, env, folders } = payload as { name: string; env: Record<string, string>; folders: string[] }
        const [main] = environment.folders
        environment = {
          ...environment, environmentId: 'e1', name, env,
          folders: [main!, ...folders.map(path => ({ path, instructionFile: 'AGENTS.md', instructionExists: false }))],
        }
        return { ok: true }
      }
      if (route.action === 'writeEnvironment') {
        writes.push(payload)
        return { id: 'e1' }
      }
      return {}
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  return { bridge, writes, files }
}

/** The requests that change what a session runs with. */
const sessionWrites = (bridge: NexusSettingsBridge) =>
  vi.mocked(bridge.request).mock.calls
    .map(([route]) => (route as { action: string }).action)
    .filter(action => ['bindSessionEnvironment', 'addSessionFolders', 'writeSessionEnvironment'].includes(action))

const UNSAVED: Environment = { ...ENVIRONMENT, environmentId: null, name: null, env: { KEPT: '1' } }

describe('the Environment card', () => {
  it('appears only once the first message is sent; no Context card is drawn', () => {
    render(tree({ started: false, loadContextPanel: async () => FIGURES }))
    expect(screen.queryByTestId('session-card-environment')).toBeNull()
    cleanup()
    render(tree({ loadContextPanel: async () => FIGURES }))
    expect(screen.getByTestId('session-card-environment')).toBeTruthy()
    expect(screen.queryByTestId('session-card-context')).toBeNull()
  })

  it('a chat session never draws it', () => {
    render(tree({}, {}, { ...FOLDER, templateType: 'chat' }))
    expect(screen.queryByTestId('session-card-environment')).toBeNull()
  })


  it('starts folded to its name', () => {
    render(tree({ loadContextPanel: async () => FIGURES }))
    expect(screen.queryByTestId('session-card-environment-rows')).toBeNull()
    expect(screen.getByTestId('session-card-environment-summary').textContent).toBe('velloc')
  })

  it('a saved environment name replaces the folder name', async () => {
    const { bridge } = environmentBridge()
    render(tree({}, {}, FOLDER, bridge))
    await waitFor(() => expect(screen.getByTestId('session-card-environment-summary').textContent).toBe('velloc-bootstrap'))
  })

  it('Environment lists the computer, the project with its path, the branch, instructions and memory', () => {
    const reveal = vi.fn()
    render(tree({}, {}, { ...FOLDER, onRevealFolder: reveal }))
    unfold('environment')
    expect(screen.getByTestId('session-env-host').textContent).toBe('velloc· This computer')
    expect(screen.getByTestId('session-env-folder').textContent).toBe('velloc· D:\\work\\velloc')
    expect(screen.getByTestId('session-env-branch').textContent).toBe('main')
    expect(screen.getByTestId('session-env-instructions').textContent).toBe('Instructions')
    expect(screen.getByTestId('session-env-memory').textContent).toBe('Memory')
    // Remote access is switched from the top bar, not here.
    expect(screen.queryByTestId('session-env-remote')).toBeNull()
    expect(screen.getByTestId('session-env-folder').getAttribute('data-path')).toBe('D:\\work\\velloc')
    expect(screen.getByTestId('session-env-copy-path').getAttribute('aria-label')).toBe('Copy path')
    fireEvent.click(screen.getByTestId('session-env-folder'))
    expect(reveal).toHaveBeenCalledWith('D:\\work\\velloc')
  })

  it('Environment folds again to the project name', () => {
    render(tree({}))
    unfold('environment')
    expect(screen.getByTestId('session-card-environment-rows')).toBeTruthy()
    unfold('environment')
    expect(screen.queryByTestId('session-card-environment-rows')).toBeNull()
    expect(screen.getByTestId('session-card-environment-summary').textContent).toBe('velloc')
  })

  it('the gear opens Edit environment: name, folders with their instruction file, the branch, memory and variables', async () => {
    const { bridge } = environmentBridge()
    render(tree({ openSettings: vi.fn() }, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    const name = (await screen.findByTestId('session-environment-name')) as HTMLInputElement
    await waitFor(() => expect(name.value).toBe('velloc-bootstrap'))
    expect(screen.getByTestId('session-environment-folder').textContent).toBe('vellocAGENTS.mdmaincurrent')
    expect(screen.getByTestId('session-environment-added-folder').textContent).toBe('docsAGENTS.md')
    expect(screen.getByTestId('session-environment-memory').textContent).toBe('Memory3 notes')
    expect(screen.getByTestId('session-environment-variables').textContent).toBe('Environment variables1 variable')
  })

  it('a page without the environment grant keeps the settings link and reads no name', async () => {
    const { bridge } = environmentBridge()
    const openSettings = vi.fn()
    const scoped: CapabilityQuery = { can: cap => cap !== 'memory' }
    render(tree({ openSettings }, {}, FOLDER, bridge, scoped))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    expect(openSettings).toHaveBeenCalledWith('general')
    expect(screen.queryByTestId('session-environment-dialog')).toBeNull()
    expect(bridge.request).not.toHaveBeenCalled()
  })

  it('without the folder picker grant Add says to use the desktop and changes no folder', async () => {
    const { bridge } = environmentBridge()
    const pickFolder = vi.fn(async () => 'D:\\x')
    const runtimeConnection = async () => ({ request: vi.fn(), subscribe: () => () => {} }) as unknown as RuntimeConnection
    const noPicker: CapabilityQuery = { can: (cap, act) => !(cap === 'ui' && act === 'pickProjectFolder') }
    render(tree({ openSettings: vi.fn(), pickFolder, runtimeConnection }, {}, FOLDER, bridge, noPicker))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    await screen.findByTestId('session-environment-folder')
    fireEvent.click(screen.getByTestId('session-environment-add-folder'))
    expect((await screen.findByTestId('desktop-folder-notice')).textContent).toContain('To add one to a session')
    expect(pickFolder).not.toHaveBeenCalled()
    expect(screen.getAllByTestId('session-environment-added-folder')).toHaveLength(1)
    expect(document.querySelector('[aria-label="Remove folder"]')).toBeNull()
    fireEvent.keyDown(screen.getByTestId('desktop-folder-notice'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('desktop-folder-notice')).toBeNull())
    expect(screen.getByTestId('session-environment-dialog')).toBeTruthy()
  })

  it('a page still waiting for its grant does not read the name', () => {
    const { bridge } = environmentBridge()
    render(tree({ openSettings: vi.fn() }, {}, FOLDER, bridge, { can: () => true, pending: true }))
    expect(bridge.request).not.toHaveBeenCalled()
  })

  it('a failed read says so and keeps Save disabled; reopening reads again', async () => {
    let fail = true
    const bridge = {
      request: vi.fn(async (route: { action: string }) => {
        if (route.action === 'sessionEnvironmentName') return { name: null, environmentId: 'e1' }
        if (fail) throw new Error('unreadable')
        return ENVIRONMENT
      }),
      subscribeEvents: () => () => {},
    } as unknown as NexusSettingsBridge
    render(tree({ openSettings: vi.fn() }, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    await waitFor(() => expect(screen.getByTestId('session-environment-error').textContent).toBe('Could not read the environment.'))
    expect(screen.getByTestId('session-environment-save').hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    fail = false
    fireEvent.click(screen.getByTestId('session-env-settings'))
    await waitFor(() => expect((screen.getByTestId('session-environment-name') as HTMLInputElement).value).toBe('velloc-bootstrap'))
    expect(screen.queryByTestId('session-environment-error')).toBeNull()
  })

  it('with no bridge the gear still opens the settings page', () => {
    const openSettings = vi.fn()
    render(tree({ openSettings }))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    expect(openSettings).toHaveBeenCalledWith('general')
  })

  it('Save writes the name, the checked variables and the folders to the saved environment only', async () => {
    const { bridge, writes } = environmentBridge({ ...ENVIRONMENT, env: {} })
    const pickFolder = vi.fn(async () => 'D:\\work\\tools')
    render(tree({ pickFolder }, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    const name = (await screen.findByTestId('session-environment-name')) as HTMLInputElement
    await waitFor(() => expect(name.value).toBe('velloc-bootstrap'))
    fireEvent.change(name, { target: { value: 'main env' } })
    fireEvent.click(screen.getByTestId('session-environment-add-folder'))
    await waitFor(() => expect(screen.getAllByTestId('session-environment-added-folder')).toHaveLength(2))
    fireEvent.click(screen.getAllByTestId('session-environment-added-folder')[0]!.querySelector('button')!)
    fireEvent.click(screen.getByTestId('session-environment-variables'))
    fireEvent.click(screen.getByTestId('session-environment-add-var'))
    const [key, value] = Array.from(screen.getByTestId('session-environment-var-row').querySelectorAll('input'))
    fireEvent.change(key!, { target: { value: '1BAD' } })
    expect(screen.getByTestId('session-environment-save').hasAttribute('disabled')).toBe(true)
    fireEvent.change(key!, { target: { value: 'API_BASE' } })
    fireEvent.change(value!, { target: { value: 'http://localhost:8080' } })
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    expect(writes).toEqual([
      { id: 'e1', name: 'main env', env: { API_BASE: 'http://localhost:8080' }, folders: ['D:\\work\\velloc', 'D:\\work\\tools'] },
    ])
    expect(sessionWrites(bridge)).toEqual([])
  })

  it('the gear shows what is saved, not the folders this session added', async () => {
    const { bridge } = environmentBridge(ENVIRONMENT, { saved: { ...ENVIRONMENT, folders: ENVIRONMENT.folders.slice(0, 1) } })
    render(tree({}, {}, FOLDER, bridge))
    unfold('environment')
    expect((await screen.findByTestId('session-env-folder-extra')).getAttribute('data-path')).toBe('D:\\work\\docs')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    await screen.findByTestId('session-environment-folder')
    expect(screen.queryByTestId('session-environment-added-folder')).toBeNull()
  })

  it('shows the project\'s branch and memory only while the saved main folder is the session\'s', async () => {
    const { bridge } = environmentBridge(ENVIRONMENT, { saved: { ...ENVIRONMENT, folders: ENVIRONMENT.folders.slice(1) } })
    render(tree({ branch: 'main' }, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(await screen.findByTestId('session-env-settings'))
    expect((await screen.findByTestId('session-environment-folder')).textContent).toContain('docs')
    expect(screen.queryByTestId('session-environment-branch')).toBeNull()
    expect(screen.queryByTestId('session-environment-memory')).toBeNull()
  })

  it('a new environment is named after the main folder, not after a deleted one', async () => {
    const { bridge } = environmentBridge({ ...UNSAVED, name: 'deleted env' })
    render(tree({}, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(await screen.findByTestId('session-env-save'))
    const name = (await screen.findByTestId('session-environment-name')) as HTMLInputElement
    await waitFor(() => expect(name.value).toBe('velloc'))
  })

  it('a session with no saved environment offers Save, which makes one the session then uses', async () => {
    const { bridge, writes } = environmentBridge(UNSAVED, { names: ['velloc'] })
    render(tree({}, {}, FOLDER, bridge))
    unfold('environment')
    const save = await screen.findByTestId('session-env-save')
    expect(screen.queryByTestId('session-env-settings')).toBeNull()
    fireEvent.click(save)
    const name = (await screen.findByTestId('session-environment-name')) as HTMLInputElement
    await waitFor(() => expect(name.value, 'the folder name is taken').toBe('velloc (2)'))
    expect(writes, 'nothing is saved before Save').toEqual([])
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    expect(writes).toEqual([{ id: 'e1', name: 'velloc (2)', env: { KEPT: '1' }, folders: ['D:\\work\\velloc', 'D:\\work\\docs'] }])
    expect(await screen.findByTestId('session-env-settings'), 'a second press edits it').toBeTruthy()
    expect(screen.queryByTestId('session-env-save')).toBeNull()
    expect(screen.getByTestId('session-card-environment').textContent).toContain('velloc (2)')
  })

  it('what is changed in the dialog before Save goes to the new environment, not to the session', async () => {
    const { bridge, writes } = environmentBridge(UNSAVED)
    render(tree({ pickFolder: async () => 'D:\\work\\tools' }, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(await screen.findByTestId('session-env-save'))
    fireEvent.click(await screen.findByTestId('session-environment-add-folder'))
    await waitFor(() => expect(screen.getAllByTestId('session-environment-added-folder')).toHaveLength(2))
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    expect(writes).toMatchObject([{ id: 'e1', folders: ['D:\\work\\velloc', 'D:\\work\\docs', 'D:\\work\\tools'] }])
    const session = vi.mocked(bridge.request).mock.calls.find(([route]) => (route as { action: string }).action === 'writeSessionEnvironment')
    expect(session?.[1]).toEqual({ sessionId: 's1', name: 'velloc', env: { KEPT: '1' }, folders: ['D:\\work\\docs'] })
  })

  it('shows what the session uses also when the rest of a Save fails, and a retry makes no second one', async () => {
    const { bridge, writes } = environmentBridge(UNSAVED)
    const answer = vi.mocked(bridge.request).getMockImplementation()!
    let fail = true
    vi.mocked(bridge.request).mockImplementation((async (route: { action: string }, payload: unknown) => {
      if (route.action === 'writeEnvironment' && fail) throw new Error('refused')
      return answer(route as never, payload as never)
    }) as never)
    render(tree({}, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(await screen.findByTestId('session-env-save'))
    await screen.findByTestId('session-environment-folder')
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await screen.findByTestId('session-environment-error')
    await screen.findByTestId('session-env-settings')
    expect(screen.queryByTestId('session-env-save')).toBeNull()
    fail = false
    fireEvent.click(screen.getByTestId('session-environment-save'))
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    expect(writes).toMatchObject([{ id: 'e1', name: 'velloc' }])
  })

  it('lists the main folder, then the added ones, the rest behind Show more', async () => {
    const paths = ['velloc', 'a', 'b', 'c'].map(name => `D:\\work\\${name}`)
    const { bridge } = environmentBridge({
      ...ENVIRONMENT,
      folders: paths.map(path => ({ path, instructionFile: 'AGENTS.md', instructionExists: false })),
    })
    render(tree({}, {}, FOLDER, bridge))
    unfold('environment')
    const added = () => screen.queryAllByTestId('session-env-folder-extra').map(row => row.getAttribute('data-path'))
    const more = await screen.findByTestId('session-env-folders-more')
    expect(added()).toEqual(paths.slice(1, 3))
    fireEvent.click(more)
    expect(added()).toEqual(paths.slice(1))
    fireEvent.click(more)
    expect(added()).toEqual(paths.slice(1, 3))
  })

  it('Instructions offers Add while the project has no file, and drops it once there is one', async () => {
    const { bridge, files } = environmentBridge(ENVIRONMENT, { instructions: false })
    render(tree({}, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(await screen.findByTestId('session-env-instructions-add'))
    await screen.findByTestId('session-instructions-editor')
    files.instructions = true
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('session-instructions-dialog')).toBeNull())
    await waitFor(() => expect(screen.queryByTestId('session-env-instructions-add')).toBeNull())
  })

  it('Delete environment asks once more, then deletes the saved environment', async () => {
    const { bridge } = environmentBridge()
    render(tree({}, {}, FOLDER, bridge))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    fireEvent.click(await screen.findByTestId('session-environment-delete'))
    expect(bridge.request).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'deleteEnvironment' }), expect.anything())
    fireEvent.click(screen.getByTestId('session-environment-delete-confirm'))
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    expect(bridge.request).toHaveBeenCalledWith(expect.objectContaining({ action: 'deleteEnvironment' }), { id: 'e1' })
  })

})

function chipTree(
  folder: ProjectFolderControls,
  rail: Partial<SessionRail> = {},
  bridge: NexusSettingsBridge | null = null,
  capabilities?: CapabilityQuery,
): ReactNode {
  const value: SessionRail = { sessionId: 's1', started: folder.locked, refreshKey: '1', projectRoot: folder.projectRoot, branch: folder.branch, ...rail }
  const chip = createElement(
    SettingsBridgeContext.Provider,
    { value: bridge },
    createElement(
      ProjectFolderContext.Provider,
      { value: folder },
      createElement(SessionRailContext.Provider, { value }, createElement(CurrentProjectFolderChip)),
    ),
  )
  return capabilities ? createElement(RuntimeCapabilitiesContext.Provider, { value: capabilities }, chip) : chip
}

const STARTED: ProjectFolderControls = { ...FOLDER, locked: true }
const menuLabels = () =>
  Array.from(screen.getByRole('menu').querySelectorAll('[role="menuitem"], [role="menuitemradio"]')).map(el => el.textContent)

describe('the composer folder chip', () => {
  it('stays once the session has messages, with the folder and branch at the body text size', () => {
    render(chipTree(STARTED))
    const chip = screen.getByRole('button', { name: /velloc/ })
    expect(chip.className).toContain('text-body')
    expect(chip.className).not.toContain('text-caption')
    expect(screen.getByRole('button', { name: /main/ }).className).toContain('text-body')
  })

  it('a started session with no folder to show draws no chip', () => {
    render(chipTree({ ...STARTED, projectRoot: undefined }))
    expect(document.querySelector('.aui-project-folder-row')).toBeNull()
  })

  it('a save from the chip\'s dialog changes the saved environment and not the session', async () => {
    const { bridge, writes } = environmentBridge()
    render(chipTree(STARTED, {}, bridge))
    fireEvent.click(screen.getByRole('button', { name: /Project folder/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit environment' }))
    const name = (await screen.findByTestId('session-environment-name')) as HTMLInputElement
    await waitFor(() => expect(name.value).toBe('velloc-bootstrap'))
    fireEvent.change(name, { target: { value: 'renamed-env' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByTestId('session-environment-dialog')).toBeNull())
    expect(writes).toMatchObject([{ id: 'e1', name: 'renamed-env' }])
    expect(sessionWrites(bridge)).toEqual([])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a started session offers Edit environment, Show in Explorer, Copy path and Add folder, and no folder switch', () => {
    const { bridge } = environmentBridge()
    const runtimeConnection = async () => ({ request: vi.fn(), subscribe: () => () => {} }) as unknown as RuntimeConnection
    render(chipTree(STARTED, { pickFolder: vi.fn(async () => null), runtimeConnection }, bridge))
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    expect(menuLabels()).toEqual(['Edit environment', 'Show in Explorer', 'Copy path', 'Add folder…'])
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('a started session without a bridge, a picker or the host grants keeps only Copy path', () => {
    render(chipTree(STARTED, { pickFolder: vi.fn(async () => null) }, null, queryFor(advertsForScope('observe'))))
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    expect(menuLabels()).toEqual(['Copy path'])
  })

  it('Edit environment opens the environment dialog from the composer', async () => {
    const { bridge } = environmentBridge()
    render(chipTree(STARTED, {}, bridge))
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit environment' }))
    const name = (await screen.findByTestId('session-environment-name')) as HTMLInputElement
    await waitFor(() => expect(name.value).toBe('velloc-bootstrap'))
  })

  it('Add folder adds the picked folder to the session at once', async () => {
    const { bridge } = environmentBridge()
    const pickFolder = vi.fn(async () => 'D:\\work\\tools')
    render(chipTree(STARTED, { pickFolder }, bridge))
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add folder…' }))
    await waitFor(() =>
      expect(bridge.request).toHaveBeenCalledWith(expect.objectContaining({ action: 'addSessionFolders' }), {
        sessionId: 's1',
        folders: ['D:\\work\\tools'],
      }),
    )
  })

  it('on a control grant Add folder says to use the desktop and adds nothing', async () => {
    const { bridge } = environmentBridge()
    const pickFolder = vi.fn(async () => 'D:\\work\\tools')
    render(chipTree(STARTED, { pickFolder }, bridge, queryFor(advertsForScope('control'))))
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add folder…' }))
    expect((await screen.findByTestId('desktop-folder-notice')).textContent).toContain('To add one to a session')
    expect(pickFolder).not.toHaveBeenCalled()
    expect(bridge.request).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'addSessionFolders' }), expect.anything())
  })

  it('the chip counts a folder added to a started session once it is added', async () => {
    const folders: string[] = []
    const request = vi.fn(async (route: { action: string }, payload: { folders?: string[] }) => {
      if (route.action === 'addSessionFolders') folders.push(...(payload.folders ?? []))
      return { name: null, environmentId: null, folders: [...folders] }
    })
    const reads = () => request.mock.calls.filter(([route, payload]) => route.action === 'sessionEnvironmentName' && !(payload as { early?: boolean })?.early).length
    const bridge = { request, subscribeEvents: () => () => {} } as unknown as NexusSettingsBridge
    let pick = (_path: string) => {}
    const pickFolder = vi.fn(() => new Promise<string | null>(resolve => (pick = resolve)))
    render(chipTree(STARTED, { pickFolder }, bridge))
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add folder…' }))
    // Read at the start, when the menu opened and when it closed: all before the pick.
    await waitFor(() => expect(reads()).toBe(3))
    pick('D:\\work\\tools')
    await waitFor(() => expect(screen.getByRole('button', { name: /velloc/ }).textContent).toMatch(/ \+1$/))
  })

  it('a cancelled pick adds nothing; a failed add says so', async () => {
    const request = vi.fn(async (route: { action: string }) => {
      if (route.action === 'addSessionFolders') throw new Error('refused')
      return { name: null, environmentId: null }
    })
    const bridge = { request, subscribeEvents: () => () => {} } as unknown as NexusSettingsBridge
    const pickFolder = vi.fn(async (): Promise<string | null> => null)
    render(chipTree(STARTED, { pickFolder }, bridge))
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add folder…' }))
    await waitFor(() => expect(pickFolder).toHaveBeenCalled())
    expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'addSessionFolders' }), expect.anything())
    pickFolder.mockResolvedValueOnce('D:\\work\\tools')
    fireEvent.click(screen.getByRole('button', { name: /velloc/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add folder…' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not add the folder.')
  })
})
