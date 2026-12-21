// @vitest-environment happy-dom
/**
 * The forced "open a project folder" dialog: its known-folder quick picks (the
 * way out for a client that may not use the desktop's picker — any scope may
 * bind a folder the runtime already knows) and the picker button gated on the
 * connection's grant.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { hasUnsavedEdits } from '../glic/unsavedEditsGate'
import {
  ForcedProjectFolderDialog,
  MAX_DIALOG_KNOWN_FOLDERS,
  ProjectFolderDialog,
  WorkspaceProjectFolderDialog,
  forcedFolderDialogSession,
  knownProjectFolders,
} from '../browser/webview/ThreadDialogs'
import { RuntimeCapabilitiesContext } from '../browser/webview/useCan'
import { WorkspaceStore, resetWorkspaceStoreForTests } from '../browser/webview/workspaceStore'

afterEach(() => {
  cleanup()
  resetWorkspaceStoreForTests(null)
  ;(globalThis as { __nexusUnsavedEdits?: number }).__nexusUnsavedEdits = 0
})

describe('knownProjectFolders', () => {
  it('lists workspace projects, then recent folders, once each, capped', () => {
    const folders = knownProjectFolders(
      [{ path: '/work/api', addedAt: 1 }, { path: 'C:\\Code\\web', addedAt: 2 }],
      [
        { path: '/work/api/', name: 'api', lastUsedAt: 3 },
        { path: '/tmp/scratch', name: 'scratch', lastUsedAt: 4 },
      ],
    )
    expect(folders).toEqual([
      { path: '/work/api', name: 'api' },
      { path: 'C:\\Code\\web', name: 'web' },
      { path: '/tmp/scratch', name: 'scratch' },
    ])
    const many = Array.from({ length: 20 }, (_, i) => ({ path: `/p${i}`, addedAt: i }))
    expect(knownProjectFolders(many, [])).toHaveLength(MAX_DIALOG_KNOWN_FOLDERS)
  })
})

describe('forcedFolderDialogSession', () => {
  const unbound = { sessionId: 'boot', needsProjectFolder: true, messageCount: 0 }

  it('is the still-empty, still-unbound session the thread\'s own snapshot describes', () => {
    expect(forcedFolderDialogSession(unbound, 'boot')).toBe('boot')
    // A single-thread embed names no thread session.
    expect(forcedFolderDialogSession(unbound)).toBe('boot')
    // A thread drawn from another session's state is not that session's thread.
    expect(forcedFolderDialogSession(unbound, 'other')).toBeNull()
  })

  it('is none for a bound session, one with messages, or a snapshot that names no session', () => {
    expect(forcedFolderDialogSession({ ...unbound, needsProjectFolder: false }, 'boot')).toBeNull()
    expect(forcedFolderDialogSession({ sessionId: 'boot', messageCount: 0 }, 'boot')).toBeNull()
    expect(forcedFolderDialogSession({ ...unbound, messageCount: 2 }, 'boot')).toBeNull()
    expect(forcedFolderDialogSession({ needsProjectFolder: true, messageCount: 0 }, 'boot')).toBeNull()
    expect(forcedFolderDialogSession(null, 'boot')).toBeNull()
    expect(forcedFolderDialogSession(undefined)).toBeNull()
  })
})

describe('ForcedProjectFolderDialog (render)', () => {
  const unbound = { sessionId: 'boot', needsProjectFolder: true, messageCount: 0 }
  const bound = { sessionId: 'other', needsProjectFolder: false, messageCount: 3 }

  /** Two mounted threads, as the shell keeps them: each reads its own snapshot. */
  function mountThreads(onOpenProjectFolder: (sessionId: string) => void | Promise<void> = vi.fn()) {
    const store = new WorkspaceStore(() => undefined)
    store.addProject('/work/api')
    resetWorkspaceStoreForTests(store)
    const handlers = { onOpenProjectFolder, onSelectProjectFolder: vi.fn(), onDeleteThread: vi.fn() }
    const threads = (activeSessionId: string | null) =>
      createElement(
        'div',
        null,
        createElement(ForcedProjectFolderDialog, {
          key: 'boot',
          snapshot: unbound,
          threadSessionId: 'boot',
          activeSessionId,
          ...handlers,
        }),
        createElement(ForcedProjectFolderDialog, {
          key: 'other',
          snapshot: bound,
          threadSessionId: 'other',
          activeSessionId,
          ...handlers,
        }),
      )
    const view = render(threads('other'))
    return { ...handlers, show: (activeSessionId: string | null) => view.rerender(threads(activeSessionId)) }
  }
  const escape = () => fireEvent.keyDown(document, { key: 'Escape' })

  it('a thread behind the session on screen draws no dialog and discards nothing on Escape', () => {
    const { onDeleteThread, show } = mountThreads()
    expect(screen.queryByRole('dialog')).toBeNull()
    escape()
    expect(onDeleteThread).not.toHaveBeenCalled()
    // Nothing on screen at all: still no dialog, still no discard.
    show(null)
    expect(screen.queryByRole('dialog')).toBeNull()
    escape()
    expect(onDeleteThread).not.toHaveBeenCalled()
  })

  it('on screen, cancel, the picker and a known folder all name the thread\'s own session', async () => {
    const onOpenProjectFolder = vi.fn()
    const { onSelectProjectFolder, onDeleteThread, show } = mountThreads(onOpenProjectFolder)
    show('boot')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByTitle('/work/api'))
    expect(onSelectProjectFolder.mock.calls).toEqual([['boot', '/work/api']])
    escape()
    expect(onDeleteThread.mock.calls).toEqual([['boot']])
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open folder' }))
    })
    expect(onOpenProjectFolder.mock.calls).toEqual([['boot']])
  })

  it('a session without the picker handler gets no dialog', () => {
    render(createElement(ForcedProjectFolderDialog, { snapshot: unbound, threadSessionId: 'boot', activeSessionId: 'boot' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a folder pick in flight still blocks cancel after the session left the screen and came back', async () => {
    let finishPick = () => {}
    const picking = new Promise<void>(resolve => {
      finishPick = resolve
    })
    const { onDeleteThread, show } = mountThreads(() => picking)
    show('boot')
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }))
    show('other')
    expect(screen.queryByRole('dialog')).toBeNull()
    show('boot')
    escape()
    fireEvent.click(document.querySelector('.aui-project-folder-dialog-close') as HTMLElement)
    expect(onDeleteThread).not.toHaveBeenCalled()
    await act(async () => {
      finishPick()
      await picking
    })
    escape()
    expect(onDeleteThread.mock.calls).toEqual([['boot']])
  })

  it('holds the background reload while shown or picking, not while idle behind another session', async () => {
    let finishPick = () => {}
    const picking = new Promise<void>(resolve => {
      finishPick = resolve
    })
    const { show } = mountThreads(() => picking)
    expect(hasUnsavedEdits()).toBe(false)
    show('boot')
    expect(hasUnsavedEdits()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }))
    show('other')
    expect(hasUnsavedEdits()).toBe(true)
    await act(async () => {
      finishPick()
      await picking
    })
    expect(hasUnsavedEdits()).toBe(false)
  })

})

// The source half: the thread must mount the dialog as rendered above.
describe('AssistantUiThread wiring (source)', () => {
  const source = readFileSync(join(__dirname, '..', 'browser', 'webview', 'AssistantUiThread.tsx'), 'utf8')
  const file = ts.createSourceFile('AssistantUiThread.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

  /** Each JSX element named `tag`, with its attributes' source text by name. */
  function jsxElements(tag: string): Map<string, string>[] {
    const found: Map<string, string>[] = []
    const visit = (node: ts.Node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(file) === tag) {
        const attrs = new Map<string, string>()
        for (const attr of node.attributes.properties) {
          if (ts.isJsxAttribute(attr) && attr.initializer && ts.isJsxExpression(attr.initializer)) {
            attrs.set(attr.name.getText(file), attr.initializer.expression?.getText(file) ?? '')
          }
        }
        found.push(attrs)
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
    return found
  }

  /** The source text of every call whose callee is `name`, optional calls included. */
  function callsOf(name: string): string[] {
    const found: string[] = []
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && node.expression.getText(file) === name) found.push(node.getText(file))
      ts.forEachChild(node, visit)
    }
    visit(file)
    return found
  }

  it('mounts one forced dialog and hands it the thread\'s own snapshot and session', () => {
    const dialogs = jsxElements('ForcedProjectFolderDialog')
    expect(dialogs).toHaveLength(1)
    expect(Object.fromEntries(dialogs[0]!)).toEqual({
      snapshot: 'state.snapshot',
      threadSessionId: 'threadSessionId',
      activeSessionId: 'activeSessionId',
      onOpenProjectFolder: 'onOpenProjectFolder',
      onSelectProjectFolder: 'onSelectProjectFolder',
      onDeleteThread: 'onDeleteThread',
    })
  })

  it('never discards a session itself: only the forced dialog calls onDeleteThread', () => {
    expect(callsOf('onDeleteThread')).toEqual([])
    for (const dialog of jsxElements('WorkspaceProjectFolderDialog')) {
      expect(dialog.get('onCancel') ?? '').not.toContain('onDeleteThread')
    }
  })
})

describe('ProjectFolderDialog (render)', () => {
  const known = [
    { path: '/work/api', name: 'api' },
    { path: '/tmp/scratch', name: 'scratch' },
  ]

  it('binds a known folder directly, and still offers the picker when the connection may use it', () => {
    const onSelectFolder = vi.fn()
    const onOpenFolder = vi.fn()
    render(
      createElement(ProjectFolderDialog, {
        onOpenFolder,
        onSelectFolder,
        knownFolders: known,
        onCancel: vi.fn(),
      }),
    )
    expect(screen.getByRole('group', { name: 'Your folders' })).toBeTruthy()
    fireEvent.click(screen.getByTitle('/tmp/scratch'))
    expect(onSelectFolder).toHaveBeenCalledWith('/tmp/scratch')
    expect(onOpenFolder).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Open folder' }))
    expect(onOpenFolder).toHaveBeenCalledTimes(1)
  })

  it('a connection without the picker gets the known folders and no Open button', () => {
    const { container } = render(
      createElement(ProjectFolderDialog, {
        onOpenFolder: vi.fn(),
        onSelectFolder: vi.fn(),
        knownFolders: known,
        canOpenFolder: false,
        onCancel: vi.fn(),
      }),
    )
    expect(container.querySelectorAll('.aui-project-folder-dialog-known-item')).toHaveLength(2)
    expect(container.querySelector('.aui-project-folder-dialog-open')).toBeNull()
    expect(container.querySelector('.aui-project-folder-dialog-none')).toBeNull()
  })

  it('with neither the picker nor a known folder, it says so instead of offering a dead button', () => {
    const { container } = render(
      createElement(ProjectFolderDialog, {
        onOpenFolder: vi.fn(),
        onSelectFolder: vi.fn(),
        knownFolders: [],
        canOpenFolder: false,
        onCancel: vi.fn(),
      }),
    )
    expect(container.querySelector('.aui-project-folder-dialog-open')).toBeNull()
    expect(screen.getByText('No project folders yet. Open one on the desktop first.')).toBeTruthy()
  })

  it('the workspace-fed dialog lists the mirror’s folders, and follows its changes', () => {
    // No storage and no connection: the store holds what it is told, locally.
    const store = new WorkspaceStore(() => undefined)
    store.addProject('/work/api')
    resetWorkspaceStoreForTests(store)
    const noPicker = { can: (cap: string, act?: string) => !(cap === 'ui' && act === 'pickProjectFolder') }
    const onSelectFolder = vi.fn()
    const { container } = render(
      createElement(
        RuntimeCapabilitiesContext.Provider,
        { value: noPicker },
        createElement(WorkspaceProjectFolderDialog, { onOpenFolder: vi.fn(), onSelectFolder, onCancel: vi.fn() }),
      ),
    )
    act(() => {
      store.addRecentFolder('/tmp/scratch')
    })
    expect(
      Array.from(container.querySelectorAll('.aui-project-folder-dialog-known-item')).map(el =>
        el.getAttribute('data-path'),
      ),
    ).toEqual(['/work/api', '/tmp/scratch'])
    fireEvent.click(screen.getByTitle('/work/api'))
    expect(onSelectFolder).toHaveBeenCalledWith('/work/api')
  })

  it('without the picker grant "Open folder" says to use the desktop, and Escape closes only that notice', async () => {
    resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined))
    const noPicker = { can: (cap: string, act?: string) => !(cap === 'ui' && act === 'pickProjectFolder') }
    const onOpenFolder = vi.fn()
    const onCancel = vi.fn()
    render(
      createElement(
        RuntimeCapabilitiesContext.Provider,
        { value: noPicker },
        createElement(WorkspaceProjectFolderDialog, { onOpenFolder, onSelectFolder: vi.fn(), onCancel }),
      ),
    )
    // Cancel is ignored while a pick is in flight, so let the press settle first.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open folder' }))
    })
    const notice = screen.getByTestId('desktop-folder-notice')
    expect(notice.textContent).toContain('Open the folder in')
    expect(onOpenFolder).not.toHaveBeenCalled()
    fireEvent.keyDown(notice, { key: 'Escape' })
    expect(screen.queryByTestId('desktop-folder-notice')).toBeNull()
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('a grant limited to some sessions is offered no workspace folder — the runtime refuses each one', () => {
    const store = new WorkspaceStore(() => undefined)
    store.addProject('/work/api')
    store.addRecentFolder('/tmp/scratch')
    resetWorkspaceStoreForTests(store)
    const sessionLimited = { can: () => false, allSessions: () => false }
    const { container } = render(
      createElement(
        RuntimeCapabilitiesContext.Provider,
        { value: sessionLimited },
        createElement(WorkspaceProjectFolderDialog, { onOpenFolder: vi.fn(), onSelectFolder: vi.fn(), onCancel: vi.fn() }),
      ),
    )
    expect(container.querySelectorAll('.aui-project-folder-dialog-known-item')).toHaveLength(0)
    expect(screen.getByText('No project folders yet. Open one on the desktop first.')).toBeTruthy()
  })

  it('hidden, it draws nothing and Escape cancels nothing; shown again, Escape cancels', () => {
    const onCancel = vi.fn()
    const dialog = (hidden: boolean) =>
      createElement(ProjectFolderDialog, { onOpenFolder: vi.fn(), onCancel, hidden })
    const view = render(dialog(true))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()
    view.rerender(dialog(false))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('without onSelectFolder the list is not offered (the desktop default is unchanged)', () => {
    const { container } = render(
      createElement(ProjectFolderDialog, { onOpenFolder: vi.fn(), knownFolders: known, onCancel: vi.fn() }),
    )
    expect(container.querySelector('.aui-project-folder-dialog-known')).toBeNull()
    expect(container.querySelector('.aui-project-folder-dialog-open')).not.toBeNull()
  })
})
