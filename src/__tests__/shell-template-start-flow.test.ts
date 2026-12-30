import { beforeEach, describe, expect, it, vi } from 'vitest'

const pickProjectFolder = vi.fn()
const addProject = vi.fn()

vi.mock('../browser/webview/nexusBridgeActions', async importOriginal => ({
  ...(await importOriginal<object>()),
  pickProjectFolder: (...args: unknown[]) => pickProjectFolder(...args),
}))
vi.mock('../browser/webview/projectsStorage', async importOriginal => ({
  ...(await importOriginal<object>()),
  addProject: (...args: unknown[]) => addProject(...args),
}))

const { WorkspaceStore, resetWorkspaceStoreForTests } = await import('../browser/webview/workspaceStore')
const {
  createShellCanStartInNewProject,
  createShellHandleChatInstead,
  createShellHandleAddProject,
  createShellHandleLaunchThread,
  createShellStartInNewProject,
  isFolderTemplate,
} = await import('../browser/webview/shellThreadActions')

const transport = {} as never

describe('a chat instead of a folder', () => {
  it('moves the draft to a session of its own, which it also starts so the draft is kept', () => {
    const openNewSession = vi.fn(() => 'chat-1')
    const saveLocal = vi.fn()
    const persist = vi.fn(async () => {})
    createShellHandleChatInstead(openNewSession, saveLocal, persist)('fix the login page')
    expect(openNewSession).toHaveBeenCalledWith('chat', undefined, { alwaysNew: true })
    const draft = expect.objectContaining({ composerDraft: 'fix the login page' })
    expect(saveLocal).toHaveBeenCalledWith('chat-1', draft)
    expect(persist).toHaveBeenCalledWith('chat-1', draft, { start: true })
  })

  it('without a draft may reuse an empty chat, and leaves its composer alone', () => {
    const openNewSession = vi.fn(() => 'chat-1')
    const saveLocal = vi.fn()
    const persist = vi.fn(async () => {})
    createShellHandleChatInstead(openNewSession, saveLocal, persist)('  ')
    expect(openNewSession).toHaveBeenCalledWith('chat', undefined, { alwaysNew: false })
    expect(saveLocal).not.toHaveBeenCalled()
    expect(persist).not.toHaveBeenCalled()
  })
})
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('template start flow', () => {
  beforeEach(() => {
    pickProjectFolder.mockReset()
    addProject.mockReset()
  })

  it('treats every type but chat and the default agent as a folder template', () => {
    expect(isFolderTemplate('code')).toBe(true)
    expect(isFolderTemplate('team')).toBe(true)
    expect(isFolderTemplate('chat')).toBe(false)
    expect(isFolderTemplate('agent')).toBe(false)
    expect(isFolderTemplate(undefined)).toBe(false)
  })

  it('a folder template with no project picks a folder, adds it, and opens the template there', async () => {
    pickProjectFolder.mockResolvedValue({ canceled: false, path: 'D:/work/app' })
    const launchInProject = vi.fn()
    const openNewSession = vi.fn(() => 's1')
    const launch = createShellHandleLaunchThread(
      vi.fn(),
      openNewSession,
      () => true,
      createShellStartInNewProject(transport, launchInProject),
    )
    launch('code')
    await flush()
    expect(addProject).toHaveBeenCalledWith('D:/work/app')
    expect(launchInProject).toHaveBeenCalledWith('D:/work/app', 'code')
    expect(openNewSession).not.toHaveBeenCalled()
  })

  it('a cancelled picker creates nothing', async () => {
    pickProjectFolder.mockResolvedValue({ canceled: true })
    const launchInProject = vi.fn()
    const openNewSession = vi.fn(() => 's1')
    createShellHandleLaunchThread(vi.fn(), openNewSession, () => true,
      createShellStartInNewProject(transport, launchInProject))('code')
    await flush()
    expect(addProject).not.toHaveBeenCalled()
    expect(launchInProject).not.toHaveBeenCalled()
    expect(openNewSession).not.toHaveBeenCalled()
  })

  it('opens at once when a project exists or the client may not pick, and for chat or agent', () => {
    const openNewSession = vi.fn(() => 's1')
    const start = vi.fn(async () => {})
    createShellHandleLaunchThread(vi.fn(), openNewSession, () => false, start)('code')
    createShellHandleLaunchThread(vi.fn(), openNewSession, () => true, start)('chat')
    createShellHandleLaunchThread(vi.fn(), openNewSession, () => true, start)(undefined)
    expect(start).not.toHaveBeenCalled()
    expect(openNewSession.mock.calls).toEqual([['code'], ['chat'], [undefined]])
  })

  it('adding a project opens a code session in it', async () => {
    pickProjectFolder.mockResolvedValue({ canceled: false, path: 'D:/work/new' })
    const launchInProject = vi.fn()
    await createShellHandleAddProject(transport, launchInProject)()
    expect(addProject).toHaveBeenCalledWith('D:/work/new')
    expect(launchInProject).toHaveBeenCalledWith('D:/work/new', 'code')
  })

  it('starts with the folder picker only while there is no added project and no recent folder', () => {
    const store = new WorkspaceStore(() => undefined)
    resetWorkspaceStoreForTests(store)
    try {
      const capabilities = { can: () => true } as never
      const sessions = { current: [] as { projectRoot?: string }[] }
      const canStart = createShellCanStartInNewProject(capabilities, sessions)
      expect(canStart()).toBe(true)
      store.addRecentFolder('D:/work/known')
      expect(canStart()).toBe(false)
    } finally {
      resetWorkspaceStoreForTests()
    }
  })
})
