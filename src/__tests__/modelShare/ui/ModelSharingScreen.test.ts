// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { ModelSharingState } from '../../../browser/modelShare/modelSharingState'
import type { SharerView } from '../../../browser/modelShare/sharer/sharerView'
import { ModelSharingScreen } from '../../../browser/webview/modelSharing/ModelSharingScreen'
import { useSharingAct } from '../../../browser/webview/modelSharing/useModelSharing'
import { facts } from '../sharer/fixtures'
import { DAY, DOLLAR, NOW, fakeConnection, invite, person, sharing, show, view, type FakeConnection } from './rig'

const clipboard = vi.hoisted(() => ({ writeClipboard: vi.fn<(text: string) => Promise<boolean>>() }))
vi.mock('../../../utils/clipboard', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../utils/clipboard')>()),
  writeClipboard: clipboard.writeClipboard,
}))
const prefs = vi.hoisted(() => ({ getSystemPrefs: vi.fn() }))
vi.mock('../../../browser/webview/nexusBridgeActions', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../browser/webview/nexusBridgeActions')>()),
  getSystemPrefs: prefs.getSystemPrefs,
}))

const LINK = 'https://share.example/s#vshare1.SECRETCODE'
const MADE = { ok: true, inviteId: 'i9', useBy: NOW + 7 * DAY, link: LINK }

const close = vi.fn()
const openSettings = vi.fn()

beforeEach(() => {
  __setUiChannelForTest('beta')
  clipboard.writeClipboard.mockResolvedValue(true)
  prefs.getSystemPrefs.mockResolvedValue({ backgroundModeEnabled: true, launcherEnabled: true })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  __setUiChannelForTest(null)
})

async function open(patch: Partial<SharerView> = {}, answers: Record<string, unknown> = {}, state: Partial<ModelSharingState> = {}) {
  const conn = fakeConnection(sharing({ sharing: view(patch), ...state }), answers)
  const shown = await show(createElement(ModelSharingScreen, {
    source: { conn, shown: true, open: () => {}, close },
    transport: {} as never,
    onOpenSettings: openSettings,
  }))
  return { conn, ...shown }
}
/** What was asked for, without the reads the screen makes by itself. */
const changes = (conn: FakeConnection) => conn.asked.filter(([action]) => !['show', 'listModels', 'usage', 'markSeen'].includes(action))
const press = (testId: string) => act(async () => { fireEvent.click(screen.getByTestId(testId)) })
const pick = async (testId: string, option: string) => {
  fireEvent.pointerDown(screen.getByTestId(testId))
  fireEvent.click(screen.getByTestId(testId))
  const found = await screen.findByTestId(`${testId}-${option}`)
  await act(async () => { fireEvent.click(found) })
}
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } })
const fromMenu = async (id: string, action: string) => {
  fireEvent.pointerDown(screen.getByTestId(`model-sharing-menu-${id}`), { button: 0, ctrlKey: false })
  const found = await screen.findByTestId(`model-sharing-menu-${id}-${action}`)
  await act(async () => { fireEvent.click(found) })
}

describe('opening and leaving the screen', () => {
  it('asks the runtime to load its side, takes the focus, and marks people seen on the way out', async () => {
    const { conn, unmount } = await open()
    expect(conn.asked.some(([action]) => action === 'show')).toBe(true)
    expect(document.activeElement?.textContent).toBe('Model sharing')
    expect(conn.asked.some(([action]) => action === 'markSeen')).toBe(false)
    unmount()
    expect(conn.asked.at(-1)![0]).toBe('markSeen')
  })

  it('asks again once the runtime is back, which has forgotten that someone looks', async () => {
    const { conn } = await open()
    const shows = () => conn.asked.filter(([action]) => action === 'show').length
    expect(shows()).toBe(1)
    conn.link('reconnecting')
    expect(shows()).toBe(1)
    conn.link('ready')
    expect(shows()).toBe(2)
  })

  it('reads the models only once the runtime can answer, so opening it shows no failure', async () => {
    const { conn } = await open({}, {}, { phase: 'starting', sharing: null })
    expect(conn.asked.some(([action]) => action === 'listModels')).toBe(false)
    await act(async () => conn.publish(sharing()))
    expect(conn.asked.some(([action]) => action === 'listModels')).toBe(true)
    expect(screen.queryByTestId('model-sharing-failure')).toBeNull()
  })

  it('closes on Escape, unless a dialog took it', async () => {
    await open()
    await press('model-sharing-invite')
    fireEvent.keyDown(screen.getByTestId('model-sharing-invite-dialog'), { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('model-sharing-invite-dialog')).toBeNull())
    fireEvent.keyDown(screen.getByTestId('model-sharing-screen'), { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('stays with everything in it when sharing is turned off', async () => {
    const { conn } = await open({}, {}, { on: false, phase: 'off' })
    expect(screen.getByTestId('model-sharing-status').dataset.kind).toBe('off')
    expect(screen.getByTestId('model-sharing-person-p1')).toBeTruthy()
    await fromMenu('p1', 'pause')
    expect(changes(conn)).toEqual([['pausePerson', { id: 'p1', paused: true }]])
  })
})

describe('the switch', () => {
  it('says what sharing means the first time, and turns it on only after a yes', async () => {
    const { conn } = await open({}, {}, { on: false, phase: 'off', noticeRead: false })
    await press('model-sharing-switch')
    expect(changes(conn)).toEqual([])
    await press('model-sharing-cancel')
    expect(changes(conn)).toEqual([])
    await press('model-sharing-switch')
    await press('model-sharing-confirm')
    expect(changes(conn)).toEqual([['setOn', { on: true, noticeRead: true }]])
  })

  it('asks before cutting someone off, and not when nobody is being served', async () => {
    const { conn } = await open({ using: { people: 2, only: null } })
    await press('model-sharing-switch')
    expect(screen.getByTestId('model-sharing-confirm-off').textContent).toContain('2 people')
    conn.publish(sharing({ sharing: view() }))
    await press('model-sharing-cancel')
    await press('model-sharing-switch')
    expect(changes(conn)).toEqual([['setOn', { on: false }]])
  })
})

describe('the status line', () => {
  it.each([
    [{ relay: 'unreachable' as const, attention: [{ kind: 'relay' as const }] }, 'model-sharing-open-network', 'network'],
    [{ attention: [{ kind: 'provider' as const, id: 'acme', label: 'Acme' }] }, 'model-sharing-open-models', 'models'],
  ])('leads to the settings that help (%#)', async (patch, button, section) => {
    await open(patch)
    await press(button)
    expect(openSettings).toHaveBeenCalledWith(section)
  })

  it('tries the relay again when told to', async () => {
    const { conn } = await open({ relay: 'unreachable', attention: [{ kind: 'relay' }] })
    await press('model-sharing-retry')
    expect(changes(conn)).toEqual([['retryRelay', {}]])
  })

  it('takes the focus to who waits', async () => {
    const waits = person({ id: 'p2', name: 'Mia', standing: 'awaiting' })
    await open({ roster: [person(), waits], attention: [{ kind: 'awaiting', id: 'p2', name: 'Mia' }] })
    screen.getByTestId('model-sharing-decline-p2').scrollIntoView = () => {}
    await press('model-sharing-review')
    expect(document.activeElement).toBe(screen.getByTestId('model-sharing-decline-p2'))
  })

  it('says that sharing ends with the window while the app does not stay in the background', async () => {
    prefs.getSystemPrefs.mockResolvedValue({ backgroundModeEnabled: false, launcherEnabled: false })
    await open()
    await press('model-sharing-open-general')
    expect(openSettings).toHaveBeenCalledWith('general')
  })
})

describe('the people on the list', () => {
  const text = (id: string) => screen.getByTestId(`model-sharing-person-${id}`).textContent!

  it('says how each one stands', async () => {
    await open({
      roster: [
        person({ id: 'busy', using: true, usedToday: DOLLAR }),
        person({ id: 'spent', usedToday: 3 * DOLLAR, lastUsedAt: NOW - 60 }),
        person({ id: 'idle', paused: true, lastUsedAt: NOW - 7_300, sharingEnds: NOW + 3 * DAY - 60 }),
        person({ id: 'waiting', standing: 'invited', invite: { id: 'i5', useBy: NOW + DAY } }),
        person({ id: 'missed', standing: 'lapsed' }),
      ],
    })
    expect(text('busy')).toContain('Using now')
    expect(text('busy')).toContain('$1.00 of $3.00 today')
    expect(text('spent')).toContain('Allowance used up for today')
    expect(text('idle')).toMatch(/Paused.*Last used 2 hours ago.*Sharing ends in 3 days/)
    expect(text('waiting')).toContain('Invite not used yet')
    expect(text('waiting')).not.toContain('$')
    expect(text('missed')).toContain('Invite was not used in time')
  })

  it('lets someone in or turns them away without a question', async () => {
    const { conn } = await open({ roster: [person({ standing: 'awaiting', nameTyped: true })] })
    expect(text('p1')).toContain('They typed this name themselves.')
    await press('model-sharing-allow-p1')
    await press('model-sharing-decline-p1')
    expect(changes(conn)).toEqual([
      ['answerPerson', { id: 'p1', allow: true }],
      ['answerPerson', { id: 'p1', allow: false }],
    ])
  })

  it('stops sharing with someone only after a yes', async () => {
    const { conn } = await open()
    await fromMenu('p1', 'stop')
    expect(changes(conn)).toEqual([])
    await press('model-sharing-stop-dialog-confirm')
    expect(changes(conn)).toEqual([['stopPerson', { id: 'p1' }]])
    await waitFor(() => expect(screen.queryByTestId('model-sharing-stop-dialog')).toBeNull())
  })

  it('sends only what was changed about someone', async () => {
    const { conn } = await open()
    await fromMenu('p1', 'edit')
    await pick('model-sharing-allowance', 'generous')
    await press('model-sharing-edit-save')
    expect(changes(conn)).toEqual([['changePerson', { id: 'p1', tier: 'generous', dailyAllowance: 10 * DOLLAR }]])
  })

  it('keeps the dialog and says why when there is no room', async () => {
    const expired = person({ standing: 'expired', sharingEnds: NOW - DAY })
    await open({ roster: [expired], people: { count: 0, unusedPlaces: 0 } }, { changePerson: { ok: false, reason: 'people_limit' } })
    await press('model-sharing-ended')
    await fromMenu('p1', 'edit')
    await press('model-sharing-edit-save')
    expect(screen.getByTestId('model-sharing-failure').textContent).toContain('as many people as your limit allows')
  })

  it('puts those whose sharing is over in a fold, with a way back and a way off the list', async () => {
    const { conn } = await open({ roster: [person({ standing: 'revoked', endedAt: NOW - DAY })] })
    expect(screen.queryByTestId('model-sharing-person-p1')).toBeNull()
    await press('model-sharing-ended')
    expect(text('p1')).toContain('Stopped')
    await fromMenu('p1', 'remove')
    expect(changes(conn)).toEqual([['hidePerson', { id: 'p1' }]])
  })

  it('heads the people of one invite with it, and cancels its unused places after a yes', async () => {
    const group = invite({ id: 'g1', label: 'Climbing group', places: 3, used: 1 })
    const { conn } = await open({ roster: [person({ group: 'g1', isNew: true })], invites: [group] })
    const rows = screen.getByTestId('model-sharing-group-g1')
    expect(rows.textContent).toContain('1 of 3 places used')
    expect(within(rows).getByTestId('model-sharing-person-p1').textContent).toMatch(/New.*Joined/)
    await fromMenu('g1', 'places')
    expect(screen.getByTestId('model-sharing-places-dialog').textContent).toContain('2 places in Climbing group')
    await press('model-sharing-places-dialog-confirm')
    expect(changes(conn)).toEqual([['cancelInvite', { id: 'g1' }]])
  })
})

it('shows what a person said about themselves and their computer', async () => {
  await open({ roster: [
    person({ ownName: 'dana77', system: { os: 'Windows 11 Pro 10.0.26200', arch: 'x86_64' } }),
    person({ id: 'p2', name: 'Kim', standing: 'awaiting', system: { os: 'Ubuntu 26.04' } }),
    person({ id: 'p3', name: 'Lee' }),
  ] })
  const about = (id: string) => screen.queryByTestId(`model-sharing-person-${id}-about`)?.textContent
  expect(about('p1')).toBe('Calls themselves dana77 · Windows 11 Pro 10.0.26200 · x86_64')
  expect(about('p2')).toBe('Ubuntu 26.04')
  expect(about('p3')).toBeUndefined()
})

describe('inviting', () => {
  it('makes an invite with what was picked, and shows a link that hides its code but copies it whole', async () => {
    const { conn } = await open({}, { createInvite: MADE })
    await press('model-sharing-invite')
    type('model-sharing-invite-name', '  Kim ')
    await press('model-sharing-invite-create')
    const [[action, draft]] = changes(conn) as [[string, { sharingEnds: number }]]
    expect(action).toBe('createInvite')
    expect(draft).toMatchObject({ label: 'Kim', places: 1, needsApproval: false, tier: 'regular', dailyAllowance: 3 * DOLLAR })
    expect(Math.abs(draft.sharingEnds - (NOW + 30 * DAY))).toBeLessThan(120)

    const box = screen.getByTestId('model-sharing-invite-link') as HTMLTextAreaElement
    expect(box.value).toContain('https://share.example/s#vshare1.')
    expect(document.body.innerHTML).not.toContain('SECRETCODE')
    await press('model-sharing-invite-copy')
    expect(clipboard.writeClipboard.mock.calls[0]![0].split('\n')[1]).toBe(LINK)
    expect(screen.getByTestId('model-sharing-invite-copy').textContent).toBe('Copied')
  })

  it('asks before each person of an invite with several places, unless that is turned off', async () => {
    const { conn } = await open({}, { createInvite: MADE })
    await press('model-sharing-invite')
    await pick('model-sharing-places', '3')
    type('model-sharing-invite-name', 'Climbing group')
    expect(screen.getByTestId('model-sharing-approve').getAttribute('aria-checked')).toBe('true')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ places: 3, needsApproval: true })
  })

  it('saves the name shown to them first, and wants one', async () => {
    const rules = { ...view().rules, sharerName: '' }
    const { conn } = await open({ rules }, { createInvite: MADE })
    await press('model-sharing-invite')
    type('model-sharing-invite-name', 'Kim')
    const create = screen.getByTestId('model-sharing-invite-create') as HTMLButtonElement
    expect(create.disabled).toBe(true)
    type('model-sharing-invite-from', 'Sam')
    await press('model-sharing-invite-create')
    expect(changes(conn).map(([action]) => action)).toEqual(['setRules', 'createInvite'])
    expect(changes(conn)[0]![1]).toEqual({ sharerName: 'Sam' })
  })

  it('refuses a name already on the list', async () => {
    await open()
    await press('model-sharing-invite')
    type('model-sharing-invite-name', 'Dana')
    expect((screen.getByTestId('model-sharing-invite-create') as HTMLButtonElement).disabled).toBe(true)
  })

  it.each([
    [{ models: 0 }, 'Choose at least one model to share first.'],
    [{ people: { count: 5, unusedPlaces: 0 } }, 'as many people as your limit allows'],
    [{ people: { count: 8, unusedPlaces: 0 } }, 'the most'],
  ])('is not possible without a model or a free place, and says so (%#)', async (patch, why) => {
    await open(patch)
    expect((screen.getByTestId('model-sharing-invite') as HTMLButtonElement).disabled).toBe(true)
    expect(document.getElementById('model-sharing-invite-blocked')!.textContent).toContain(why)
  })

  it('makes a new link in place of an invite nobody used, and copies the one that waits', async () => {
    const { conn } = await open({ roster: [], invites: [invite()] }, { inviteLink: MADE, renewInvite: MADE })
    await fromMenu('i1', 'copy')
    await waitFor(() => expect(clipboard.writeClipboard).toHaveBeenCalledTimes(1))
    await fromMenu('i1', 'again')
    await press('model-sharing-reinvite-create')
    expect(changes(conn)).toEqual([['inviteLink', { inviteId: 'i1' }], ['renewInvite', { id: 'i1' }]])
    expect(screen.getByTestId('model-sharing-invite-created')).toBeTruthy()
  })
})

describe('models and limits', () => {
  const model = (patch = {}) => ({ ...facts(), shared: false, price: facts().listPrice, highestTier: null, ...patch })
  const list = (...models: object[]) => ({ listModels: { models } })
  const KEY = 'acme-acme-large-2031'

  it('shares a model with one tick', async () => {
    const { conn } = await open({}, list(model()))
    await press(`model-sharing-tick-${KEY}`)
    expect(changes(conn)).toEqual([['setModel', { providerId: 'acme', modelId: 'acme-large-2031', shared: true }]])
  })

  it('sends each of several quick ticks, one after the other, and a repeated one once', async () => {
    const other = model({ modelId: 'acme-small', displayName: 'Acme Small' })
    const { conn } = await open({}, list(model(), other))
    await act(async () => {
      fireEvent.click(screen.getByTestId(`model-sharing-tick-${KEY}`))
      fireEvent.click(screen.getByTestId('model-sharing-tick-acme-acme-small'))
      fireEvent.click(screen.getByTestId('model-sharing-tick-acme-acme-small'))
    })
    expect(changes(conn).map(([, sent]) => (sent as { modelId: string }).modelId)).toEqual(['acme-large-2031', 'acme-small'])
  })

  it('ends at the choice made last, also when it is the first one again', async () => {
    const { conn } = await open()
    const { result } = renderHook(() => useSharingAct(conn, true))
    await act(async () => {
      for (const peopleLimit of [5, 8, 5, 5]) void result.current.act('setRules', { peopleLimit })
    })
    expect(changes(conn).map(([, sent]) => (sent as { peopleLimit: number }).peopleLimit)).toEqual([5, 8, 5])
    expect(result.current.busy).toBe(false)
  })

  it('shows what each model is counted at, with no way to change it', async () => {
    const other = model({ modelId: 'acme-small', displayName: 'Acme Small', listPrice: null, price: { input: 0.15, output: 0.6, cacheRead: 0.01 } })
    await open({}, list(model(), other))
    const text = screen.getByTestId('model-sharing-models').textContent!
    expect(text).toMatch(/\$1\.00 in.*\$2\.00 out.*List price.*\$0\.15 in.*\$0\.60 out.*Default price/)
    expect(screen.queryByTestId(`model-sharing-price-${KEY}`)).toBeNull()
  })

  it('says what a provider that runs one reply at a time, or is on this network, means for a shared model', async () => {
    await open({}, list(model({ shared: true, oneAtATime: true, local: true })))
    const text = screen.getByTestId('model-sharing-provider-acme').textContent!
    expect(text).toContain('one reply at a time')
    cleanup()
    await open({}, list(model({ oneAtATime: true })))
    expect(screen.getByTestId('model-sharing-provider-acme').textContent).not.toContain('one reply at a time')
  })

  it('lists apart what cannot be shared, with the reason and no tick', async () => {
    await open({}, list(model({ providerId: 'r', providerLabel: 'Router', unshareable: 'router' })))
    await press('model-sharing-unavailable')
    expect(screen.getByTestId('model-sharing-models').textContent).toContain('Router')
    expect(screen.queryByTestId('model-sharing-tick-r-acme-large-2031')).toBeNull()
  })

  it('sets a limit at once, from the list or typed', async () => {
    const { conn } = await open()
    await pick('model-sharing-daily', String(25 * DOLLAR))
    await pick('model-sharing-total', 'custom')
    type('model-sharing-total-amount', '12.5')
    await press('model-sharing-total-save')
    expect(changes(conn)).toEqual([['setRules', { totalDailyLimit: 25 * DOLLAR }], ['setRules', { cumulativeLimit: 125_000 }]])
  })
})

describe('usage', () => {
  it('shows each person and, opened, their days', async () => {
    const row = {
      person: 'p1', name: 'Dana', day: NOW * 1000, lastMs: NOW * 1000, modelName: 'Acme Large', requests: 3,
      tokens: { input: 1_000, output: 200, cacheRead: 0, cacheWrite: 0 }, cost: 2 * DOLLAR,
    }
    const { conn } = await open({}, { usage: { rows: [row] } })
    expect(conn.asked.find(([action]) => action === 'usage')![1]).toEqual({ days: 7 })
    const table = screen.getByTestId('model-sharing-usage-table')
    expect(table.textContent).toContain('$2.00')
    expect(table.textContent).not.toContain('Acme Large')
    await press('model-sharing-usage-open-p1')
    expect(table.textContent).toContain('Acme Large')
  })
})
