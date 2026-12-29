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
import { DAY, DOLLAR, NOW, fakeConnection, person, share, sharing, show, view, type FakeConnection } from './rig'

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
const changes = (conn: FakeConnection) => conn.asked.filter(([action]) => !['show', 'listModels', 'usage', 'markSeen', 'copyText'].includes(action))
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

/** The last second of the day that many days from now, on this computer's clock. */
const endOfDayIn = (days: number): number => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 23, 59, 59).getTime() / 1000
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

  it('closes on Escape, unless a dialog took it', async () => {
    await open()
    await press('model-sharing-invite')
    fireEvent.keyDown(screen.getByTestId('model-sharing-invite-dialog'), { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('model-sharing-invite-dialog')).toBeNull())
    fireEvent.keyDown(screen.getByTestId('model-sharing-screen'), { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('shows only its header while sharing is off, and everything again when it is on', async () => {
    const parts = ['model-sharing-person-p1', 'model-sharing-share-s1', 'shared-direct', 'model-sharing-how']
    const { conn } = await open()
    await fromMenu('s1', 'edit')
    expect(screen.queryByRole('dialog')).not.toBeNull()
    conn.publish(sharing({ sharing: view(), on: false, phase: 'off' }))
    expect(screen.getByTestId('model-sharing-status').dataset.kind).toBe('off')
    expect(screen.getByTestId('model-sharing-switch')).toBeTruthy()
    expect(screen.getByTestId('model-sharing-close')).toBeTruthy()
    for (const part of parts) expect(screen.queryByTestId(part)).toBeNull()
    conn.publish(sharing({ sharing: view() }))
    for (const part of parts) expect(screen.getByTestId(part)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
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
    const { conn } = await open({ using: { people: 3, replying: 2, only: null } })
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

  it('starts sharing again after it failed', async () => {
    const { conn } = await open({}, {}, { phase: 'failed', sharing: null })
    await press('model-sharing-start-again')
    expect(changes(conn)).toEqual([['setOn', { on: true }]])
  })

  it('starts over only after a yes when what is stored cannot be read', async () => {
    const { conn } = await open({}, {}, { phase: 'failed', unreadable: true, sharing: null })
    await press('model-sharing-start-over')
    expect(changes(conn)).toEqual([])
    expect(screen.getByTestId('model-sharing-start-over-dialog').textContent).toContain('Everyone needs a new invite')
    await press('model-sharing-start-over-dialog-confirm')
    expect(changes(conn)).toEqual([['startOver', {}]])
    await waitFor(() => expect(screen.queryByTestId('model-sharing-start-over-dialog')).toBeNull())
  })

  it('takes the focus to who waits', async () => {
    const waits = person({ id: 'p2', name: 'Mia', standing: 'awaiting' })
    await open({ roster: [person(), waits], attention: [{ kind: 'awaiting', id: 'p2', name: 'Mia' }] })
    screen.getByTestId('model-sharing-decline-p2').scrollIntoView = () => {}
    await press('model-sharing-review')
    expect(document.activeElement).toBe(screen.getByTestId('model-sharing-decline-p2'))
  })

  it('opens the share that reached its limit, to raise it', async () => {
    const { conn } = await open({ attention: [{ kind: 'limit', id: 's1', label: 'Friends' }], shares: [share({ limitReached: true })] })
    await press('model-sharing-change-limit')
    await pick('model-sharing-total', '100')
    await press('model-sharing-edit-save')
    expect(changes(conn)).toEqual([['changeShare', expect.objectContaining({ id: 's1', totalLimit: 100 * DOLLAR })]])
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
        person({ id: 'idle', paused: true, lastUsedAt: NOW - 7_300 }),
        person({ id: 'held', paused: true, lastUsedAt: NOW - 5 }),
        person({ id: 'waiting', standing: 'invited', invite: { id: 'i5', useBy: NOW + DAY } }),
        person({ id: 'missed', standing: 'lapsed' }),
      ],
    })
    expect(text('busy')).toContain('Using now')
    expect(text('busy')).toContain('$1.00 of $3.00 today')
    expect(text('spent')).toContain('Allowance used up for today')
    expect(text('idle')).toMatch(/Paused.*Last used 2 hours ago/)
    expect(text('held')).toMatch(/Paused.*Used just now/)
    expect(text('waiting')).toContain('Invite not used yet')
    expect(text('waiting')).not.toContain('$')
    expect(text('missed')).toContain('Invite was not used in time')
  })

  it.each([
    [2, false, ['pause', 'rename', 'again', 'stop']],
    [1, false, ['rename', 'again', 'stop']],
    // Paused while there were more places: there is still a way to go on.
    [1, true, ['pause', 'rename', 'again', 'stop']],
  ])('with %d places and paused %s offers what is not the same for the whole share', async (places, paused, offered) => {
    await open({ shares: [share({ places })], roster: [person({ paused })] })
    fireEvent.pointerDown(screen.getByTestId('model-sharing-menu-p1'), { button: 0, ctrlKey: false })
    await screen.findByTestId('model-sharing-menu-p1-rename')
    const ids = ['pause', 'rename', 'again', 'stop'].filter(id => screen.queryByTestId(`model-sharing-menu-p1-${id}`))
    expect(ids).toEqual(offered)
  })

  it('says how each one is connected now', async () => {
    await open({
      roster: [person({ id: 'near', way: 'direct' }), person({ id: 'far', way: 'relay', using: true }), person({ id: 'away' })],
    })
    expect(text('near')).toContain('Connected directly now.')
    expect(text('far')).toContain('Connected through the relay now.')
    expect(text('away')).not.toContain('Connected')
    const mark = screen.getByTestId('model-sharing-person-near-way')
    expect(mark.dataset.way).toBe('direct')
    expect(screen.getByTestId('model-sharing-person-far-way').dataset.way).toBe('relay')
    expect(screen.queryByRole('tooltip')).toBeNull()
    await act(async () => { fireEvent.focus(mark) })
    expect(screen.getByRole('tooltip').textContent).toBe('Connected directly now.')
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

  it.each([['open', true], ['full', false], ['lapsed', false]] as const)('says that the link changes too when it is %s: %s', async (link, isSaid) => {
    await open({ shares: [share({ link })] })
    await fromMenu('p1', 'stop')
    expect(screen.getByTestId('model-sharing-stop-dialog').textContent!.includes('Friends also gets a new link')).toBe(isSaid)
  })

  it('renames someone, to a name nobody else has', async () => {
    const { conn } = await open({ roster: [person(), person({ id: 'p2', name: 'Kim' })] })
    await fromMenu('p1', 'rename')
    type('model-sharing-rename-name', 'Kim')
    expect((screen.getByTestId('model-sharing-rename-save') as HTMLButtonElement).disabled).toBe(true)
    type('model-sharing-rename-name', ' Dee ')
    await press('model-sharing-rename-save')
    expect(changes(conn)).toEqual([['renamePerson', { id: 'p1', name: 'Dee' }]])
  })

  it('gives a person\u2019s next computer a link of its own', async () => {
    const { conn } = await open({}, { inviteAgain: MADE })
    await fromMenu('p1', 'again')
    await press('model-sharing-reinvite-create')
    expect(changes(conn)).toEqual([['inviteAgain', { id: 'p1' }]])
    expect(clipboard.writeClipboard).not.toHaveBeenCalled()
    await press('model-sharing-invite-copy')
    expect(clipboard.writeClipboard.mock.calls).toEqual([[LINK]])
  })

  it('makes one link for the next computer for several presses', async () => {
    let answer!: (made: typeof MADE) => void
    const answered = new Promise<typeof MADE>(resolve => { answer = resolve })
    const { conn } = await open({}, { inviteAgain: answered })
    await fromMenu('p1', 'again')
    await press('model-sharing-reinvite-create')
    expect(isDisabled('model-sharing-reinvite-create')).toBe(true)
    await press('model-sharing-reinvite-create')
    await act(async () => answer(MADE))
    expect(screen.getByTestId('model-sharing-invite-created')).toBeTruthy()
    expect(changes(conn).map(([action]) => action)).toEqual(['inviteAgain'])
  })

  it('puts those whose sharing is over in a fold, with a way back and a way off the list', async () => {
    const { conn } = await open({ roster: [person({ standing: 'revoked', endedAt: NOW - DAY })] })
    expect(screen.queryByTestId('model-sharing-person-p1')).toBeNull()
    await press('model-sharing-ended-s1')
    expect(text('p1')).toContain('Stopped')
    await fromMenu('p1', 'remove')
    expect(changes(conn)).toEqual([['hidePerson', { id: 'p1' }]])
  })

  it('offers no way back into a share that is full, and a new computer to those in it', async () => {
    const { conn } = await open({
      shares: [share({ people: 8 })],
      roster: [person({ standing: 'revoked', endedAt: NOW - DAY }), person({ id: 'p2', name: 'Kim' })],
    })
    await press('model-sharing-ended-s1')
    await fromMenu('p1', 'again')
    expect(screen.queryByTestId('model-sharing-reinvite-create')).toBeNull()
    expect(changes(conn)).toEqual([])
    cleanup()
    await open({ shares: [share({ people: 8 })], roster: [person({ id: 'p2', name: 'Kim' })] })
    await fromMenu('p2', 'again')
    expect(screen.getByTestId('model-sharing-reinvite-create')).toBeTruthy()
  })
})

it('shows what a person said about themselves and their computer', async () => {
  await open({ roster: [
    person({ ownName: 'dana77', info: { system: { os: 'Windows 11 Pro 10.0.26200', arch: 'x86_64' }, country: 'NZ', ip: '203.0.113.7' } }),
    person({ id: 'p2', name: 'Kim', standing: 'awaiting', info: { system: { os: 'Ubuntu 26.04' }, country: null, ip: null } }),
    person({ id: 'p3', name: 'Lee' }),
    person({ id: 'p4', name: 'Mia', sameComputer: ['Lee', 'Kim'] }),
    person({ id: 'p5', name: 'Noa', infoTakenBack: true, way: 'direct' }),
  ] })
  const part = (id: string, which: 'detail' | 'line') => screen.queryByTestId(`model-sharing-person-${id}-${which}`)?.textContent
  expect(part('p1', 'detail')).toMatch(/^Joined .* · Calls themselves dana77 · Windows 11 Pro 10\.0\.26200 · x64 · New Zealand · 203\.0\.113\.7$/)
  expect(part('p1', 'line')).toBeUndefined()
  // Whoever is still to be let in is described in plain sight.
  expect(part('p2', 'line')).toMatch(/^Asked .* · Ubuntu 26\.04$/)
  expect(part('p2', 'detail')).toBeUndefined()
  expect(part('p3', 'detail')).toMatch(/^Joined [^·]*$/)
  expect(part('p4', 'line')).toBe('Probably the same computer as Lee, Kim')
  expect(part('p5', 'detail')).toMatch(/ · Had their information deleted$/)
  expect(screen.getByTestId('model-sharing-person-p5-way').textContent).toBe('Connected directly now.')
  expect(screen.queryByTestId('model-sharing-person-p1-way')).toBeNull()
})

const model = (patch = {}) => ({ ...facts(), price: facts().listPrice, ...patch })
const LARGE = { providerId: 'acme', modelId: 'acme-large-2031', highestTier: null }
const KEY = 'acme-acme-large-2031'
const list = (...models: object[]) => ({ listModels: { models } })
const isDisabled = (testId: string) => (screen.getByTestId(testId) as HTMLButtonElement).disabled

describe('creating an invite', () => {
  const dialog = async (patch: Partial<SharerView> = {}, answers: Record<string, unknown> = {}) => {
    const opened = await open({ roster: [], shares: [], ...patch }, { ...list(model()), createShare: MADE, ...answers })
    await press('model-sharing-invite')
    return opened
  }

  it('shows models and limits only in the dialog', async () => {
    await open({ roster: [], shares: [] }, list(model()))
    expect(screen.queryByTestId('model-sharing-models')).toBeNull()
    await press('model-sharing-invite')
    expect(screen.getByTestId('model-sharing-models')).toBeTruthy()
    // It fills its pane to the bottom, whatever is opened beside it.
    expect(screen.getByTestId('model-sharing-list').className).toContain('md:flex-1')
  })

  it('makes a share with its title, models and limits, and shows its link', async () => {
    const { conn } = await dialog()
    const title = screen.getByTestId('model-sharing-invite-name') as HTMLInputElement
    expect(title.value).toBe('Share 1')
    type('model-sharing-invite-name', '  Climbing ')
    expect(isDisabled('model-sharing-invite-create')).toBe(true)
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    const [[action, draft]] = changes(conn) as [[string, { sharingEnds: number }]]
    expect(action).toBe('createShare')
    expect(draft).toMatchObject({
      sharerName: 'Sam', label: 'Climbing', models: [LARGE], places: 5, needsApproval: false, tier: 'regular',
      dailyAllowance: 3 * DOLLAR, totalLimit: 50 * DOLLAR, effortCapped: true, windowLimit: 500_000, spotCount: 8, asks: ['system'],
    })
    expect(draft.sharingEnds).toBe(endOfDayIn(30))
    await press('model-sharing-invite-copy')
    // The address alone, so that it can be pasted as one.
    expect(clipboard.writeClipboard.mock.calls).toEqual([[LINK]])
    expect(screen.getByTestId('model-sharing-invite-link').textContent).toContain('https://share.example/s#vshare1.')
    expect(document.body.innerHTML).not.toContain('SECRETCODE')
  })

  it('asks each person for what is switched on', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    expect(screen.getByTestId('model-sharing-asks').textContent).toBe("Information you ask for: Computer's system")
    // On two lines it still starts at the left.
    expect(screen.getByTestId('model-sharing-asks').className).toContain('text-start')
    await press('model-sharing-asks')
    for (const ask of ['ip', 'device', 'system']) await press(`model-sharing-ask-${ask}`)
    expect(screen.getByTestId('model-sharing-asks').textContent).toBe('Information you ask for: Device code, IP address')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ asks: ['device', 'ip'] })
  })

  it('has the runtime copy it, which needs no fresh click, and leaves the page out then', async () => {
    const { conn } = await dialog({}, { copyText: { ok: true, copied: true } })
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    await press('model-sharing-invite-copy')
    const [, sent] = conn.asked.find(([action]) => action === 'copyText')!
    expect(sent).toEqual({ text: LINK })
    expect(clipboard.writeClipboard).not.toHaveBeenCalled()
    expect(screen.getByTestId('model-sharing-invite-copy').dataset.copy).toBe('copied')
  })

  it('copies the link only when asked, and says at the button whether it could', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    const button = () => screen.getByTestId('model-sharing-invite-copy').dataset.copy
    expect(button()).toBe('idle')
    expect(conn.asked.map(([action]) => action)).not.toContain('copyText')
    expect(clipboard.writeClipboard).not.toHaveBeenCalled()
    clipboard.writeClipboard.mockResolvedValueOnce(false)
    await press('model-sharing-invite-copy')
    expect(button()).toBe('failed')
    await press('model-sharing-invite-copy')
    expect(button()).toBe('copied')
  })

  it('copies a message with the link only when that is asked for', async () => {
    await dialog()
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    await press('model-sharing-invite-copy-message')
    expect(clipboard.writeClipboard.mock.lastCall![0]).toMatch(/^Sam is sharing models.*\nhttps:/)
    expect(clipboard.writeClipboard.mock.lastCall![0].endsWith(`\n${LINK}`)).toBe(true)
    expect(screen.getByTestId('model-sharing-invite-copy-message').dataset.copy).toBe('copied')
    expect(screen.getByTestId('model-sharing-invite-copy').dataset.copy).toBe('idle')
  })

  it('says what is still missing', async () => {
    await dialog()
    const missing = () => screen.getByTestId('model-sharing-missing').textContent
    expect(missing()).toBe('Choose at least one model.')
    await press(`model-sharing-tick-${KEY}`)
    expect(missing()).toBe('')
    type('model-sharing-invite-name', ' ')
    expect(missing()).toBe('Enter a title.')
  })

  it('is for one person to eight, and for fewer at once only when it is for several', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-more')
    expect(screen.getByTestId('model-sharing-places-8')).toBeTruthy()
    expect(screen.queryByTestId('model-sharing-places-9')).toBeNull()
    await pick('model-sharing-places', '1')
    expect(screen.queryByTestId('model-sharing-spots')).toBeNull()
    await pick('model-sharing-places', '3')
    await pick('model-sharing-spots', '2')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ places: 3, needsApproval: false, spotCount: 2 })
  })

  it('takes typed amounts, and none that is not one', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    await pick('model-sharing-total', 'custom')
    type('model-sharing-total-amount', 'ten')
    expect(isDisabled('model-sharing-invite-create')).toBe(true)
    type('model-sharing-total-amount', '12.5')
    await pick('model-sharing-allowance', 'light')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ totalLimit: 125_000, tier: 'light', dailyAllowance: DOLLAR })
  })

  it('wants the name they will see and a title of its own', async () => {
    await dialog({ sharerName: '', shares: [share()] })
    await press(`model-sharing-tick-${KEY}`)
    type('model-sharing-invite-from', '')
    expect(isDisabled('model-sharing-invite-create')).toBe(true)
    type('model-sharing-invite-from', 'Sam')
    expect(isDisabled('model-sharing-invite-create')).toBe(false)
    type('model-sharing-invite-name', 'Friends')
    expect(isDisabled('model-sharing-invite-create')).toBe(true)
  })

  it('makes one share for several presses, and finds nothing wrong with the title before its link is shown', async () => {
    let answer!: (made: typeof MADE) => void
    const answered = new Promise<typeof MADE>(resolve => { answer = resolve })
    const { conn } = await dialog({}, { createShare: answered })
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    // The new share arrives before the dialog has shown its link.
    conn.publish(sharing({ sharing: view({ roster: [], shares: [share({ label: 'Share 1' })] }) }))
    expect(screen.getByTestId('model-sharing-invite-dialog').textContent).not.toContain('already')
    expect(isDisabled('model-sharing-invite-create')).toBe(true)
    await press('model-sharing-invite-create')
    await act(async () => answer(MADE))
    expect(screen.getByTestId('model-sharing-invite-created')).toBeTruthy()
    expect(changes(conn).map(([action]) => action)).toEqual(['createShare'])
  })

  it('stays open and says why when it was refused', async () => {
    await dialog({}, { createShare: { ok: false, reason: 'share_limit' } })
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    expect(screen.getByTestId('model-sharing-failure').textContent).toContain('3 shares')
    expect(clipboard.writeClipboard).not.toHaveBeenCalled()
  })

  it('says that the price list is missing', async () => {
    await dialog({}, { createShare: { ok: false, reason: 'no_prices' } })
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    expect(screen.getByTestId('model-sharing-failure').textContent).toContain('price list')
  })

  it('is not possible once there are as many shares as there may be', async () => {
    await open({ shares: ['s1', 's2', 's3'].map(id => share({ id, label: id })) })
    expect(isDisabled('model-sharing-invite')).toBe(true)
    expect(document.getElementById('model-sharing-invite-blocked')!.textContent).toContain('3 shares')
  })
})

describe('the shares', () => {
  const row = (id = 's1') => screen.getByTestId(`model-sharing-row-${id}`)

  it.each([
    ['sharing', {}, {}], ['using', {}, { roster: [person({ using: true })] }], ['paused', { paused: true, limitReached: true }, {}],
    ['limit', { limitReached: true }, {}], ['unavailable', { usable: 0 }, {}], ['ended', { ended: true, paused: true }, {}],
  ])('say how they run: %s', async (run, patch, more) => {
    await open({ shares: [share(patch)], ...more })
    expect(row().dataset.run).toBe(run)
  })

  it('each have their own people and use', async () => {
    const other = share({ id: 's2', label: 'Family', spent: { used: 2 * DOLLAR, since: NOW - DAY } })
    await open({ shares: [other, share()] })
    expect(row('s2').textContent).toMatch(/Family.*\$2\.00 of \$50\.00 used since/)
    expect(within(screen.getByTestId('model-sharing-share-s1')).queryByTestId('model-sharing-person-p1')).not.toBeNull()
    expect(within(screen.getByTestId('model-sharing-share-s2')).queryByTestId('model-sharing-person-p1')).toBeNull()
  })

  it('copy their link', async () => {
    const { conn } = await open({}, { inviteLink: MADE })
    await press('model-sharing-copy-s1')
    await waitFor(() => expect(clipboard.writeClipboard).toHaveBeenCalledTimes(1))
    expect(changes(conn)).toEqual([['inviteLink', { id: 's1' }]])
    expect(clipboard.writeClipboard).toHaveBeenLastCalledWith(LINK)
    expect(screen.getByTestId('model-sharing-copy-s1').dataset.copy).toBe('copied')
  })

  it('can have it copied again and again, and the button is itself again after a moment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await open({}, { inviteLink: MADE })
      const button = () => screen.getByTestId('model-sharing-copy-s1').dataset.copy
      for (const times of [1, 2]) {
        await press('model-sharing-copy-s1')
        expect(clipboard.writeClipboard).toHaveBeenCalledTimes(times)
        expect(button()).toBe('copied')
        act(() => { vi.advanceTimersByTime(3_000) })
        expect(button()).toBe('idle')
        expect(isDisabled('model-sharing-copy-s1')).toBe(false)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('copy both what was pressed twice and what was pressed before the first was done', async () => {
    await open({}, { inviteLink: MADE })
    await act(async () => {
      fireEvent.click(screen.getByTestId('model-sharing-copy-s1'))
      fireEvent.click(screen.getByTestId('model-sharing-copy-s1'))
    })
    await waitFor(() => expect(screen.getByTestId('model-sharing-copy-s1').dataset.copy).toBe('copied'))
    expect(clipboard.writeClipboard.mock.calls).toEqual([[LINK], [LINK]])
  })

  it('say so when the link could not be had or copied', async () => {
    const { conn } = await open({}, { inviteLink: { ok: false, reason: 'wrong_state' } })
    const button = () => screen.getByTestId('model-sharing-copy-s1').dataset.copy
    await press('model-sharing-copy-s1')
    expect(button()).toBe('failed')
    conn.answers.inviteLink = MADE
    clipboard.writeClipboard.mockResolvedValueOnce(false)
    await press('model-sharing-copy-s1')
    expect(button()).toBe('failed')
  })

  it('copy the link with every place taken too, and offer room for more people then', async () => {
    await open({ shares: [share({ link: 'full', used: 3 })] }, { inviteLink: MADE })
    expect(screen.queryByTestId('model-sharing-full-s1')).toBeNull()
    await press('model-sharing-copy-s1')
    expect(clipboard.writeClipboard).toHaveBeenLastCalledWith(LINK)
    expect(screen.getByTestId('model-sharing-full-s1').textContent).toMatch(/Every place of this link is taken.*copy it again/)
    await press('model-sharing-raise-s1')
    expect(screen.getByTestId('model-sharing-edit-dialog')).toBeTruthy()
  })

  it('offer a new end date in place of the link once they ended', async () => {
    const { conn } = await open({ shares: [share({ ended: true, sharingEnds: NOW - DAY })] })
    expect(screen.queryByTestId('model-sharing-copy-s1')).toBeNull()
    await press('model-sharing-extend-s1')
    await press('model-sharing-edit-save')
    const [[, sent]] = changes(conn) as [[string, { sharingEnds: number }]]
    expect(sent.sharingEnds).toBe(endOfDayIn(30))
  })

  it('copy a message for a mail or a chat from their menu', async () => {
    await open({}, { inviteLink: MADE })
    await fromMenu('s1', 'message')
    expect(clipboard.writeClipboard.mock.lastCall![0]).toContain('is sharing models with you')
    expect(row().textContent).toContain('Copied')
  })

  it('pause and go on with one press, and are deleted only after a yes', async () => {
    const { conn } = await open()
    await press('model-sharing-pause-s1')
    await act(async () => conn.publish(sharing({ sharing: view({ shares: [share({ paused: true })] }) })))
    await press('model-sharing-pause-s1')
    await fromMenu('s1', 'delete')
    expect(changes(conn)).toEqual([['pauseShare', { id: 's1', paused: true }], ['pauseShare', { id: 's1', paused: false }]])
    await press('model-sharing-delete-dialog-confirm')
    expect(changes(conn).at(-1)).toEqual(['deleteShare', { id: 's1' }])
  })

  it('count their total from nothing again', async () => {
    const { conn } = await open({ shares: [share({ spent: { used: DOLLAR, since: NOW } })] })
    await fromMenu('s1', 'restart')
    expect(changes(conn)).toEqual([['restartShare', { id: 's1' }]])
  })

  it('can lose a model that is no longer picked or there', async () => {
    const held = [LARGE, { ...LARGE, modelId: 'stopped' }, { ...LARGE, modelId: 'removed' }]
    const stopped = model({ modelId: 'stopped' })
    for (const listed of [[model(), stopped], [stopped]]) {
      const { conn } = await open({ shares: [share({ models: held })] }, list(...listed))
      await fromMenu('s1', 'edit')
      expect(conn.asked).toContainEqual(['listModels', { share: 's1' }])
      expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('3 chosen')
      await press('model-sharing-tick-acme-removed')
      await press('model-sharing-tick-acme-stopped')
      expect(screen.queryByTestId('model-sharing-tick-acme-removed')).toBeNull()
      await press('model-sharing-edit-save')
      expect(changes(conn)).toEqual([['changeShare', expect.objectContaining({ models: [LARGE] })]])
      cleanup()
    }
  })

  it('are changed with everything as it was but what was picked, and never to fewer people than joined', async () => {
    const { conn } = await open({ shares: [share({ used: 2, spotCount: 2 })] }, list(model()))
    await fromMenu('s1', 'edit')
    expect(screen.getByTestId('model-sharing-places-2')).toBeTruthy()
    expect(screen.queryByTestId('model-sharing-places-1')).toBeNull()
    expect(screen.getByTestId('model-sharing-places-8')).toBeTruthy()
    expect(screen.queryByTestId('model-sharing-places-9')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByTestId('model-sharing-places-4')) })
    const windows = [300_000, 400_000, 500_000, 600_000, 1_000_000, 0].map(tokens => screen.getByTestId(`model-sharing-window-${tokens}`).textContent)
    expect(windows).toEqual(['300K', '400K', '500K', '600K', '1M', "No limit (each model's own)"])
    await act(async () => { fireEvent.click(screen.getByTestId('model-sharing-window-0')) })
    await press('model-sharing-edit-save')
    expect(changes(conn)).toEqual([['changeShare', {
      id: 's1', label: 'Friends', models: [LARGE], places: 4, tier: 'regular', dailyAllowance: 3 * DOLLAR,
      totalLimit: 50 * DOLLAR, effortCapped: true, windowLimit: 0, spotCount: 2, asks: [],
    }]])
    await waitFor(() => expect(screen.queryByTestId('model-sharing-edit-dialog')).toBeNull())
  })
})

describe('picking models', () => {
  const picker = async (...models: object[]) => {
    const opened = await open({}, { ...list(...models), createShare: MADE })
    await press('model-sharing-invite')
    return { ...opened, text: () => screen.getByTestId('model-sharing-models').textContent! }
  }

  it('ends at the choice made last, also when it is the first one again', async () => {
    const { conn } = await open()
    const { result } = renderHook(() => useSharingAct(conn, true))
    await act(async () => {
      for (const paused of [true, false, true, true]) void result.current.act('pauseShare', { id: 's1', paused })
    })
    expect(changes(conn).map(([, sent]) => (sent as { paused: boolean }).paused)).toEqual([true, false, true])
    expect(result.current.busy).toBe(false)
  })

  it('shows what each model is counted at', async () => {
    const other = model({ modelId: 'acme-small', displayName: 'Acme Small', listPrice: null, price: { input: 0.15, output: 0.6, cacheRead: 0.01 } })
    const { text } = await picker(model(), other)
    expect(text()).toMatch(/\$1\.00 in · \$2\.00 out(?!\s*Counted).*\$0\.15 in · \$0\.60 out\s*Counted at the minimum price/)
  })

  it('shows from which length a model is counted at more', async () => {
    const longer = [{ above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 }, { above: 256_000, input: 1, output: 5, cacheRead: 0.1 }]
    const { text } = await picker(model({ price: { input: 0.15, output: 0.6, cacheRead: 0.01, longer } }))
    expect(text()).toMatch(/\$0\.60 out\s*Counted at the minimum price\s*Over 100K tokens: \$0\.50 in · \$2\.50 out\s*Over 256K tokens: \$1\.00 in · \$5\.00 out/)
  })

  it('puts the models in from their provider, also from one with a single model', async () => {
    await picker(model(), model({ modelId: 'b' }), model({ providerId: 'other', providerLabel: 'Other', modelId: 'd' }))
    const under = (provider: string) => screen.getByTestId(`model-sharing-under-${provider}`)
    expect(under('acme').className).toMatch(/\bpl-/)
    expect(under('acme').contains(screen.getByTestId('model-sharing-tick-acme-b'))).toBe(true)
    expect(under('acme').contains(screen.getByTestId('model-sharing-all-acme'))).toBe(false)
    expect(under('other').contains(screen.getByTestId('model-sharing-tick-other-d'))).toBe(true)
    expect(under('other').textContent).not.toContain('Other')
  })

  it('ticks and unticks all models of a provider', async () => {
    const { conn } = await picker(model(), model({ modelId: 'b' }), model({ providerId: 'other', modelId: 'd' }))
    expect(screen.queryByTestId('model-sharing-all-other')).toBeNull()
    await press('model-sharing-tick-other-d')
    await press('model-sharing-all-acme')
    expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('3 chosen')
    await press('model-sharing-all-acme')
    expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('1 chosen')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ models: [{ providerId: 'other', modelId: 'd' }] })
  })

  it('can be searched once there are many, and keeps what was ticked', async () => {
    const { text } = await picker(...Array.from({ length: 9 }, (_, index) => model({ modelId: `m${index}`, displayName: `Model ${index}` })))
    await press('model-sharing-tick-acme-m1')
    type('model-sharing-search', 'model 7')
    expect(text()).toContain('Model 7')
    expect(text()).not.toContain('Model 1')
    expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('1 chosen')
    type('model-sharing-search', 'nothing like it')
    expect(text()).toContain('No model matches.')
  })

  it('ties to each tick what the use is counted at', async () => {
    await picker(model(), model({ providerId: 'hub', modelId: 'r', router: true }))
    const said = (key: string) => screen.getByTestId(`model-sharing-tick-${key}`).getAttribute('aria-describedby')!
      .split(' ').map(id => document.getElementById(id)!.textContent).join(' ')
    expect(said(KEY)).toContain('$1.00 in')
    expect(said('hub-r')).toContain('Counted at the price of the model')
  })

  it('offers the routes of a router, and says what their use is counted at', async () => {
    const { conn, text } = await picker(model({ providerId: 'hub', providerLabel: 'Hub', modelId: 'free', displayName: 'Free pool', router: true, listPrice: null }))
    expect(text()).toContain('the model each request goes to')
    expect(text()).not.toContain('$')
    await press('model-sharing-tick-hub-free')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ models: [{ providerId: 'hub', modelId: 'free' }] })
  })

  it('says what a provider that runs one reply at a time, or is on this network, means for a chosen model', async () => {
    const { text } = await picker(model({ oneAtATime: true, local: true }))
    expect(text()).not.toContain('one reply at a time')
    await press(`model-sharing-tick-${KEY}`)
    expect(text()).toContain('one reply at a time')
  })

  it('asks how high effort may go where no level is recommended', async () => {
    const { conn } = await picker(model({ defaultThinkingTier: null }))
    await press(`model-sharing-tick-${KEY}`)
    await pick(`model-sharing-effort-${KEY}`, 'low')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ models: [{ highestTier: 'low' }] })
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

  it('says of someone who is no longer known that they are unknown', async () => {
    const row = {
      person: 'gone', name: null, day: NOW * 1000, lastMs: NOW * 1000, modelName: 'Acme Large', requests: 1,
      tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, cost: 1,
    }
    await open({}, { usage: { rows: [row] } })
    expect(screen.getByTestId('model-sharing-usage-open-gone').textContent).toBe('Unknown person')
  })

  const row = (modelName: string, tokens: object, cost: number) => ({
    person: 'p1', name: 'Dana', day: NOW * 1000, lastMs: NOW * 1000, modelName, requests: 1,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...tokens }, cost,
  })
  const cells = () => [...screen.getByTestId('model-sharing-usage-table').querySelectorAll(':scope table tr')]
    .map(line => [...line.children].map(cell => cell.textContent))

  it('tells what each kind of token came to, the exact cost and the total', async () => {
    await open({}, {
      usage: { rows: [row('One', { input: 241_950, output: 3_460, cacheRead: 46_464 }, 388), row('Two', { input: 62_997, output: 516 }, 98)] },
    })
    await press('model-sharing-usage-open-p1')
    const today = cells()[1]![0]
    expect(cells()).toEqual([
      ['Day', 'Model', 'Requests', 'Input', 'Output', 'Cache read', 'Total cost'],
      [today, 'One', '1', '241,950', '3,460', '46,464', '$0.0388'],
      [today, 'Two', '1', '62,997', '516', '0', '$0.0098'],
      ['Total', '2', '304,947', '3,976', '46,464', '$0.0486'],
    ])
  })

  it('has a line for each price of a model, with the prices that make up its cost', async () => {
    await open({}, {
      usage: {
        rows: [
          { ...row('One', { input: 300_000, output: 1_000 }, 12_150), rate: { input: 4, output: 15, cacheRead: 0.4, cacheWrite: 5, above: 272_000 } },
          { ...row('One', { input: 100_000, output: 1_000 }, 2_100), rate: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, above: 0 } },
        ],
      },
    })
    await press('model-sharing-usage-open-p1')
    expect(cells().slice(1).map(line => line.slice(1))).toEqual([
      ['One', '1', '100,000× $2.00', '1,000× $10.00', '0× $0.20', '$0.21'],
      ['OnePrompts over 272K tokens', '1', '300,000× $4.00', '1,000× $15.00', '0× $0.40', '$1.215'],
      ['2', '400,000', '2,000', '0', '$1.425'],
    ])
    expect(screen.getByTestId('model-sharing-usage-table').textContent).toContain('price per million tokens')
  })

  it('has a column for cache writes when there were any, and no total for one row', async () => {
    await open({}, { usage: { rows: [row('One', { input: 1, cacheWrite: 1_200 }, 1)] } })
    await press('model-sharing-usage-open-p1')
    expect(cells().map(line => line.at(-2))).toEqual(['Cache write', '1,200'])
  })
})

it('lets the sharer keep everybody to the relay, and says what a direct connection shows', async () => {
  const { conn } = await open({ direct: true })
  const toggle = screen.getByTestId('shared-direct-switch')
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(screen.getByTestId('shared-direct').textContent).toContain("each other's IP address, even if it does not work")
  await press('shared-direct-switch')
  expect(changes(conn)).toEqual([['setDirect', { on: false }]])
})
