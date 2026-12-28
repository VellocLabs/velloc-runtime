// @vitest-environment happy-dom
import { createElement, useState } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { InvitePreview } from '../../../browser/modelShare/consumer/sharedProvidersState'
import {
  holdArrivingInvite,
  inviteDestination,
  sameInvite,
  useArrivingInvite,
} from '../../../browser/webview/sharedProviders/arrivingInvite'
import { InviteTroubleDialog } from '../../../browser/webview/sharedProviders/InviteTroubleDialog'
import { DAY, DOLLAR, NOW, SHARED_ID, fakeConnection, show, type FakeConnection } from './rig'

const CODE = 'vshare1.secret0'
const readable: Extract<InvitePreview, { ok: true }> = {
  ok: true, sharerName: 'Sam', modelNames: ['Acme Large'], modelCount: 1, perDay: DOLLAR, useBy: NOW + DAY, sharingEnds: 0,
  nameNeeded: false, needsApproval: false, sameSharer: [],
}

let focused = true
beforeEach(() => {
  __setUiChannelForTest('beta')
  vi.useFakeTimers()
  focused = true
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  __setUiChannelForTest(null)
})

const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const actions = (conn: FakeConnection) => conn.asked.map(([action]) => action)

async function shell(answers: Record<string, unknown> = {}) {
  const conn = fakeConnection(null, { takeInvite: { code: CODE }, preview: readable, ...answers })
  let close!: () => void
  function Shell() {
    const [onModels, setOnModels] = useState(false)
    close = () => setOnModels(false)
    const arrival = useArrivingInvite({ conn, onModels, openModels: () => setOnModels(true) })
    return createElement('div', null,
      createElement('p', { 'data-testid': 'shown' }, onModels ? (arrival.invite?.text ?? 'nothing') : 'closed'),
      createElement(InviteTroubleDialog, { arrival }))
  }
  await show(createElement(Shell))
  return { conn, close: () => act(async () => close()) }
}
const shown = () => screen.getByTestId('shown').textContent

describe('an invite that arrives', () => {
  it('opens the Models settings with it, having only read it', async () => {
    const { conn, close } = await shell()
    conn.publishWaiting('1')
    await later(0)
    expect(shown()).toBe(CODE)
    expect(conn.asked).toEqual([['takeInvite', { id: '1' }], ['preview', { text: CODE }]])
    await close()
    expect(shown()).toBe('closed')
  })

  it('waits for a dialog, and for a request that runs', async () => {
    const { conn } = await shell()
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'alertdialog')
    conn.publishWaiting('1')
    await later(5_000)
    expect(conn.asked).toEqual([])
    const release = holdArrivingInvite()
    dialog.remove()
    await later(5_000)
    expect(conn.asked).toEqual([])
    release()
    await later(300)
    expect(shown()).toBe(CODE)
  })

  it('is left to the window in use first', async () => {
    focused = false
    const { conn } = await shell()
    conn.publishWaiting('1')
    await later(1_000)
    expect(conn.asked).toEqual([])
    await later(1_000)
    expect(actions(conn)).toEqual(['takeInvite', 'preview'])
  })

  it('shows nothing when another window took it', async () => {
    const { conn } = await shell({ takeInvite: {} })
    conn.publishWaiting('1')
    await later(0)
    expect(actions(conn)).toEqual(['takeInvite'])
    expect(shown()).toBe('closed')
  })

  it('is refused aloud off beta', async () => {
    __setUiChannelForTest('stable')
    const { conn } = await shell()
    conn.publishWaiting('1')
    await later(0)
    expect(screen.getByRole('dialog').textContent).toContain('This invite needs the beta version of')
    expect(document.activeElement).toBe(screen.getByTestId('shared-link-close'))
    expect(actions(conn)).toEqual(['takeInvite'])
    await act(async () => { fireEvent.click(screen.getByTestId('shared-link-close')) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('can be tried again when sharing did not start', async () => {
    const { conn } = await shell({ preview: new Error('chunk') })
    conn.publishWaiting('1')
    await later(0)
    expect(screen.getByRole('dialog').textContent).toContain("Can't open this invite")
    conn.answers.preview = readable
    await act(async () => { fireEvent.click(screen.getByTestId('shared-link-retry')) })
    await later(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(shown()).toBe(CODE)
  })
})

describe('where an invite is shown', () => {
  const listed = (id: string) => id === SHARED_ID
  it.each<[string, InvitePreview, object]>([
    ['new', readable, { page: 'add' }],
    ['from the sharer of one provider', { ...readable, sameSharer: [SHARED_ID] }, { page: 'provider', id: SHARED_ID, replace: true }],
    ['from the sharer of several', { ...readable, sameSharer: [SHARED_ID, 'shared.2'] }, { page: 'add' }],
    ['added already', { ok: false, problem: 'already_added', providerId: SHARED_ID }, { page: 'provider', id: SHARED_ID, replace: false }],
    ['added as a provider the page does not list', { ok: false, problem: 'already_added', providerId: 'shared.2' }, { page: 'add' }],
    ['unreadable', { ok: false, problem: 'incomplete' }, { page: 'add' }],
  ])('%s', (_case, preview, to) => {
    expect(inviteDestination(preview, listed)).toEqual(to)
  })

  it('knows the same invite in a link and in a message', () => {
    expect(sameInvite(CODE, `Hi! https://share.velloc.app/s#${CODE} see you`)).toBe(true)
    expect(sameInvite(CODE, 'vshare1.other0')).toBe(false)
    expect(sameInvite('', '')).toBe(false)
  })
})
