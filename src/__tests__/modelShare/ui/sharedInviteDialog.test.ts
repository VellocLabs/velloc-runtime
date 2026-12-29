// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { BrowserLlmCatalog } from '../../../browser/bridge/protocol/nexus_llm'
import type { InvitePreview } from '../../../browser/modelShare/consumer/sharedProvidersState'
import type { ArrivedInvite } from '../../../browser/webview/sharedProviders/arrivingInvite'
import { SharedInviteDialog } from '../../../browser/webview/sharedProviders/SharedInviteDialog'
import { DAY, DOLLAR, NOW, SHARED_ID, fakeConnection, inEnglish, show } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  __setUiChannelForTest(null)
})

const catalog = { providers: [{ id: SHARED_ID, label: 'Sam', iconSvg: '', enabled: true, models: [] }] } as unknown as BrowserLlmCatalog
const readable: Extract<InvitePreview, { ok: true }> = {
  ok: true, sharerName: 'Kim', modelNames: ['Acme Small'], modelCount: 1, perDay: DOLLAR, useBy: NOW + DAY, sharingEnds: NOW + 9 * DAY,
  nameNeeded: false, needsApproval: false, asks: [], cannotTell: [], sameSharer: [],
}
const link = (seq: number, code: string, preview: InvitePreview = readable): ArrivedInvite => ({ seq, text: `vshare1.${code}`, preview })
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement
const enter = (id: string, value: string) => act(async () => { fireEvent.change(field(id), { target: { value } }) })
const press = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)) })

async function open(arrived: ArrivedInvite | null, answers: Record<string, unknown> = {}) {
  const conn = fakeConnection(null, { preview: arrived?.preview ?? readable, add: { ok: true, id: 'shared.ffffffffffff', status: 'online' }, ...answers })
  const onClose = vi.fn()
  const dialog = (invite: ArrivedInvite | null) => createElement(SharedInviteDialog, { conn, arrived: invite, catalog, onClose })
  const { rerender } = await show(dialog(arrived))
  const arrive = async (next: ArrivedInvite) => {
    conn.answers.preview = next.preview
    await act(async () => { rerender(inEnglish(dialog(next))) })
  }
  return { conn, onClose, arrive, actions: () => conn.asked.map(([action]) => action) }
}
const add = async () => {
  await enter('shared-your-name', 'Ada')
  await press('shared-risk-accept')
  await press('shared-add-confirm')
}

it('shows the invite of a link with the focus on the title, without its code, and sends nothing', async () => {
  const { actions } = await open(link(1, 'secret0'))
  expect(document.activeElement).toBe(screen.getByTestId('shared-add-title'))
  expect(screen.getByTestId('shared-preview').textContent).toContain('Kim')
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

it('says that the models are there and where, and is then done', async () => {
  const { onClose, arrive } = await open(link(1, 'secret0'))
  await add()
  expect(screen.getByTestId('shared-added').textContent).toContain('Kim added.Choose Kim in the model picker to use them.')
  // The same link, opened once more meanwhile.
  await arrive(link(2, 'secret0', { ok: false, problem: 'already_added', providerId: SHARED_ID, sharerName: 'Kim' }))
  await press('shared-added-close')
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('does not call the name taken by the very provider it is adding', async () => {
  let answer!: (value: unknown) => void
  const arrived = link(1, 'secret0', { ...readable, sharerName: 'Lee' })
  const conn = fakeConnection(null, { preview: arrived.preview, add: new Promise(resolve => { answer = resolve }) })
  const dialog = (label: string) => createElement(SharedInviteDialog, {
    conn, arrived, onClose: () => {}, catalog: { providers: [{ ...catalog.providers[0]!, label }] } as unknown as BrowserLlmCatalog,
  })
  const { rerender } = await show(dialog('Sam'))
  await add()
  await act(async () => { rerender(inEnglish(dialog('Lee'))) })
  expect(screen.queryByText(/already/)).toBeNull()
  await act(async () => { answer({ ok: true, id: 'shared.ffffffffffff', status: 'online' }) })
  expect(screen.getByTestId('shared-added')).toBeTruthy()
})

it('says what is still missing when the sharer was not there', async () => {
  await open(null, { add: { ok: true, id: 'shared.ffffffffffff', status: 'waiting' } })
  await enter('shared-invite', 'an invite')
  await add()
  expect(screen.getByTestId('shared-added').textContent).toContain('Kim added. To finish, open it in Settings, under Models,')
})

it('keeps what was filled in when the same link is opened again, and starts over with another', async () => {
  const { arrive } = await open(link(1, 'first0'))
  await press('shared-name-edit')
  await enter('shared-provider-name', 'Kim at work')
  await press('shared-risk-accept')
  await arrive(link(2, 'first0'))
  expect(field('shared-provider-name').value).toBe('Kim at work')
  expect(field('shared-risk-accept').checked).toBe(true)
  await arrive(link(3, 'second0', { ...readable, sharerName: 'Lee' }))
  expect(screen.getByTestId('shared-provider-name-shown').textContent).toBe('Lee')
  expect(field('shared-risk-accept').checked).toBe(false)
})

it.each<[string, InvitePreview, string]>([
  ['was added already', { ok: false, problem: 'already_added', providerId: SHARED_ID, sharerName: 'Sam' }, 'You already added this invite as Sam.'],
  ['cannot be read', { ok: false, problem: 'incomplete' }, 'This invite link is incomplete.'],
])('says so when the invite of a link %s', async (_case, preview, said) => {
  await open(link(1, 'secret0', preview))
  expect(screen.getByTestId('shared-invite-problem').textContent).toContain(said)
  expect(field('shared-add-confirm').disabled).toBe(true)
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
  expect(screen.getByTestId('shared-added').textContent).toContain("Sam's new invite is in use.")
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
    conn, arrived, onClose: () => {},
    catalog: { providers: labels.map((label, at) => ({ ...catalog.providers[0]!, id: at === 0 ? SHARED_ID : `shared.${at}`, label })) } as unknown as BrowserLlmCatalog,
  })
  const { rerender } = await show(dialog('Sam'))
  await press('shared-replace-separate')
  await press('shared-name-edit')
  await enter('shared-provider-name', '')
  expect(field('shared-provider-name').placeholder).toBe('Sam 2')
  await add()
  expect(conn.asked.at(-1)).toEqual(['add', expect.objectContaining({ displayName: 'Sam 2' })])
  // Listed before the answer is here: the name stays the one it was added under.
  await act(async () => { rerender(inEnglish(dialog('Sam', 'Sam 2'))) })
  expect(field('shared-provider-name').placeholder).toBe('Sam 2')
})
