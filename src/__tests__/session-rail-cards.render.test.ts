// @vitest-environment happy-dom
/**
 * The session rail's Environment and Context cards (F-9): drawn only once the
 * first message is sent, folded by default, what each shows, the Edit
 * environment dialog, the auto-compact threshold picker, and the composer's
 * folder chip giving way to them.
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
  bufferTokens: 33_000,
  freeTokens: 270_000,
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
  name: 'velloc-bootstrap',
  folders: [
    { path: 'D:\\work\\velloc', instructionFile: 'AGENTS.md', instructionExists: true },
    { path: 'D:\\work\\docs', instructionFile: 'AGENTS.md', instructionExists: false },
  ],
  memoryCount: 3,
  env: { API_BASE: 'http://localhost:8080' },
}

function environmentBridge(environment: Environment = ENVIRONMENT) {
  const writes: unknown[] = []
  const bridge = {
    request: vi.fn(async (route: { capability: string; action: string }, payload: unknown) => {
      if (route.action === 'sessionEnvironment') return environment
      if (route.action === 'sessionEnvironmentName') return { name: environment.name }
      if (route.action === 'writeSessionEnvironment') {
        writes.push(payload)
        return { ok: true }
      }
      return {}
    }),
    subscribeEvents: () => () => {},
  } as unknown as NexusSettingsBridge
  return { bridge, writes }
}

describe('the Environment and Context cards', () => {
  it('appear only once the first message is sent', () => {
    render(tree({ started: false, loadContextPanel: async () => FIGURES }))
    expect(screen.queryByTestId('session-card-environment')).toBeNull()
    expect(screen.queryByTestId('session-card-context')).toBeNull()
    cleanup()
    render(tree({ loadContextPanel: async () => FIGURES }))
    expect(screen.getByTestId('session-card-environment')).toBeTruthy()
    expect(screen.getByTestId('session-card-context')).toBeTruthy()
  })

  it('both cards start folded: Environment to its name, Context to the share used and a bar', async () => {
    render(tree({ loadContextPanel: async () => FIGURES }))
    expect(screen.queryByTestId('session-card-environment-rows')).toBeNull()
    expect(screen.getByTestId('session-card-environment-summary').textContent).toBe('velloc')
    expect(screen.queryByTestId('session-card-context-body')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('session-context-summary').textContent).toBe('24%'))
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

  it('without the folder picker grant there is no Add', async () => {
    const { bridge } = environmentBridge()
    const pickFolder = vi.fn(async () => 'D:\\x')
    const runtimeConnection = async () => ({ request: vi.fn(), subscribe: () => () => {} }) as unknown as RuntimeConnection
    const noPicker: CapabilityQuery = { can: (cap, act) => !(cap === 'ui' && act === 'pickProjectFolder') }
    render(tree({ openSettings: vi.fn(), pickFolder, runtimeConnection }, {}, FOLDER, bridge, noPicker))
    unfold('environment')
    fireEvent.click(screen.getByTestId('session-env-settings'))
    await screen.findByTestId('session-environment-folder')
    expect(screen.queryByTestId('session-environment-add-folder')).toBeNull()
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
        if (route.action === 'sessionEnvironmentName') return { name: null }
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

  it('Save writes the name and the checked variables, and sends the folder changes to the session', async () => {
    const { bridge, writes } = environmentBridge({ ...ENVIRONMENT, env: {} })
    const request = vi.fn(async () => ({}))
    const runtimeConnection = async () => ({ request, subscribe: () => () => {} }) as unknown as RuntimeConnection
    const pickFolder = vi.fn(async () => 'D:\\work\\tools')
    render(tree({ runtimeConnection, pickFolder }, {}, FOLDER, bridge))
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
      { sessionId: 's1', name: 'main env', env: { API_BASE: 'http://localhost:8080' }, folders: ['D:\\work\\tools'] },
    ])
    expect(request).toHaveBeenCalledWith('session.applyPermissionUpdate', {
      sessionId: 's1',
      payload: { update: { type: 'addDirectories', directories: ['D:\\work\\tools'], destination: 'localSettings' } },
    })
    expect(request).toHaveBeenCalledWith('session.applyPermissionUpdate', {
      sessionId: 's1',
      payload: { update: { type: 'removeDirectories', directories: ['D:\\work\\docs'], destination: 'localSettings' } },
    })
  })

  it('Context shows the usage, each category with its share, the reserve and the deferred tools', async () => {
    render(tree({ loadContextPanel: async () => FIGURES }))
    unfold('context')
    await waitFor(() => expect(screen.getByTestId('session-context-used').textContent).toBe('24% used'))
    expect(screen.getByTestId('session-context-row-mcpTools').textContent).toBe('MCP tools22K5.5%')
    expect(screen.getByTestId('session-context-row-buffer').textContent).toBe('Auto-compact buffer33K8.3%')
    expect(screen.getByTestId('session-context-row-free').textContent).toBe('Free space270K67.5%')
    expect(screen.getByTestId('session-context-row-deferredMcp').textContent).toBe('MCP tools (deferred)168K—')
    const memory = screen.getByTestId('session-context-list-memory')
    expect(memory.textContent).toBe('Memory files2')
    fireEvent.click(memory.querySelector('button')!)
    expect(memory.textContent).toContain('AGENTS.md')
  })

  it('says when the session cannot be measured', async () => {
    render(tree({ loadContextPanel: async () => null }))
    unfold('context')
    await waitFor(() => expect(screen.getByTestId('session-card-context').textContent).toContain('Not available for this session'))
  })

  it('measures again when a turn ends', async () => {
    const load = vi.fn(async () => FIGURES)
    const { rerender } = render(tree({ loadContextPanel: load }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1))
    rerender(tree({ loadContextPanel: load, refreshKey: '2' }))
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  })

  it('the threshold picker offers Auto and the windows the model holds, and saves the choice', async () => {
    const choose = vi.fn()
    render(tree({ loadContextPanel: async () => FIGURES }, { onSetAutoCompactWindow: choose, autoCompact: { enabled: true, canSave: true } }))
    unfold('context')
    const trigger = await screen.findByTestId('session-context-threshold')
    expect(trigger.textContent).toBe('Auto (367K)')
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    const menu = await screen.findByTestId('session-context-threshold-menu')
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map(item => item.textContent)).toEqual([
      'Auto (367K)Recommended',
      '400K',
      '300K',
      '200K',
      '100K',
    ])
    fireEvent.click(screen.getByTestId('session-context-threshold-300000'))
    expect(choose).toHaveBeenCalledWith(300_000)
  })

  it('the threshold is read-only when another settings file sets it', async () => {
    render(tree({ loadContextPanel: async () => FIGURES }, { onSetAutoCompactWindow: vi.fn(), autoCompact: { enabled: true, canSave: true, lockedBy: 'policySettings' } }))
    unfold('context')
    expect((await screen.findByTestId('session-context-threshold')).hasAttribute('disabled')).toBe(true)
  })
})

describe('the composer folder chip', () => {
  it('is hidden once the session has messages; the rail shows the folder instead', () => {
    render(createElement(ProjectFolderContext.Provider, { value: FOLDER }, createElement(CurrentProjectFolderChip)))
    expect(document.querySelector('.aui-project-folder-row')).not.toBeNull()
    cleanup()
    render(createElement(ProjectFolderContext.Provider, { value: { ...FOLDER, locked: true } }, createElement(CurrentProjectFolderChip)))
    expect(document.querySelector('.aui-project-folder-row')).toBeNull()
  })
})
