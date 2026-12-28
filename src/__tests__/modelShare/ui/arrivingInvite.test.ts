// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { InvitePreview } from '../../../browser/modelShare/consumer/sharedProvidersState'
import {
  holdArrivingInvite,
  providerToReplace,
  sameInvite,
  useArrivingInvite,
} from '../../../browser/webview/sharedProviders/arrivingInvite'
import { InviteTroubleDialog } from '../../../browser/webview/sharedProviders/InviteTroubleDialog'
import { DAY, DOLLAR, NOW, SHARED_ID, fakeConnection, show, type FakeConnection } from './rig'

const CODE = 'vshare1.secret0'
const readable: Extract<InvitePreview, { ok: true }> = {
  ok: true, sharerName: 'Sam', modelNames: ['Acme Large'], modelCount: 1, perDay: DOLLAR, useBy: NOW + DAY, sharingEnds: 0,
  nameNeeded: false, needsApproval: false, asks: [], cannotTell: [], sameSharer: [],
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

let fromClipboard: boolean | undefined
async function shell(answers: Record<string, unknown> = {}) {
  const conn = fakeConnection(null, { takeInvite: { code: CODE }, preview: readable, ...answers })
  let close!: () => void
  function Shell() {
    const arrival = useArrivingInvite(conn)
    close = arrival.close
    fromClipboard = arrival.invite?.fromClipboard
    return createElement('div', null,
      createElement('p', { 'data-testid': 'shown' }, arrival.invite?.text ?? 'closed'),
      createElement(InviteTroubleDialog, { arrival }))
  }
  await show(createElement(Shell))
  return { conn, close: () => act(async () => close()) }
}
const shown = () => screen.getByTestId('shown').textContent

describe('an invite that arrives', () => {
  it('is shown, having only been read', async () => {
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

  it('does not wait for the dialog that shows an invite', async () => {
    const { conn } = await shell()
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'alertdialog')
    dialog.setAttribute('data-takes-invite', '')
    conn.publishWaiting('1')
    await later(300)
    expect(shown()).toBe(CODE)
    dialog.remove()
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

  it.each<[string, Partial<Extract<InvitePreview, { ok: true }>>]>([
    ['new', {}],
    ['from a sharer who is known', { sameSharer: [SHARED_ID] }],
  ])('is shown from the clipboard when it is %s', async (_case, patch) => {
    const { conn } = await shell({ takeInvite: { code: CODE, fromClipboard: true }, preview: { ...readable, ...patch } })
    conn.publishWaiting('1')
    await later(0)
    expect(shown()).toBe(CODE)
    expect(fromClipboard).toBe(true)
  })

  it.each<[string, 'beta' | 'stable', unknown]>([
    ['was added already', 'beta', { ok: false, problem: 'already_added', providerId: SHARED_ID }],
    ['is this person\'s own', 'beta', { ok: false, problem: 'own_invite' }],
    ['is over', 'beta', { ok: false, problem: 'past_deadline' }],
    ['cannot be read', 'beta', { ok: false, problem: 'incomplete' }],
    ['cannot be looked at', 'beta', new Error('chunk')],
    ['needs the beta', 'stable', readable],
  ])('is passed over in silence when it was on the clipboard and %s', async (_case, channel, preview) => {
    __setUiChannelForTest(channel)
    const { conn } = await shell({ takeInvite: { code: CODE, fromClipboard: true }, preview })
    conn.publishWaiting('1')
    await later(0)
    expect(actions(conn)[0]).toBe('takeInvite')
    expect(shown()).toBe('closed')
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

describe('an invite', () => {
  it.each<[string, InvitePreview, object | null]>([
    ['new', readable, null],
    ['from the sharer of one provider', { ...readable, sameSharer: [SHARED_ID] }, { id: SHARED_ID, sharerName: 'Sam' }],
    ['from the sharer of several', { ...readable, sameSharer: [SHARED_ID, 'shared.2'] }, null],
    ['added already', { ok: false, problem: 'already_added', providerId: SHARED_ID }, null],
  ])('%s: which provider it can go to', (_case, preview, to) => {
    expect(providerToReplace(preview)).toEqual(to)
  })

  it('knows the same invite in a link and in a message', () => {
    expect(sameInvite(CODE, `Hi! https://share.velloc.app/s#${CODE} see you`)).toBe(true)
    expect(sameInvite(CODE, 'vshare1.other0')).toBe(false)
    expect(sameInvite('', '')).toBe(false)
  })
})
