// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { AccountState } from '../../../browser/account/accountState'
import type { BrowserLlmCatalog } from '../../../browser/bridge/protocol/nexus_llm'
import type { InvitePreview } from '../../../browser/modelShare/consumer/sharedProvidersState'
import { AccountContext } from '../../../browser/webview/account/useAccount'
import { SharedInviteDialog } from '../../../browser/webview/sharedProviders/SharedInviteDialog'
import { account, accountRig, signedIn, signedOut, waiting } from '../../account/ui/rig'
import { DAY, DOLLAR, NOW, fakeConnection, show } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

const readable: Extract<InvitePreview, { ok: true }> = {
  ok: true, sharerName: 'Kim', modelNames: ['Acme Small'], modelCount: 1, perDay: 3 * DOLLAR, isBudget: false, isFixed: false, useBy: NOW + DAY, sharingEnds: NOW + 9 * DAY,
  nameNeeded: false, asks: [], cannotTell: [], system: null, sameSharer: [],
}
const press = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)) })
const text = (id: string) => screen.getByTestId(id).textContent ?? ''

async function open(state: AccountState | null, preview: InvitePreview = readable) {
  const conn = fakeConnection(null, { preview, add: { ok: true, id: 'shared.ffffffffffff', status: 'online' } })
  const rig = accountRig(state ?? signedOut)
  const dialog = createElement(SharedInviteDialog, {
    conn, arrived: { seq: 1, text: 'vshare1.secret0', preview }, catalog: { providers: [] } as unknown as BrowserLlmCatalog, onClose: () => {}, onAccepted: () => {},
  })
  await show(state ? createElement(AccountContext.Provider, { value: rig.source }, dialog) : dialog)
  return { ...rig, sharing: conn, actions: () => conn.asked.map(([action]) => action) }
}

it('says half to who is not signed in, and what signing in gives', async () => {
  await open(signedOut)
  expect(text('shared-preview')).toContain('About $1.50 of use a day (half: not signed in)')
  expect(text('shared-sign-in')).toContain('Sign in for all of it: about $3.00 a day')
  expect(document.body.textContent).not.toContain('user ID')
})

it('says the same of a budget, without a day', async () => {
  await open(signedOut, { ...readable, isBudget: true })
  expect(text('shared-preview')).toContain('About $1.50 of use in all (half: not signed in)')
  expect(text('shared-sign-in')).toMatch(/Sign in for all of it: about \$3\.00(?! a day)/)
})

it('says the whole to who is signed in, and that the sharer gets their id', async () => {
  await open(signedIn)
  expect(text('shared-preview')).toContain('$3.00')
  expect(text('shared-preview')).not.toContain('half')
  expect(screen.queryByTestId('shared-sign-in')).toBeNull()
  expect(document.body.textContent).toContain('Kim sees this name and your user ID.')
})

it('signs in from the window and keeps the invite, with what was typed', async () => {
  const { asked, publish, actions, sharing } = await open(signedOut)
  await act(async () => { fireEvent.change(screen.getByTestId('shared-your-name'), { target: { value: 'Ada' } }) })
  await press('shared-risk-accept')
  await press('shared-sign-in-open')
  await press('account-continue-google')
  // The buttons stand in the form of the invite, which they must not send.
  expect(actions()).not.toContain('add')
  expect(asked).toEqual([['signIn', { provider: 'google' }]])
  publish(waiting())
  expect(text('shared-sign-in')).toContain('browser')
  const before = actions().filter(action => action === 'preview').length
  publish({ ...signedIn, account })
  await act(async () => {})
  expect(screen.queryByTestId('shared-sign-in')).toBeNull()
  expect(text('shared-preview')).toContain('$3.00')
  expect((screen.getByTestId('shared-your-name') as HTMLInputElement).value).toBe('Ada')
  // Another account is another key, which this sharer may know already.
  expect(actions().filter(action => action === 'preview').length).toBe(before + 1)
  // What was ticked did not name the user id.
  expect((screen.getByTestId('shared-add-confirm') as HTMLButtonElement).disabled).toBe(true)
  await press('shared-risk-accept')
  await press('shared-add-confirm')
  expect(sharing.asked.at(-1)).toMatchObject(['add', { text: 'vshare1.secret0', name: 'Ada' }])
})

it('offers to sign in when no place is left, and can accept after that in the same window', async () => {
  const { publish, sharing } = await open(signedOut)
  sharing.answers.add = { ok: false, refusal: 'no_places_left' }
  await act(async () => { fireEvent.change(screen.getByTestId('shared-your-name'), { target: { value: 'Ada' } }) })
  await press('shared-risk-accept')
  await press('shared-add-confirm')
  expect(screen.getByTestId('shared-invite-problem')).toBeTruthy()
  expect(screen.queryByTestId('shared-add-confirm')).toBeNull()
  expect(text('shared-sign-in')).toContain('If you already use this on another computer, sign in to add this one.')
  await press('shared-sign-in-open')
  await press('account-continue-google')
  publish({ ...signedIn, account })
  await act(async () => {})
  expect(screen.queryByTestId('shared-invite-problem')).toBeNull()
  sharing.answers.add = { ok: true, id: 'shared.ffffffffffff', status: 'online' }
  await press('shared-risk-accept')
  await press('shared-add-confirm')
  expect(sharing.asked.filter(([action]) => action === 'add')).toHaveLength(2)
  expect(sharing.asked.at(-1)).toMatchObject(['add', { text: 'vshare1.secret0', name: 'Ada' }])
})

it.each([
  ['the invite is over for another reason', signedOut, 'invite_invalid'],
  ['the person is signed in', signedIn, 'no_places_left'],
  ['nobody can sign in', null, 'no_places_left'],
] as const)('offers no sign-in after a refusal when %s', async (_when, state, refusal) => {
  const { sharing } = await open(state)
  sharing.answers.add = { ok: false, refusal }
  await act(async () => { fireEvent.change(screen.getByTestId('shared-your-name'), { target: { value: 'Ada' } }) })
  await press('shared-risk-accept')
  await press('shared-add-confirm')
  expect(screen.getByTestId('shared-invite-problem')).toBeTruthy()
  expect(screen.queryByTestId('shared-sign-in')).toBeNull()
})

it('says an amount of the person\u2019s own as it is, also to who is not signed in', async () => {
  await open(signedOut, { ...readable, isFixed: true })
  expect(text('shared-preview')).toContain('About $3.00 of use a day')
  expect(text('shared-preview')).not.toContain('half')
  expect(screen.queryByTestId('shared-sign-in')).toBeNull()
})

it('goes back to how it was when signing in is cancelled', async () => {
  const { asked, publish } = await open(waiting())
  await press('shared-sign-in-cancel')
  expect(asked).toEqual([['cancel', {}]])
  publish(signedOut)
  expect(text('shared-sign-in')).toContain('Sign in for all of it')
})

it('enters a typed code without sending the invite', async () => {
  const { asked, actions } = await open(waiting({ openedAt: Date.now() - 600_000 }))
  await press('account-enter-code')
  const field = screen.getByTestId('account-code')
  await act(async () => { fireEvent.change(field, { target: { value: 'WXYZ-2345' } }) })
  await act(async () => { fireEvent.keyDown(field, { key: 'Enter' }) })
  expect(asked).toContainEqual(['enterCode', { code: 'WXYZ-2345' }])
  expect(actions()).not.toContain('add')
  expect(field.closest('form')).not.toBeNull()
})

it('says half where nobody can sign in, without offering it', async () => {
  await open(null)
  expect(text('shared-preview')).toContain('$1.50')
  expect(screen.queryByTestId('shared-sign-in')).toBeNull()
})
