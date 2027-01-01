// @vitest-environment happy-dom
import { createElement, type ReactElement } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetHostFactsForTesting, rememberHostFacts } from '../../../browser/bridge/hostFacts'
import { getProductName } from '../../../branding/productName'
import { __setUiChannelForTest } from '../../../branding/updateChannels'
import { SHARED_PROVIDER_STATUSES } from '../../../browser/modelShare/consumer/sharedProviders'
import type { InvitePreview, SharedProviderView } from '../../../browser/modelShare/consumer/sharedProvidersState'
import { REQUEST_BASES_LIMITS } from '../../../browser/modelShare/delta/requestBases'
import { ModelSharingContext } from '../../../browser/webview/modelSharing/useModelSharing'
import { SettingsBridgeContext, type NexusSettingsBridge } from '../../../browser/webview/nexusSettingsBridge'
import { AddSharedProvider } from '../../../browser/webview/sharedProviders/AddSharedProvider'
import { SharedProviderPage } from '../../../browser/webview/sharedProviders/SharedProviderPage'
import { createTranslate } from '../../../browser/webview/i18n/translate'
import { endsSoon, mayWorkLater, rowStatus } from '../../../browser/webview/sharedProviders/sharedTexts'
import { SharedOfflineMark, SharedRowFacts, SharedRowStatus } from '../../../browser/webview/sharedProviders/SharedRow'
import { DAY, DOLLAR, NOW, SHARED_ID, fakeConnection, sharedProvider, show, type FakeConnection } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  forgetHostFactsForTesting()
  __setUiChannelForTest(null)
})

const LINK = 'https://share.velloc.app/#vshare1.secretsecret'
const readable = (patch: Partial<Extract<InvitePreview, { ok: true }>> = {}): InvitePreview => ({
  ok: true, sharerName: 'Sam', modelNames: ['Acme Large', 'Acme Small'], modelCount: 2, perDay: 3 * DOLLAR, isBudget: false, isFixed: false, useBy: NOW + 5 * DAY,
  sharingEnds: NOW + 30 * DAY, nameNeeded: false, asks: [], cannotTell: [], system: null, sameSharer: [], ...patch,
})
const within = (conn: FakeConnection, child: ReactElement) =>
  createElement(ModelSharingContext.Provider, { value: { conn, shown: false, open: () => {}, close: () => {} } }, child)
const names = (conn: FakeConnection) => conn.asked.map(([action]) => action)
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement
const enter = (id: string, value: string) => act(async () => { fireEvent.change(field(id), { target: { value } }) })
const press = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)) })
const accept = () => press('shared-risk-accept')
const problem = () => screen.queryByTestId('shared-invite-problem')?.textContent ?? null

it('lets an invite be tried again once the other side may have changed', () => {
  expect((['version_mismatch', 'sharer_offline', 'other_sharer'] as const).map(refusal => mayWorkLater(refusal))).toEqual([true, true, false])
})

it('keeps an invite that this computer may accept after an update or once its key opens', () => {
  expect((['client_outdated', 'key_locked', 'key_unreadable'] as const).map(refusal => mayWorkLater(refusal))).toEqual([true, true, false])
})

describe('adding what somebody shares', () => {
  const open = async (answers: Record<string, unknown>, patch: Partial<Parameters<typeof AddSharedProvider>[0]> = {}) => {
    const conn = fakeConnection(null, answers)
    const onAdded = vi.fn()
    await show(within(conn, createElement(AddSharedProvider, {
      conn, isNameTaken: name => name === 'Taken', labelOf: () => 'My Sam', onCancel: () => {}, onAdded, ...patch,
    })))
    return { conn, onAdded }
  }

  it('shows what the invite says and stops there', async () => {
    const { conn } = await open({ preview: readable({ modelCount: 5 }) })
    expect(field('shared-add-confirm').disabled).toBe(true)
    await enter('shared-invite', LINK)
    const page = screen.getByTestId('shared-add-dialog').textContent!
    for (const said of ['Acme Large, Acme Small and 3 more', 'About $1.50 of use a day (half: not signed in)', 'Sam is sharing models with you']) expect(page).toContain(said)
    expect(names(conn)).toEqual(['preview'])
  })

  it('reads the invite again after starting over, where this computer could use none', async () => {
    const { conn } = await open({ preview: { ok: false, problem: 'key_unreadable', sharerName: 'Sam' } })
    await enter('shared-invite', LINK)
    await press('shared-start-over')
    conn.answers.preview = readable()
    await press('shared-start-over-dialog-confirm')
    expect(names(conn)).toEqual(['preview', 'startOver', 'preview'])
    expect(screen.queryByTestId('shared-start-over')).toBeNull()
    expect(screen.getByTestId('shared-add-dialog').textContent).toContain('Sam is sharing models with you')
  })

  it.each([['client_outdated', 'newer version'], ['key_locked', 'key']] as const)('says what helps with %s, not to start over', async (code, said) => {
    const { conn } = await open({ preview: { ok: false, problem: code, sharerName: 'Sam' } })
    await enter('shared-invite', LINK)
    expect(screen.getByTestId('shared-add-dialog').textContent).toContain(said)
    expect(screen.queryByTestId('shared-start-over')).toBeNull()
    expect(names(conn)).toEqual(['preview'])
  })

  it('does not leave the invite readable in the box', async () => {
    await open({ preview: readable() })
    await enter('shared-invite', LINK)
    expect(field('shared-invite').value).not.toContain('secret')
  })

  it('offers no choice about direct connections, and adds with them allowed', async () => {
    const { conn } = await open({ preview: readable(), add: { ok: true, id: SHARED_ID, status: 'online' } })
    await enter('shared-invite', LINK)
    await press('shared-more-open')
    expect(screen.queryByTestId('shared-direct-switch')).toBeNull()
    await enter('shared-your-name', 'Ada')
    await accept()
    await press('shared-add-confirm')
    expect(conn.asked.at(-1)).toEqual(['add', expect.not.objectContaining({ direct: expect.anything() })])
  })

  it('contacts the sharer once it is pressed, and says how it went', async () => {
    const { conn, onAdded } = await open({ preview: readable(), add: { ok: true, id: SHARED_ID, status: 'online' } })
    await enter('shared-invite', LINK)
    await press('shared-more-open')
    expect(field('shared-provider-name').value).toBe('Sam')
    await enter('shared-provider-name', ' Sam at work ')
    await enter('shared-your-name', 'Ada')
    await accept()
    await press('shared-add-confirm')
    expect(conn.asked.at(-1)).toEqual(['add', { text: LINK, displayName: 'Sam at work', name: 'Ada', riskAccepted: true, infoAgreed: false }])
    expect(onAdded).toHaveBeenCalledWith({ ok: true, id: SHARED_ID, status: 'online', sharerName: 'Sam' })
  })

  it('adds nothing until the risk was agreed to, for the invite on screen', async () => {
    const { conn } = await open({ preview: readable() })
    await enter('shared-invite', LINK)
    await enter('shared-your-name', 'Ada')
    const privacy = screen.getByTestId('shared-trust')
    expect(privacy.textContent).toContain("What you send passes through Sam's computer on its way to the model.")
    expect(privacy.textContent).toContain('Use this only if both are true: you trust Sam, and what you send is not sensitive.')
    expect(privacy.textContent).not.toContain('What we cannot promise')
    await press('shared-trust-open')
    const minutes = Math.ceil(REQUEST_BASES_LIMITS.idleMs / 60_000)
    expect(privacy.textContent).toContain(`about ${minutes} minutes at most`)
    expect(privacy.querySelectorAll('li')).toHaveLength(5)
    expect(field('shared-add-confirm').getAttribute('aria-describedby')).toBe(screen.getByTestId('shared-add-missing').id)
    expect(field('shared-add-confirm').disabled).toBe(true)
    await act(async () => { fireEvent.submit(screen.getByTestId('shared-add-confirm').closest('form')!) })
    expect(names(conn)).not.toContain('add')
    await accept()
    expect(field('shared-add-confirm').disabled).toBe(false)
    await act(async () => { fireEvent.paste(field('shared-invite'), { clipboardData: { getData: () => `${LINK}other` } }) })
    expect(field('shared-risk-accept').checked).toBe(false)
    expect(field('shared-add-confirm').disabled).toBe(true)
  })

  it('lists what the sharer asks for, and adds only once that is ticked too, for the invite on screen', async () => {
    // What the page knows of the system itself is not what the runtime sends.
    rememberHostFacts({ osVersion: 'Linux 7.0.0-56-generic' })
    const { conn } = await open({ preview: readable({ asks: ['system', 'country', 'ip'], system: { os: 'Ubuntu 24.04', arch: 'x86_64', version: '1.155.4.91' } }), add: { ok: false, refusal: 'info_needed' } })
    await enter('shared-invite', LINK)
    await enter('shared-your-name', 'Ada')
    expect(screen.getByTestId('shared-asks-system').textContent).toContain(`Ubuntu 24.04 · x64 · ${getProductName()} 1.155.4.91`)
    expect(screen.getByTestId('shared-asks-country').textContent).toContain('Country or region')
    expect(screen.getByTestId('shared-asks-ip').textContent).toContain('IP address')
    expect(screen.queryByTestId('shared-asks-device')).toBeNull()
    // The ticks may be out of view, so the line beside the button names the one still to be made.
    const missing = () => screen.getByTestId('shared-add-missing').textContent
    expect(missing()).toBe('Agree to tell Sam this, or choose Not now.')
    await press('shared-asks-agree')
    expect(missing()).toBe('To accept, tick “I understand, and I use this at my own risk” first.')
    await press('shared-asks-agree')
    await accept()
    expect(field('shared-asks-agree').checked).toBe(false)
    expect(field('shared-add-confirm').disabled).toBe(true)
    await press('shared-asks-agree')
    expect(missing()).toBe('')
    await press('shared-add-confirm')
    expect(conn.asked.at(-1)).toEqual(['add', expect.objectContaining({ infoAgreed: true })])
    expect(problem()).toContain('Ask Sam for the link again')
    expect(screen.queryByTestId('shared-add-confirm')).toBeNull()
    await act(async () => { fireEvent.paste(field('shared-invite'), { clipboardData: { getData: () => `${LINK}other` } }) })
    expect(field('shared-asks-agree').checked).toBe(false)
  })

  it('says so when this version cannot tell what is asked for, and says nothing when nothing is', async () => {
    await open({ preview: readable({ asks: ['device'], cannotTell: ['device'] }) })
    await enter('shared-invite', LINK)
    await accept()
    expect(screen.getByTestId('shared-asks-cannot').textContent).toContain("can't tell this: Device code")
    expect(field('shared-add-confirm').disabled).toBe(true)
    cleanup()
    await open({ preview: readable() })
    await enter('shared-invite', LINK)
    expect(screen.getByTestId('shared-seen-hint').textContent).toBe('Sam sees this name.')
    await press('shared-trust-open')
    for (const id of ['shared-asks', 'shared-asks-cannot', 'shared-system-note']) expect(screen.queryByTestId(id)).toBeNull()
  })

  it('asks who the person is, and says it when the places are gone', async () => {
    const { conn } = await open({ preview: readable({ nameNeeded: true }), add: { ok: false, refusal: 'no_places_left' } })
    await enter('shared-invite', LINK)
    await accept()
    await press('shared-add-confirm')
    expect(names(conn)).not.toContain('add')
    expect(screen.getByTestId('shared-add-dialog').textContent).toContain('Enter your name.')
    await enter('shared-your-name', 'Ada')
    await press('shared-add-confirm')
    expect(conn.asked.at(-1)).toEqual(['add', { text: LINK, displayName: 'Sam', name: 'Ada', riskAccepted: true, infoAgreed: false }])
    expect(problem()).toBe('This invite has no places left. Ask Sam for a new one.')
    // This invite can never be accepted here.
    expect(screen.queryByTestId('shared-add-confirm')).toBeNull()
    expect(screen.getByTestId('shared-add-close')).toBeTruthy()
  })

  it('waits longer than the runtime may need, and cannot be cancelled once the sharer is asked', async () => {
    let answer!: (outcome: unknown) => void
    const onCancel = vi.fn()
    const { conn } = await open({ preview: readable(), add: new Promise(resolve => { answer = resolve }) }, { onCancel })
    await enter('shared-invite', LINK)
    await enter('shared-your-name', 'Ada')
    await accept()
    await press('shared-add-confirm')
    fireEvent.keyDown(screen.getByTestId('shared-add-dialog'), { key: 'Escape' })
    expect(onCancel).not.toHaveBeenCalled()
    expect(conn.waits.at(-1)).toBeGreaterThan(90_000)
    expect(field('shared-add-cancel').disabled).toBe(true)
    await act(async () => answer({ ok: false, refusal: 'relay_unreachable' }))
    expect(field('shared-add-cancel').disabled).toBe(false)
    expect(field('shared-add-confirm').textContent).toBe('Try again')
    expect(field('shared-risk-accept').checked).toBe(true)
    await press('shared-add-cancel')
    expect(onCancel).toHaveBeenCalledWith(true)
  })

  it.each<[string, Record<string, string>, string]>([
    ['the preferred name', { callName: 'Ada', fullName: 'Ada Lovelace' }, 'Ada'],
    ['nothing, not even the full name or the account', { callName: '', fullName: 'Ada Lovelace' }, ''],
  ])('proposes as the own name %s, which can be changed or emptied', async (_from, values, proposed) => {
    rememberHostFacts({ home: 'C:\\Users\\ada77' })
    const conn = fakeConnection(null, { preview: readable({ asks: ['system'], system: { os: 'Windows 11 Pro 10.0.26200' } }) })
    const bridge = { request: async () => ({ values, source: 'file' }), subscribeEvents: () => () => {} } as unknown as NexusSettingsBridge
    await show(createElement(SettingsBridgeContext.Provider, { value: bridge }, createElement(AddSharedProvider, {
      conn, isNameTaken: () => false, labelOf: () => undefined, onCancel: () => {}, onAdded: () => {},
    })))
    await enter('shared-invite', LINK)
    expect(field('shared-your-name').value).toBe(proposed)
    // Short beside the name, and in full, as it is sent, among the details.
    expect(screen.getByTestId('shared-seen-hint').textContent).toMatch(/^Sam also sees: Windows 11 Pro( · \S+)?$/)
    await press('shared-trust-open')
    expect(screen.getByTestId('shared-system-note').textContent).toMatch(/^Sam also sees this computer's system, updated each time .+ connects: Windows 11 Pro 10\.0\.26200/)
    await enter('shared-your-name', '')
    expect(field('shared-your-name').value).toBe('')
  })

  it('takes no name another provider has', async () => {
    await open({ preview: readable() })
    await enter('shared-invite', LINK)
    await press('shared-more-open')
    await enter('shared-provider-name', 'Taken')
    await accept()
    expect(field('shared-add-confirm').disabled).toBe(true)
    expect(field('shared-provider-name').getAttribute('aria-invalid')).toBe('true')
  })

  it.each<[InvitePreview, string]>([
    [{ ok: false, problem: 'notAnInvite' }, "This isn't a sharing invite."],
    [{ ok: false, problem: 'incomplete' }, 'This invite link is incomplete.'],
    [{ ok: false, problem: 'newerVersion' }, 'This invite needs a newer version of'],
    [{ ok: false, problem: 'own_invite', sharerName: 'Sam' }, 'This invite was made on this computer.'],
    [{ ok: false, problem: 'already_added', sharerName: 'Sam', providerId: SHARED_ID }, 'You already added this invite as My Sam.'],
    [{ ok: false, problem: 'past_deadline', sharerName: 'Sam', useBy: NOW - DAY }, 'This invite was not used in time.'],
  ])('says what is wrong with %o', async (preview, said) => {
    await open({ preview })
    await enter('shared-invite', LINK)
    expect(problem()).toContain(said)
    expect(field('shared-add-confirm').disabled).toBe(true)
  })

  it('says so when the runtime cannot be asked', async () => {
    const { onAdded } = await open({ preview: readable(), add: new Error('gone') })
    await enter('shared-invite', LINK)
    await enter('shared-your-name', 'Ada')
    await accept()
    await press('shared-add-confirm')
    expect(problem()).not.toBeNull()
    expect(onAdded).not.toHaveBeenCalled()
  })
})

describe('the page of a shared provider', () => {
  const open = async (provider: SharedProviderView, answers: Record<string, unknown> = {}) => {
    const conn = fakeConnection(null, answers)
    conn.publishShared(provider)
    const onRename = vi.fn()
    await show(within(conn, createElement(SharedProviderPage, {
      id: SHARED_ID, name: 'Sam', isNameTaken: name => name === 'Taken', labelOf: () => undefined, onRename, onRemove: () => {},
    })))
    return { conn, onRename }
  }
  const state = () => screen.getByTestId('shared-state').textContent!

  it('checks once when it opens and then only when asked to', async () => {
    const { conn } = await open(sharedProvider())
    expect(conn.asked).toEqual([['check', { id: SHARED_ID }]])
    conn.publishShared(sharedProvider({ status: 'offline' }))
    expect(names(conn)).toEqual(['check'])
    await press('shared-refresh')
    expect(conn.asked.slice(1)).toEqual([['check', { id: SHARED_ID, pressed: true }]])
  })

  it('says what was told, lets the person have it deleted, and says so until it is', async () => {
    const { conn } = await open(sharedProvider({ told: ['device', 'ip'] }))
    expect(screen.getByTestId('shared-told').textContent).toContain('You gave Sam this information: Device code, IP address')
    await press('shared-told-delete')
    expect(conn.asked.at(-1)).toEqual(['takeBackInfo', { id: SHARED_ID }])
    await act(async () => conn.publishShared(sharedProvider({ told: ['device', 'ip'], forgetting: true })))
    expect(screen.getByTestId('shared-told-deleting').textContent).toContain("reaches Sam's computer")
    await act(async () => conn.publishShared(sharedProvider()))
    expect(screen.queryByTestId('shared-told-deleting')).toBeNull()
    expect(screen.queryByTestId('shared-told')).toBeNull()
  })

  it('shows both figures of a reply that is disputed, and lets the person take the sharer\u2019s', async () => {
    const stated = { input: 40_000, output: 12, cost: 402 }
    const { conn } = await open(sharedProvider({
      billDispute: { reason: 'input', modelName: 'Acme Large', stated, most: { input: 21_000, output: 8_000 } },
    }))
    const said = () => screen.getByTestId('shared-bill-dispute').textContent
    expect(said()).toContain("Sam's computer reported 40,000 input and 12 output tokens ($0.0402) for a reply from Acme Large.")
    expect(said()).toContain('at most 21,000 input and 8,000 output tokens')
    await act(async () => conn.publishShared(sharedProvider({ billDispute: { reason: 'unknown_request', modelName: null, stated, most: null } })))
    expect(said()).toContain('This computer has no record of that request.')
    await press('shared-bill-accept')
    expect(conn.asked.at(-1)).toEqual(['acceptBill', { id: SHARED_ID }])
    await act(async () => conn.publishShared(sharedProvider()))
    expect(screen.queryByTestId('shared-bill-dispute')).toBeNull()
  })

  it.each(['stopped', 'ended'] as const)('offers no deletion once access is over (%s), and says who has it', async status => {
    await open(sharedProvider({ status, told: ['ip'], forgetting: true }))
    expect(screen.getByTestId('shared-told-kept').textContent).toContain('To have it deleted, ask Sam.')
    expect(screen.queryByTestId('shared-told-delete')).toBeNull()
    expect(screen.queryByTestId('shared-told-deleting')).toBeNull()
  })

  it('shows the allowance as a part, the end and the models', async () => {
    await open(sharedProvider({ models: [{ row: 'r1', displayName: 'Acme Large', contextLength: 200_000, effortCapped: true }] }))
    expect(state()).toContain('Sam is online.')
    expect(state()).toContain('38% used')
    expect(state()).toContain('Shared until')
    expect(screen.getByTestId('shared-models').textContent).toContain('Acme Large')
    expect(screen.getByTestId('shared-provider-page').textContent).toContain('Sam limits the effort these models can use.')
  })

  it('shows a budget as what there is in all, with no day and no time it begins anew', async () => {
    await open(sharedProvider({ allowance: { ...sharedProvider().allowance!, isBudget: true, resetsAt: 0 } }))
    expect(state()).toContain('Budget')
    expect(state()).toContain('38% used')
    expect(state()).toContain('About $3.00 of use in all')
    expect(state()).not.toMatch(/today|a day|Resets/i)
  })

  it.each<[Partial<SharedProviderView>, string, boolean]>([
    [{ status: 'offline' }, 'is not running.', false],
    [{ status: 'paused' }, "Sam's sharing is paused.", false],
    [{ status: 'waiting', redeemBy: NOW + DAY, allowance: null, models: [], checkedAt: null }, 'Waiting for Sam.', false],
    [{ status: 'relay_unreachable' }, "Can't reach the relay.", false],
    [{ status: 'version_mismatch' }, 'is a different version.', false],
    [{ status: 'client_outdated' }, 'need a newer version', false],
    [{ status: 'key_locked' }, "can't use its key right now", false],
    [{ status: 'key_unreadable' }, 'Choose Start over\u2026 and ask for new invites.', false],
    [{ status: 'ended' }, 'Sharing ended', false],
    [{ status: 'stopped' }, 'Sam stopped sharing with you.', true],
    [{ status: 'invite_used' }, 'This invite was already used.', true],
    [{ status: 'invite_used', severalPlaces: true }, 'This invite has no places left.', true],
    [{ status: 'invite_invalid' }, 'This invite is not valid.', true],
    [{ status: 'invite_lapsed', redeemBy: NOW - DAY }, 'This invite was not used in time.', true],
  ])('says what %o means, and offers a new invite first where only that helps', async (patch, said, replace) => {
    await open(sharedProvider(patch))
    expect(state()).toContain(said)
    expect(screen.getByTestId('shared-state').contains(screen.getByTestId('shared-replace'))).toBe(replace)
  })

  it('says that the key could not be used, though nothing new is known of the provider', async () => {
    const { conn } = await open(sharedProvider(), { check: { status: 'key_locked' } })
    expect(state()).toContain("can't use its key right now")
    // What becomes known of it later is what is said then.
    conn.publishShared(sharedProvider({ status: 'stopped', checkedAt: (NOW + 1) * 1000 }))
    expect(state()).toContain('Sam stopped sharing with you.')
    conn.publishShared(sharedProvider())
    expect(state()).toContain("can't use its key right now")
    conn.answers.check = { status: 'online' }
    await press('shared-refresh')
    expect(state()).not.toContain('key')
  })

  it('starts over after a yes, where nothing shared can be opened again', async () => {
    const { conn } = await open(sharedProvider({ status: 'key_locked' }))
    expect(screen.queryByTestId('shared-start-over')).toBeNull()
    conn.publishShared(sharedProvider({ status: 'key_unreadable' }))
    await press('shared-start-over')
    expect(names(conn)).toEqual(['check'])
    expect(screen.getByTestId('shared-start-over-dialog').textContent).toContain('until you use a new invite from them')
    await press('shared-start-over-dialog-confirm')
    expect(conn.asked.at(-1)).toEqual(['startOver', {}])
    expect(screen.queryByTestId('shared-start-over-dialog')).toBeNull()
  })

  it('says to update, not to start over, while none of the keys can be read', async () => {
    await open(sharedProvider({ status: 'client_outdated' }), { check: { status: 'client_outdated' } })
    expect(state()).toContain('newer version')
    expect(screen.queryByTestId('shared-start-over')).toBeNull()
  })

  it('says the same in the dialog for a new invite', async () => {
    await open(sharedProvider({ status: 'stopped' }), { preview: { ok: false, problem: 'client_outdated', sharerName: 'Sam' } })
    await press('shared-replace')
    await enter('shared-invite', LINK)
    expect(screen.getByTestId('shared-replace-dialog').textContent).toContain('newer version')
    expect(screen.queryByTestId('shared-start-over')).toBeNull()
  })

  it.each(['client_outdated', 'key_locked', 'key_unreadable'] as const)('does not say in the list that the sharing ended with %s', status => {
    expect(rowStatus(sharedProvider({ status }), { t: createTranslate('en'), locale: 'en', now: NOW })).toMatchObject({ tone: 'warn', text: 'Not usable now' })
  })

  it('says offline in the list only of somebody who is, and of the others why not', () => {
    const said = (status: SharedProviderView['status']) => rowStatus(sharedProvider({ status }), { t: createTranslate('en'), locale: 'en', now: NOW })
    expect(said('offline').text).toMatch(/^Offline · checked /)
    expect(said('version_mismatch')).toMatchObject({ tone: 'warn', text: expect.stringMatching(/^Different version · checked /) })
    expect(said('version_mismatch').hint).toContain('only when both computers run the same version')
    expect(said('relay_unreachable')).toMatchObject({ tone: 'quiet', text: expect.stringMatching(/^Relay not reached · checked /) })
    expect(SHARED_PROVIDER_STATUSES.filter(status => said(status).text.startsWith('Offline'))).toEqual(['offline'])
  })

  it('counts the days to the end by the calendar', () => {
    const at = (day: number, hour: number) => Math.floor(new Date(2027, 2, day, hour).getTime() / 1000)
    const said = (ends: number) => {
      const provider = sharedProvider()
      return endsSoon({ ...provider, allowance: { ...provider.allowance!, sharingEnds: ends } }, { t: createTranslate('en'), locale: 'en', now: at(10, 22) })
    }
    expect(said(at(10, 23))).toContain('ends today')
    expect(said(at(11, 1))).toContain('ends tomorrow')
    expect(said(at(12, 1))).toContain('ends in 2 days')
    expect(said(at(18, 1))).toBeNull()
  })

  it('takes a new invite that asks for something only once that is ticked', async () => {
    const { conn } = await open(sharedProvider(), {
      preview: readable({ asks: ['system', 'ip'], system: { os: 'Ubuntu 24.04' } }), replaceInvite: { ok: true, id: SHARED_ID, status: 'online' },
    })
    await press('shared-replace')
    await enter('shared-invite', LINK)
    await enter('shared-your-name', 'Ada')
    expect(screen.getByTestId('shared-asks-system').textContent).toContain('Ubuntu 24.04')
    expect(field('shared-replace-confirm').disabled).toBe(true)
    await press('shared-asks-agree')
    await press('shared-replace-confirm')
    expect(conn.asked.at(-1)).toEqual(['replaceInvite', { id: SHARED_ID, text: LINK, name: 'Ada', infoAgreed: true }])
  })

  it('proposes only the preferred name with a new invite', async () => {
    rememberHostFacts({ home: 'C:\\Users\\ada77' })
    const bridgeWith = (callName: string) =>
      ({ request: async () => ({ values: { callName, fullName: 'Ada Lovelace' }, source: 'file' }), subscribeEvents: () => () => {} }) as unknown as NexusSettingsBridge
    for (const callName of ['Ada', '']) {
      const conn = fakeConnection(null, { preview: readable() })
      conn.publishShared(sharedProvider({ status: 'stopped' }))
      await show(within(conn, createElement(SettingsBridgeContext.Provider, { value: bridgeWith(callName) }, createElement(SharedProviderPage, {
        id: SHARED_ID, name: 'Sam', isNameTaken: () => false, labelOf: () => undefined, onRename: () => {}, onRemove: () => {},
      }))))
      await press('shared-replace')
      await enter('shared-invite', LINK)
      expect(field('shared-your-name').value).toBe(callName)
      expect(screen.getByTestId('shared-replace-dialog').textContent!.includes(createTranslate('en')('settings.models.shared.yourNameRequired'))).toBe(callName === '')
      cleanup()
    }
  })

  it('starts over from the dialog for a new invite too, which goes with the provider', async () => {
    const { conn } = await open(sharedProvider({ status: 'stopped' }), { preview: { ok: false, problem: 'key_unreadable', sharerName: 'Sam' } })
    await press('shared-replace')
    await enter('shared-invite', LINK)
    await press('shared-start-over')
    await press('shared-start-over-dialog-confirm')
    expect(conn.asked.at(-1)).toEqual(['startOver', {}])
    expect(screen.queryByTestId('shared-replace-dialog')).toBeNull()
  })

  it('keeps the provider when its invite is replaced', async () => {
    const { conn } = await open(sharedProvider({ status: 'stopped' }), {
      preview: readable(), replaceInvite: { ok: false, refusal: 'other_sharer' },
    })
    await press('shared-replace')
    await enter('shared-invite', LINK)
    await enter('shared-your-name', 'Ada')
    await press('shared-replace-confirm')
    expect(conn.asked.at(-1)).toEqual(['replaceInvite', { id: SHARED_ID, text: LINK, name: 'Ada', infoAgreed: false }])
    expect(problem()).toBe('This invite is from someone else. Add it as a new provider instead.')
    conn.answers.replaceInvite = { ok: true, id: SHARED_ID, status: 'online' }
    await press('shared-replace-confirm')
    expect(screen.queryByTestId('shared-replace-dialog')).toBeNull()
  })

  it('saves another name when the field is left, but none that is taken or empty', async () => {
    const { onRename } = await open(sharedProvider())
    for (const name of ['Taken', '  ', 'Sam at work']) {
      await enter('shared-provider-name', name)
      fireEvent.blur(field('shared-provider-name'))
    }
    expect(onRename.mock.calls).toEqual([['Sam at work']])
  })
})

describe('the row and the mark in the picker', () => {
  const row = async (provider: SharedProviderView) => {
    const conn = fakeConnection(null)
    conn.publishShared(provider)
    const { container } = await show(within(conn, createElement('div', null,
      createElement(SharedRowFacts, { id: SHARED_ID }), createElement(SharedRowStatus, { id: SHARED_ID }),
      createElement(SharedOfflineMark, { id: SHARED_ID, testId: 'offline' }))))
    return { conn, text: container.textContent! }
  }

  it('say how the two are connected, and nothing when they are not', async () => {
    await row(sharedProvider({ way: 'direct' }))
    expect(screen.getByTestId(`models-provider-way-${SHARED_ID}`).textContent).toBe('Connected directly now.')
    cleanup()
    await row(sharedProvider({ way: null }))
    expect(screen.queryByTestId(`models-provider-way-${SHARED_ID}`)).toBeNull()
  })

  it('say what the last check found and start none', async () => {
    const { conn, text } = await row(sharedProvider())
    expect(text).toContain('62% left today')
    expect(text).toContain('Online · checked')
    expect(conn.asked).toEqual([])
  })

  it.each<[Partial<SharedProviderView>, string]>([
    [{ status: 'allowance_used_up' }, 'Used up for today'],
    [{ allowance: { ...sharedProvider().allowance!, isBudget: true, resetsAt: 0 } }, '62% left'],
    [{ status: 'allowance_used_up', allowance: { ...sharedProvider().allowance!, isBudget: true, usedPercent: 100, resetsAt: 0 } }, 'Budget used up'],
    [{ status: 'waiting', checkedAt: null }, 'Waiting for Sam'],
    [{ status: 'paused' }, 'Paused · checked'],
    [{ status: 'stopped' }, 'Sharing ended'],
    [{ checkedAt: null }, 'Not checked yet'],
    [{ checking: true }, 'Checking…'],
  ])('say %o in words', async (patch, said) => {
    expect((await row(sharedProvider(patch))).text).toContain(said)
  })

  it('call a sharer offline in the picker only while that is recent', async () => {
    await row(sharedProvider({ status: 'offline' }))
    expect(screen.queryByTestId('offline')).not.toBeNull()
    cleanup()
    await row(sharedProvider({ status: 'offline', checkedAt: (NOW - 1_200) * 1000 }))
    expect(screen.queryByTestId('offline')).toBeNull()
  })
})

it('the page offers no choice about direct connections', async () => {
  const conn = fakeConnection(null)
  await show(within(conn, createElement(SharedProviderPage, {
    id: SHARED_ID, name: 'Sam', isNameTaken: () => false, labelOf: () => undefined, onRename: () => {}, onRemove: () => {},
  })))
  conn.publishShared(sharedProvider({ way: 'direct' }))
  expect(screen.getByTestId('shared-trust-open')).toBeTruthy()
  expect(screen.queryByTestId('shared-direct-switch')).toBeNull()
})
