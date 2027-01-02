// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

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
const MESSAGE = expect.stringMatching(/^Sam is sharing .*\nhttps:.*SECRETCODE$/)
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
const changes = (conn: FakeConnection) => conn.asked.filter(([action]) => !['listModels', 'usage', 'markSeen', 'copyText'].includes(action))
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

/** What a menu offers, in order; it is closed again. */
const menuTexts = async (id: string): Promise<Array<string | null>> => {
  fireEvent.pointerDown(screen.getByTestId(`model-sharing-menu-${id}`), { button: 0, ctrlKey: false })
  const menu = await screen.findByRole('menu')
  const texts = within(menu).getAllByRole('menuitem').map(item => item.textContent)
  await act(async () => { fireEvent.keyDown(menu, { key: 'Escape' }) })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  return texts
}

/** The last second of the day that many days from now, on this computer's clock. */
const endOfDayIn = (days: number): number => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 23, 59, 59).getTime() / 1000
}

describe('opening and leaving the screen', () => {
  it('takes the focus, and marks people seen on the way out', async () => {
    const { conn, unmount } = await open()
    expect(document.activeElement?.textContent).toBe('Model sharing')
    expect(conn.asked.some(([action]) => action === 'markSeen')).toBe(false)
    unmount()
    expect(conn.asked.at(-1)![0]).toBe('markSeen')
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

  const OFF = { on: false, phase: 'off', sharing: null } as const

  it('keeps only the title, the switch, one line and the way out while sharing is off', async () => {
    const parts = ['model-sharing-person-p1', 'model-sharing-share-s1', 'model-sharing-invite', 'model-sharing-how']
    const { conn } = await open()
    for (const part of parts) expect(screen.getByTestId(part)).toBeTruthy()
    screen.getByTestId('model-sharing-invite').focus()
    conn.publish(sharing(OFF))
    for (const part of parts) expect(screen.queryByTestId(part)).toBeNull()
    expect(document.activeElement?.textContent).toBe('Model sharing')
    const page = screen.getByTestId('model-sharing-screen')
    expect([...page.querySelectorAll<HTMLElement>('button, a, input, [role="switch"]')].map(one => one.dataset.testid))
      .toEqual(['model-sharing-switch', 'model-sharing-close'])
    expect(screen.getByTestId('model-sharing-status').textContent).toContain('Model sharing is off.')
    await press('model-sharing-switch')
    expect(changes(conn)).toEqual([['setOn', { on: true, noticeRead: true }]])
    conn.publish(sharing())
    for (const part of parts) expect(screen.getByTestId(part)).toBeTruthy()
  })

  it('shows nothing of what is stored while off, also when the state still holds it', async () => {
    await open({}, {}, { on: false, phase: 'off' })
    expect(screen.queryByTestId('model-sharing-shares')).toBeNull()
  })

  it.each([
    ['model-sharing-invite-dialog', {}, () => press('model-sharing-invite')],
    ['model-sharing-edit-dialog', {}, () => fromMenu('s1', 'edit')],
    ['model-sharing-start-over-dialog', { phase: 'failed', problem: 'state_unreadable', sharing: null }, () => press('model-sharing-start-over')],
    ['model-sharing-confirm-off', { sharing: view({ using: { people: 1, replying: 1, only: null } }) }, () => press('model-sharing-switch')],
  ] as const)('closes %s when sharing is turned off elsewhere, for good', async (dialog, state, openIt) => {
    const { conn } = await open({}, {}, state)
    await openIt()
    expect(screen.getByTestId(dialog)).toBeTruthy()
    conn.publish(sharing(OFF))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    conn.publish(sharing(state))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the switch', () => {
  it('says what sharing means the first time, and turns it on only after a yes', async () => {
    const { conn } = await open({}, {}, { on: false, phase: 'off', noticeRead: false })
    await press('model-sharing-switch')
    expect(changes(conn)).toEqual([])
    const notice = screen.getByRole('dialog')
    expect(notice.querySelectorAll('li')).toHaveLength(3)
    await press('model-sharing-learn-more')
    expect(notice.querySelectorAll('li')).toHaveLength(7)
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
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => void vi.useRealTimers())
    await press('model-sharing-retry')
    expect(changes(conn)).toEqual([['retryRelay', {}]])
    // It rests for five seconds.
    await press('model-sharing-retry')
    act(() => void vi.advanceTimersByTime(4_900))
    await press('model-sharing-retry')
    expect(changes(conn)).toHaveLength(1)
    act(() => void vi.advanceTimersByTime(100))
    await press('model-sharing-retry')
    expect(changes(conn)).toHaveLength(2)
  })

  it('starts sharing again after it failed', async () => {
    const { conn } = await open({}, {}, { phase: 'failed', sharing: null })
    await press('model-sharing-start-again')
    expect(changes(conn)).toEqual([['setOn', { on: true }]])
  })

  it.each([['state_unreadable', false], ['key_unreadable', true]] as const)('starts over only after a yes with %s', async (problem, newKey) => {
    const { conn } = await open({}, {}, { phase: 'failed', problem, sharing: null })
    await press('model-sharing-start-over')
    expect(changes(conn)).toEqual([])
    expect(screen.getByTestId('model-sharing-start-over-dialog').textContent).toContain('Everyone needs a new invite')
    expect(screen.getByTestId('model-sharing-start-over-dialog').textContent?.includes('also gets a new key')).toBe(newKey)
    await press('model-sharing-start-over-dialog-confirm')
    expect(changes(conn)).toEqual([['startOver', {}]])
    await waitFor(() => expect(screen.queryByTestId('model-sharing-start-over-dialog')).toBeNull())
  })


  it.each([['key_locked', 'password store is locked'], ['client_outdated', 'needs a newer version']] as const)('says what helps with %s, and offers nothing that does not', async (problem, said) => {
    await open({}, {}, { phase: 'failed', problem, sharing: null })
    expect(screen.getByTestId('model-sharing-screen').textContent).toContain(said)
    for (const id of ['model-sharing-start-over', 'model-sharing-start-again']) expect(screen.queryByTestId(id)).toBeNull()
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

  it('does not say so on a client that stays for what is shared, also with every share paused', async () => {
    prefs.getSystemPrefs.mockResolvedValue({ backgroundModeEnabled: false, launcherEnabled: false })
    await open({ shares: [share({ paused: true })] }, {}, { staysRunning: true })
    expect(prefs.getSystemPrefs).toHaveBeenCalled()
    expect(screen.queryByTestId('model-sharing-open-general')).toBeNull()
  })
})

describe('the people on the list', () => {
  const text = (id: string) => screen.getByTestId(`model-sharing-person-${id}`).textContent!

  it('says how each one stands', async () => {
    await open({
      roster: [
        person({ id: 'busy', using: true, usedToday: DOLLAR, total: 19.4 * DOLLAR, lastUsedAt: NOW - 600 }),
        person({ id: 'spent', usedToday: 3 * DOLLAR, lastUsedAt: NOW - 120 }),
        person({ id: 'idle', lastUsedAt: NOW - 7_300 }),
        person({ id: 'fresh', isNew: true }),
        person({ id: 'held', paused: true, lastUsedAt: NOW - 5 }),
        person({ id: 'waiting', standing: 'invited', invite: { id: 'i5', useBy: NOW + DAY } }),
        person({ id: 'missed', standing: 'lapsed' }),
      ],
    })
    const state = (id: string) => screen.getByTestId(`model-sharing-person-${id}-state`).textContent
    expect(['busy', 'spent', 'idle', 'fresh', 'held', 'waiting', 'missed'].map(state)).toEqual([
      'Using now', 'Allowance used up for today', 'Joined', 'New', 'Paused', 'Invite not used yet', 'Invite was not used in time',
    ])
    expect(text('busy')).toContain('Today $1.00 / $3.00')
    expect(text('busy')).toContain('Total $19.40')
    expect(text('busy')).toContain('Last used Just now')
    expect(within(screen.getByTestId('model-sharing-person-busy')).getByRole('progressbar').getAttribute('aria-valuetext')).toBe('$1.00 of $3.00 today')
    expect(text('idle')).toContain('Last used 2 hours ago')
    expect(text('fresh')).toContain('Not used yet')
    expect(text('held')).toContain('Last used Just now')
  })

  it('says what is their own: an allowance, and more for today', async () => {
    await open({ roster: [
      person({ ownAllowance: 10 * DOLLAR, extraToday: 2 * DOLLAR, dailyAllowance: 12 * DOLLAR, usedToday: DOLLAR }),
      person({ id: 'p2', name: 'Kim', total: null }),
    ] })
    expect(text('p1')).toContain('Today $1.00 / $12.00')
    expect(text('p1')).toContain('Total $0.00 · own allowance · $2.00 added for today')
    // Nothing is said of a total that is not known.
    expect(text('p2')).not.toContain('Total')
  })

  it('says of a budget what was used of all of it, and adds to it from the menu', async () => {
    const budget = { added: 2 * DOLLAR, used: DOLLAR }
    const { conn } = await open({
      roster: [person({ budget, dailyAllowance: 5 * DOLLAR }), person({ id: 'p2', name: 'Kim', budget: { added: 0, used: 3 * DOLLAR } })],
      shares: [share({ period: 'none' })],
    })
    expect(text('p1')).toContain('Used $1.00 / $5.00')
    expect(text('p2')).toContain('Budget used up')
    expect(screen.getByTestId('model-sharing-screen').textContent).not.toMatch(/today|a day/i)
    expect(await menuTexts('p1')).toEqual(['Send a new invite link\u2026', 'Add $1.00', 'Add $3.00', 'Pause', 'Delete\u2026'])
    for (const action of ['add-1', 'add-3']) await fromMenu('p1', action)
    expect(changes(conn)).toEqual([['changePerson', { id: 'p1', added: 3 * DOLLAR }], ['changePerson', { id: 'p1', added: 5 * DOLLAR }]])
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


  it('deletes someone only after a yes', async () => {
    const { conn } = await open()
    await fromMenu('p1', 'remove')
    expect(changes(conn)).toEqual([])
    expect(screen.getByTestId('model-sharing-remove-dialog').textContent).toContain('Delete Dana?')
    await press('model-sharing-remove-dialog-confirm')
    expect(changes(conn)).toEqual([['removePerson', { id: 'p1' }]])
    await waitFor(() => expect(screen.queryByTestId('model-sharing-remove-dialog')).toBeNull())
  })

  it.each([['open', true], ['full', true], ['lapsed', false]] as const)('says that the link changes too when it is %s: %s', async (link, isSaid) => {
    await open({ shares: [share({ link })] })
    await fromMenu('p1', 'remove')
    expect(screen.getByTestId('model-sharing-remove-dialog').textContent!.includes('Friends')).toBe(isSaid)
  })

  it('has quick changes in the menu of a person, with Delete last', async () => {
    const { conn } = await open({ roster: [person({ extraToday: 2 * DOLLAR })] })
    expect(await menuTexts('p1')).toEqual(['Send a new invite link\u2026', 'Add $1.00 for today', 'Add $3.00 for today', 'Pause', 'Delete\u2026'])
    for (const action of ['add-1', 'add-3', 'pause']) await fromMenu('p1', action)
    await act(async () => conn.publish(sharing({ sharing: view({ roster: [person({ paused: true })] }) })))
    expect(await menuTexts('p1')).toEqual(['Send a new invite link\u2026', 'Add $1.00 for today', 'Add $3.00 for today', 'Resume', 'Delete\u2026'])
    await fromMenu('p1', 'resume')
    expect(changes(conn)).toEqual([
      ['changePerson', { id: 'p1', extraToday: 3 * DOLLAR }],
      ['changePerson', { id: 'p1', extraToday: 5 * DOLLAR }],
      ['changePerson', { id: 'p1', paused: true }],
      ['changePerson', { id: 'p1', paused: false }],
    ])
  })

  it('counts an addition that is not answered yet when more is added', async () => {
    const { conn } = await open()
    const answers: Array<() => void> = []
    vi.spyOn(conn, 'request').mockImplementation((async (_route: string, payload: unknown) => {
      conn.asked.push(['changePerson', payload])
      await new Promise<void>(resolve => answers.push(resolve))
      return { ok: true }
    }) as never)
    await fromMenu('p1', 'add-1')
    await fromMenu('p1', 'add-1')
    await act(async () => answers[0]!())
    await waitFor(() => expect(answers).toHaveLength(2))
    await act(async () => answers[1]!())
    expect(changes(conn)).toEqual([
      ['changePerson', { id: 'p1', extraToday: DOLLAR }],
      ['changePerson', { id: 'p1', extraToday: 2 * DOLLAR }],
    ])
  })

  it.each([
    ['open', { ok: true }, true], ['full', { ok: true }, false], ['open', { ok: false, reason: 'wrong_state' }, false],
  ] as const)('says after a pause from the menu that the link changed, until it is copied: %s, %o: %s', async (link, answer, isSaid) => {
    const { conn } = await open({ shares: [share({ link })] }, { inviteLink: MADE })
    conn.answers.changePerson = answer
    await fromMenu('p1', 'pause')
    const said = () => screen.queryByTestId('model-sharing-relinked-s1')?.textContent ?? ''
    expect(said().includes('Friends has a new address now, because Dana')).toBe(isSaid)
    await press('model-sharing-copy-s1')
    expect(said()).toBe('')
  })

  describe('changing one of them', () => {
    const edit = async (patch: Parameters<typeof person>[0] = {}, more: Partial<SharerView> = {}) => {
      const opened = await open({ roster: [person(patch), person({ id: 'p2', name: 'Kim' })], ...more })
      await press('model-sharing-edit-p1')
      return opened
    }
    const save = () => press('model-sharing-person-save')
    const about = () => screen.getByTestId('model-sharing-person-about').textContent!
    const showAbout = () => press('model-sharing-person-more')

    it('sends all that was changed at once, and only on Save', async () => {
      const { conn } = await edit()
      await press('model-sharing-person-allowance-generous')
      await press('model-sharing-person-add-1')
      await press('model-sharing-person-add-3')
      expect(screen.getByTestId('model-sharing-person-added').textContent).toBe('$4.00 added for today')
      await press('model-sharing-person-stop')
      expect(screen.getByTestId('model-sharing-person-pending').textContent).toMatch(/^Takes effect when you save\./)
      type('model-sharing-person-name', ' Dee ')
      expect(changes(conn)).toEqual([])
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', name: 'Dee', allowance: 10 * DOLLAR, extraToday: 4 * DOLLAR, paused: true }]])
      await waitFor(() => expect(screen.queryByTestId('model-sharing-person-dialog')).toBeNull())
    })

    it('adds to a budget, and changes what it began with', async () => {
      const { conn } = await edit({ budget: { added: 2 * DOLLAR, used: DOLLAR }, dailyAllowance: 5 * DOLLAR })
      const dialog = screen.getByTestId('model-sharing-person-dialog')
      expect(dialog.textContent).toContain('Starting amount')
      expect(dialog.textContent).toContain('Add to the budget')
      await showAbout()
      expect(dialog.textContent).toContain('$1.00 / $5.00')
      await press('model-sharing-person-allowance-generous')
      await press('model-sharing-person-add-3')
      expect(screen.getByTestId('model-sharing-person-added').textContent).toBe('$5.00 added')
      expect(dialog.textContent).not.toMatch(/today|midnight|a day/i)
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', allowance: 10 * DOLLAR, added: 5 * DOLLAR }]])
    })

    it('sends nothing when nothing was changed', async () => {
      const { conn } = await edit({ ownAllowance: 10 * DOLLAR, dailyAllowance: 10 * DOLLAR, paused: true })
      await save()
      expect(changes(conn)).toEqual([])
      expect(screen.queryByTestId('model-sharing-person-dialog')).toBeNull()
    })

    it('leaves the link\u2019s amount out of the others, and goes back to it as null', async () => {
      const { conn } = await edit({ ownAllowance: 10 * DOLLAR, dailyAllowance: 10 * DOLLAR })
      const offered = within(screen.getByTestId('model-sharing-person-allowance')).getAllByRole('radio')
      expect(offered.map(option => option.textContent)).toEqual(['Same as the link \u00b7 $3.00', '$1.00', '$10.00', 'Custom\u2026'])
      expect(offered[2]!.getAttribute('aria-checked')).toBe('true')
      await press('model-sharing-person-allowance-link')
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', allowance: null }]])
    })

    it('takes a typed allowance, and none that is not one', async () => {
      const { conn } = await edit()
      await press('model-sharing-person-allowance-custom')
      type('model-sharing-person-allowance-amount', 'ten')
      expect((screen.getByTestId('model-sharing-person-save') as HTMLButtonElement).disabled).toBe(true)
      type('model-sharing-person-allowance-amount', '4.5')
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', allowance: 45_000 }]])
    })

    it('lets them go on again', async () => {
      const { conn } = await edit({ paused: true })
      expect(screen.getByTestId('model-sharing-person-stop').textContent).toContain('again')
      await press('model-sharing-person-stop')
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', paused: false }]])
    })

    it.each([['open', true], ['full', false]] as const)('says on stopping that the link changes when it is %s: %s', async (link, isSaid) => {
      await edit({}, { shares: [share({ link })] })
      await press('model-sharing-person-stop')
      expect(screen.getByTestId('model-sharing-person-pending').textContent!.includes('new address')).toBe(isSaid)
    })

    it('says whether a later change of the link holds for them', async () => {
      await edit()
      const hint = () => screen.getByTestId('model-sharing-person-dialog').textContent!
      expect(hint()).toContain("this person's changes too")
      await press('model-sharing-person-allowance-generous')
      expect(hint()).toContain('does not change this person')
    })

    it('leaves alone what was changed elsewhere while it was open', async () => {
      const { conn } = await edit()
      await act(async () => conn.publish(sharing({ sharing: view({ roster: [person({ paused: true, name: 'Dana L', ownAllowance: 5 * DOLLAR })] }) })))
      await press('model-sharing-person-add-1')
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', extraToday: DOLLAR }]])
    })

    it('adds once what is saved again after an answer that got lost', async () => {
      const { conn } = await edit({ extraToday: 2 * DOLLAR })
      conn.answers.changePerson = new Error('link lost')
      await press('model-sharing-person-add-1')
      await save()
      // It was saved all the same.
      await act(async () => conn.publish(sharing({ sharing: view({ roster: [person({ extraToday: 3 * DOLLAR }), person({ id: 'p2', name: 'Kim' })] }) })))
      delete conn.answers.changePerson
      await save()
      expect(changes(conn)).toEqual(Array(2).fill(['changePerson', { id: 'p1', extraToday: 3 * DOLLAR }]))
    })

    it('adds to what was added elsewhere before it is saved', async () => {
      const { conn } = await edit()
      await press('model-sharing-person-add-1')
      await act(async () => conn.publish(sharing({ sharing: view({ roster: [person({ extraToday: 5 * DOLLAR })] }) })))
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', extraToday: 6 * DOLLAR }]])
    })

    it('refuses a name someone else has', async () => {
      await edit()
      type('model-sharing-person-name', 'Kim')
      expect((screen.getByTestId('model-sharing-person-save') as HTMLButtonElement).disabled).toBe(true)
    })

    it('stays open and says so when it was refused', async () => {
      const { conn } = await edit()
      conn.answers.changePerson = { ok: false, reason: 'wrong_state' }
      await press('model-sharing-person-add-1')
      await save()
      expect(screen.getByTestId('model-sharing-failure')).toBeTruthy()
    })

    it('has what can be changed first, and what is known of them last, in a fold that starts closed', async () => {
      const revealed = vi.spyOn(Element.prototype, 'scrollIntoView')
      onTestFinished(() => revealed.mockRestore())
      await edit()
      const dialog = screen.getByTestId('model-sharing-person-dialog')
      const fold = screen.getByTestId('model-sharing-person-more')
      const order = ['name', 'allowance', 'add-1', 'stop', 'more', 'save'].map(part => screen.getByTestId(`model-sharing-person-${part}`))
      expect([...dialog.querySelectorAll('[data-testid]')].filter(node => (order as Element[]).includes(node))).toEqual(order)
      const name = screen.getByTestId('model-sharing-person-name') as HTMLInputElement
      expect(document.activeElement).toBe(name)
      expect(name.selectionStart).toBe(name.value.length)
      expect([fold.tagName, fold.textContent, fold.getAttribute('aria-expanded')]).toEqual(['BUTTON', 'More information', 'false'])
      expect(screen.queryByTestId('model-sharing-person-about')).toBeNull()
      expect(revealed).not.toHaveBeenCalled()
      await showAbout()
      expect(fold.getAttribute('aria-expanded')).toBe('true')
      expect(about()).toMatch(/^Person.*Device.*Connection.*Time.*Usage/)
      expect(screen.getByRole('region', { name: 'More information' })).toBe(screen.getByTestId('model-sharing-person-about'))
      expect((revealed.mock.contexts[0] as Element).contains(screen.getByTestId('model-sharing-person-about'))).toBe(true)
      await showAbout()
      expect(screen.queryByTestId('model-sharing-person-about')).toBeNull()
      expect(revealed).toHaveBeenCalledTimes(1)
    })

    it('shows what they told, and why the rest is not there', async () => {
      await edit(
        { ownName: 'dana77', way: 'direct', joinedAt: NOW, info: { system: { os: 'Windows NT 10.0.26200', arch: 'x86_64', version: '1.155.3.80' }, country: null, ip: null } },
        { shares: [share({ asks: ['system', 'country'] })] },
      )
      await showAbout()
      expect(about()).toMatch(/SystemWindows 11 \u00b7 x64/)
      expect(about()).toMatch(/version1\.155\.3\.80/)
      expect(about()).toMatch(/Country or regionNot asked for/)
      expect(about()).toMatch(/IP addressNot asked for/)
      expect(about()).toMatch(/ConnectionDirect/)
      expect(about()).toMatch(/Calls themselvesdana77/)
    })

    it('tells a country the relay could not tell from one that was not asked for', async () => {
      await edit({ info: { system: null, country: 'XX', ip: null } }, { shares: [share({ asks: ['country'] })] })
      await showAbout()
      expect(about()).toMatch(/Country or regionNot known/)
      expect(about()).toMatch(/IP addressNot asked for/)
      expect(screen.getByTestId('model-sharing-person-p1').textContent).not.toMatch(/XX|Not known/)
    })

    it('says that they had it deleted', async () => {
      await edit({ infoTakenBack: true }, { shares: [share({ asks: ['system'] })] })
      await showAbout()
      expect(about()).toMatch(/SystemHad their information deleted/)
    })

    it('does not say of who left that it was not asked for', async () => {
      await open({ shares: [share({ asks: ['system'] })], roster: [person({ standing: 'left', endedAt: NOW - DAY, info: { system: null, country: null, ip: null } })] })
      await press('model-sharing-ended-s1')
      await press('model-sharing-edit-p1')
      await showAbout()
      expect(about()).toMatch(/SystemNot known/)
      expect(about()).toMatch(/IP addressNot asked for/)
    })

    it('has only the name to change once it is over for them', async () => {
      const { conn } = await open({ roster: [person({ standing: 'left', endedAt: NOW - DAY })] })
      await press('model-sharing-ended-s1')
      await press('model-sharing-edit-p1')
      expect(screen.queryByTestId('model-sharing-person-allowance')).toBeNull()
      expect(screen.queryByTestId('model-sharing-person-stop')).toBeNull()
      type('model-sharing-person-name', 'Dee')
      await save()
      expect(changes(conn)).toEqual([['changePerson', { id: 'p1', name: 'Dee' }]])
    })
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
    expect(await menuTexts('p1')).toEqual(['Send a new invite link\u2026', 'Delete'])
    await fromMenu('p1', 'remove')
    expect(changes(conn)).toEqual([['removePerson', { id: 'p1' }]])
  })

  it('asks before somebody stopped is removed when the link changes with it', async () => {
    await open({ shares: [share({ link: 'full', linkKnownTo: 'Dana' })], roster: [person({ standing: 'revoked', endedAt: NOW - DAY })] })
    await press('model-sharing-ended-s1')
    await fromMenu('p1', 'remove')
    const said = screen.getByTestId('model-sharing-remove-dialog').textContent!
    expect(said).toContain('Friends gets a new address')
    expect(said).not.toContain('can no longer use')
  })

  it('says behind the name how fast replies reach somebody, and nothing of who was not timed', async () => {
    await open({ roster: [
      person({ speed: { firstTokenMs: 1_240, tokensPerSecond: 80 } }),
      person({ id: 'p2', name: 'Kim', speed: { firstTokenMs: 900 } }),
      person({ id: 'p3', name: 'Lee' }),
    ] })
    const said = (id: string) => screen.queryByTestId(`model-sharing-person-${id}-speed`)?.textContent ?? null
    expect(['p1', 'p2', 'p3'].map(said)).toEqual(['First token 1.2 s · 80 tokens/s', 'First token 0.9 s', null])
  })

  it.each([['open', true], ['full', true], ['lapsed', false]] as const)('asks first when someone who left is removed and the link is %s: %s', async (link, asks) => {
    const { conn } = await open({ shares: [share({ link })], roster: [person({ standing: 'left', endedAt: NOW - DAY })] })
    await press('model-sharing-ended-s1')
    await fromMenu('p1', 'remove')
    expect(screen.queryByTestId('model-sharing-remove-dialog') !== null).toBe(asks)
    if (asks) {
      expect(changes(conn)).toEqual([])
      const said = screen.getByTestId('model-sharing-remove-dialog').textContent!
      expect(said).toContain('Friends gets a new address')
      // Nothing ends for them now.
      expect(said).not.toContain('can no longer use')
      await press('model-sharing-remove-dialog-confirm')
    }
    expect(changes(conn)).toEqual([['removePerson', { id: 'p1' }]])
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

it('shows what a person said about their computer', async () => {
  await open({ roster: [
    person({ info: { system: { os: 'Windows NT 10.0.26200', arch: 'x86_64', version: '1.155.3.80' }, country: 'NZ', ip: '203.0.113.7' } }),
    person({ id: 'p3', name: 'Lee' }),
    person({ id: 'p4', name: 'Mia', sameComputer: ['Lee', 'Kim'] }),
    person({ id: 'p5', name: 'Noa', way: 'direct' }),
  ] })
  const part = (id: string, which: 'about' | 'line') => screen.queryByTestId(`model-sharing-person-${id}-${which}`)?.textContent
  expect(part('p1', 'about')).toMatch(/^Windows 11 · x64 · \S.* 1\.155\.3\.80 · New Zealand$/)
  // Where the line is cut, the whole of it is in the tooltip.
  expect(screen.getByTestId('model-sharing-person-p1-about').title).toBe(part('p1', 'about'))
  expect(part('p1', 'line')).toBeUndefined()
  expect(part('p3', 'about')).toBeUndefined()
  expect(part('p4', 'line')).toBe('Probably the same computer as Lee, Kim')
  expect(screen.getByTestId('model-sharing-person-p5-way').textContent).toBe('Connected directly now.')
  expect(screen.queryByTestId('model-sharing-person-p1-way')).toBeNull()
})

const model = (patch = {}) => ({ ...facts(), price: facts().listPrice, ...patch })
const LARGE = { providerId: 'acme', modelId: 'acme-large-2031', highestTier: null }
const KEY = 'acme-acme-large-2031'
const list = (...models: object[]) => ({ listModels: { models } })
const isDisabled = (testId: string) => (screen.getByTestId(testId) as HTMLButtonElement).disabled

describe('before the first invite link', () => {
  it('shows a picture, what to do and the one button for it, until there is a link', async () => {
    const { conn } = await open({ roster: [], shares: [] })
    const empty = screen.getByTestId('model-sharing-empty')
    const picture = empty.querySelector('img')!
    expect(picture.getAttribute('src')).toContain('model_sharing_192.png')
    expect(picture.getAttribute('alt')).toBe('')
    expect(empty.textContent).toContain('No invite links yet.')
    expect(empty.contains(screen.getByTestId('model-sharing-invite'))).toBe(true)
    conn.publish(sharing())
    expect(screen.queryByTestId('model-sharing-empty')).toBeNull()
    expect(screen.getByTestId('model-sharing-invite')).toBeTruthy()
  })

  it('leaves the focus on the button in its new place once the first link is made', async () => {
    const { conn } = await open({ roster: [], shares: [] }, list(model()))
    screen.getByTestId('model-sharing-invite').focus()
    await press('model-sharing-invite')
    conn.publish(sharing())
    fireEvent.keyDown(screen.getByTestId('model-sharing-invite-dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('model-sharing-invite-dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('model-sharing-invite')))
  })

  it('does not take the focus when the dialog of a link that is there closes', async () => {
    await open({}, list(model()))
    const focused = vi.spyOn(screen.getByTestId('model-sharing-invite'), 'focus')
    await fromMenu('s1', 'edit')
    fireEvent.keyDown(screen.getByTestId('model-sharing-edit-dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('model-sharing-edit-dialog')).toBeNull())
    expect(focused).not.toHaveBeenCalled()
  })
})

describe('creating an invite', () => {
  const dialog = async (patch: Partial<SharerView> = {}, answers: Record<string, unknown> = {}) => {
    const opened = await open({ roster: [], shares: [], ...patch }, { ...list(model()), createShare: MADE, ...answers })
    await press('model-sharing-invite')
    return opened
  }

  it('shows models, people and the allowance, and the rest under More options', async () => {
    await dialog()
    const [shown, more] = [
      ['model-sharing-models', 'model-sharing-places', 'model-sharing-allowance'],
      ['invite-name', 'invite-from', 'total', 'ends', 'window', 'asks', 'spots', 'effort-cap'].map(id => `model-sharing-${id}`),
    ]
    for (const id of shown) expect(screen.getByTestId(id)).toBeTruthy()
    for (const id of more) expect(screen.queryByTestId(id)).toBeNull()
    await press('model-sharing-more')
    for (const id of more) expect(screen.getByTestId(id)).toBeTruthy()
  })

  it('starts with the model in use, when it can be shared', async () => {
    const using = async (modelId: string) => {
      const conn = fakeConnection(sharing({ sharing: view({ roster: [], shares: [] }) }), list(model(), model({ modelId: 'b' })))
      await show(createElement(ModelSharingScreen, {
        source: { conn, shown: true, open: () => {}, close }, transport: {} as never, onOpenSettings: openSettings,
        currentModel: { providerId: 'acme', modelId },
      }))
      await press('model-sharing-invite')
      return [KEY, 'acme-b'].map(key => (screen.getByTestId(`model-sharing-tick-${key}`) as HTMLInputElement).checked)
    }
    expect(await using('b')).toEqual([false, true])
    cleanup()
    expect(await using('elsewhere')).toEqual([false, false])
  })

  it.each([
    [['Invite link'], 'Invite link 2'],
    [['Invite link', 'Invite link 3'], 'Invite link 2'],
    [['Invite link 2'], 'Invite link'],
    [['Friends'], 'Invite link'],
  ])('starts with the first name not in use beside %j: %s', async (labels, first) => {
    await dialog({ shares: labels.map((label, at) => share({ id: `s${at}`, label })) })
    await press('model-sharing-more')
    expect((screen.getByTestId('model-sharing-invite-name') as HTMLInputElement).value).toBe(first)
  })

  it('makes a share with its title, models and limits, and shows its link', async () => {
    const { conn } = await dialog()
    await press('model-sharing-more')
    const title = screen.getByTestId('model-sharing-invite-name') as HTMLInputElement
    expect(title.value).toBe('Invite link')
    type('model-sharing-invite-name', '  Climbing ')
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    const [[action, draft]] = changes(conn) as [[string, { sharingEnds: number }]]
    expect(action).toBe('createShare')
    expect(draft).toMatchObject({
      sharerName: 'Sam', label: 'Climbing', models: [LARGE], places: 5, tier: 'regular',
      dailyAllowance: 3 * DOLLAR, totalLimit: 50 * DOLLAR, effortCapped: true, windowLimit: 500_000, spotCount: 8, asks: ['system', 'country'],
    })
    expect(draft).not.toHaveProperty('needsApproval')
    expect(draft).not.toHaveProperty('period')
    expect(draft.sharingEnds).toBe(endOfDayIn(30))
    await press('model-sharing-invite-copy')
    // The address alone, so that it can be pasted as one.
    expect(clipboard.writeClipboard.mock.calls).toEqual([[LINK]])
    expect(screen.getByTestId('model-sharing-invite-link').textContent).toContain('https://share.example/s#vshare1.')
    expect(document.body.innerHTML).not.toContain('SECRETCODE')
  })

  it('makes a share with a budget for each person, and a daily one unless that is picked', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    expect(screen.getByTestId('model-sharing-allowance').textContent).not.toContain('Budget')
    await press('model-sharing-more')
    await pick('model-sharing-period', 'none')
    expect(screen.getByRole('radiogroup', { name: 'Budget for each person' })).toBeTruthy()
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ period: 'none', dailyAllowance: 3 * DOLLAR, totalLimit: 50 * DOLLAR, places: 5 })
  })

  it('asks each person for what is switched on', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-more')
    expect(screen.getByTestId('model-sharing-asks').textContent).toBe('System, Country or region')
    await press('model-sharing-asks')
    for (const ask of ['ip', 'device', 'system', 'country']) await press(`model-sharing-ask-${ask}`)
    expect(screen.getByTestId('model-sharing-asks').textContent).toBe('Device code, IP address')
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
    expect(clipboard.writeClipboard.mock.lastCall![0]).toMatch(/^Sam is sharing .*\nhttps:/)
    expect(clipboard.writeClipboard.mock.lastCall![0].endsWith(`\n${LINK}`)).toBe(true)
    expect(screen.getByTestId('model-sharing-invite-copy-message').dataset.copy).toBe('copied')
    expect(screen.getByTestId('model-sharing-invite-copy').dataset.copy).toBe('idle')
  })

  it('says what is missing once it was pressed, and opens the options where that is there', async () => {
    const { conn } = await dialog()
    expect(screen.queryByRole('alert')).toBeNull()
    await press('model-sharing-invite-create')
    expect(screen.getByRole('alert').textContent).toBe('Choose at least one model.')
    expect(screen.queryByTestId('model-sharing-invite-name')).toBeNull()
    await press(`model-sharing-tick-${KEY}`)
    expect(screen.queryByRole('alert')).toBeNull()
    await press('model-sharing-more')
    type('model-sharing-invite-name', ' ')
    await press('model-sharing-more')
    await press('model-sharing-invite-create')
    expect(screen.getByTestId('model-sharing-invite-name').getAttribute('aria-invalid')).toBe('true')
    expect(changes(conn)).toEqual([])
  })

  it('is for one of four numbers of people, and for fewer at once only when it is for several', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-more')
    expect(within(screen.getByTestId('model-sharing-places')).getAllByRole('radio').map(option => option.textContent)).toEqual(['1', '3', '5', '8'])
    expect(screen.getByTestId('model-sharing-places-5').getAttribute('data-state')).toBe('checked')
    await press('model-sharing-places-1')
    expect(screen.queryByTestId('model-sharing-spots')).toBeNull()
    await press('model-sharing-places-3')
    await pick('model-sharing-spots', '2')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ places: 3, spotCount: 2 })
  })

  it('takes typed amounts, and none that is not one', async () => {
    const { conn } = await dialog()
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-more')
    await pick('model-sharing-total', 'custom')
    type('model-sharing-total-amount', 'ten')
    await press('model-sharing-invite-create')
    expect(changes(conn)).toEqual([])
    type('model-sharing-total-amount', '12.5')
    await press('model-sharing-allowance-light')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ totalLimit: 125_000, tier: 'light', dailyAllowance: DOLLAR })
  })

  it('wants the name they will see and a name of its own', async () => {
    const { conn } = await dialog({ sharerName: '', shares: [share()] })
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-more')
    type('model-sharing-invite-from', '')
    await press('model-sharing-invite-create')
    type('model-sharing-invite-from', 'Sam')
    type('model-sharing-invite-name', 'Friends')
    await press('model-sharing-invite-create')
    expect(changes(conn)).toEqual([])
    type('model-sharing-invite-name', 'Others')
    await press('model-sharing-invite-create')
    expect(changes(conn)).toHaveLength(1)
  })

  it('makes one share for several presses, and finds nothing wrong with the title before its link is shown', async () => {
    let answer!: (made: typeof MADE) => void
    const answered = new Promise<typeof MADE>(resolve => { answer = resolve })
    const { conn } = await dialog({}, { createShare: answered })
    await press(`model-sharing-tick-${KEY}`)
    await press('model-sharing-invite-create')
    // The new share arrives before the dialog has shown its link.
    conn.publish(sharing({ sharing: view({ roster: [], shares: [share({ label: 'Invite link' })] }) }))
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
    expect(screen.getByTestId('model-sharing-failure').textContent).toContain('3 invite links')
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
    expect(document.getElementById('model-sharing-invite-about')!.textContent).toContain('3 invite links')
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

  it('say a budget as one, and keep that kind when they are edited', async () => {
    await open({ shares: [share({ period: 'none' })] })
    expect(row().textContent).toContain('$3.00 budget each')
    await fromMenu('s1', 'edit')
    expect(screen.getByRole('radiogroup', { name: 'Budget for each person' })).toBeTruthy()
    expect(screen.getByTestId('model-sharing-edit-dialog').textContent).not.toMatch(/a day|midnight/i)
    expect(screen.queryByTestId('model-sharing-period')).toBeNull()
  })

  it('each have their own people and use', async () => {
    const other = share({ id: 's2', label: 'Family', used: 0, total: 2 * DOLLAR })
    await open({ shares: [other, share()] })
    expect(row('s2').textContent).toMatch(/Family.*0 of 3 joined.*\$3\.00 a day each.*Total \$2\.00/)
    expect(within(screen.getByTestId('model-sharing-share-s1')).queryByTestId('model-sharing-person-p1')).not.toBeNull()
    expect(within(screen.getByTestId('model-sharing-share-s2')).queryByTestId('model-sharing-person-p1')).toBeNull()
    expect(screen.getByTestId('model-sharing-share-s2').textContent).toContain('Nobody has joined yet')
    expect(screen.getByTestId('model-sharing-all-links').textContent).toContain('$2.00')
  })

  it.each([[39, NOW + 8 * DAY, false], [40, NOW + 6 * DAY, true]])('say their limit and their end once these are near (%d dollars)', async (used, sharingEnds, near) => {
    await open({ shares: [share({ spent: { used: used * DOLLAR, since: NOW - DAY }, sharingEnds })] })
    expect(row().textContent!.includes('of $50.00')).toBe(near)
    expect(row().textContent!.includes('Ends')).toBe(near)
  })

  it('copy their message, and the link alone from the menu', async () => {
    const { conn } = await open({}, { inviteLink: MADE })
    await press('model-sharing-copy-s1')
    await waitFor(() => expect(clipboard.writeClipboard).toHaveBeenCalledTimes(1))
    expect(changes(conn)).toEqual([['inviteLink', { id: 's1' }]])
    expect(clipboard.writeClipboard.mock.lastCall![0]).toMatch(/^Sam is sharing .*\nhttps:/)
    expect(screen.getByTestId('model-sharing-copy-s1').dataset.copy).toBe('copied')
    await fromMenu('s1', 'link')
    expect(clipboard.writeClipboard).toHaveBeenLastCalledWith(LINK)
    expect(row().textContent).toContain('Copied')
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
    expect(clipboard.writeClipboard.mock.calls).toEqual([[MESSAGE], [MESSAGE]])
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
    expect(clipboard.writeClipboard).toHaveBeenLastCalledWith(MESSAGE)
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


  it('pause from the menu and go on with a button, and are deleted only after a yes', async () => {
    const { conn } = await open()
    expect(screen.queryByTestId('model-sharing-resume-s1')).toBeNull()
    expect((await menuTexts('s1')).slice(-2)).toEqual(['Pause', 'Delete\u2026'])
    await fromMenu('s1', 'pause')
    await act(async () => conn.publish(sharing({ sharing: view({ shares: [share({ paused: true })] }) })))
    expect(await menuTexts('s1')).not.toContain('Pause')
    await press('model-sharing-resume-s1')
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

  it('find a model that is no longer there by its id too', async () => {
    const some = Array.from({ length: 9 }, (_, index) => model({ modelId: `m${index}`, displayName: `Model ${index}` }))
    await open({ shares: [share({ models: [{ ...LARGE, modelId: 'removed' }] })] }, list(...some))
    await fromMenu('s1', 'edit')
    type('model-sharing-search', 'remov')
    expect(screen.getByTestId('model-sharing-tick-acme-removed')).toBeTruthy()
    expect(screen.getByTestId('model-sharing-models').textContent).not.toContain('No model matches.')
    type('model-sharing-search', 'model 7')
    expect(screen.queryByTestId('model-sharing-tick-acme-removed')).toBeNull()
  })

  it('can lose a model that is no longer picked or there', async () => {
    const held = [LARGE, { ...LARGE, modelId: 'stopped' }, { ...LARGE, modelId: 'removed' }]
    const stopped = model({ modelId: 'stopped' })
    for (const listed of [[model(), stopped], [stopped]]) {
      const { conn } = await open({ shares: [share({ models: held })] }, list(...listed))
      await fromMenu('s1', 'edit')
      expect(conn.asked).toContainEqual(['listModels', { share: 's1' }])
      expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('3 selected')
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
    fireEvent.pointerDown(screen.getByTestId('model-sharing-window'))
    fireEvent.click(screen.getByTestId('model-sharing-window'))
    const windows = [300_000, 400_000, 500_000, 600_000, 1_000_000, 0].map(tokens => screen.getByTestId(`model-sharing-window-${tokens}`).textContent)
    expect(windows).toEqual(['300K', '400K', '500K', '600K', '1M', "Each model's own"])
    await act(async () => { fireEvent.click(screen.getByTestId('model-sharing-window-0')) })
    await press('model-sharing-edit-save')
    expect(changes(conn)).toEqual([['changeShare', {
      id: 's1', label: 'Friends', models: [LARGE], places: 4, tier: 'regular', dailyAllowance: 3 * DOLLAR,
      totalLimit: 50 * DOLLAR, effortCapped: true, windowLimit: 0, spotCount: 2, asks: [], approval: false,
    }]])
    await waitFor(() => expect(screen.queryByTestId('model-sharing-edit-dialog')).toBeNull())
  })
})

it('turns approval on for a link that is there already', async () => {
  const { conn } = await open({ shares: [share()] }, list(model()))
  await fromMenu('s1', 'edit')
  expect(screen.getByTestId('model-sharing-approval').getAttribute('aria-checked')).toBe('false')
  await press('model-sharing-approval')
  await press('model-sharing-edit-save')
  expect(changes(conn)).toEqual([['changeShare', expect.objectContaining({ id: 's1', approval: true })]])
})

it('approves who waits at once, and asks before it turns them down', async () => {
  const { conn } = await open({ roster: [person({ awaiting: true }), person({ id: 'p2', name: 'Kim' })] })
  expect(screen.getByTestId('model-sharing-person-p1-state').textContent).toBe('Waiting for your approval')
  expect(screen.queryByTestId('model-sharing-person-p2-approve')).toBeNull()
  await press('model-sharing-person-p1-decline')
  expect(changes(conn)).toEqual([])
  expect(screen.getByTestId('model-sharing-remove-dialog').textContent).toContain('Decline Dana?')
  expect(screen.getByTestId('model-sharing-remove-dialog').textContent).not.toContain('reply in progress')
  await press('model-sharing-remove-dialog-confirm')
  await press('model-sharing-person-p1-approve')
  expect(changes(conn)).toEqual([['removePerson', { id: 'p1' }], ['changePerson', { id: 'p1', approved: true }]])
})

it('says that a link someone removed may know changes when places are added, and only then', async () => {
  await open({ shares: [share({ places: 3, used: 1, linkKnownTo: 'Kim' })] }, list(model()))
  await fromMenu('s1', 'edit')
  const said = () => screen.queryByTestId('model-sharing-places-relink')?.textContent ?? null
  expect(said()).toBeNull()
  await press('model-sharing-places-2')
  expect(said()).toBeNull()
  await press('model-sharing-places-4')
  expect(said()).toMatch(/^Friends gets a new address, because Kim may know the current one\./)
})

describe('picking models', () => {
  const picker = async (...models: object[]) => {
    const opened = await open({}, { ...list(...models), createShare: MADE })
    await press('model-sharing-invite')
    return { ...opened, text: () => screen.getByTestId('model-sharing-models').textContent! }
  }

  const changing = async (...models: object[]) => {
    const opened = await open({}, list(...models))
    await fromMenu('s1', 'edit')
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

  it('shows only names in a new link, and in one that is changed what each model is counted at', async () => {
    const other = model({ modelId: 'acme-small', displayName: 'Acme Small', listPrice: null, price: { input: 0.15, output: 0.6, cacheRead: 0.01 } })
    const { text } = await picker(model(), other)
    expect(text()).not.toContain('$')
    cleanup()
    const changed = await changing(model(), other)
    expect(changed.text()).toMatch(/\$1\.00 in · \$2\.00 out(?!\s*Counted).*\$0\.15 in · \$0\.60 out\s*Counted at the minimum price/)
  })

  it('shows from which length a model is counted at more', async () => {
    const longer = [{ above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05 }, { above: 256_000, input: 1, output: 5, cacheRead: 0.1 }]
    const { text } = await changing(model({ price: { input: 0.15, output: 0.6, cacheRead: 0.01, longer } }))
    expect(text()).toMatch(/\$0\.60 out\s*Counted at the minimum price\s*Over 100K tokens: \$0\.50 in · \$2\.50 out\s*Over 256K tokens: \$1\.00 in · \$5\.00 out/)
  })

  it('puts the models in from their provider, also from one with a single model', async () => {
    await picker(model(), model({ modelId: 'b' }), model({ providerId: 'other', providerLabel: 'Other', modelId: 'd' }))
    const under = (provider: string) => screen.getByTestId(`model-sharing-under-${provider}`)
    expect(under('acme').contains(screen.getByTestId('model-sharing-tick-acme-b'))).toBe(true)
    expect(under('other').contains(screen.getByTestId('model-sharing-tick-other-d'))).toBe(true)
    expect(under('other').textContent).not.toContain('Other')
  })

  it('ticks and unticks all models of a provider', async () => {
    const { conn } = await picker(model(), ...['b', 'c', 'e'].map(modelId => model({ modelId })), model({ providerId: 'other', modelId: 'd' }))
    expect(screen.queryByTestId('model-sharing-all-other')).toBeNull()
    await press('model-sharing-tick-other-d')
    expect(screen.getByTestId('model-sharing-all-acme').textContent).toBe('Select all')
    await press('model-sharing-all-acme')
    expect(screen.getByTestId('model-sharing-all-acme').textContent).toBe('Clear')
    expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('5 selected')
    await press('model-sharing-all-acme')
    expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('1 selected')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ models: [{ providerId: 'other', modelId: 'd' }] })
  })

  it('names the providers, and puts them in order, as the model picker does', async () => {
    const conn = fakeConnection(sharing({ sharing: view() }), list(
      model({ providerId: 'unlisted', providerLabel: 'Unlisted' }), model({ providerId: 'two', providerLabel: 'two' }), model({ providerId: 'one', providerLabel: 'one' }),
    ))
    await show(createElement(ModelSharingScreen, {
      source: { conn, shown: true, open: () => {}, close }, transport: {} as never, onOpenSettings: openSettings,
      providers: [{ id: 'one', label: 'First Maker', iconSvg: '<svg data-maker="one"></svg>' }, { id: 'two', label: 'Second Maker' }],
    }))
    await press('model-sharing-invite')
    const headings = [...screen.getByTestId('model-sharing-list').querySelectorAll('h3')].map(heading => heading.textContent)
    expect(headings).toEqual(['First Maker', 'Second Maker', 'Unlisted'])
    expect(screen.getByTestId('model-sharing-provider-one').querySelector('[data-maker="one"]')).toBeTruthy()
  })

  it('opens with the model in use in view', async () => {
    const heights = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    const rows = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30)
    const tops = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.row === 'acme-late' ? 900 : 850
    })
    try {
      const conn = fakeConnection(sharing({ sharing: view() }), list(model(), model({ modelId: 'late' })))
      await show(createElement(ModelSharingScreen, {
        source: { conn, shown: true, open: () => {}, close }, transport: {} as never, onOpenSettings: openSettings,
        currentModel: { providerId: 'acme', modelId: 'late' },
      }))
      await press('model-sharing-invite')
      expect(screen.getByTestId('model-sharing-list').scrollTop).toBe(850)
    } finally {
      for (const spy of [heights, rows, tops]) spy.mockRestore()
    }
  })

  it('can be searched once there are many, and keeps what was ticked', async () => {
    const { text } = await picker(...Array.from({ length: 9 }, (_, index) => model({ modelId: `m${index}`, displayName: `Model ${index}` })))
    await press('model-sharing-tick-acme-m1')
    await press('model-sharing-tick-acme-m2')
    type('model-sharing-search', 'model 7')
    expect(text()).toContain('Model 7')
    expect(text()).not.toContain('Model 1')
    expect(screen.getByTestId('model-sharing-chosen').textContent).toBe('2 selected')
    type('model-sharing-search', 'nothing like it')
    expect(text()).toContain('No model matches.')
  })

  it('ties to each tick what the use is counted at', async () => {
    await changing(model(), model({ providerId: 'hub', modelId: 'r', router: true }))
    const said = (key: string) => screen.getByTestId(`model-sharing-tick-${key}`).getAttribute('aria-describedby')!
      .split(' ').map(id => document.getElementById(id)!.textContent).join(' ')
    expect(said(KEY)).toContain('$1.00 in')
    expect(said('hub-r')).toContain('Counted at the price of the model')
  })

  it('offers the routes of a router, and says what their use is counted at', async () => {
    const route = model({ providerId: 'hub', providerLabel: 'Hub', modelId: 'free', displayName: 'Free pool', router: true, listPrice: null })
    const { conn } = await picker(route)
    await press('model-sharing-tick-hub-free')
    await press('model-sharing-invite-create')
    expect(changes(conn)[0]![1]).toMatchObject({ models: [{ providerId: 'hub', modelId: 'free' }] })
    cleanup()
    const { text } = await changing(route)
    expect(text()).toContain('the model each request goes to')
    expect(text()).not.toContain('$')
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
  const row = (modelName: string, tokens: object, cost: number, patch: object = {}) => ({
    person: 'p1', name: 'Dana', removed: false, day: NOW * 1000, lastMs: NOW * 1000, modelName, requests: 1,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...tokens }, cost, rate: null, ...patch,
  })
  const cells = (id = 'p1') => [...screen.getByTestId(`model-sharing-usage-${id}`).querySelectorAll('tr')]
    .map(line => [...line.children].map(cell => cell.textContent))

  it('tells under a person what each kind of token came to, the cost to four decimals and the total', async () => {
    const { conn } = await open({}, {
      usage: { rows: [
        row('One', { input: 241_950, output: 3_460, cacheRead: 46_464 }, 388), row('Two', { input: 62_997, output: 516 }, 90),
        row('Three', { input: 5 }, 7, { person: 'p2', name: 'Kim' }),
      ] },
    })
    expect(screen.queryByTestId('model-sharing-usage-p1')).toBeNull()
    await press('model-sharing-total-p1')
    expect(conn.asked.at(-1)).toEqual(['usage', { days: 7 }])
    const today = cells()[1]![0]
    expect(cells()).toEqual([
      ['Day', 'Model', 'Requests', 'Input', 'Output', 'Cache read', 'Total cost'],
      [today, 'One', '1', '241,950', '3,460', '46,464', '$0.0388'],
      [today, 'Two', '1', '62,997', '516', '0', '$0.0090'],
      ['Total', '2', '304,947', '3,976', '46,464', '$0.0478'],
    ])
    await pick('model-sharing-usage-days-p1', '30')
    expect(conn.asked.at(-1)).toEqual(['usage', { days: 30 }])
    await press('model-sharing-total-p1')
    expect(screen.queryByTestId('model-sharing-usage-p1')).toBeNull()
  })

  it('keeps long prompts, which can cost more, on a line of their own', async () => {
    const at = (above: number, input: number) => ({ rate: { input, output: 15, cacheRead: 0.4, cacheWrite: 5, above } })
    await open({}, { usage: { rows: [
      row('One', { input: 300_000, cacheRead: 7 }, 12_150, at(272_000, 8)), row('One', { input: 100_000 }, 2_100, at(0, 4)),
      row('One', { input: 9, cacheWrite: 1 }, 1, at(0, 3.5)), row('Old', { input: 1 }, 1),
    ] } })
    await press('model-sharing-total-p1')
    expect(cells().slice(1, 5).map(line => [line[1], line[3]])).toEqual([
      ['One$4.00 in · $15.00 out', '100,000'],
      ['One$3.50 in · $15.00 out · $5.00 cache write', '9'],
      ['One · Prompts over 272K tokens$8.00 in · $15.00 out · $0.40 cache read', '300,000'],
      ['Old', '1'],
    ])
    expect(screen.getAllByTestId('model-sharing-usage-price')).toHaveLength(3)
    expect(screen.getByTestId('model-sharing-usage-prices').textContent).toContain('per million tokens')
  })

  it('says nothing of prices where none was recorded', async () => {
    await open({}, { usage: { rows: [row('Old', { input: 1 }, 1)] } })
    await press('model-sharing-total-p1')
    expect(screen.queryByTestId('model-sharing-usage-prices')).toBeNull()
  })

  it('has a column for cache writes when there were any', async () => {
    await open({}, { usage: { rows: [row('One', { input: 1, cacheWrite: 1_200 }, 1)] } })
    await press('model-sharing-total-p1')
    expect(cells().map(line => line.at(-2))).toEqual(['Cache write', '1,200', '1,200'])
  })

  it('is read once more after a while, when the day changes and after a failure, not each time the clock is looked at', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'], now: new Date().setHours(12, 0, 0, 0) })
    onTestFinished(() => { vi.useRealTimers() })
    const { conn } = await open()
    await press('model-sharing-total-p1')
    const reads = () => conn.asked.filter(([action]) => action === 'usage').length
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    const before = reads()
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })
    expect(reads()).toBe(before)
    vi.setSystemTime(new Date().setHours(24, 1, 0, 0))
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(reads()).toBeGreaterThan(before)
    conn.answers.usage = new Error('gone')
    vi.setSystemTime(new Date().setHours(24, 1, 0, 0))
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    const failing = reads()
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    expect(reads()).toBeGreaterThan(failing)
  })

  it('says so when there was none', async () => {
    await open()
    await press('model-sharing-total-p1')
    expect(screen.getByTestId('model-sharing-usage-p1').querySelector('table')).toBeNull()
  })

  it('keeps what removed people used in a fold, which is not there without any', async () => {
    await open({}, { usage: { rows: [row('One', { input: 1 }, 100)] } })
    expect(screen.queryByTestId('model-sharing-removed')).toBeNull()
    cleanup()
    await open({}, { usage: { rows: [
      row('One', { input: 1 }, 100),
      row('One', { input: 1 }, 1.35 * DOLLAR, { person: 'gone', name: 'Min', removed: true }),
      row('Two', { input: 7 }, 1, { person: null, name: null, removed: true }),
    ] } })
    await press('model-sharing-removed')
    const table = () => screen.getByTestId('model-sharing-removed-table').textContent!
    expect(table()).toMatch(/Min \(removed\)1\$1\.35/)
    expect(table()).toContain('Unknown')
    expect(table()).not.toContain('Dana')
    await press('model-sharing-total-gone')
    expect(cells('gone')[1]!.slice(1)).toEqual(['One', '1', '1', '0', '0', '$1.3500'])
  })

  it.each([['a person of a link', 'p1', {}], ['a removed person', 'gone', { person: 'gone', removed: true }]])(
    'closes by a button of its own, and gives the focus back to the total that opened it: %s',
    async (_, id, patch) => {
      await open({}, { usage: { rows: [row('One', { input: 1 }, 1, patch), row('One', { input: 1 }, 1, { person: 'other', removed: true })] } })
      if (id === 'gone') await press('model-sharing-removed')
      const total = screen.getByTestId(`model-sharing-total-${id}`)
      expect(total.getAttribute('aria-expanded')).toBe('false')
      await press(`model-sharing-total-${id}`)
      expect(total.getAttribute('aria-expanded')).toBe('true')
      const close = within(screen.getByTestId(`model-sharing-usage-${id}`)).getByRole('button', { name: 'Close' })
      expect(close.title).toBe('Close')
      close.focus()
      await act(async () => { fireEvent.click(close) })
      expect(screen.queryByTestId(`model-sharing-usage-${id}`)).toBeNull()
      expect(total.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(total)
    },
  )
})

it('offers the sharer no choice about direct connections', async () => {
  await open({ direct: true })
  expect(screen.queryByTestId('model-sharing-settings')).toBeNull()
  expect(screen.queryByTestId('shared-direct-switch')).toBeNull()
})
