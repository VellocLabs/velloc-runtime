// @vitest-environment happy-dom
/**
 * The card under the composer of a session that still needs something (F-17):
 * a model first, then a folder. Part of the page and never over it, bound to
 * its own session, and the place a refused send leads to.
 */
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const composer = vi.hoisted(() => ({
  text: '',
  attachments: [] as unknown[],
  getState: () => ({ text: composer.text, attachments: composer.attachments }),
  setText: (text: string) => { composer.text = text },
  subscribe: () => () => {},
}))
vi.mock('@assistant-ui/react', async original => ({
  ...(await original<typeof import('@assistant-ui/react')>()),
  useComposerRuntime: () => composer,
}))

import type { BrowserLlmCatalog } from '../browser/bridge/protocol/nexus_llm'
import {
  connectModelState, noteInvite, noteKeyRejected, resetConnectModelForTest, showModelStep,
} from '../browser/webview/connectModel'
import { noteSessionListRead } from '../browser/webview/firstSessions'
import {
  SessionSetupContext,
  resetGuidedSessionsForTest,
  setupSession,
  useSessionSetup,
  type FolderSetupStep,
  type ModelSetupStep,
  type SessionSetup,
} from '../browser/webview/sessionSetup'
import { newFolderMaker } from '../browser/webview/newFolderMaker'
import { wireError } from '../browser/runtimeProtocol'
import { SessionAreaVisibleContext } from '../browser/webview/sessionAreaVisibility'
import { RuntimeCapabilitiesContext } from '../browser/webview/useCan'
import { WorkspaceStore, resetWorkspaceStoreForTests } from '../browser/webview/workspaceStore'
import { SessionSetupCard } from '../components/assistant-ui/session-setup-card'

const remembered = vi.hoisted(() => ({
  values: null as null | { hidden: boolean },
  setHidden: vi.fn(async (_hidden: boolean) => {}),
}))
vi.mock('../browser/webview/gettingStarted', async original => ({
  ...(await original<typeof import('../browser/webview/gettingStarted')>()),
  useGettingStarted: () => ({ values: remembered.values, setHidden: remembered.setHidden }),
}))

const catalogOf = (...providers: string[]) => ({
  providers: providers.map(id => ({ id, label: `The ${id}`, enabled: true, models: [{ id: 'm', label: 'M', enabled: true }] })),
  ...(providers[0] ? { defaultSelection: { providerId: providers[0], modelId: 'm' } } : {}),
}) as unknown as BrowserLlmCatalog
const snapshot = {
  sessionId: 's1', needsProjectFolder: true, messageCount: 0, projectRoot: undefined as string | undefined,
  modelCatalog: catalogOf('acme'), modelCatalogLoadEnded: true, currentSelection: { providerId: 'acme', modelId: 'm' },
}
const bare = { ...snapshot, modelCatalog: catalogOf(), currentSelection: undefined }

function knowFolders(...paths: string[]) {
  // No storage and no connection: the store holds what it is told, locally.
  const store = new WorkspaceStore(() => undefined)
  for (const path of paths) store.addProject(path)
  // As the runtime's answer would.
  ;(store as unknown as { replace: (state: unknown) => void }).replace(store.getState())
  resetWorkspaceStoreForTests(store)
}

const card = (setup: SessionSetup | null, isForeground = true) =>
  createElement(
    'div',
    { className: 'aui-thread-root' },
    createElement('textarea', { 'data-testid': 'composer-input' }),
    createElement(
      SessionSetupContext.Provider,
      { value: setup },
      createElement(SessionSetupCard, { isForeground }),
    ),
  )
const shape = (patch: Partial<SessionSetup>): SessionSetup => ({
  model: { connected: 'Acme' }, view: 'steps', suggests: false, started: false, refused: null, hide: vi.fn(), show: vi.fn(), reveal: vi.fn(), ...patch,
})
const modelSetup = (step: Partial<ModelSetupStep> = {}, patch: Partial<SessionSetup> = {}): SessionSetup =>
  shape({ model: { connected: null, connect: vi.fn(), ...step }, ...patch })
const folderSetup = (step: Partial<FolderSetupStep> = {}, refusals = 0): SessionSetup => shape({
  folder: {
    isCode: true, bound: null, choice: 'none', pick: vi.fn(async () => false), select: vi.fn(async () => false),
    chatInstead: vi.fn(), ...step,
  },
  refused: refusals ? { step: 'folder', count: refusals } : null,
})
/** The card as a thread draws it for a new person, over the session's own snapshot. */
function Thread({ needsFolder = true, ...actions }: {
  needsFolder?: boolean
  onOpenProjectFolder?: () => Promise<boolean | void>
}) {
  const { setup } = useSessionSetup({
    snapshot: needsFolder ? bare : null,
    threadSessionId: 's1',
    sessions: [],
    isClosed: false,
    canAdoptDefault: true,
    onOpenProjectFolder: undefined,
    onSelectProjectFolder: undefined,
    onChatInstead: undefined,
    ...actions,
  })
  return card(setup)
}
const openButton = () => screen.getByTestId('session-setup-folder-open') as HTMLButtonElement

beforeEach(() => {
  composer.text = ''
  composer.attachments = []
  remembered.values = { hidden: false }
  remembered.setHidden.mockClear()
  knowFolders()
  noteSessionListRead(true)
})
afterEach(() => {
  cleanup()
  resetConnectModelForTest()
  resetGuidedSessionsForTest()
  resetWorkspaceStoreForTests(null)
  noteSessionListRead(undefined)
})

describe('setupSession', () => {
  it('names the session a thread shows, and none for another session\u2019s state', () => {
    expect(setupSession(snapshot, 's1')).toBe('s1')
    expect(setupSession(snapshot)).toBe('s1')
    expect(setupSession(snapshot, 's2')).toBeNull()
    expect(setupSession(null, 's1')).toBeNull()
  })
})

describe('useSessionSetup', () => {
  const inputs = () => ({
    snapshot: bare,
    threadSessionId: 's1',
    sessions: [{ sessionId: 's1', templateType: 'code' }] as never,
    isClosed: false,
    canAdoptDefault: true,
    openSettings: vi.fn(async () => {}),
    onOpenProjectFolder: vi.fn(),
    onSelectProjectFolder: vi.fn(async () => true),
    onChatInstead: vi.fn(),
  })

  it('binds every action to the thread\'s own session', async () => {
    const given = inputs()
    const { result } = renderHook(() => useSessionSetup(given))
    const folder = result.current.setup!.folder!
    expect(folder.isCode).toBe(true)
    await folder.pick!()
    await folder.select!('/work/api')
    expect(given.onOpenProjectFolder).toHaveBeenCalledWith('s1')
    expect(given.onSelectProjectFolder).toHaveBeenCalledWith('s1', '/work/api')
  })

  it('asks nothing of a closed session, nor where no folder can be given', () => {
    expect(renderHook(() => useSessionSetup({ ...inputs(), isClosed: true })).result.current.setup).toBeNull()
    const noFolder = { ...inputs(), onOpenProjectFolder: undefined, onSelectProjectFolder: undefined }
    expect(renderHook(() => useSessionSetup(noFolder)).result.current.setup?.folder).toBeUndefined()
  })

  it('counts refused sends, and forgets them when the person goes to a chat', () => {
    const given = inputs()
    const { result } = renderHook(() => useSessionSetup(given))
    expect(result.current.setup!.refused).toBeNull()
    act(() => result.current.refuseSend('folder'))
    act(() => result.current.refuseSend('folder'))
    expect(result.current.setup!.refused).toEqual({ step: 'folder', count: 2 })
    act(() => result.current.setup!.folder!.chatInstead!('hello'))
    expect(given.onChatInstead).toHaveBeenCalledWith('hello')
    expect(result.current.setup!.refused).toBeNull()
  })
})

describe('what a session still needs', () => {
  type Given = Parameters<typeof useSessionSetup>[0]
  const given = (patch: Partial<Given> = {}): Given => ({
    snapshot: bare,
    threadSessionId: 's1',
    sessions: [{ sessionId: 's1', templateType: 'code' }] as never,
    isClosed: false,
    canAdoptDefault: true,
    openSettings: vi.fn(async () => {}),
    onOpenProjectFolder: vi.fn(),
    ...patch,
  })
  const read = (patch?: Partial<Given>) => {
    const hook = renderHook((props: Given) => useSessionSetup(props), { initialProps: given(patch) })
    return { isStartKnown: () => hook.result.current.isStartKnown, setup: () => hook.result.current.setup, refuse: hook.result.current.refuseSend, now: (next: Partial<Given>) => hook.rerender(given(next)) }
  }

  it('is a model, then a folder, and each is shown as done until both are', () => {
    const { setup, now } = read()
    expect(setup()).toMatchObject({ view: 'steps', model: { connected: null }, folder: { bound: null } })
    now({ snapshot })
    expect(setup()).toMatchObject({ view: 'steps', model: { connected: 'The acme' }, folder: { bound: null } })
    now({ snapshot: { ...snapshot, needsProjectFolder: false, projectRoot: '/work/api' } })
    expect(setup()).toMatchObject({ view: 'ready' })
  })

  it('does not hand a folder out as new once the session works in it', async () => {
    const there = new Set<string>()
    const request = async (_route: string, { name }: { name: string }) => {
      if (there.has(name)) throw wireError('conflict', 'taken')
      there.add(name)
      return { path: `/work/${name}` }
    }
    const maker = newFolderMaker(async () => ({ request }) as never, undefined)
    await maker.make('/work', 'app')
    const { now } = read({ snapshot: { ...snapshot, uiReady: true, needsProjectFolder: false, projectRoot: '/work/app/' } })
    expect(await maker.make('/work', 'app'), 'the session is still opening').toEqual({ path: '/work/app' })
    now({ snapshot: { ...snapshot, needsProjectFolder: false, projectRoot: '/work/app/' } })
    expect(await maker.make('/work', 'app')).toEqual({ failed: 'taken' })
  })

  it('is a model alone in a chat', () => {
    const { setup } = read({ snapshot: { ...bare, needsProjectFolder: false } })
    expect(setup()!.view).toBe('steps')
    expect(setup()!.folder).toBeUndefined()
  })

  it('shows no steps to a person who has a model or a project folder, until a send is refused', () => {
    const sessions = [{ sessionId: 's1', templateType: 'code' }, { sessionId: 's0', templateType: 'code', messageCount: 3 }] as never
    const withModel = read({ snapshot, sessions })
    expect(withModel.setup()).toBeNull()
    act(() => withModel.refuse('folder'))
    expect(withModel.setup()).toMatchObject({ view: 'notice', refused: { step: 'folder', count: 1 } })
    withModel.now({ sessions, snapshot: { ...snapshot, needsProjectFolder: false, projectRoot: '/work/api' } })
    expect(withModel.setup()).toBeNull()
    cleanup()

    const inProject = [{ sessionId: 's1', templateType: 'code' }, { sessionId: 's0', projectRoot: '/work/old' }] as never
    expect(read({ sessions: inProject }).setup()).toBeNull()
    knowFolders('/work/api')
    const withFolder = read()
    expect(withFolder.setup()).toBeNull()
    act(() => withFolder.refuse('model'))
    expect(withFolder.setup()!.view).toBe('notice')
  })

  it('suggests how to start in a first session with a model, also while its folder is missing', () => {
    const first = read({ snapshot })
    expect(first.setup()).toMatchObject({ view: 'ready', suggests: true })
    act(() => first.refuse('folder'))
    expect(first.setup()).toMatchObject({ view: 'notice', suggests: true })
    first.now({ snapshot: { ...snapshot, messageCount: 1 } })
    expect(first.setup()?.suggests ?? false).toBe(false)
    cleanup()
    expect(read().setup()).toMatchObject({ view: 'steps', suggests: false })
  })

  it('knows what stands under the composer once the sessions and the models are read', () => {
    noteSessionListRead(undefined)
    const page = read({ snapshot: { ...snapshot, modelCatalog: null, modelCatalogLoadEnded: false } as never })
    expect(page.isStartKnown()).toBe(false)
    act(() => noteSessionListRead(true))
    expect(page.isStartKnown()).toBe(false)
    page.now({ snapshot })
    expect(page.isStartKnown()).toBe(true)
    cleanup()
    noteSessionListRead(undefined)
    expect(read({ snapshot }).setup(), 'nothing is shown before that').toBeNull()
  })

  it('goes on in a session that showed the steps, also when its thread is mounted again', () => {
    expect(read().setup()!.view).toBe('steps')
    cleanup()
    expect(read({ snapshot }).setup()).toMatchObject({ view: 'steps', model: { connected: 'The acme' }, folder: { bound: null } })
    cleanup()
    expect(read({ snapshot: { ...bare, sessionId: 's2' }, threadSessionId: 's2' }).setup()!.view).toBe('steps')
    knowFolders('/work/api')
    expect(read({ snapshot: { ...snapshot, sessionId: 's3' }, threadSessionId: 's3' }).setup()).toBeNull()
  })

  it('waits for the runtime to say which folders there are', () => {
    const store = new WorkspaceStore(() => undefined)
    resetWorkspaceStoreForTests(store)
    const { setup } = read()
    expect(setup()).toBeNull()
    act(() => (store as unknown as { replace: (state: unknown) => void }).replace({}))
    expect(setup()!.view).toBe('steps')
  })

  it('is a model again for a session with messages whose model went away', () => {
    const { setup } = read({ snapshot: { ...bare, needsProjectFolder: false, messageCount: 4 } })
    expect(setup()).toMatchObject({ view: 'steps', started: true, model: { connected: null } })
    expect(setup()!.folder).toBeUndefined()
  })

  it('has no folder step for a session with messages, whose folder is fixed', () => {
    const { setup } = read({ snapshot: { ...bare, messageCount: 4 }, onSelectProjectFolder: vi.fn(async () => true) })
    expect(setup()).toMatchObject({ view: 'steps', started: true })
    expect(setup()!.folder).toBeUndefined()
  })

  it('says why a send came back in a session with messages that has no folder, with the way on it has', () => {
    const sessions = [{ sessionId: 's1', templateType: 'code', messageCount: 4 }] as never
    const { setup, refuse } = read({
      sessions, snapshot: { ...snapshot, messageCount: 4 }, onSelectProjectFolder: vi.fn(async () => true), onChatInstead: vi.fn(),
    })
    expect(setup()).toBeNull()
    act(() => refuse('folder'))
    expect(setup()).toMatchObject({ view: 'notice', refused: { step: 'folder' }, folder: { bound: null } })
    expect(setup()!.folder!.chatInstead).toBeDefined()
    expect([setup()!.folder!.pick, setup()!.folder!.select], 'its folder is fixed').toEqual([undefined, undefined])
  })

  it('is not said before the models and what was put away are known', () => {
    expect(read({ snapshot: { ...bare, modelCatalog: null, modelCatalogLoadEnded: false } }).setup()).toBeNull()
    remembered.values = null
    expect(read().setup()).toBeNull()
  })

  it('stays put away until a send is refused, or the person shows it', () => {
    remembered.values = { hidden: true }
    const { setup, refuse } = read()
    expect(setup()!.view).toBe('collapsed')
    act(() => refuse('model'))
    expect(setup()).toMatchObject({ view: 'steps', refused: { step: 'model', count: 1 } })
    act(() => setup()!.hide())
    expect(setup()).toMatchObject({ view: 'collapsed', refused: null })
    expect(remembered.setHidden).toHaveBeenLastCalledWith(true)
    act(() => setup()!.show())
    expect(setup()!.view).toBe('steps')
    expect(remembered.setHidden).toHaveBeenLastCalledWith(false)
  })

  it('leads to the settings on the way that was chosen', () => {
    const openSettings = vi.fn(async () => {})
    read({ openSettings }).setup()!.model!.connect!('subscription')
    expect(openSettings).toHaveBeenCalledWith('models')
    expect(connectModelState()).toMatchObject({ request: { way: 'subscription' }, returning: true })
  })

  it('offers no way where the settings cannot be opened', () => {
    expect(read({ openSettings: undefined }).setup()!.model!.connect).toBeUndefined()
  })
})

describe('the model row', () => {
  it('comes first, with its three ways', () => {
    const setup = modelSetup({}, { folder: folderSetup().folder })
    render(card(setup))
    expect(screen.getAllByRole('group').map(row => row.getAttribute('data-testid'))).toEqual(['session-setup-model', 'session-setup-folder'])
    for (const way of ['subscription', 'keyOrLocal', 'more']) {
      fireEvent.click(screen.getByTestId(`session-setup-way-${way}`))
      expect(setup.model!.connect).toHaveBeenLastCalledWith(way)
    }
  })

  it('names the provider once it is connected, and is read as done', () => {
    render(card(modelSetup({ connected: 'Acme' }, { folder: folderSetup().folder })))
    const row = screen.getByTestId('session-setup-model')
    expect(row.textContent).toContain('Acme')
    expect(row.querySelector('[role="img"]')!.getAttribute('aria-label')).toBeTruthy()
    expect(screen.queryByTestId('session-setup-way-keyOrLocal')).toBeNull()
  })

  it('says that a key was turned down, and opens the same provider again', () => {
    const setup = modelSetup()
    render(card(setup))
    act(() => noteKeyRejected('acme'))
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('session-setup-rejected'))
    fireEvent.click(screen.getByTestId('session-setup-retry'))
    expect(setup.model!.connect).toHaveBeenCalledWith('keyOrLocal', 'acme')
    fireEvent.click(screen.getByTestId('session-setup-way-more'))
    expect(setup.model!.connect, 'the ways stay').toHaveBeenLastCalledWith('more')
  })

  it('names the computer on a client that cannot open its settings', () => {
    render(card(modelSetup({ connect: undefined })))
    expect(screen.getByTestId('session-setup-model-elsewhere')).toBeTruthy()
    expect(screen.queryByTestId('session-setup-way-keyOrLocal')).toBeNull()
  })

  it('takes the focus when the button in the top bar asks for a model', () => {
    const setup = modelSetup()
    const view = render(card(setup))
    let there = false
    act(() => { there = showModelStep() })
    expect(there).toBe(true)
    expect(setup.reveal).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(screen.getByTestId('session-setup-way-subscription'))
    view.rerender(card(modelSetup({ connected: 'Acme' })))
    expect(showModelStep()).toBe(false)
  })

  it('is not gone to while another page covers the conversation', () => {
    const covered = (isShown: boolean) =>
      createElement(SessionAreaVisibleContext.Provider, { value: isShown }, card(modelSetup()))
    const view = render(covered(false))
    expect(showModelStep()).toBe(false)
    view.rerender(covered(true))
    act(() => { expect(showModelStep()).toBe(true) })
  })
})

describe('the card put away', () => {
  it('says in one line what is missing, with the way back', () => {
    const setup = modelSetup({}, { view: 'collapsed', folder: folderSetup().folder })
    render(card(setup))
    expect(screen.queryByTestId('session-setup')).toBeNull()
    expect(screen.getByTestId('session-setup-collapsed').textContent).toContain('no model · no folder')
    fireEvent.click(screen.getByTestId('session-setup-show'))
    expect(setup.show).toHaveBeenCalledTimes(1)
  })
})

describe('what came of an invite', () => {
  it('is said once under the message box, whatever is still missing', () => {
    render(card(null))
    expect(screen.queryByTestId('invite-notice')).toBeNull()
    act(() => noteInvite({ kind: 'usable', name: 'Mira', id: 'shared.a' }))
    expect(screen.getByTestId('invite-notice').textContent).toContain('You can now use the models Mira shares.')
    act(() => noteInvite({ kind: 'notUsed' }))
    expect(screen.getByTestId('invite-notice').textContent).toContain('The invite was not used.')
  })

  it('is said by the model row when the models cannot be used yet', () => {
    act(() => noteInvite({ kind: 'waiting', name: 'Mira', id: 'shared.a' }))
    const view = render(card(modelSetup()))
    expect(screen.queryByTestId('invite-notice')).toBeNull()
    view.rerender(card(null))
    expect(screen.getByTestId('invite-notice').textContent).toContain("Mira's models are added")
  })
})

describe('SessionSetupCard', () => {
  it('sends a session with messages and no folder on to another one, and names no folder to choose', () => {
    const folder = { isCode: true, bound: null, choice: 'none' as const, chatInstead: vi.fn() }
    render(card(shape({ view: 'notice', started: true, folder, refused: { step: 'folder', count: 1 } })))
    expect(screen.getByTestId('session-setup-refused').textContent).toContain('go on in another session')
    expect(screen.getByTestId('session-setup-folder-chat')).toBeTruthy()
    expect(screen.queryByTestId('session-setup-folder-open')).toBeNull()
    expect(screen.queryByTestId('session-setup-folder-none')).toBeNull()
  })

  it('draws nothing for a session that needs nothing', () => {
    render(card(null))
    expect(screen.queryByTestId('session-setup')).toBeNull()
  })

  it('is part of the page: no modal layer, and Escape changes nothing', () => {
    const setup = folderSetup()
    render(card(setup))
    expect(screen.getByRole('region')).toBeTruthy()
    expect(document.querySelector('[aria-modal]')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.getByTestId('session-setup-folder')).toBeTruthy()
    for (const action of [setup.folder!.pick, setup.folder!.select, setup.folder!.chatInstead]) {
      expect(action).not.toHaveBeenCalled()
    }
  })

  it('opens the host\'s dialog, holds its buttons meanwhile, and stays after a cancel', async () => {
    let finish!: (bound?: boolean) => void
    const pick = vi.fn(() => new Promise<boolean | void>(resolve => { finish = resolve }))
    render(createElement(Thread, { onOpenProjectFolder: pick }))
    fireEvent.click(openButton())
    expect(pick).toHaveBeenCalledTimes(1)
    expect(openButton().disabled).toBe(true)
    await act(async () => finish(undefined))
    expect(openButton().disabled).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is one line with the one way on for a person who is not guided', () => {
    const connect = vi.fn()
    const missing = shape({ view: 'notice', model: { connected: null, connect }, refused: { step: 'model', count: 1 } })
    const view = render(card({ ...missing, refused: null }))
    view.rerender(card(missing))
    expect(screen.queryByTestId('session-setup')).toBeNull()
    expect(screen.queryByTestId('session-setup-collapsed')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('session-setup-connect'))
    fireEvent.click(screen.getByTestId('session-setup-connect'))
    expect(connect).toHaveBeenCalledWith(null)

    knowFolders('/work/api')
    const folder = folderSetup({}, 2)
    view.rerender(card({ ...folder, view: 'notice' }))
    expect(document.activeElement).toBe(openButton())
    expect(screen.getByTestId('session-setup-folder-chat')).toBeTruthy()
    expect(screen.queryByTestId('session-setup-folder-known')).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()
  })

  it('binds a known folder and hands the focus back to the composer', async () => {
    // The one added last comes first.
    knowFolders('/work/web', '/work/api')
    const select = vi.fn(async () => true)
    render(card(folderSetup({ select })))
    const known = screen.getAllByTestId('session-setup-folder-known')
    expect(known.map(button => button.getAttribute('data-path'))).toEqual(['/work/api', '/work/web'])
    known[1]!.focus()
    await act(async () => { fireEvent.click(known[1]!) })
    expect(select).toHaveBeenCalledWith('/work/web')
    expect(document.activeElement).toBe(screen.getByTestId('composer-input'))
  })

  it.each([
    ['refused', async () => false],
    ['failed', async () => { throw new Error('gone') }],
  ])('says so when the binding was %s', async (_how, select) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    render(createElement(Thread, { onOpenProjectFolder: select }))
    await act(async () => { fireEvent.click(openButton()) })
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(openButton().disabled).toBe(false)
  })

  it('still says so when the session re-opened, and the row left, in between', async () => {
    let finish!: (bound: boolean) => void
    const select = () => new Promise<boolean>(resolve => { finish = resolve })
    const view = render(createElement(Thread, { onOpenProjectFolder: select }))
    fireEvent.click(openButton())
    view.rerender(createElement(Thread, { onOpenProjectFolder: select, needsFolder: false }))
    expect(screen.queryByTestId('session-setup')).toBeNull()
    await act(async () => finish(false))
    view.rerender(createElement(Thread, { onOpenProjectFolder: select }))
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('takes the draft to a chat, and leaves it out of the box behind', () => {
    composer.text = 'fix the login page'
    const setup = folderSetup()
    render(card(setup))
    fireEvent.click(screen.getByTestId('session-setup-folder-chat'))
    expect(setup.folder!.chatInstead).toHaveBeenCalledWith('fix the login page')
    expect(composer.text).toBe('')
  })

  it('keeps the box whole when it holds files, which do not travel', () => {
    composer.text = 'see this'
    composer.attachments = [{ id: 'a1' }]
    const setup = folderSetup()
    render(card(setup))
    fireEvent.click(screen.getByTestId('session-setup-folder-chat'))
    expect(setup.folder!.chatInstead).toHaveBeenCalledWith('see this')
    expect(composer.text).toBe('see this')
  })

  it('answers each refused send with a line and the focus on the row', () => {
    const view = render(card(folderSetup()))
    expect(screen.queryByTestId('session-setup-refused')).toBeNull()
    view.rerender(card(folderSetup({}, 1)))
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('session-setup-refused'))
    expect(screen.getByTestId('session-setup-folder').getAttribute('data-highlighted')).toBe('true')
    expect(document.activeElement).toBe(openButton())
    screen.getByTestId('composer-input').focus()
    view.rerender(card(folderSetup({}, 2)))
    expect(document.activeElement).toBe(openButton())
  })

  it('takes no focus from a background thread, nor when it is mounted again', () => {
    const view = render(card(folderSetup(), false))
    screen.getByTestId('composer-input').focus()
    view.rerender(card(folderSetup({}, 1), false))
    expect(document.activeElement).toBe(screen.getByTestId('composer-input'))
    view.unmount()
    render(card(folderSetup({}, 1)))
    expect(document.activeElement).not.toBe(openButton())
  })

  it('on a remote client explains instead of opening the desktop\'s picker', () => {
    const pick = vi.fn()
    render(
      createElement(
        RuntimeCapabilitiesContext.Provider,
        { value: { can: (_domain: string, action?: string) => action !== 'pickProjectFolder' } as never },
        card(folderSetup({ pick })),
      ),
    )
    expect(screen.getByTestId('session-setup-folder-none')).toBeTruthy()
    fireEvent.click(openButton())
    expect(pick).not.toHaveBeenCalled()
    expect(screen.getByTestId('desktop-folder-notice')).toBeTruthy()
  })

  it('on a remote client offers no folder to a session whose folder is fixed', () => {
    render(
      createElement(
        RuntimeCapabilitiesContext.Provider,
        { value: { can: (_domain: string, action?: string) => action !== 'pickProjectFolder' } as never },
        card(folderSetup({ pick: undefined, select: undefined })),
      ),
    )
    expect(screen.queryByTestId('session-setup-folder-open')).toBeNull()
  })

  it('on a remote client keeps the known folders to choose from in the one line too', () => {
    knowFolders('/work/api')
    const setup = folderSetup({}, 1)
    render(
      createElement(
        RuntimeCapabilitiesContext.Provider,
        { value: { can: (_domain: string, action?: string) => action !== 'pickProjectFolder' } as never },
        card({ ...setup, view: 'notice' }),
      ),
    )
    fireEvent.click(screen.getByTestId('session-setup-folder-known'))
    expect(setup.folder!.select).toHaveBeenCalledWith('/work/api')
  })

  it('names no Code session for another type that needs a folder', () => {
    const view = render(card(folderSetup()))
    const title = () => screen.getByTestId('session-setup-folder').getAttribute('aria-labelledby')!
    const code = document.getElementById(title())!.textContent
    view.rerender(card(folderSetup({ isCode: false })))
    expect(document.getElementById(title())!.textContent).not.toBe(code)
  })
})
