// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import { TOAST_MS } from '../../../browser/webview/ToastCard'
import { SharingResumedToast } from '../../../browser/webview/modelSharing/SharingResumedToast'
import { ModelSharingContext, type ModelSharingSource } from '../../../browser/webview/modelSharing/useModelSharing'
import { fakeConnection, sharing, show, type FakeConnection } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  __setUiChannelForTest(null)
})

const toast = () => screen.queryByTestId('model-sharing-resumed')
const shown = (conn: FakeConnection | null) => show(createElement(
  ModelSharingContext.Provider,
  { value: conn && ({ conn, shown: false, open: vi.fn(), close: vi.fn() } as ModelSharingSource) },
  createElement(SharingResumedToast),
))
const windowIs = (state: DocumentVisibilityState) => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)

describe('the toast that says sharing came back', () => {
  it('says it in one line, leaves the focus where it is, and goes by itself', async () => {
    vi.useFakeTimers()
    const conn = fakeConnection(sharing({ resumed: ['Team A', 'Sam'] }), { takeResumed: { resumed: ['Team A', 'Sam'] } })
    const before = document.activeElement
    await shown(conn)
    expect(conn.asked).toEqual([['takeResumed', {}]])
    expect(toast()!.textContent).toBe('Model sharing resumed: Team A and Sam')
    expect(toast()!.getAttribute('role')).toBe('status')
    expect(document.activeElement).toBe(before)
    // What the runtime tells once it was taken does not end it.
    conn.publish(sharing())
    act(() => { vi.advanceTimersByTime(TOAST_MS - 1) })
    expect(toast()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(toast()).toBeNull()
  })

  it('names two and says how many more, with all of them in its tooltip', async () => {
    const said = async (names: string[]) => {
      await shown(fakeConnection(sharing({ resumed: names }), { takeResumed: { resumed: names } }))
      const texts = [toast()!.textContent, toast()!.querySelector('p')!.title]
      cleanup()
      return texts
    }
    expect(await said(['Team A'])).toEqual(['Model sharing resumed: Team A', 'Model sharing resumed: Team A'])
    expect(await said(['A', 'B', 'C'])).toEqual(['Model sharing resumed: A, B, and 1 more', 'Model sharing resumed: A, B, and C'])
    expect((await said(['A', 'B', 'C', 'D']))[0]).toBe('Model sharing resumed: A, B, and 2 more')
  })

  it('goes by its button', async () => {
    await shown(fakeConnection(sharing({ resumed: ['Team A', 'Sam'] }), { takeResumed: { resumed: ['Team A', 'Sam'] } }))
    fireEvent.click(screen.getByTestId('model-sharing-resumed-dismiss'))
    expect(toast()).toBeNull()
  })

  it('is not shown where another window has it, nothing came back or there is no sharing', async () => {
    const late = fakeConnection(sharing({ resumed: ['Team A', 'Sam'] }), { takeResumed: { resumed: [] } })
    await shown(late)
    expect([late.asked.length, toast()]).toEqual([1, null])
    cleanup()
    const plain = fakeConnection(sharing())
    await shown(plain)
    expect([plain.asked, toast()]).toEqual([[], null])
    cleanup()
    await shown(null)
    expect(toast()).toBeNull()
    cleanup()
    __setUiChannelForTest('stable')
    const stable = fakeConnection(sharing({ resumed: ['Team A', 'Sam'] }), { takeResumed: { resumed: ['Team A', 'Sam'] } })
    await shown(stable)
    expect([stable.asked, toast()]).toEqual([[], null])
  })

  it('waits in a window that cannot be seen', async () => {
    windowIs('hidden')
    const conn = fakeConnection(sharing({ resumed: ['Team A', 'Sam'] }), { takeResumed: { resumed: ['Team A', 'Sam'] } })
    await shown(conn)
    expect([conn.asked, toast()]).toEqual([[], null])
    windowIs('visible')
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(toast()).not.toBeNull()
  })
})
