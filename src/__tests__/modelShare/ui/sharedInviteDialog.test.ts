// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { BrowserLlmCatalog } from '../../../browser/bridge/protocol/nexus_llm'
import type { InvitePreview } from '../../../browser/modelShare/consumer/sharedProvidersState'
import { connectModelState, resetConnectModelForTest } from '../../../browser/webview/connectModel'
import type { ArrivedInvite } from '../../../browser/webview/sharedProviders/arrivingInvite'
import { SharedInviteDialog } from '../../../browser/webview/sharedProviders/SharedInviteDialog'
import { DAY, DOLLAR, NOW, SHARED_ID, fakeConnection, inEnglish, show } from './rig'

// An invite is taken on every channel.
beforeEach(() => __setUiChannelForTest('stable'))
afterEach(() => {
  cleanup()
  resetConnectModelForTest()
  __setUiChannelForTest(null)
})

const catalog = { providers: [{ id: SHARED_ID, label: 'Sam', iconSvg: '', enabled: true, models: [] }] } as unknown as BrowserLlmCatalog
const readable: Extract<InvitePreview, { ok: true }> = {
  ok: true, sharerName: 'Kim', modelNames: ['Acme Small'], modelCount: 1, perDay: DOLLAR, isBudget: false, isFixed: false, useBy: NOW + DAY, sharingEnds: NOW + 9 * DAY,
  nameNeeded: false, asks: [], cannotTell: [], system: null, sameSharer: [],
}
const link = (seq: number, code: string, preview: InvitePreview = readable): ArrivedInvite => ({ seq, text: `vshare1.${code}`, preview })
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement
const enter = (id: string, value: string) => act(async () => { fireEvent.change(field(id), { target: { value } }) })
const press = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)) })

async function open(arrived: ArrivedInvite | null, answers: Record<string, unknown> = {}) {
  const conn = fakeConnection(null, { preview: arrived?.preview ?? readable, add: { ok: true, id: 'shared.ffffffffffff', status: 'online' }, ...answers })
  const onClose = vi.fn()
  const onAccepted = vi.fn()
  const dialog = (invite: ArrivedInvite | null) => createElement(SharedInviteDialog, { conn, arrived: invite, catalog, onClose, onAccepted })
  const { rerender } = await show(dialog(arrived))
  const arrive = async (next: ArrivedInvite) => {
    conn.answers.preview = next.preview
    await act(async () => { rerender(inEnglish(dialog(next))) })
  }
  return { conn, onClose, onAccepted, arrive, actions: () => conn.asked.map(([action]) => action) }
}
const add = async () => {
  await enter('shared-your-name', 'Ada')
  await press('shared-risk-accept')
  await press('shared-add-confirm')
}

it('shows a budget as what there is in all', async () => {
  await open(link(1, 'secret0', { ...readable, isBudget: true, isFixed: true }))
  const text = screen.getByTestId('shared-preview').textContent!
  expect(text).toContain('About $1.00 of use in all')
  expect(text).not.toContain('a day')
})

it('shows the invite of a link with the focus on the title, without its code, and sends nothing', async () => {
  const { actions } = await open(link(1, 'secret0'))
  expect(document.activeElement).toBe(screen.getByTestId('shared-add-title'))
  expect(screen.getByTestId('shared-add-title').textContent).toBe('Kim is sharing models with you')
  expect(screen.getByTestId('shared-preview').textContent).toContain('Acme Small')
  expect(screen.getByTestId('shared-link-announced').textContent).toContain('Opened from an invite link.')
  expect(screen.queryByTestId('shared-invite')).toBeNull()
  expect(document.body.innerHTML).not.toContain('secret0')
  expect(new Set(actions())).toEqual(new Set(['preview']))
})

it('says that an invite was on the clipboard when nobody opened it', async () => {
  await open({ ...link(1, 'secret0'), fromClipboard: true })
  expect(screen.getByTestId('shared-link-announced').textContent).toContain('Found on your clipboard.')
  expect(screen.queryByText(/Opened from an invite link/)).toBeNull()
  cleanup()
  await open({ ...link(1, 'secret0', { ...readable, sharerName: 'Sam', sameSharer: [SHARED_ID] }), fromClipboard: true })
  expect(screen.getByTestId('shared-replace-dialog').textContent).toContain('The invite on your clipboard is also from Sam.')
})

it.each([
  ['usable', 'online'],
  ['waiting', 'waiting'],
])('leaves the person at the conversation, which says that the models are %s', async (kind, status) => {
  const { onClose, onAccepted } = await open(link(1, 'secret0'), { add: { ok: true, id: 'shared.ffffffffffff', status } })
  await add()
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onAccepted).toHaveBeenCalledTimes(1)
  expect(connectModelState().notice).toEqual({ kind, name: 'Kim', id: 'shared.ffffffffffff' })
})

it('says that an invite was not used, and nothing where there was none or it can never be', async () => {
  const { onClose, onAccepted } = await open(link(1, 'secret0'))
  await press('shared-add-cancel')
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onAccepted).not.toHaveBeenCalled()
  expect(connectModelState().notice).toEqual({ kind: 'notUsed' })
  cleanup()
  resetConnectModelForTest()
  await open(null)
  await press('shared-add-cancel')
  cleanup()
  await open(link(1, 'secret0', { ok: false, problem: 'incomplete' }))
  await press('shared-add-close')
  expect(connectModelState().notice).toBeNull()
})

it('does not call the name taken by the very provider it is adding', async () => {
  let answer!: (value: unknown) => void
  const arrived = link(1, 'secret0', { ...readable, sharerName: 'Lee' })
  const conn = fakeConnection(null, { preview: arrived.preview, add: new Promise(resolve => { answer = resolve }) })
  const dialog = (label: string) => createElement(SharedInviteDialog, {
    conn, arrived, onClose: () => {}, onAccepted: () => {}, catalog: { providers: [{ ...catalog.providers[0]!, label }] } as unknown as BrowserLlmCatalog,
  })
  const { rerender } = await show(dialog('Sam'))
  await add()
  await act(async () => { rerender(inEnglish(dialog('Lee'))) })
  expect(screen.queryByText(/already/)).toBeNull()
  await act(async () => { answer({ ok: true, id: 'shared.ffffffffffff', status: 'online' }) })
  expect(connectModelState().notice).toEqual({ kind: 'usable', name: 'Lee', id: 'shared.ffffffffffff' })
})

it('keeps what was filled in when the same link is opened again, and starts over with another', async () => {
  const { arrive } = await open(link(1, 'first0'))
  await press('shared-more-open')
  await enter('shared-provider-name', 'Kim at work')
  await press('shared-risk-accept')
  await arrive(link(2, 'first0'))
  expect(field('shared-provider-name').value).toBe('Kim at work')
  expect(field('shared-risk-accept').checked).toBe(true)
  await arrive(link(3, 'second0', { ...readable, sharerName: 'Lee' }))
  expect(screen.queryByTestId('shared-provider-name')).toBeNull()
  await press('shared-more-open')
  expect(field('shared-provider-name').value).toBe('Lee')
  expect(field('shared-risk-accept').checked).toBe(false)
})

it.each<[string, InvitePreview, string]>([
  ['was added already', { ok: false, problem: 'already_added', providerId: SHARED_ID, sharerName: 'Sam' }, 'You already added this invite as Sam.'],
  ['cannot be read', { ok: false, problem: 'incomplete' }, 'This invite link is incomplete.'],
])('says so when the invite of a link %s', async (_case, preview, said) => {
  await open(link(1, 'secret0', preview))
  expect(screen.getByTestId('shared-invite-problem').textContent).toContain(said)
  // Nothing is left to decide, only to close.
  expect(screen.queryByTestId('shared-add-confirm')).toBeNull()
  expect(document.activeElement).toBe(screen.getByTestId('shared-add-close'))
})

it('offers to replace the one invite of the same sharer, and says when that is done', async () => {
  const same = { ...readable, sharerName: 'Sam', sameSharer: [SHARED_ID] }
  const { conn } = await open(link(1, 'secret0', same), { replaceInvite: { ok: true, id: SHARED_ID, status: 'online' } })
  expect(screen.getByTestId('shared-replace-dialog').textContent).toContain('This invite is also from Sam.')
  expect(document.activeElement).toBe(screen.getByTestId('shared-replace-cancel'))
  expect(field('shared-replace-confirm').disabled).toBe(true)
  await enter('shared-your-name', 'Ada')
  await press('shared-replace-confirm')
  expect(conn.asked.at(-1)).toEqual(['replaceInvite', { id: SHARED_ID, text: 'vshare1.secret0', name: 'Ada', infoAgreed: false }])
  expect(connectModelState().notice).toEqual({ kind: 'replaced', name: 'Sam', id: SHARED_ID })
})

it('adds it as a provider of its own when that is wanted, under a free name', async () => {
  const { conn } = await open(link(1, 'secret0', { ...readable, sharerName: 'Sam', sameSharer: [SHARED_ID] }))
  await press('shared-replace-separate')
  expect(screen.queryByTestId('shared-replace-dialog')).toBeNull()
  await add()
  expect(conn.asked.at(-1)).toEqual(['add', { text: 'vshare1.secret0', displayName: 'Sam 2', name: 'Ada', riskAccepted: true, infoAgreed: false }])
})

it('shows in the emptied name box the free name it is then added under', async () => {
  const arrived = link(1, 'secret0', { ...readable, sharerName: 'Sam', sameSharer: [SHARED_ID] })
  const conn = fakeConnection(null, { preview: arrived.preview, add: new Promise(() => {}) })
  const dialog = (...labels: string[]) => createElement(SharedInviteDialog, {
    conn, arrived, onClose: () => {}, onAccepted: () => {},
    catalog: { providers: labels.map((label, at) => ({ ...catalog.providers[0]!, id: at === 0 ? SHARED_ID : `shared.${at}`, label })) } as unknown as BrowserLlmCatalog,
  })
  const { rerender } = await show(dialog('Sam'))
  await press('shared-replace-separate')
  await press('shared-more-open')
  await enter('shared-provider-name', '')
  expect(field('shared-provider-name').placeholder).toBe('Sam 2')
  await add()
  expect(conn.asked.at(-1)).toEqual(['add', expect.objectContaining({ displayName: 'Sam 2' })])
  // Listed before the answer is here: the name stays the one it was added under.
  await act(async () => { rerender(inEnglish(dialog('Sam', 'Sam 2'))) })
  expect(field('shared-provider-name').placeholder).toBe('Sam 2')
})
