// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, Fragment } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../../branding/updateChannels'
import type { AccountDevice } from '../../../browser/account/accountState'
import { AccountHost } from '../../../browser/webview/account/AccountHost'
import { AccountProvider } from '../../../browser/webview/account/AccountProvider'
import { AccountRow } from '../../../browser/webview/account/AccountRow'
import { ConversationArea } from '../../../browser/webview/ConversationArea'
import { useSessionAreaVisible } from '../../../browser/webview/sessionAreaVisibility'
import { lastUsedText } from '../../../browser/webview/account/accountTexts'
import { NO_FRAME } from '../../../browser/webview/account/lastInput'
import { middleSquare } from '../../../browser/webview/account/pictureFile'
import { ProfileAccountFold, ProfileAccountRow } from '../../../browser/webview/account/ProfileAccount'
import { EMPTY_MOD_CONTRIBUTIONS } from '../../../browser/runtimeProtocol/modContributions'
import { clearModContributions, setModContributions } from '../../../browser/webview/mods/modContributionsView'
import { CODE_AFTER_MS } from '../../../browser/webview/account/SignInParts'
import { askAccount, type AccountConnection } from '../../../browser/webview/account/useAccount'
import { account, accountRig, signedIn, signedOut, waiting } from './rig'

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => {
  cleanup()
  clearModContributions()
  __setUiChannelForTest(null)
})
const click = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(id)) })
const row = createElement(AccountRow)

describe('on a remote client', () => {
  const PAGE = 'https://account.velloc.app/signin?challenge=abc&provider=github'
  const answered = { ok: true, page: PAGE }
  const tab = () => {
    const page = document.implementation.createHTMLDocument()
    const followed: Array<[string, string]> = []
    page.addEventListener('click', event => {
      event.preventDefault()
      const { href, rel } = event.target as HTMLAnchorElement
      followed.push([href, rel])
    })
    return { opener: {} as unknown, closed: false, document: page, close: vi.fn(), followed }
  }
  afterEach(() => { vi.restoreAllMocks() })

  it('opens the page in the browser of the device, in a tab that knows nothing of this one', async () => {
    const opened = tab()
    const open = vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window)
    const rig = accountRig(signedOut, { signIn: answered, openAgain: answered }, false, true)
    await rig.show(row)
    await click('account-row-button')
    await click('account-continue-github')
    expect(open).toHaveBeenCalledExactlyOnceWith('', '_blank')
    expect(opened.opener).toBeNull()
    expect(opened.followed).toEqual([[PAGE, 'noreferrer']])
    rig.publish(waiting({ openedAt: Date.now() }))
    // The code is the way back, so it is asked for at once.
    await act(async () => { fireEvent.change(screen.getByTestId('account-code'), { target: { value: 'WXYZ-2345' } }) })
    await click('account-code-ok')
    await click('account-open-again')
    expect(opened.followed).toHaveLength(2)
    expect(opened.close).not.toHaveBeenCalled()
    expect(rig.asked).toEqual([['signIn', { provider: 'github' }], ['enterCode', { code: 'WXYZ-2345' }], ['openAgain', {}]])
  })

  it.each([
    ['a refusal', { ok: false, reason: 'unreachable' }],
    ['an address that is no page', { ok: true, page: 'javascript:alert(1)' }],
  ])('closes the empty tab after %s', async (_what, answer) => {
    const opened = tab()
    vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window)
    await accountRig(signedOut, { signIn: answer }, false, true).show(row)
    await click('account-row-button')
    await click('account-continue-github')
    expect(opened.followed).toEqual([])
    expect(opened.close).toHaveBeenCalledTimes(1)
  })

  it('leaves a tab alone that the person took to another site, and can be pressed again', async () => {
    const opened = Object.defineProperty(tab(), 'document', { get() { throw new Error('another origin') } })
    const open = vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window)
    await accountRig(signedOut, { signIn: answered }, false, true).show(row)
    await click('account-row-button')
    await click('account-continue-github')
    await click('account-continue-github')
    expect(open).toHaveBeenCalledTimes(2)
    expect(opened.close).not.toHaveBeenCalled()
  })

  it('goes on when the browser allows no tab, and opens the page itself where the desktop could not', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const rig = accountRig(signedOut, { signIn: answered, openAgain: answered }, false, true)
    await rig.show(row)
    await click('account-row-button')
    await click('account-continue-google')
    rig.publish(waiting({ problem: 'browser_failed' }))
    await click('account-try-again')
    expect(rig.asked).toEqual([['signIn', { provider: 'google' }], ['openAgain', {}]])
  })

  it('signs out in Settings, and has no control that changes the account itself', async () => {
    const rig = accountRig(signedIn, {}, false, true)
    await rig.show(createElement('div', null, createElement(ProfileAccountRow), createElement(ProfileAccountFold)))
    expect(screen.queryByTestId('account-change-picture')).toBeNull()
    expect(screen.queryByTestId('account-fold')).toBeNull()
    rig.publish({ ...signedIn, attempt: waiting({ purpose: 'link' }).attempt })
    expect(screen.queryByTestId('account-waiting')).toBeNull()
    await click('account-sign-out')
    expect(rig.asked.at(-1)).toEqual(['signOut', {}])
  })
})

describe('the row at the foot of the sidebar', () => {
  it('shows nothing off the beta channel', async () => {
    __setUiChannelForTest('stable')
    await accountRig(signedOut).show(row)
    expect(screen.queryByTestId('account-row')).toBeNull()
  })

  it.each([true, false])('is there in the app and on a remote client (%s)', async remoteClient => {
    const rig = accountRig(signedOut, {}, false, remoteClient)
    await rig.show(createElement(AccountProvider, {
      conn: rig.conn, remoteClient, openSettings: () => {}, openApp: null, children: row,
    }))
    expect(screen.getByTestId('account-row-button').textContent).toBe('Sign in')
  })

  it('offers both providers and says what is stored', async () => {
    const rig = accountRig(signedOut)
    await rig.show(row)
    expect(screen.getByTestId('account-row-button').textContent).toBe('Sign in')
    await click('account-row-button')
    expect(screen.getByTestId('account-panel').textContent).toBe(
      'Sign in to Velloc CodeOptional. Velloc Code works without it.Continue with GoogleContinue with GitHubLearn more',
    )
    await click('account-what-is-stored')
    expect(screen.getByTestId('account-stored').textContent).toMatch(/shown to people you share models with.*Stored by the account service:.*Never stored:/)
    const open = vi.spyOn(window, 'open')
    await click('account-continue-github')
    expect(rig.asked).toEqual([['signIn', { provider: 'github' }]])
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })

  it('shows no panel while the sidebar is not displayed, also for a problem', async () => {
    let told: ((entries: unknown[]) => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(tell: (entries: unknown[]) => void) { told ??= tell }
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    const rig = accountRig(waiting())
    await rig.show(row)
    const drawn = (rects: number) => act(() => told!([{ target: { getClientRects: () => Array(rects) } }]))
    drawn(0)
    rig.publish(waiting({ problem: 'unreachable' }))
    expect(screen.queryByTestId('account-panel')).toBeNull()
    drawn(1)
    expect(screen.queryByTestId('account-panel')).not.toBeNull()
    drawn(0)
    drawn(1)
    expect(screen.queryByTestId('account-panel')).toBeNull()
    vi.unstubAllGlobals()
  })

  it.each([
    ['signed out', signedOut, 'account-continue-github'],
    ['signing in', waiting(), 'account-panel'],
    ['signed in', signedIn, 'account-menu-profile'],
  ])('opens its panel beside a page that covers the conversation (%s)', async (_, state, inside) => {
    const Conversation = () => createElement('i', { 'data-testid': 'conversation' }, String(useSessionAreaVisible()))
    await accountRig(state).show(createElement(Fragment, null,
      row, createElement(ConversationArea, { covered: true, children: createElement(Conversation) }),
    ))
    expect(screen.getByTestId('conversation').textContent, 'its keys rest while it is covered').toBe('false')
    await click('account-row-button')
    expect(screen.queryByTestId(inside)).not.toBeNull()
  })

  it('is told by the shell that it is off screen only where the sidebar is hidden too', () => {
    const shell = readFileSync(join(__dirname, '../../../browser/webview/MultiSessionShell.tsx'), 'utf8')
    const flags = [...shell.matchAll(/<SessionAreaVisibleContext\.Provider value=\{([^}]*)\}>/g)].map(match => match[1])
    expect(flags).toHaveLength(1)
    expect(flags[0]).not.toContain('conversationCovered')
  })

  it('names the person who has a name but no account', async () => {
    await accountRig({ ...signedOut, fullName: 'Mira' }).show(row)
    expect(screen.getByTestId('account-row-button').textContent).toBe('MMira· Sign in')
  })

  it('says that the service cannot be reached, and tries the same again', async () => {
    const rig = accountRig(signedOut, { signIn: { ok: false, reason: 'unreachable' } })
    await rig.show(row)
    await click('account-row-button')
    await click('account-continue-github')
    expect(screen.getByTestId('account-problem').textContent).toBe('Can\'t reach the sign-in service.')
    await click('account-try-again')
    expect(rig.asked.at(-1)).toEqual(['signIn', { provider: 'github' }])
  })

  it('asks first when only a new key helps', async () => {
    const rig = accountRig(signedOut, { signIn: { ok: false, reason: 'key_unreadable' } })
    await rig.show(row)
    await click('account-row-button')
    await click('account-continue-google')
    expect(rig.asked.at(-1)).toEqual(['askNewKey', { problem: 'key_unreadable', provider: 'google' }])
    expect(screen.queryByTestId('account-try-again')).toBeNull()
  })

  it('helps while the browser is open, and can be cancelled', async () => {
    const rig = accountRig(waiting(), { enterCode: { ok: false, reason: 'bad_code' } })
    await rig.show(row)
    expect(screen.getByTestId('account-row-button').textContent).toBe('Signing in…')
    await click('account-row-button')
    expect(screen.getByTestId('account-panel').textContent).not.toMatch(/Google|GitHub/)
    await click('account-open-again')
    await click('account-enter-code')
    await act(async () => { fireEvent.change(screen.getByTestId('account-code'), { target: { value: 'WXYZ-2345' } }) })
    await click('account-code-ok')
    expect(screen.getByTestId('account-problem').textContent).toContain('That code didn\'t work.')
    await click('account-cancel')
    expect(rig.asked).toEqual([['openAgain', {}], ['enterCode', { code: 'WXYZ-2345' }], ['cancel', {}]])
  })

  it('says that the browser did not open, and tries again', async () => {
    const rig = accountRig(waiting())
    await rig.show(row)
    rig.publish(waiting({ problem: 'browser_failed' }))
    expect(screen.getByTestId('account-problem').textContent).toBe('Your browser didn\'t open.')
    await click('account-try-again')
    expect(rig.asked).toEqual([['retry', {}]])
  })

  it('says over the closed menu when signing out was refused', async () => {
    const rig = accountRig(signedIn, { signOut: { ok: false, reason: 'other_account' } })
    await rig.show(row)
    await click('account-row-button')
    await click('account-menu-sign-out')
    expect(rig.asked).toContainEqual(['say', 'That\'s a different account.'])
  })

  it('asks before what is shared pauses', async () => {
    const rig = accountRig(signedIn, { signOut: { ok: false, reason: 'shares_pause' } })
    await rig.show(row)
    await click('account-row-button')
    await click('account-menu-sign-out')
    expect(rig.asked).toContainEqual(['askPause', null])
    expect(rig.asked.some(([action]) => action === 'say')).toBe(false)
    const again = accountRig(signedIn, { signOut: { ok: false, reason: 'shares_pause' } })
    await again.show(createElement(ProfileAccountRow))
    await click('account-sign-out')
    expect(again.asked).toContainEqual(['askPause', null])
    expect(screen.queryByTestId('account-problem')).toBeNull()
  })

  it('offers the code only after the browser had its time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const rig = accountRig(waiting({ openedAt: Date.now() }))
      await rig.show(row)
      await click('account-row-button')
      expect(screen.queryByTestId('account-enter-code')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(CODE_AFTER_MS + 1) })
      expect(screen.getByTestId('account-enter-code').textContent).toBe('Enter the code from the page')
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps its content off the edge of the window and above the part the edge covers', async () => {
    await accountRig(signedIn).show(row)
    expect([...screen.getByTestId('account-row').classList]).toEqual(expect.arrayContaining(['h-[46px]', 'pb-px', 'items-center']))
    expect([...screen.getByTestId('account-row-button').classList]).toEqual(expect.arrayContaining(['ps-4', 'pe-2.5']))
  })

  it('frames what has the focus only for a person who uses the keyboard', async () => {
    await accountRig(signedIn).show(row)
    const quiet = (id: string) => screen.getByTestId(id).className.includes(NO_FRAME)
    const entry = (id: string) => screen.getByTestId(`account-menu-${id}`)
    fireEvent.pointerDown(document.body)
    await click('account-row-button')
    expect([quiet('account-row'), quiet('account-panel'), entry('profile').className.includes('focus:bg-highlight')]).toEqual([true, true, false])
    expect(document.activeElement).toBe(screen.getByTestId('account-panel'))
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' }) })
    expect(document.activeElement).toBe(entry('profile'))
    await act(async () => { fireEvent.keyDown(entry('profile'), { key: 'ArrowDown' }) })
    expect(document.activeElement).toBe(entry('sign-out'))
    expect([quiet('account-row'), quiet('account-panel'), entry('sign-out').className.includes('focus:bg-highlight')]).toEqual([false, false, true])
    await act(async () => { fireEvent.keyDown(entry('sign-out'), { key: 'ArrowDown' }) })
    expect(document.activeElement).toBe(entry('profile'))
    await act(async () => { fireEvent.pointerDown(document.body) })
    expect(quiet('account-row')).toBe(true)
  })

  it('keeps the focus in a menu that is opened just after the panel closed', async () => {
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => { run(); return 0 })
    const rig = accountRig(waiting())
    await rig.show(row)
    fireEvent.pointerDown(document.body)
    await click('account-row-button')
    rig.publish(signedIn)
    expect(screen.queryByTestId('account-panel')).toBeNull()
    await click('account-row-button')
    await act(() => new Promise(resolve => setTimeout(resolve, 20)))
    expect(document.activeElement).toBe(screen.getByTestId('account-panel'))
    vi.unstubAllGlobals()
  })

  it('gives the focus back to the row, also when the row was pressed while the panel was there', async () => {
    await accountRig(signedIn).show(row)
    await click('account-row-button')
    const settled = () => act(() => new Promise(resolve => setTimeout(resolve, 20)))
    await settled()
    await act(async () => { fireEvent.pointerDown(screen.getByTestId('account-row-button')) })
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }) })
    await settled()
    expect(screen.queryByTestId('account-panel')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('account-row-button'))
  })

  it('opens by itself when the code came and could not be used', async () => {
    const rig = accountRig(waiting())
    await rig.show(row)
    rig.publish(waiting({ problem: 'unreachable' }))
    await click('account-try-again')
    expect(rig.asked).toEqual([['retry', {}]])
  })

  it('shows the person, and their menu', async () => {
    const rig = accountRig(signedIn)
    await rig.show(row)
    expect(screen.getByTestId('account-row-button').textContent).toBe('MMira· @mira')
    await click('account-row-button')
    expect(screen.getByTestId('account-identity').textContent).toBe('GitHubmira@example.com')
    expect(screen.getByTestId('account-identity').title).toBe('mira@example.com · Signed in with GitHub')
    // The app that shows it is not installed here.
    expect(screen.queryByTestId('account-menu-usage')).toBeNull()
    await click('account-menu-profile')
    await click('account-row-button')
    await click('account-menu-sign-out')
    expect(rig.asked.filter(([action]) => action !== 'refresh').map(([action]) => action)).toEqual(['openProfile', 'signOut'])
  })

  it('opens the profile from its header, which is the first entry and the only one for it', async () => {
    const rig = accountRig(signedIn)
    await rig.show(row)
    await click('account-row-button')
    const entries = within(screen.getByTestId('account-panel')).getAllByRole('button')
    expect(entries.map(entry => entry.dataset.testid)).toEqual(['account-menu-profile', 'account-menu-sign-out'])
    const header = screen.getByRole('button', { name: /^Profile\s*Mira\s*GitHub\s*mira@example\.com$/ })
    expect(header).toBe(entries[0])
    expect(header.contains(screen.getByTestId('account-identity'))).toBe(true)
    expect(screen.queryByText('Profile', { ignore: '.sr-only' })).toBeNull()
    await act(async () => { fireEvent.click(within(header).getByText('mira@example.com')) })
    expect(rig.asked).toContainEqual(['openProfile', null])
    expect(screen.queryByTestId('account-panel')).toBeNull()
  })

  it('reaches the header with the arrow key, as a button that Enter presses', async () => {
    const rig = accountRig(signedIn)
    await rig.show(row)
    fireEvent.pointerDown(document.body)
    await click('account-row-button')
    await act(async () => { fireEvent.keyDown(screen.getByTestId('account-panel'), { key: 'ArrowDown' }) })
    const header = screen.getByTestId('account-menu-profile')
    expect(document.activeElement).toBe(header)
    expect(header.className).toContain('focus:bg-highlight')
    // A button's own behaviour turns Enter into a click; a key handler on it would take that away.
    expect([header.tagName, header.getAttribute('type')]).toEqual(['BUTTON', 'button'])
    expect(fireEvent.keyDown(header, { key: 'Enter' })).toBe(true)
    await click('account-menu-profile')
    expect(rig.asked).toContainEqual(['openProfile', null])
  })

  it.each([
    ['one line when nothing stands between the header and signing out', false, ['profile', 'line', 'sign-out']],
    ['a line on each side of what stands between them', true, ['profile', 'line', 'sharing', 'line', 'sign-out']],
  ])('has %s', async (_what, sharingOn, parts) => {
    await accountRig(signedIn, {}, sharingOn).show(row)
    await click('account-row-button')
    const shown = within(screen.getByTestId('account-panel')).getAllByTestId(/^account-menu-/)
    expect(shown.map(part => part.dataset.testid)).toEqual(parts.map(part => `account-menu-${part}`))
  })

  it('has the whole of a long name and a long address in the tooltips of the header', async () => {
    const name = 'Mira '.repeat(20).trim()
    const email = `${'mira.'.repeat(20)}c@example.com`
    await accountRig({ ...signedIn, fullName: name, account: { ...account, name, identities: [{ provider: 'github', email, login: 'mira' }] } }).show(row)
    await click('account-row-button')
    const header = within(screen.getByTestId('account-menu-profile'))
    expect(header.getByText(name).title).toBe(name)
    expect(header.getByTestId('account-identity').title).toContain(email)
  })

  it('leads to model sharing only while that is on', async () => {
    await accountRig(signedIn).show(row)
    await click('account-row-button')
    expect(screen.queryByTestId('account-menu-sharing')).toBeNull()
    cleanup()
    const rig = accountRig(signedIn, {}, true)
    await rig.show(row)
    await click('account-row-button')
    await click('account-menu-sharing')
    expect(rig.asked).toContainEqual(['openSharing', null])
  })

  it('opens the app that shows what was used, where it is installed', async () => {
    setModContributions({ ...EMPTY_MOD_CONTRIBUTIONS, apps: [
      { type: 'board:insights', appId: 'board-insights', plugin: 'board', title: 'Other' },
      { type: 'insights:insights', appId: 'insights-insights', plugin: 'insights', title: 'Insights' },
    ] })
    const rig = accountRig(signedIn)
    await rig.show(row)
    await click('account-row-button')
    await click('account-menu-usage')
    expect(rig.asked).toContainEqual(['openApp', 'insights:insights'])
  })
})

describe('the account in Profile', () => {
  const device = (patch: Partial<AccountDevice>): AccountDevice => ({
    id: 'dev1', name: 'DESK-1', os: 'Windows 11', fingerprint: 'P5pxwg' + 'A'.repeat(37), lastUsedAt: Date.now(), signedIn: true, current: true, ...patch,
  })
  const both = { ok: true, devices: [device({}), device({ id: 'dev2', name: 'LAPTOP', current: false, lastUsedAt: Date.now() - 3 * 86_400_000 })] }
  const fold = createElement(ProfileAccountFold)

  it('has the way in when signed out, and no fold', async () => {
    const rig = accountRig(signedOut)
    await rig.show(createElement('div', null, createElement(ProfileAccountRow), fold))
    expect(screen.getByTestId('account-profile').textContent).toBe('Not signed inContinue with GoogleContinue with GitHub')
    expect(screen.queryByTestId('account-fold')).toBeNull()
    await click('account-continue-google')
    expect(rig.asked).toEqual([['signIn', { provider: 'google' }]])
  })

  it('shows the person, and what the browser is open for beside them', async () => {
    const rig = accountRig(signedIn)
    await rig.show(createElement(ProfileAccountRow))
    expect(screen.getByTestId('account-identity').textContent).toBe('mira@example.com')
    expect(screen.getByTestId('account-identity').title).toBe('mira@example.com · Signed in with GitHub')
    rig.publish({ ...signedIn, attempt: waiting({ purpose: 'confirm', provider: 'github' }).attempt })
    expect(screen.getByTestId('account-waiting').textContent).toContain('Sign in once more to confirm')
    await click('account-sign-out')
    expect(rig.asked.at(-1)).toEqual(['signOut', {}])
  })

  it('keeps the last way to sign in, and connects another', async () => {
    const rig = accountRig(signedIn, { devices: both })
    await rig.show(fold)
    await click('account-fold-toggle')
    expect((screen.getByTestId('account-method-github-disconnect') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('account-method-github-why').title).toBe('You need at least one way to sign in.')
    expect(screen.getByTestId('account-fold').textContent).not.toMatch(/at least one|\bkey\b/i)
    await click('account-method-google-connect')
    expect(rig.asked.at(-1)).toEqual(['link', { provider: 'google' }])
    rig.publish({ ...signedIn, account: { ...account, identities: [...account.identities, { provider: 'google', email: 'm@example.com', login: null }] } })
    await click('account-method-github-disconnect')
    expect(rig.asked.at(-1)).toEqual(['unlink', { provider: 'github' }])
  })

  it('says at the provider what connecting it is for, and why it failed until the page is left', async () => {
    const rig = accountRig(signedIn, { devices: both })
    const shown = await rig.show(fold)
    await click('account-fold-toggle')
    const line = screen.getByTestId('account-method-google-line')
    expect(line.textContent).toBe('Connect to also sign in to this account with Google')
    expect(line.title).toBe(line.textContent)
    expect(screen.getByTestId('account-method-github-line').textContent).toBe('Connected · @mira')
    rig.publish({ ...signedIn, linkFailure: { id: 7, provider: 'google', at: 'google', problem: 'identity_in_use' } })
    const google = () => within(screen.getByTestId('account-method-google')).queryByTestId('account-problem')?.textContent
    expect(google()).toBe('Another Velloc Code account already uses this Google account.')
    rig.publish({ ...signedIn, linkFailure: { id: 8, provider: 'google', at: 'github', problem: 'wrong_confirmation' } })
    expect(google()).toBe('That was a different GitHub account. Nothing was changed.')
    await click('account-fold-toggle')
    await click('account-fold-toggle')
    expect(google()).toContain('GitHub')
    expect(rig.asked).not.toContainEqual(['noticeSeen', { id: 8 }])
    shown.unmount()
    expect(rig.asked.at(-1)).toEqual(['noticeSeen', { id: 8 }])
  })

  it('says at the provider that connecting could not begin, and below both that disconnecting failed', async () => {
    const rig = accountRig(signedIn, { devices: both, link: { ok: false, reason: 'unreachable' }, unlink: { ok: false, reason: 'unreachable' } })
    await rig.show(fold)
    await click('account-fold-toggle')
    await click('account-method-google-connect')
    expect(within(screen.getByTestId('account-method-google')).getByTestId('account-problem').textContent).toBe('Can\'t reach the sign-in service.')
    expect(screen.getAllByTestId('account-problem')).toHaveLength(1)
    rig.publish({ ...signedIn, account: { ...account, identities: [...account.identities, { provider: 'google', email: 'm@example.com', login: null }] } })
    await click('account-method-google-disconnect')
    expect(within(screen.getByTestId('account-method-google')).queryByTestId('account-problem')).toBeNull()
    expect(screen.getAllByTestId('account-problem')).toHaveLength(1)
  })

  it('lists the computers, and revokes another one only after a question', async () => {
    const rig = accountRig(signedIn, { devices: both })
    await rig.show(fold)
    await click('account-fold-toggle')
    const [here, other] = screen.getAllByTestId('account-device').map(one => one.textContent)
    expect(here).toContain('This computer')
    expect(here).not.toContain('Sign out')
    expect(other).toContain('3 days ago')
    await click('account-device-revoke')
    expect(rig.asked.some(([action]) => action === 'revokeDevice')).toBe(false)
    expect(screen.getByTestId('account-revoke-dialog').textContent).toMatch(/Sign out LAPTOP\?.*can't be undone/)
    await click('account-revoke-dialog-confirm')
    expect(rig.asked).toContainEqual(['revokeDevice', { id: 'dev2' }])
    expect(rig.asked).toContainEqual(['say', 'LAPTOP is signed out.'])
    expect(screen.queryByTestId('account-revoke-dialog')).toBeNull()
  })

  it('removes one that is signed out already', async () => {
    const rig = accountRig(signedIn, { devices: { ok: true, devices: [device({}), device({ id: 'dev2', name: 'LAPTOP', current: false, signedIn: false })] } })
    await rig.show(fold)
    await click('account-fold-toggle')
    expect(screen.getByTestId('account-device-revoke').textContent).toBe('Remove')
    await click('account-device-revoke')
    expect(screen.getByTestId('account-revoke-dialog').textContent).toContain('Remove LAPTOP?')
    await click('account-revoke-dialog-confirm')
    expect(rig.asked).toContainEqual(['say', 'LAPTOP was removed.'])
  })

  it('folds what is stored, and what a deletion leaves', async () => {
    await accountRig(signedIn, { devices: both }).show(fold)
    await click('account-fold-toggle')
    expect(screen.queryByTestId('account-stored')).toBeNull()
    await click('account-your-data')
    expect(screen.getByTestId('account-stored').textContent).toContain('Never stored:')
    await click('account-delete')
    expect(screen.getByTestId('account-delete-dialog').textContent).toContain('what you share and what others share with you ends')
    expect(screen.getByTestId('account-delete-dialog').textContent).not.toContain('stay on this computer')
    await click('account-delete-dialog-more')
    expect(screen.getByTestId('account-delete-dialog').textContent).toContain('stay on this computer')
  })

  it('deletes the account only after a question, which stays while it could not be done', async () => {
    const rig = accountRig(signedIn, { devices: both, deleteAccount: { ok: false, reason: 'unreachable' } })
    await rig.show(fold)
    await click('account-fold-toggle')
    await click('account-delete')
    await click('account-delete-dialog-confirm')
    expect(screen.getByTestId('account-delete-dialog').textContent).toContain('Can\'t reach')
    rig.answers.deleteAccount = { ok: false, reason: 'confirming' }
    await click('account-delete-dialog-confirm')
    expect(screen.queryByTestId('account-delete-dialog')).toBeNull()
  })
})

describe('what is said over any screen', () => {
  const host = (rig: ReturnType<typeof accountRig>, patch: object = {}) =>
    createElement(AccountHost, { conn: rig.conn, said: null, onSaid: () => {}, newKey: null, onNewKey: () => {}, pausing: false, onPaused: () => {}, ...patch })

  it('says the news once', async () => {
    const rig = accountRig({ ...signedOut, notice: { id: 4, kind: 'revokedHere' } })
    await rig.show(host(rig))
    expect(screen.getByTestId('account-notice').textContent).toBe('You were signed out on this computer.')
    expect(rig.asked).toEqual([['noticeSeen', { id: 4 }]])
    rig.publish(signedOut)
    expect(screen.queryByTestId('account-notice')).not.toBeNull()
  })

  it('says that sharing waits when a session ended by itself', async () => {
    const rig = accountRig({ ...signedOut, notice: { id: 1, kind: 'ended', paused: true } })
    await rig.show(host(rig))
    expect(screen.getByTestId('account-notice').textContent).toBe('Signed out. Sign in again to go on sharing.')
  })

  it('signs out after the person agreed to the pause, and asks nobody who is signed out', async () => {
    const rig = accountRig(signedIn)
    const closed = vi.fn()
    const shown = await rig.show(host(rig, { pausing: true, onPaused: closed }))
    expect(screen.getByTestId('account-pause-dialog').textContent).toContain('pause until you sign in again')
    await click('account-pause-dialog-confirm')
    expect(rig.asked).toEqual([['signOut', { agreed: true }]])
    expect(closed).toHaveBeenCalledTimes(1)
    shown.unmount()
    const out = accountRig(signedOut)
    await out.show(host(out, { pausing: true, onPaused: closed }))
    expect(screen.queryByTestId('account-pause-dialog')).toBeNull()
    expect(closed).toHaveBeenCalledTimes(2)
  })

  it('makes a new key only after the person agreed, and signs in with it', async () => {
    const rig = accountRig(signedOut)
    const closed = vi.fn()
    await rig.show(host(rig, { newKey: { problem: 'key_unreadable', provider: 'github' }, onNewKey: closed }))
    expect(screen.getByTestId('account-new-key-dialog').textContent).toContain('have to be set up again')
    expect(rig.asked).toEqual([])
    await click('account-new-key-confirm')
    expect(rig.asked).toEqual([['renewKey', {}], ['signIn', { provider: 'github' }]])
    expect(closed).toHaveBeenCalledWith(null)
  })
})

it('says a time in short', () => {
  const now = Date.now()
  expect(lastUsedText(now - 1000, now, 'en')).toBe('today')
  expect(lastUsedText(now - 3 * 86_400_000, now, 'en')).toBe('3 days ago')
})

describe('uploading a picture', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
  const press = async (rig: ReturnType<typeof accountRig>) => {
    await rig.show(createElement(ProfileAccountRow))
    await act(async () => { fireEvent.keyDown(screen.getByTestId('account-change-picture'), { key: 'Enter' }) })
    await click('account-picture-upload')
  }
  const sent = (rig: ReturnType<typeof accountRig>) => rig.asked.filter(([action]) => action !== 'refresh')

  it('asks the runtime for the file, and sends the square made of it', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 300, close() {} }))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done => done(new Blob(['small'])))
    const rig = accountRig(signedIn, { pickPicture: { ok: true, type: 'image/png', data: btoa('large') } })
    await press(rig)
    await vi.waitFor(() => expect(sent(rig)).toEqual([['pickPicture', {}], ['setPicture', { data: btoa('small') }]]))
  })

  it('waits for the person as long as the dialog is open, and for nothing else', async () => {
    const request = vi.fn(async () => ({ ok: true }))
    const conn = { request } as unknown as AccountConnection
    await askAccount(conn, 'pickPicture')
    await askAccount(conn, 'setPicture')
    expect(request).toHaveBeenNthCalledWith(1, 'account.pickPicture', {}, { timeoutMs: 0 })
    expect(request).toHaveBeenNthCalledWith(2, 'account.setPicture', {}, { timeoutMs: 90_000 })
  })

  it('sends nothing when no file was chosen, and says why one cannot be used', async () => {
    const none = accountRig(signedIn)
    await press(none)
    expect(sent(none)).toEqual([['pickPicture', {}]])
    expect(screen.queryByTestId('account-problem')).toBeNull()
    cleanup()
    const bad = accountRig(signedIn, { pickPicture: { ok: false, reason: 'bad_picture' } })
    await press(bad)
    expect(sent(bad)).toEqual([['pickPicture', {}]])
    expect(screen.getByTestId('account-problem')).toBeTruthy()
  })

  it('says the same of a picture that cannot be opened', async () => {
    vi.stubGlobal('createImageBitmap', async () => { throw new Error('The source image could not be decoded.') })
    const rig = accountRig(signedIn, { pickPicture: { ok: true, type: 'image/png', data: btoa('broken') } })
    await press(rig)
    await vi.waitFor(() => expect(screen.getByTestId('account-problem').textContent).toBe('Use a JPG or PNG up to 20 MB.'))
    expect(sent(rig)).toEqual([['pickPicture', {}]])
  })
})

it('takes the middle of a picture', () => {
  expect(middleSquare(400, 300)).toEqual({ x: 50, y: 0, side: 300 })
  expect(middleSquare(300, 400)).toEqual({ x: 0, y: 50, side: 300 })
})
