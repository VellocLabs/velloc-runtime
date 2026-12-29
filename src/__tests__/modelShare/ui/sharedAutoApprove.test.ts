// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import { ModelSharingContext } from '../../../browser/webview/modelSharing/useModelSharing'
import { useAskedFirst, useSharedAutoApproveNotice } from '../../../browser/webview/sharedProviders/useSharedAutoApproveNotice'
import { SHARED_ID, fakeConnection, inEnglish, sharedProvider, type FakeConnection } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

type Session = Parameters<typeof useSharedAutoApproveNotice>[0]
let confirmSend: () => Promise<boolean>
let resume: () => Promise<boolean>
const resumed = vi.fn(async () => {})
function Thread(session: Session): ReactNode {
  const { confirmSend: ask, notice } = useSharedAutoApproveNotice(session)
  confirmSend = ask
  resume = useAskedFirst(ask, resumed)!
  return notice
}

function open(conn: FakeConnection | null, patch: Partial<Session> = {}) {
  const at = (session: Session) => inEnglish(createElement(
    ModelSharingContext.Provider,
    { value: conn && { conn, shown: false, open: () => {}, close: () => {} } },
    createElement(Thread, session),
  ))
  const session: Session = { providerId: SHARED_ID, catalog: null, permissionMode: 'bypassPermissions', isForeground: true, ...patch }
  const { rerender, unmount } = render(at(session))
  return { become: (next: Partial<Session>) => rerender(at({ ...session, ...next })), unmount }
}
/** What came of sending: undefined while the person is asked. */
const send = async () => {
  const sent = vi.fn()
  await act(async () => { void confirmSend().then(sent) })
  return sent
}
const notice = () => screen.queryByTestId('shared-auto-approve')
const connected = () => {
  const conn = fakeConnection(null)
  conn.publishShared(sharedProvider())
  return conn
}

describe('the notice before a shared model runs tools unasked', () => {
  it.each(['bypassPermissions', 'acceptEdits'])('is given once in %s', async permissionMode => {
    const conn = connected()
    open(conn, { permissionMode })
    const first = await send()
    expect(notice()!.textContent).toContain("Sam's computer")
    expect(first).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByTestId('shared-auto-approve-send')) })
    expect(first).toHaveBeenCalledWith(true)
    expect(conn.asked).toEqual([['acceptAutoRun', { id: SHARED_ID }]])
    expect(await send()).toHaveBeenCalledWith(true)
    expect(notice()).toBeNull()
  })

  it('starts on going back, which sends nothing and asks again', async () => {
    const conn = connected()
    open(conn)
    const sent = await send()
    expect(document.activeElement).toBe(screen.getByTestId('shared-auto-approve-back'))
    await act(async () => { fireEvent.click(screen.getByTestId('shared-auto-approve-back')) })
    expect(sent).toHaveBeenCalledWith(false)
    expect(conn.asked).toEqual([])
    await send()
    expect(notice()).not.toBeNull()
  })

  it('is not given when tools ask, for an own provider, once agreed, or where it is not known', async () => {
    const agreed = fakeConnection(null)
    agreed.publishShared(sharedProvider({ autoRunAccepted: true }))
    const cases: Array<[FakeConnection | null, Partial<Session>]> = [
      [connected(), { permissionMode: 'default' }], [connected(), { providerId: 'acme' }], [agreed, {}], [null, {}],
    ]
    for (const [conn, patch] of cases) {
      open(conn, patch)
      expect(await send()).toHaveBeenCalledWith(true)
      expect(notice()).toBeNull()
      cleanup()
    }
  })

  it('comes before a turn that is not started from the composer, too', async () => {
    resumed.mockClear()
    open(connected())
    await act(async () => { void resume() })
    expect(resumed).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByTestId('shared-auto-approve-send')) })
    expect(resumed).toHaveBeenCalledTimes(1)
  })

  it('says that nothing was sent when the person goes back', async () => {
    resumed.mockClear()
    open(connected())
    let sent: Promise<boolean>
    await act(async () => { sent = resume() })
    await act(async () => { fireEvent.click(screen.getByTestId('shared-auto-approve-back')) })
    expect(await sent!).toBe(false)
    expect(resumed).not.toHaveBeenCalled()
  })

  it('starts one turn for two presses made while the answer is loading', async () => {
    resumed.mockClear()
    const conn = fakeConnection(null)
    open(conn)
    await act(async () => { void resume(); void resume() })
    await act(async () => conn.publishShared(sharedProvider({ autoRunAccepted: true })))
    expect(resumed).toHaveBeenCalledTimes(1)
  })

  it('waits for nothing more once the person agreed, though the list is gone', async () => {
    const conn = connected()
    const { become } = open(conn)
    await send()
    await act(async () => { fireEvent.click(screen.getByTestId('shared-auto-approve-send')) })
    conn.publishShared()
    become({})
    expect(await send()).toHaveBeenCalledWith(true)
  })

  it('waits for the answer kept with the provider, and asks when it does not come', async () => {
    vi.useFakeTimers()
    try {
      const late = fakeConnection(null)
      open(late)
      const first = await send()
      expect(first).not.toHaveBeenCalled()
      await act(async () => late.publishShared(sharedProvider({ autoRunAccepted: true })))
      expect(first).toHaveBeenCalledWith(true)
      expect(notice()).toBeNull()
      cleanup()
      const catalog = { providers: [{ id: SHARED_ID, label: 'Mine', shared: { sharerName: 'Sam' }, models: [] }] } as never
      open(fakeConnection(null), { catalog })
      const second = await send()
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(second).not.toHaveBeenCalled()
      expect(notice()!.textContent).toContain("Sam's computer")
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets two messages sent while the answer is loading go when it comes', async () => {
    const conn = fakeConnection(null)
    open(conn)
    const first = await send()
    const second = await send()
    expect(first).not.toHaveBeenCalled()
    await act(async () => conn.publishShared(sharedProvider({ autoRunAccepted: true })))
    expect(first).toHaveBeenCalledWith(true)
    expect(second).toHaveBeenCalledWith(true)
    expect(notice()).toBeNull()
  })

  it('hands the message back when the session is left or closed unanswered', async () => {
    const left = open(connected())
    const first = await send()
    await act(async () => left.become({ isForeground: false }))
    expect(first).toHaveBeenCalledWith(false)
    expect(notice()).toBeNull()
    cleanup()
    const closed = open(connected())
    const second = await send()
    await act(async () => closed.unmount())
    expect(second).toHaveBeenCalledWith(false)
  })
})
