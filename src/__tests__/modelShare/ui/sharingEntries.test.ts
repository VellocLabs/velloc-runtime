// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { BrowserBridgeTransport } from '../../../browser/bridge/browserBridgeProtocol'
import { ModelSharingContext, type ModelSharingSource } from '../../../browser/webview/modelSharing/useModelSharing'
import { SystemSection } from '../../../browser/webview/settings/sections/SystemSection'
import { ModelSharingGroup } from '../../../browser/webview/settings/sections/models/ModelSharingGroup'
import { NexusTopBar } from '../../../browser/webview/topbar/NexusTopBar'
import { useShellModelSharing } from '../../../browser/webview/useShellModelSharing'
import { createShellHandleSearchOpenSession } from '../../../browser/webview/shellSelectionActions'
import { useShellSessionsPage } from '../../../browser/webview/useShellSessionsPage'
import { fakeConnection, inEnglish, sharing, show, view, type FakeConnection } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

const sourceOf = (conn: FakeConnection, shown = false) => ({ conn, shown, open: vi.fn(), close: vi.fn() })
const within = (source: ModelSharingSource | null, child: ReturnType<typeof createElement>) =>
  createElement(ModelSharingContext.Provider, { value: source }, child)
const bar = () => createElement(NexusTopBar, {
  catalog: null, selection: null, onSelectModel: () => {}, onOpenSettings: () => {}, onTogglePane: () => {},
})
const button = () => screen.queryByTestId('topbar-model-sharing')

describe('the background setting in Settings', () => {
  it('says that sharing keeps the app running with it off, only where that is true', async () => {
    const prefs = { backgroundModeEnabled: false, launcherEnabled: false }
    const transport = { request: async () => ({ ok: true, result: prefs }), subscribeEvents: () => () => {} } as unknown as BrowserBridgeTransport
    const says = async (source: ModelSharingSource | null) => {
      await show(within(source, createElement(SystemSection, { transport })))
      expect(await screen.findByRole('switch')).not.toBeNull()
      const said = screen.queryByText(/While you share models, .+ keeps running/) !== null
      cleanup()
      return said
    }
    expect(await says(sourceOf(fakeConnection(sharing({ staysRunning: true }))))).toBe(true)
    // Also before anything is shared: the setting is read in advance.
    expect(await says(sourceOf(fakeConnection(sharing({ on: false, phase: 'off', sharing: null, staysRunning: true }))))).toBe(true)
    // An older client, and a window without a part in sharing.
    expect(await says(sourceOf(fakeConnection(sharing())))).toBe(false)
    expect(await says(null)).toBe(false)
  })
})

describe('the button in the top bar', () => {
  it('is there only on beta, with sharing on, on the own desktop', async () => {
    const conn = fakeConnection(sharing())
    await show(within(sourceOf(conn), bar()))
    expect(button()).not.toBeNull()
    cleanup()
    await show(within(null, bar()))
    expect(button()).toBeNull()
    cleanup()
    for (const shown of [false, true]) {
      await show(within(sourceOf(fakeConnection(sharing({ on: false, phase: 'off', sharing: null })), shown), bar()))
      expect(button()).toBeNull()
      cleanup()
    }
    cleanup()
    __setUiChannelForTest('stable')
    await show(within(sourceOf(conn), bar()))
    expect(button()).toBeNull()
  })

  it('opens the screen, and closes it when pressed again', async () => {
    const conn = fakeConnection(sharing())
    const closed = sourceOf(conn)
    await show(within(closed, bar()))
    expect(button()!.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(button()!)
    expect(closed.open).toHaveBeenCalledTimes(1)
    cleanup()
    const opened = sourceOf(conn, true)
    await show(within(opened, bar()))
    expect(button()!.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(button()!)
    expect(opened.close).toHaveBeenCalledTimes(1)
  })

  const badge = () => screen.queryByTestId('topbar-model-sharing-badge')

  it('counts the people using the models now, and has no badge while nobody does', async () => {
    const using = (people: number) => sharing({ sharing: view({ using: { people, replying: 0, only: null } }) })
    const conn = fakeConnection(using(2))
    await show(within(sourceOf(conn), bar()))
    expect(badge()!.textContent).toBe('2')
    expect(badge()!.dataset.kind).toBe('using')
    // The number is said by the button's description.
    expect(badge()!.closest('[aria-hidden="true"]')).not.toBeNull()
    expect(button()!.getAttribute('aria-description')).toBe('2 people are using your models now.')
    // It keeps still for whoever asked for less motion.
    expect(badge()!.querySelector('.animate-sharing-breathe')!.className).toContain('motion-reduce:hidden')
    conn.publish(using(120))
    expect(badge()!.textContent).toBe('99+')
    conn.publish(using(0))
    expect(badge()).toBeNull()
  })

  it('counts what needs the person before who uses the models', async () => {
    const attention = [{ kind: 'relay' as const }, { kind: 'limit' as const, id: 's1', label: 'Friends' }]
    await show(within(sourceOf(fakeConnection(sharing({ sharing: view({ attention }) }))), bar()))
    expect(badge()!.textContent).toBe('2')
    expect(badge()!.dataset.kind).toBe('attention')
    expect(button()!.getAttribute('aria-description')).toBe('Needs attention: 2')
  })

  it('takes the focus back when the screen closed and left it nowhere', async () => {
    const conn = fakeConnection(sharing())
    const { rerender } = await show(within(sourceOf(conn, true), bar()))
    expect(document.activeElement).toBe(document.body)
    await act(async () => rerender(inEnglish(within(sourceOf(conn), bar()))))
    expect(document.activeElement).toBe(button())
  })
})

describe('the switch in Settings', () => {
  const group = () => createElement(ModelSharingGroup)

  it('is not there off beta, on a remote client, or without the grant', async () => {
    await show(within(null, group()))
    expect(screen.queryByTestId('models-sharing')).toBeNull()
    await show(within(sourceOf(fakeConnection(sharing(), {}, false)), group()))
    expect(screen.queryByTestId('models-sharing')).toBeNull()
    __setUiChannelForTest('stable')
    await show(within(sourceOf(fakeConnection(sharing())), group()))
    expect(screen.queryByTestId('models-sharing')).toBeNull()
  })

  it('leads to the screen once turned on, and not when that failed', async () => {
    const off = sharing({ on: false, phase: 'off', sharing: null })
    const works = sourceOf(fakeConnection(off, { setOn: { on: true, phase: 'starting' } }))
    await show(within(works, group()))
    await act(async () => { fireEvent.click(screen.getByTestId('models-sharing-switch')) })
    expect(works.conn.asked).toEqual([['setOn', { on: true, noticeRead: true }]])
    expect(works.open).toHaveBeenCalledTimes(1)
    cleanup()
    const fails = sourceOf(fakeConnection(off, { setOn: new Error('conflict') }))
    await show(within(fails, group()))
    await act(async () => { fireEvent.click(screen.getByTestId('models-sharing-switch')) })
    expect(fails.open).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('Try again')
  })

  it('has nothing but the switch while sharing is off', async () => {
    const conn = fakeConnection(sharing())
    await show(within(sourceOf(conn), group()))
    expect(screen.queryByTestId('models-sharing-open')).not.toBeNull()
    conn.publish(sharing({ on: false, phase: 'off', sharing: null }))
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens the screen from its button', async () => {
    const source = sourceOf(fakeConnection(sharing()))
    await show(within(source, group()))
    fireEvent.click(screen.getByTestId('models-sharing-open'))
    expect(source.open).toHaveBeenCalledTimes(1)
  })
})

describe('the page over the conversation', () => {
  const pages = (activeSessionId: string) =>
    useShellSessionsPage({ activeSessionId, handleArchiveThread: () => {}, focusSession: vi.fn() as never, openNewSession: vi.fn() as never })

  it('is one at a time, and gives way to a session', () => {
    const { result, rerender } = renderHook(({ id }) => pages(id), { initialProps: { id: 's1' } })
    act(() => result.current.openSessionsPage())
    act(() => result.current.openSharingPage())
    expect(result.current).toMatchObject({ sessionsPageOpen: false, sharingPageOpen: true, conversationCovered: true })
    act(() => result.current.openSessionFromList('s1'))
    expect(result.current.conversationCovered).toBe(false)
    act(() => result.current.openSharingPage())
    rerender({ id: 's2' })
    expect(result.current.sharingPageOpen).toBe(false)
  })

  it('gives way to a search result, also one in the session underneath', () => {
    const [focus, uncover] = [vi.fn(), vi.fn()]
    const openFound = createShellHandleSearchOpenSession('s1', focus, uncover)
    openFound('s1')
    expect([uncover.mock.calls.length, focus.mock.calls.length]).toEqual([1, 0])
    openFound('s2')
    expect([uncover.mock.calls.length, focus.mock.calls]).toEqual([2, [['s2']]])
  })

  it('leaves the Sessions page alone when only sharing is to close', () => {
    const { result } = renderHook(() => pages('s1'))
    act(() => result.current.openSessionsPage())
    act(() => result.current.closeSharingPage())
    expect(result.current.sessionsPageOpen).toBe(true)
  })

  it('closes Settings on opening and gives way when Settings opens; a remote client has none', () => {
    const conn = fakeConnection(sharing())
    const calls = { openPage: vi.fn(), closePage: vi.fn(), closeSettings: vi.fn(), closeCustomize: vi.fn() }
    const none = { settingsOpen: false, customizeOpen: false, remoteClient: false }
    const { result, rerender } = renderHook(
      (props: typeof none) => useShellModelSharing({ conn, shown: false, ...calls, ...props }),
      { initialProps: none },
    )
    const counts = () => [calls.openPage, calls.closePage, calls.closeSettings, calls.closeCustomize].map(call => call.mock.calls.length)
    result.current!.open()
    expect(counts()).toEqual([1, 0, 0, 0])
    rerender({ ...none, settingsOpen: true })
    result.current!.open()
    expect(counts()).toEqual([2, 1, 1, 0])
    rerender(none)
    rerender({ ...none, customizeOpen: true })
    result.current!.open()
    expect(counts()).toEqual([3, 2, 1, 1])
    rerender({ ...none, remoteClient: true })
    expect(result.current).toBeNull()
  })

  it('opens and closes the dialog that adds shared models', () => {
    const conn = fakeConnection(sharing())
    const { result } = renderHook(() => useShellModelSharing({
      conn, shown: false, remoteClient: false, settingsOpen: true, customizeOpen: false,
      openPage: vi.fn(), closePage: vi.fn(), closeSettings: vi.fn(), closeCustomize: vi.fn(),
    }))
    expect(result.current!.adding!.open).toBe(false)
    act(() => result.current!.adding!.start())
    expect(result.current!.adding!.open).toBe(true)
    act(() => result.current!.adding!.end())
    expect(result.current!.adding!.open).toBe(false)
  })
})
