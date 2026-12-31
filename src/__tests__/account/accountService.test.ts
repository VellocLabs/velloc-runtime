import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { bytesToBase64 } from '../../browser/bridge/nativePrimitives'
import { ATTEMPT_MS, PICTURE_FILE_MAX_BYTES, PICTURE_MAX_BYTES, type AccountDevice } from '../../browser/account/accountState'
import { UNDER_WAY_MS } from '../../browser/account/accountKeys'
import { ASK_EVERY_MS, CHECK_EVERY_MS } from '../../browser/account/accountService'
import { renewStatement } from '../../browser/modelShare/statementRenewal'
import { fakeHours } from '../modelShare/hours'
import { testIssuer } from '../modelShare/statements'
import { computer, fakeService, ORIGIN, PNG, type Computer, type FakeService } from './fakeService'

let service: FakeService
let pc: Computer
const all: Computer[] = []

async function started(names?: Parameters<typeof computer>[1], beside?: Computer): Promise<Computer> {
  const made = computer(service, names, beside)
  all.push(made)
  await made.start()
  return made
}
beforeEach(async () => {
  service = fakeService()
  pc = await started()
})
afterEach(() => {
  vi.useRealTimers()
  for (const one of all.splice(0)) one.service?.dispose()
})
/** The key in a slot. */
const keyIn = (slot = 'default', at = pc): string | undefined => at.slots.held.get(slot)?.fingerprint
/** Another person signs in on the page from now on. */
const another = (name = 'Juno'): void => { service.account = { ...service.account, id: 'acc2', name } }
const savedText = (): string => new TextDecoder().decode(pc.fileOf('account.json'))
const refused = (reason: string) => ({ ok: false, reason })

describe('signing in', () => {
  it('waits for the browser, and ends with the link that it opens', async () => {
    expect(await pc.act('signIn', { provider: 'github' })).toEqual({ ok: true })
    expect(pc.opened[0]).toMatch(new RegExp(`^${ORIGIN}/signin\\?challenge=[\\w-]{43}&provider=github$`))
    expect(pc.state()).toMatchObject({ account: null, attempt: { purpose: 'signIn', provider: 'github', finishing: false, problem: null } })
    pc.openLink(await service.signInOn(pc.opened[0], false))
    await vi.waitFor(() => expect(pc.state().account).not.toBeNull())
    expect(pc.state()).toMatchObject({ attempt: null, via: 'github', notice: { kind: 'signedIn', name: 'Mira' } })
    await vi.waitFor(() => expect(pc.names).toEqual({ fullName: 'Mira', callName: 'Mira' }))
    expect(service.devices).toMatchObject([{ name: 'DESK-1', os: 'Windows 11', fingerprint: keyIn('acc1') }])
  })

  it('ends with the typed code too, and stays signed in after a restart', async () => {
    await pc.signIn()
    pc.service!.dispose()
    service.down = true
    await pc.start()
    expect(pc.state()).toMatchObject({ account: { id: 'acc1', name: 'Mira' }, via: 'github', notice: null })
  })

  it('never writes a token to its file or its log, nor an address to the log', async () => {
    await pc.signIn()
    const text = [...pc.files.values()].map(bytes => new TextDecoder().decode(bytes)).join() + pc.logs.join()
    expect(text).not.toMatch(/access-token|refresh-token/)
    service.down = true
    await pc.act('refresh')
    expect(pc.logs).not.toEqual([])
    expect(pc.logs.join()).not.toContain('@')
  })

  it('gives a new account the name that is here, and fills in what is empty', async () => {
    service.outcome = 'created'
    service.account.name = 'Mira Chen'
    await pc.signIn()
    expect(pc.names).toEqual({ fullName: 'Mira Chen', callName: 'Mira' })
    const other = await started({ fullName: 'M. Chen', callName: 'Boss' })
    service.outcome = 'created'
    another()
    await other.signIn()
    expect(other.names).toEqual({ fullName: 'M. Chen', callName: 'Boss' })
    await vi.waitFor(() => expect(service.account.name).toBe('M. Chen'))
  })

  it('takes the name of an account that was there before, and never gives it the last one\'s', async () => {
    const other = await started({ fullName: 'M. Chen', callName: 'M.' })
    other.settingsBusy = true
    await other.signIn()
    await other.act('refresh')
    expect(service.account.name).toBe('Mira')
    other.settingsBusy = false
    await other.act('refresh')
    expect(other.names).toEqual({ fullName: 'Mira', callName: 'Mira' })
    await other.act('signOut')
    another('Juno Park')
    await other.signIn()
    await vi.waitFor(() => expect(other.names.fullName).toBe('Juno Park'))
    await other.act('refresh')
    expect(service.seen).not.toContain('PUT /v1/account/name')
  })

  it('tells when the sign-in was joined to an account with the same address', async () => {
    service.outcome = 'joined'
    await pc.signIn('google')
    expect(pc.state().notice).toMatchObject({ kind: 'joined', provider: 'google' })
  })

  it('waits on after a code that does not fit', async () => {
    await pc.act('signIn', { provider: 'github' })
    expect(await pc.act('enterCode', { code: 'short' })).toEqual(refused('bad_code'))
    expect(await pc.act('enterCode', { code: 'AAAA-AAAA' })).toEqual(refused('bad_code'))
    expect(pc.state().attempt).toMatchObject({ finishing: false, problem: null })
    // A link that some web page opened.
    pc.openLink('x'.repeat(43))
    await vi.waitFor(() => expect(pc.link).toBeNull())
    expect(await pc.act('enterCode', { code: await service.signInOn(pc.opened[0]) })).toEqual({ ok: true })
  })

  it('ignores a link when no sign-in waits, and one that was opened before', async () => {
    pc.openLink('x'.repeat(43))
    expect(service.seen).not.toContain('POST /v1/session')
    await pc.act('signIn', { provider: 'github' })
    expect(pc.link).toBeNull()
    expect(pc.state().attempt).toMatchObject({ finishing: false })
  })

  it('can be cancelled, opened again, and changed to the other provider', async () => {
    await pc.act('signIn', { provider: 'google' })
    await pc.act('openAgain')
    expect(pc.opened[1]).toBe(pc.opened[0])
    await pc.act('signIn', { provider: 'github' })
    expect(pc.state().attempt).toMatchObject({ provider: 'github' })
    await pc.act('cancel')
    expect(pc.state().attempt).toBeNull()
    expect(await pc.act('openAgain')).toEqual(refused('failed'))
  })

  it('opens nothing here for another device, which gets the page and types the code', async () => {
    const begun = await pc.act('signIn', { provider: 'github' }, 'asker')
    const page = expect.stringMatching(new RegExp(`^${ORIGIN}/signin\\?challenge=[\\w-]{43}&provider=github$`))
    expect(begun).toEqual({ ok: true, page })
    expect(await pc.act('openAgain', {}, 'asker')).toEqual(begun)
    expect(await pc.act('retry', {}, 'asker')).toEqual(begun)
    expect(pc.opened).toEqual([])
    expect(pc.state().attempt).toMatchObject({ problem: null })
    expect(JSON.stringify(pc.state())).not.toContain('challenge')
    // The desktop can still open the page of the same sign-in itself.
    expect(await pc.act('openAgain')).toEqual({ ok: true })
    expect({ ok: true, page: pc.opened[0] }).toEqual(begun)
    expect(await pc.act('enterCode', { code: await service.signInOn(pc.opened[0]) }, 'asker')).toEqual({ ok: true })
    expect(pc.state()).toMatchObject({ account: { id: 'acc1' }, attempt: null })
  })

  it('lets no other device go on with what changes the account itself', async () => {
    await pc.signIn()
    await pc.act('link', { provider: 'google' })
    const { attempt } = pc.state()
    expect(attempt).toMatchObject({ purpose: 'link' })
    const code = await service.signInOn(pc.opened.at(-1)!)
    for (const action of ['cancel', 'openAgain', 'enterCode', 'retry', 'renewKey']) {
      expect(await pc.act(action, { code }, 'asker'), action).toEqual(refused('failed'))
    }
    expect(pc.state().attempt).toEqual(attempt)
    expect(await pc.act('enterCode', { code })).toEqual({ ok: true })
  })

  it('ends quietly after ten minutes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await pc.act('signIn', { provider: 'github' })
    await vi.advanceTimersByTimeAsync(ATTEMPT_MS - 1000)
    expect(pc.state().attempt).not.toBeNull()
    await vi.advanceTimersByTimeAsync(2000)
    expect(pc.state()).toMatchObject({ attempt: null, notice: null })
  })

  it('says so when the browser does not open, or the service is not there', async () => {
    pc.browserOpens = false
    await pc.act('signIn', { provider: 'github' })
    expect(pc.state().attempt).toMatchObject({ provider: 'github', problem: 'browser_failed' })
    await pc.act('retry')
    expect(pc.state().attempt?.problem).toBe('browser_failed')
    pc.browserOpens = true
    await pc.act('retry')
    expect(pc.opened).toHaveLength(1)
    expect(pc.state().attempt?.problem).toBeNull()
    await pc.act('cancel')
    pc.opened.length = 0
    service.down = true
    expect(await pc.act('signIn', { provider: 'github' })).toEqual(refused('unreachable'))
    expect(pc.opened).toEqual([])
    expect(pc.state().attempt).toBeNull()
  })

  it('keeps a code that could not be used for want of the service, and tries it again', async () => {
    await pc.act('signIn', { provider: 'github' })
    const code = await service.signInOn(pc.opened[0])
    service.down = true
    expect(await pc.act('enterCode', { code })).toEqual(refused('unreachable'))
    expect(pc.state().attempt).toMatchObject({ problem: 'unreachable', finishing: false })
    service.down = false
    expect(await pc.act('retry')).toEqual({ ok: true })
    expect(pc.state().account).not.toBeNull()
  })

  it('takes a link that comes back before the host said that the browser is open', async () => {
    await pc.act('signIn', { provider: 'google' })
    pc.whileOpening = async url => { pc.openLink(await service.signInOn(url, false)) }
    await pc.act('signIn', { provider: 'github' })
    await vi.waitFor(() => expect(pc.state()).toMatchObject({ account: { id: 'acc1' }, attempt: null, via: 'github' }))
  })

  it.each([true, false])('keeps that code when a web page opens a link of its own (service there: %s)', async there => {
    await pc.act('signIn', { provider: 'github' })
    const code = await service.signInOn(pc.opened[0])
    service.down = true
    await pc.act('enterCode', { code })
    service.down = !there
    service.seen.length = 0
    pc.openLink('x'.repeat(43))
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/session/account'))
    await vi.waitFor(() => expect(pc.state().attempt).toMatchObject({ finishing: false, problem: 'unreachable' }))
    service.down = false
    expect(await pc.act('retry')).toEqual({ ok: true })
    expect(pc.state().account).not.toBeNull()
  })

  it.each(['key_locked', 'too_many_devices'] as const)('goes on after %s with the code it has', async problem => {
    await pc.act('signIn', { provider: 'github' })
    const code = await service.signInOn(pc.opened[0])
    if (problem === 'key_locked') pc.slots.problems.set('default', problem)
    else service.refuseNext['/v1/session'] = problem
    expect(await pc.act('enterCode', { code })).toEqual(refused(problem))
    expect(pc.state().attempt).toMatchObject({ problem, finishing: false })
    pc.slots.problems.clear()
    expect(await pc.act('retry')).toEqual({ ok: true })
  })

  it('opens no browser for a runtime that ended meanwhile', async () => {
    const answer = pc.act('signIn', { provider: 'github' })
    pc.service!.dispose()
    expect(await answer).toEqual(refused('failed'))
    expect(pc.opened).toEqual([])
    expect(pc.state().attempt).toBeNull()
  })

  it('does without a key only until the system opens it, and makes no second one', async () => {
    await pc.slots.obtain('default')
    const blank = keyIn()
    pc.slots.problems.set('default', 'key_locked')
    expect(await pc.act('signIn', { provider: 'github' })).toEqual(refused('key_locked'))
    expect(pc.opened).toEqual([])
    pc.slots.problems.clear()
    await pc.signIn()
    expect(keyIn('acc1')).toBe(blank)
  })
})

describe('staying signed in', () => {
  beforeEach(() => pc.signIn())

  it('keeps the statement of the user id that comes with a sign-in and a renewal, and asks for it nowhere', async () => {
    const kept = () => (JSON.parse(savedText()) as { saved: { userStatement: string | null } }).saved.userStatement
    expect(kept()).toBeNull()
    service.statement = 'velloc-user-v1.a.b'
    service.access.clear()
    service.seen.length = 0
    await pc.act('devices')
    await vi.waitFor(() => expect(kept()).toBe('velloc-user-v1.a.b'))
    expect(service.seen).toEqual(['GET /v1/devices', 'POST /v1/session/renew', 'GET /v1/devices'])
    service.statement = 'velloc-user-v1.c.d'
    await pc.act('signOut')
    await pc.signIn()
    expect(kept()).toBe('velloc-user-v1.c.d')
  })

  describe('the statement of the user id, for an invite that is accepted', () => {
    const kept = () => (JSON.parse(savedText()) as { saved: { userStatement: string | null } }).saved.userStatement
    const signed = async (ago = 0) =>
      (await testIssuer()).sign({ sub: 'acc1', key: 'k', iat: Math.floor(Date.now() / 1000) - ago })
    const renewed = async () => {
      service.seen.length = 0
      await renewStatement()
      return service.seen
    }

    it('is renewed with a renewal as always, and saved by then; one that counts is left as it is', async () => {
      const statement = service.statement = await signed()
      expect(await renewed()).toEqual(['POST /v1/session/renew', 'GET /v1/account'])
      expect(kept()).toBe(statement)
      expect(await renewed()).toEqual([])
    })

    it('is renewed when it has run out', async () => {
      service.statement = await signed(25 * 3600)
      service.access.clear()
      await pc.act('devices')
      await vi.waitFor(() => expect(kept()).not.toBeNull())
      const statement = service.statement = await signed()
      await renewed()
      expect(kept()).toBe(statement)
    })

    it('is written once more when that failed, without a request', async () => {
      const statement = service.statement = await signed()
      service.access.clear()
      const write = vi.spyOn(pc.files, 'set').mockImplementation(() => { throw new Error('busy') })
      await pc.act('devices')
      await vi.waitFor(() => expect(write).toHaveBeenCalled())
      write.mockRestore()
      expect(kept()).not.toBe(statement)
      expect(await renewed()).toEqual([])
      expect(kept()).toBe(statement)
    })

    it('is renewed once for two that wait for it', async () => {
      service.statement = await signed()
      service.seen.length = 0
      await Promise.all([renewStatement(), renewStatement()])
      expect(service.seen.filter(one => one.endsWith('/renew'))).toHaveLength(1)
    })

    it('is not asked for again and again of a service that makes none', async () => {
      expect(await renewed()).toContain('POST /v1/session/renew')
      expect(await renewed()).toEqual([])
      pc.later = CHECK_EVERY_MS
      expect(await renewed()).toContain('POST /v1/session/renew')
    })

    it('is done without when the service cannot be reached or nobody is signed in', async () => {
      service.down = true
      await renewStatement()
      expect(pc.state().account).not.toBeNull()
      service.down = false
      await pc.act('signOut')
      expect(await renewed()).toEqual([])
    })
  })

  it('renews an old access token once for all that wait for it', async () => {
    service.access.clear()
    service.seen.length = 0
    const answers = await Promise.all([pc.act('devices'), pc.act('devices'), pc.act('refresh')])
    expect(answers.every(({ ok }) => ok)).toBe(true)
    expect(service.seen.filter(one => one.endsWith('/renew'))).toHaveLength(1)
  })

  it.each(['a sign-out', 'another renewal'])('keeps no access token of a renewal that crossed %s', async what => {
    service.access.clear()
    const { stored } = pc
    const set = stored.set.bind(stored)
    let late = ''
    stored.set = (name, value) => {
      if (name === 'access' && !late) {
        late = value
        stored.clear()
        if (what !== 'a sign-out') {
          service.refresh.set('of-the-other', service.devices[0].id)
          set('refresh', 'of-the-other')
        }
      }
      return set(name, value)
    }
    const answer = await pc.act('devices')
    expect(late).not.toBe('')
    if (what === 'a sign-out') expect([answer, stored.size]).toEqual([refused('signed_out'), 0])
    else expect([answer.ok, stored.size, stored.get('access') === late]).toEqual([true, 2, false])
  })

  it('asks again in a minute when the service was not reached', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    service.down = true
    await pc.act('refresh')
    service.down = false
    service.seen.length = 0
    // Give or take a fifth.
    await vi.advanceTimersByTimeAsync(72_001)
    vi.useRealTimers()
    await vi.waitFor(() => expect(service.seen).toContain('GET /v1/account'))
  })

  it('goes by the clock of the service when this one is wrong', async () => {
    service.ahead = 7200
    expect((await pc.act('devices')).ok).toBe(true)
    service.seen.length = 0
    await pc.act('devices')
    expect(service.seen).toEqual(['GET /v1/devices'])
  })

  it('signs out here when the service ended the session, and says it', async () => {
    service.devices[0].signedIn = false
    await pc.act('refresh')
    expect(pc.state()).toMatchObject({ account: null, notice: { kind: 'ended', paused: false } })
    expect(pc.stored.size).toBe(0)
    expect(pc.slots.now).toBe('default')
  })

  it('asks for the account again by itself', async () => {
    const hours = fakeHours()
    onTestFinished(() => hours.end())
    await pc.act('refresh')
    service.devices[0].signedIn = false
    // Give or take a fifth, at the next look.
    await hours.pass(ASK_EVERY_MS * 1.2 + CHECK_EVERY_MS)
    expect(pc.state().account).toBeNull()
  })

  it('says that the key store is locked, not that something went wrong', async () => {
    pc.slots.problems.set('acc1', 'key_locked')
    expect(await pc.act('devices')).toEqual(refused('key_locked'))
  })

  it.each(['no network', 'a locked key store'])('stays signed in with %s', async what => {
    if (what === 'no network') service.down = true
    else pc.locked = true
    await pc.act('refresh')
    expect(await pc.act('devices')).toEqual(refused(what === 'no network' ? 'unreachable' : 'key_locked'))
    expect(pc.state()).toMatchObject({ account: { id: 'acc1' }, notice: { kind: 'signedIn' } })
  })

  it('signs out when its key cannot be opened again, so that the next sign-in can ask for another', async () => {
    pc.slots.problems.set('acc1', 'key_unreadable')
    expect(await pc.act('devices')).toEqual(refused('key_unreadable'))
    expect(pc.state()).toMatchObject({ account: null, notice: { kind: 'ended' } })
    expect(pc.slots.held.has('acc1')).toBe(true)
  })

  it('says so when that pauses what is shared', async () => {
    pc.sharing = true
    service.devices[0].signedIn = false
    await pc.act('refresh')
    expect(pc.state().notice).toMatchObject({ kind: 'ended', paused: true })
  })

  it('asks before what is shared pauses', async () => {
    pc.sharing = true
    expect(await pc.act('signOut')).toEqual(refused('shares_pause'))
    expect(pc.state().account).not.toBeNull()
    expect(await pc.act('signOut', { agreed: true })).toEqual({ ok: true })
    expect(pc.state().account).toBeNull()
  })

  it('signs out, also without the service, and keeps the key aside and the names', async () => {
    await vi.waitFor(() => expect(pc.names.fullName).toBe('Mira'))
    const key = keyIn('acc1')
    service.down = true
    expect(await pc.act('signOut')).toEqual({ ok: true })
    expect(pc.state()).toMatchObject({ account: null, via: null, fullName: 'Mira', notice: { kind: 'signedIn' } })
    expect(pc.stored.size).toBe(0)
    expect([pc.slots.now, keyIn('acc1')]).toEqual(['default', key])
    expect(keyIn()).not.toBe(key)
    pc.service!.dispose()
    await pc.start()
    expect(pc.state().account).toBeNull()
  })

  it('tells the service when it signs out', async () => {
    await pc.act('signOut')
    expect(service.devices[0]).toMatchObject({ signedIn: false, revoked: false })
  })
})

describe('the name', () => {
  beforeEach(async () => {
    await pc.signIn()
    await vi.waitFor(() => expect(pc.names.fullName).toBe('Mira'))
    await vi.waitFor(() => expect(savedText()).toContain('"syncedName":"Mira"'))
  })

  it('goes to the account when it is changed here', async () => {
    pc.rename({ fullName: 'Mira Chen', callName: 'Mira' })
    await vi.waitFor(() => expect(service.account.name).toBe('Mira Chen'))
    await vi.waitFor(() => expect(pc.state().account?.name).toBe('Mira Chen'))
  })

  it('comes here when it was changed on another computer', async () => {
    service.account.name = 'Mira C.'
    await pc.act('refresh')
    expect(pc.names.fullName).toBe('Mira C.')
    expect(pc.state().fullName).toBe('Mira C.')
  })

  it('does not go back to what an old answer says', async () => {
    let answer = (): void => {}
    service.holdNext['/v1/account'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const asked = pc.act('refresh')
    await vi.waitFor(() => expect(service.seen).toContain('GET /v1/account'))
    pc.rename({ fullName: 'Mira Chen', callName: 'Mira' })
    await vi.waitFor(() => expect(pc.state().account?.name).toBe('Mira Chen'))
    answer()
    await asked
    expect(pc.names.fullName).toBe('Mira Chen')
    expect(pc.state()).toMatchObject({ fullName: 'Mira Chen', account: { name: 'Mira Chen' } })
  })

  it('is not sent back when it came from another computer and could not be written here', async () => {
    service.account.name = 'Mira C.'
    pc.settingsBusy = true
    await pc.act('refresh')
    await pc.act('refresh')
    expect(service.account.name).toBe('Mira C.')
    pc.settingsBusy = false
    await Promise.all([pc.act('refresh'), pc.act('refresh')])
    expect(pc.names.fullName).toBe('Mira C.')
    expect(service.seen).not.toContain('PUT /v1/account/name')
  })

  it('is the one from here when it was changed on both sides', async () => {
    service.down = true
    pc.rename({ fullName: 'Here', callName: '' })
    await vi.waitFor(() => expect(pc.logs.length).toBeGreaterThan(0))
    service.account.name = 'There'
    service.down = false
    await pc.act('refresh')
    expect(service.account.name).toBe('Here')
    expect(pc.state()).toMatchObject({ fullName: 'Here', account: { name: 'Here' } })
  })

  it('is sent later when the service was not there', async () => {
    service.down = true
    pc.rename({ fullName: 'Later', callName: '' })
    await vi.waitFor(() => expect(pc.logs.length).toBeGreaterThan(0))
    service.down = false
    await pc.act('refresh')
    expect(service.account.name).toBe('Later')
  })

  it('leaves the preferred name and the account alone when only that one changed or the name is empty', async () => {
    service.seen.length = 0
    pc.rename({ fullName: 'Mira', callName: 'M' })
    pc.rename({ fullName: '', callName: 'M' })
    await pc.act('refresh')
    expect(service.seen).not.toContain('PUT /v1/account/name')
    expect(pc.names).toEqual({ fullName: '', callName: 'M' })
  })
})

describe('several computers', () => {
  it('lists them, and one revoked from another loses its key of that account for good', async () => {
    await pc.signIn()
    const other = await started()
    await other.signIn()
    const { devices } = await other.act('devices') as unknown as { devices: AccountDevice[] }
    expect(devices.map(({ current }) => current)).toEqual([false, true])
    expect(await other.act('revokeDevice', { id: devices[0].id })).toEqual({ ok: true })

    const before = keyIn('acc1')!
    await pc.act('refresh')
    expect(pc.state()).toMatchObject({ account: null, notice: { kind: 'revokedHere' } })
    expect(pc.slots.held.has('acc1')).toBe(false)
    expect([...pc.files.keys()].filter(name => name.startsWith(before))).toEqual([])
    await pc.signIn()
    expect(pc.state().account).not.toBeNull()
    expect(keyIn('acc1')).not.toBe(before)
  })

  it('takes a new key when the one here was revoked while nobody was signed in', async () => {
    await pc.signIn()
    const before = keyIn('acc1')
    await pc.act('signOut')
    service.devices[0].revoked = true
    await pc.signIn()
    expect(pc.state().account).not.toBeNull()
    expect(keyIn('acc1')).not.toBe(before)
  })

  it('does not revoke itself, nor what is no device', async () => {
    await pc.signIn()
    expect(await pc.act('revokeDevice', { id: 'dev1' })).toEqual(refused('failed'))
    expect(await pc.act('revokeDevice', { id: '../account' })).toEqual(refused('failed'))
  })
})

describe('each account has a key of its own here', () => {
  it('takes the blank key, leaves it at the sign-out, and takes it up again', async () => {
    await pc.slots.obtain('default')
    const [blank] = [keyIn()]
    await pc.signIn()
    expect([pc.slots.now, keyIn('acc1'), keyIn()]).toEqual(['acc1', blank, undefined])
    await pc.act('signOut')
    const next = keyIn()
    expect([pc.slots.now, next === blank]).toEqual(['default', false])
    await pc.signIn()
    expect([pc.slots.now, keyIn('acc1'), keyIn()]).toEqual(['acc1', blank, next])
    await pc.act('signOut')
    expect(keyIn()).toBe(next)
    another()
    await pc.signIn()
    expect([pc.slots.now, keyIn('acc1'), keyIn('acc2')]).toEqual(['acc2', blank, next])
    expect(service.devices.map(({ account, fingerprint }) => [account, fingerprint])).toEqual([['acc1', blank], ['acc2', next]])
  })

  it.each([['key_revoked', 'revoked'], ['key_in_use', 'account']] as const)('gives way when the service says %s of the blank one', async (_code, what) => {
    await pc.slots.obtain('default')
    const blank = keyIn()!
    await pc.signIn()
    // The host was put back to before the sign-in, say.
    await pc.act('signOut')
    pc.slots.held.set('default', pc.slots.held.get('acc1')!)
    pc.slots.held.delete('acc1')
    if (what === 'revoked') service.devices[0].revoked = true
    else another()
    await pc.signIn()
    expect(pc.state().account).not.toBeNull()
    // One that another account has is kept for it, with its files.
    expect([...pc.slots.held].filter(([, { fingerprint }]) => fingerprint === blank).map(([slot]) => slot)).toEqual(what === 'revoked' ? [] : [`aside-${blank}`])
    expect([...pc.files.keys()].some(name => name.startsWith(blank))).toBe(what === 'account')
    expect(pc.slots.now).toBe(what === 'revoked' ? 'acc1' : 'acc2')
  })

  it('asks for a new key only for one that cannot be opened, and goes on with the code', async () => {
    await pc.signIn()
    const lost = keyIn('acc1')
    await pc.act('signOut')
    pc.slots.problems.set('acc1', 'key_unreadable')
    await pc.act('signIn', { provider: 'github' })
    expect(await pc.act('enterCode', { code: await service.signInOn(pc.opened.at(-1)!) })).toEqual(refused('key_unreadable'))
    expect(await pc.act('renewKey')).toEqual({ ok: true })
    expect(pc.state().account).toMatchObject({ id: 'acc1' })
    expect(keyIn('acc1')).not.toBe(lost)
    const now = keyIn('acc1')
    await pc.act('renewKey')
    expect(keyIn('acc1')).toBe(now)
  })

  it('starts over after a damaged file of all keys, also for the account that the sign-in is for', async () => {
    await pc.signIn()
    const lost = [...pc.slots.held.values()].map(({ fingerprint }) => fingerprint)
    pc.slots.unread = 'key_unreadable'
    await pc.act('refresh')
    expect([pc.state().account, pc.stored.size]).toEqual([null, 0])
    pc.slots.unread = null
    pc.slots.now = 'default'
    pc.slots.problems.set('acc1', 'key_unreadable')
    await pc.act('signIn', { provider: 'github' })
    expect(await pc.act('enterCode', { code: await service.signInOn(pc.opened.at(-1)!) })).toEqual(refused('key_unreadable'))
    pc.slots.problems.clear()
    pc.slots.unread = 'key_unreadable'
    expect(await pc.act('renewKey')).toEqual({ ok: true })
    expect(pc.state().account).toMatchObject({ id: 'acc1' })
    expect([...pc.slots.held.values()].some(({ fingerprint }) => lost.includes(fingerprint))).toBe(false)
  })

  it.each(['client_outdated', 'key_locked'] as const)('changes and gives up nothing while the keys cannot be named (%s)', async problem => {
    await pc.signIn()
    pc.service!.dispose()
    const held = [...pc.slots.held.keys()]
    pc.slots.unread = problem
    await pc.start()
    await pc.act('refresh')
    expect(await pc.act('signIn', { provider: 'github' })).toEqual(refused(problem))
    expect(await pc.act('renewKey')).toEqual(refused(problem))
    expect([pc.slots.now, [...pc.slots.held.keys()], pc.stored.size]).toEqual(['acc1', held, 2])
    pc.slots.unread = null
    await pc.act('refresh')
    expect(pc.state()).toMatchObject({ account: { id: 'acc1' }, notice: null })
  })

  /** What is left when the runtime ends in the middle of a sign-in. */
  const cutOff = async (step: 'answer' | 'tokens' | 'switch'): Promise<string> => {
    await pc.slots.obtain('default')
    const blank = keyIn()!
    const { slots } = pc
    const [rename, http] = [slots.rename, service.http]
    if (step === 'answer') {
      service.http = async request => {
        const answer = await http(request)
        if (request.path === '/v1/session') throw new Error('cut off')
        return answer
      }
    } else slots.rename = async () => { throw new Error('cut off') }
    await pc.act('signIn', { provider: 'github' })
    await pc.act('enterCode', { code: await service.signInOn(pc.opened.at(-1)!) })
    if (step === 'tokens') pc.stored.clear()
    pc.service!.dispose()
    Object.assign(slots, { rename })
    service.http = http
    // Until then another profile may still be at it.
    pc.later = UNDER_WAY_MS
    return blank
  }

  it('finishes a sign-in that was cut off before the key was switched', async () => {
    const blank = await cutOff('switch')
    await pc.start()
    await pc.act('refresh')
    expect(pc.state().account).toMatchObject({ id: 'acc1' })
    expect([pc.slots.now, keyIn('acc1')]).toEqual(['acc1', blank])
  })

  it.each(['answer', 'tokens'] as const)('gives the key to the account that has it when the %s never arrived', async step => {
    const blank = await cutOff(step)
    service.down = true
    await pc.start()
    await pc.act('refresh')
    expect(pc.state().account).toBeNull()
    expect(await pc.act('signIn', { provider: 'github' })).toEqual(refused('unreachable'))
    service.down = false
    await pc.act('refresh')
    expect(pc.state().account).toBeNull()
    expect([pc.slots.now, keyIn('acc1')]).toEqual(['default', blank])
    another()
    await pc.signIn()
    expect(service.devices.map(({ account }) => account)).toEqual(['acc1', 'acc2'])
  })

  it.each(['answer', 'tokens'] as const)('keeps the name that is here for a new account when the %s never arrived', async step => {
    service.outcome = 'created'
    service.account.name = 'Provider Name'
    pc.names.fullName = 'M. Chen'
    await cutOff(step)
    await pc.start()
    await pc.act('refresh')
    await pc.signIn()
    expect(pc.names.fullName).toBe('M. Chen')
    await vi.waitFor(() => expect(service.account.name).toBe('M. Chen'))
  })

  it('removes the key after a sign-out that was cut off when its account was deleted meanwhile', async () => {
    await pc.signIn()
    pc.service!.dispose()
    const gone = keyIn('acc1')!
    await pc.slots.use('default', gone)
    service.refuseNext['/v1/sign-out'] = 'account_closed'
    await pc.start()
    await pc.act('refresh')
    expect([...pc.slots.held.keys()]).toEqual(['default'])
    expect([...pc.files.keys()].filter(name => name.startsWith(gone))).toEqual([])
    expect(pc.stored.size).toBe(0)
  })

  it('says that the session is over also when only its tokens tell of it', async () => {
    await pc.signIn()
    // Waits for what a sign-in still writes.
    await pc.act('refresh')
    pc.service!.dispose()
    pc.files.clear()
    await pc.start()
    expect(pc.state()).toMatchObject({ account: null, notice: { kind: 'ended' } })
  })

  it('finishes a sign-out that was cut off after the key was switched', async () => {
    await pc.signIn()
    pc.service!.dispose()
    await pc.slots.use('default', keyIn('acc1')!)
    await pc.start()
    await pc.act('refresh')
    expect(pc.stored.size).toBe(0)
    expect(service.devices[0].signedIn).toBe(false)
    expect(pc.state()).toMatchObject({ account: null, notice: null })
  })
})

describe('two profiles of one computer', () => {
  it('sees a sign-in in the other one at its next check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const other = await started(undefined, pc)
    await pc.signIn()
    expect(other.state().account).toBeNull()
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS + 1)
    vi.useRealTimers()
    await vi.waitFor(() => expect(other.state().account).toMatchObject({ id: 'acc1' }))
  })

  it('keeps the names that were given in the other one', async () => {
    const other = await started(undefined, pc)
    service.outcome = 'created'
    Object.assign(pc.names, { fullName: 'M. Chen', callName: 'Boss' })
    await other.signIn()
    expect(pc.names).toEqual({ fullName: 'M. Chen', callName: 'Boss' })
  })

  it('is not signed out when both renew at once', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    await other.act('refresh')
    service.access.clear()
    let answer = (): void => {}
    service.holdNext['/v1/session/renew'] = new Promise(resolve => { answer = resolve })
    service.refuseNext['/v1/session/renew'] = 'bad_proof'
    service.seen.length = 0
    const late = pc.act('devices')
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/session/renew'))
    expect((await other.act('devices')).ok).toBe(true)
    answer()
    expect((await late).ok).toBe(true)
    expect(pc.state().account).not.toBeNull()
  })

  it('leaves the other one signed in to another account, and does nothing there', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    await other.act('signOut')
    another()
    await other.signIn()
    expect(await pc.act('deleteAccount')).toEqual(refused('other_account'))
    expect(service.deleted).toBe(false)
    expect(pc.state().account?.id).toBe('acc2')
    expect((await other.act('devices')).ok).toBe(true)
  })

  it('does not sign the other one out of an account that it signed in to since', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    await other.act('signOut')
    another()
    await other.signIn()
    expect(await pc.act('signOut')).toEqual(refused('other_account'))
    expect((await other.act('devices')).ok).toBe(true)
  })

  it('tells the service of a sign-out also when the other one has just renewed the tokens', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    service.access.clear()
    service.refuseNext['/v1/session/renew'] = 'session_ended'
    let answer = (): void => {}
    service.holdNext['/v1/session/renew'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const out = pc.act('signOut')
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/session/renew'))
    await other.act('devices')
    answer()
    await out
    expect(service.devices.map(({ signedIn }) => signedIn)).toEqual([false])
  })

  it('does not end a new sign-in when the sign-out before it is refused late', async () => {
    await pc.signIn()
    service.access.clear()
    service.refuseNext['/v1/session/renew'] = 'session_ended'
    let answer = (): void => {}
    service.holdNext['/v1/session/renew'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const out = pc.act('signOut')
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/session/renew'))
    await vi.advanceTimersByTimeAsync(5_001)
    vi.useRealTimers()
    await out
    await pc.signIn()
    service.seen.length = 0
    answer()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(service.seen).not.toContain('POST /v1/sign-out')
    expect(pc.state().account).not.toBeNull()
  })

  it('follows the other one at once when the host says that another key is in use', async () => {
    const other = await started(undefined, pc)
    await pc.signIn()
    other.service!.keyChanged()
    await vi.waitFor(() => expect(other.state().account).toMatchObject({ id: 'acc1' }))
    await pc.act('signOut')
    other.service!.keyChanged()
    await vi.waitFor(() => expect(other.state().account).toBeNull())
    expect(other.state().notice).toBeNull()
  })

  it('says of no session that it is over while the other one puts a key elsewhere', async () => {
    const other = await started(undefined, pc)
    const { fingerprint } = await pc.slots.obtain('default')
    // The slot in use goes with its key until the blank one is put in use.
    await pc.slots.rename('default', `aside-${fingerprint}`, fingerprint)
    await other.act('refresh')
    expect(other.state()).toMatchObject({ account: null, notice: null })
    expect(pc.slots.now).toBe('default')
  })

  it('leaves a new sign-in alone when the one before is said to be over', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    let answer = (): void => {}
    service.holdNext['/v1/devices'] = new Promise(resolve => { answer = resolve })
    service.refuseNext['/v1/devices'] = 'session_ended'
    service.seen.length = 0
    const late = pc.act('devices')
    await vi.waitFor(() => expect(service.seen).toContain('GET /v1/devices'))
    await other.act('signOut')
    await other.signIn()
    answer()
    await late
    expect(pc.state().account).not.toBeNull()
    expect((await other.act('devices')).ok).toBe(true)
  })

  it('keeps a newer name of another computer after the other profile sent one', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    pc.rename({ fullName: 'X', callName: '' })
    await vi.waitFor(() => expect(service.account.name).toBe('X'))
    await vi.waitFor(() => expect(savedText()).toContain('"syncedName":"X"'))
    service.account = { ...service.account, name: 'Y' }
    await other.act('refresh')
    expect(service.account.name).toBe('Y')
    expect(pc.names.fullName).toBe('Y')
  })

  it('ends a confirmation whose person was signed out in the other one meanwhile', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    service.stale = true
    await pc.act('deleteAccount')
    let answer = (): void => {}
    service.holdNext['/v1/session'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const used = pc.act('enterCode', { code: await service.signInOn(pc.opened.at(-1)!) })
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/session'))
    await other.act('signOut')
    await pc.act('refresh')
    answer()
    expect(await used).toEqual(refused('failed'))
    expect(pc.state()).toMatchObject({ account: null, attempt: null })
    expect(service.deleted).toBe(false)
  })

  it('drops a request that waits for a confirmation when the other one signed in to another account', async () => {
    await pc.signIn()
    const other = await started(undefined, pc)
    service.stale = true
    expect(await pc.act('deleteAccount')).toEqual(refused('confirming'))
    await other.act('signOut')
    another()
    await other.signIn()
    await pc.act('refresh')
    expect(pc.state()).toMatchObject({ account: { id: 'acc2' }, attempt: null })
    expect(await pc.act('enterCode', { code: 'WXYZ2345' })).toEqual(refused('failed'))
    expect(service.deleted).toBe(false)
  })
})

describe('two profiles that sign in or out at once', () => {
  let other: Computer
  beforeEach(async () => { other = await started(undefined, pc) })
  /** `at` uses its code, and the answer to `path` waits for the function this resolves to. */
  const heldAt = async (at: Computer, path: string) => {
    await at.act('signIn', { provider: 'github' })
    const code = await service.signInOn(at.opened.at(-1)!)
    let answer = (): void => {}
    service.holdNext[path] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const used = at.act('enterCode', { code })
    await vi.waitFor(() => expect(service.seen).toContain(`POST ${path}`))
    return { used, answer }
  }

  it('leaves the first one signed in, with its tokens', async () => {
    const { used, answer } = await heldAt(pc, '/v1/session/account')
    another()
    await other.signIn()
    const tokens = [...other.stored]
    answer()
    expect(await used).toMatchObject({ ok: false })
    expect([...other.stored]).toEqual(tokens)
    await other.act('refresh')
    await pc.act('refresh')
    expect([other, pc].map(one => one.state().account?.id)).toEqual(['acc2', 'acc2'])
  })

  it('does not take one that is under way for one that was cut off', async () => {
    const { used, answer } = await heldAt(pc, '/v1/session')
    await other.act('refresh')
    expect([pc.slots.now, pc.slots.held.has('acc1')]).toEqual(['default', false])
    expect(await other.act('signIn', { provider: 'github' })).toEqual(refused('busy'))
    answer()
    expect(await used).toEqual({ ok: true })
    expect(pc.state().account).toMatchObject({ id: 'acc1' })
  })

  it('leaves the tokens of a sign-in that came while the sign-out was told', async () => {
    await pc.signIn()
    await other.act('refresh')
    let answer = (): void => {}
    service.holdNext['/v1/sign-out'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const out = pc.act('signOut')
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/sign-out'))
    await other.act('refresh')
    another()
    await other.signIn()
    answer()
    await out
    expect(pc.stored.size).toBe(2)
    await other.act('refresh')
    expect(other.state().account).toMatchObject({ id: 'acc2' })
  })

  it('deletes only the key of the deleted account', async () => {
    await pc.signIn()
    await other.act('refresh')
    let answer = (): void => {}
    service.holdNext['/v1/account'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const deleted = pc.act('deleteAccount')
    await vi.waitFor(() => expect(service.seen).toContain('DELETE /v1/account'))
    await other.act('signOut')
    another()
    await other.signIn()
    const theirs = keyIn('acc2')
    await pc.act('refresh')
    answer()
    await deleted
    expect([pc.slots.now, keyIn('acc2'), pc.slots.held.has('acc1')]).toEqual(['acc2', theirs, false])
    expect(pc.state().account).toMatchObject({ id: 'acc2' })
  })
})

describe('what needs a fresh sign-in', () => {
  beforeEach(() => pc.signIn())
  const confirm = async () => pc.act('enterCode', { code: await service.signInOn(pc.opened.at(-1)!) })

  it('deletes the account after the person signed in once more, with its key and what belongs to it', async () => {
    service.stale = true
    expect(await pc.act('deleteAccount')).toEqual(refused('confirming'))
    expect(service.deleted).toBe(false)
    expect(pc.state().attempt).toMatchObject({ purpose: 'confirm', provider: 'github' })
    await confirm()
    expect(service.deleted).toBe(true)
    expect(pc.state()).toMatchObject({ account: null, attempt: null, notice: { kind: 'deleted' } })
    expect([...pc.slots.held.keys()]).toEqual(['default'])
    expect(pc.files.size).toBe(0)
  })

  it('stays signed in when the old session is refused while the confirmation is being used', async () => {
    service.stale = true
    await pc.act('deleteAccount')
    let answer = (): void => {}
    service.holdNext['/v1/session'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const used = confirm()
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/session'))
    service.refuseNext['/v1/devices'] = 'session_ended'
    const devices = pc.act('devices')
    await vi.waitFor(() => expect(service.seen).toContain('GET /v1/devices'))
    service.refuseNext['/v1/account'] = 'slow_down'
    answer()
    await Promise.all([used, devices])
    expect(pc.state().account).toMatchObject({ id: 'acc1' })
  })

  it('signs out when the confirmation tells that the key was revoked', async () => {
    service.stale = true
    await pc.act('deleteAccount')
    service.refuseNext['/v1/session'] = 'key_revoked'
    await confirm()
    expect(pc.state()).toMatchObject({ account: null, notice: { kind: 'revokedHere' } })
    expect([...pc.slots.held.keys()]).toEqual(['default'])
    expect(service.deleted).toBe(false)
  })

  it('deletes nothing when another person signed in instead, or nobody', async () => {
    service.stale = true
    await pc.act('deleteAccount')
    const mine = service.account
    another()
    expect(await confirm()).toEqual(refused('wrong_confirmation'))
    service.account = mine
    expect(service.deleted).toBe(false)
    expect(pc.state()).toMatchObject({ account: { id: 'acc1' }, attempt: null, notice: { kind: 'refused', problem: 'wrong_confirmation', provider: 'github' }, linkFailure: null })
    await pc.act('deleteAccount')
    await pc.act('cancel')
    expect(service.deleted).toBe(false)
  })

  it('deletes nothing when the person signs out while the confirmation is being used', async () => {
    service.stale = true
    await pc.act('deleteAccount')
    let answer = (): void => {}
    service.holdNext['/v1/session'] = new Promise(resolve => { answer = resolve })
    service.seen.length = 0
    const used = confirm()
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/session'))
    const out = pc.act('signOut')
    await vi.waitFor(() => expect(pc.state().attempt).toBeNull())
    answer()
    await Promise.all([used, out])
    expect(service.deleted).toBe(false)
    expect(pc.state()).toMatchObject({ account: null, attempt: null })
    expect(pc.stored.size).toBe(0)
    expect(service.devices[0].signedIn).toBe(false)
  })

  it('ends when the other profile signed out while a provider is being connected', async () => {
    const other = await started(undefined, pc)
    await pc.act('link', { provider: 'google' })
    let answer = (): void => {}
    service.holdNext['/v1/links/complete'] = new Promise(resolve => { answer = resolve })
    service.refuseNext['/v1/links/complete'] = 'session_ended'
    service.seen.length = 0
    const used = confirm()
    await vi.waitFor(() => expect(service.seen).toContain('POST /v1/links/complete'))
    await other.act('signOut')
    await pc.act('refresh')
    answer()
    await used
    expect(pc.state()).toMatchObject({ account: null, attempt: null })
  })

  it('connects and disconnects after the person signed in once more', async () => {
    service.stale = true
    expect(await pc.act('link', { provider: 'google' })).toEqual(refused('confirming'))
    expect(pc.opened.at(-1)).toContain('/confirm?')
    expect(pc.opened.at(-1)).toContain('provider=github')
    await confirm()
    expect(pc.state().attempt).toMatchObject({ purpose: 'link', provider: 'google' })
    await confirm()
    expect(pc.state().account?.identities).toHaveLength(2)
    service.stale = true
    expect(await pc.act('unlink', { provider: 'google' })).toEqual(refused('confirming'))
    expect(pc.state().account?.identities).toHaveLength(2)
    await confirm()
    expect(pc.state().account?.identities).toHaveLength(1)
  })

  it('connects a second provider and disconnects it', async () => {
    expect(await pc.act('link', { provider: 'google' })).toEqual({ ok: true })
    expect(pc.opened.at(-1)).toContain('/link?challenge=')
    await confirm()
    expect(pc.state()).toMatchObject({ attempt: null, notice: { kind: 'linked', provider: 'google' }, account: { identities: [{}, { provider: 'google' }] } })
    await pc.act('unlink', { provider: 'google' })
    expect(pc.state().account?.identities).toHaveLength(1)
  })
})

describe('why a provider was not connected', () => {
  beforeEach(() => pc.signIn())
  const use = async () => pc.act('enterCode', { code: await service.signInOn(pc.opened.at(-1)!) })
  const failWith = async (reason: string) => {
    await pc.act('link', { provider: 'google' })
    service.failNext = reason
    return use()
  }

  it('is learned from the browser, and kept until the next try', async () => {
    expect(await failWith('identity_in_use')).toEqual(refused('identity_in_use'))
    expect(pc.state()).toMatchObject({
      attempt: null, account: { identities: [{ provider: 'github' }] },
      linkFailure: { provider: 'google', at: 'google', problem: 'identity_in_use' }, notice: { kind: 'refused', problem: 'identity_in_use' },
    })
    await pc.act('noticeSeen', { id: pc.state().notice!.id })
    expect(pc.state()).toMatchObject({ notice: null, linkFailure: { problem: 'identity_in_use' } })
    await pc.act('link', { provider: 'google' })
    expect(pc.state()).toMatchObject({ linkFailure: null, attempt: { purpose: 'link' } })
    await use()
    expect(pc.state()).toMatchObject({ linkFailure: null, notice: { kind: 'linked' } })
  })

  it.each(['denied', 'provider_failed', 'already_connected'])('can be %s', async reason => {
    expect(await failWith(reason)).toEqual(refused(reason))
    expect(pc.state().linkFailure).toMatchObject({ provider: 'google', problem: reason })
  })

  it('is over once the person left it, and with the sign-in', async () => {
    await failWith('identity_in_use')
    await pc.act('noticeSeen', { id: pc.state().linkFailure!.id })
    expect(pc.state().linkFailure).toBeNull()
    await failWith('identity_in_use')
    await pc.act('signOut')
    expect(pc.state().linkFailure).toBeNull()
  })

  it('is told at the provider to connect also when the confirmation before it failed', async () => {
    for (const [reason, problem] of [['other_account', 'wrong_confirmation'], ['denied', 'denied']]) {
      service.stale = true
      expect(await pc.act('link', { provider: 'google' })).toEqual(refused('confirming'))
      service.failNext = reason
      expect(await use()).toEqual(refused(problem))
      expect(pc.state()).toMatchObject({ attempt: null, linkFailure: { provider: 'google', at: 'github', problem } })
    }
    expect(service.seen).not.toContain('POST /v1/links/complete')
  })

  it('is told when the connection cannot begin after the confirmation', async () => {
    service.stale = true
    await pc.act('link', { provider: 'google' })
    service.refuseNext['/v1/links'] = 'slow_down'
    await use()
    expect(pc.state()).toMatchObject({ attempt: null, linkFailure: { provider: 'google', at: 'google', problem: 'slow_down' } })
  })

  it('is kept also when the browser was not opened at all', async () => {
    service.refuseNext['/v1/links'] = 'slow_down'
    expect(await pc.act('link', { provider: 'google' })).toEqual(refused('slow_down'))
    expect(pc.state()).toMatchObject({ attempt: null, linkFailure: { provider: 'google', at: 'google', problem: 'slow_down' } })
  })

  it('is over when the provider was connected from another computer', async () => {
    await failWith('already_connected')
    service.account = { ...service.account, identities: [...service.account.identities, { provider: 'google', email: 'mira@example.com', login: null }] }
    await pc.act('refresh')
    expect(pc.state()).toMatchObject({ linkFailure: null, account: { identities: [{}, { provider: 'google' }] } })
  })

  it('is not told to another account that the other profile signed in to meanwhile', async () => {
    const other = await started(undefined, pc)
    await pc.act('link', { provider: 'google' })
    const code = await service.signInOn(pc.opened.at(-1)!)
    await other.act('signOut')
    another()
    await other.signIn()
    expect(await pc.act('enterCode', { code })).toEqual(refused('other_account'))
    expect(pc.state()).toMatchObject({ account: { id: 'acc2' }, linkFailure: null })
  })

  it('does not stand in the way of a second try on the page in the browser', async () => {
    service.stale = true
    await pc.act('link', { provider: 'google' })
    const page = pc.opened.at(-1)!
    service.failNext = 'other_account'
    await use()
    expect(pc.state()).toMatchObject({ attempt: null, linkFailure: { problem: 'wrong_confirmation' } })
    pc.openLink('x'.repeat(43))
    await vi.waitFor(() => expect(service.seen.filter(one => one === 'POST /v1/session')).toHaveLength(3))
    await vi.waitFor(() => expect(pc.state()).toMatchObject({ attempt: null, linkFailure: { problem: 'wrong_confirmation' } }))
    service.failed.clear()
    pc.openLink(await service.signInOn(page, false))
    await vi.waitFor(() => expect(pc.state()).toMatchObject({ linkFailure: null, attempt: { purpose: 'link', provider: 'google', finishing: false } }))
  })

  it.each(['the sign-out', 'ten minutes'])('waits for no second try after %s', async what => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await failWith('denied')
    const page = pc.opened.at(-1)!
    if (what === 'the sign-out') {
      await pc.act('signOut')
      await pc.signIn()
    } else {
      await vi.advanceTimersByTimeAsync(ATTEMPT_MS + 1000)
    }
    service.seen.length = 0
    service.failed.clear()
    pc.openLink(await service.signInOn(page, false))
    await pc.act('refresh')
    expect(service.seen).not.toContain('POST /v1/links/complete')
  })

  it('is not said of a confirmation for something else', async () => {
    service.stale = true
    await pc.act('deleteAccount')
    service.failNext = 'other_account'
    await use()
    expect(pc.state()).toMatchObject({ linkFailure: null, notice: { kind: 'refused', problem: 'wrong_confirmation' } })
    // The right person on the same page later does not delete it either.
    service.failed.clear()
    service.seen.length = 0
    pc.openLink(await service.signInOn(pc.opened.at(-1)!, false))
    await pc.act('refresh')
    expect(service.seen).not.toContain('POST /v1/session')
    expect(service.deleted).toBe(false)
  })
})

describe('the picture', () => {
  beforeEach(() => pc.signIn())

  it('is set, read back without the service, and removed', async () => {
    const data = bytesToBase64(PNG)
    expect(await pc.act('setPicture', { data })).toEqual({ ok: true })
    const { id } = pc.state().account!.picture!
    expect(await pc.act('picture', { id })).toEqual({ ok: true, type: 'image/png', data })
    await vi.waitFor(() => expect(pc.fileOf('account-picture')).toEqual(PNG))
    pc.service!.dispose()
    service.down = true
    await pc.start()
    expect(await pc.act('picture', { id })).toEqual({ ok: true, type: 'image/png', data })
    service.down = false
    await pc.act('removePicture')
    expect(pc.state().account?.picture).toBeNull()
  })

  it('is chosen from the files of the computer, which changes nothing yet', async () => {
    expect(await pc.act('pickPicture')).toEqual({ ok: true })
    pc.picks = PNG
    expect(await pc.act('pickPicture')).toEqual({ ok: true, type: 'image/png', data: bytesToBase64(PNG) })
    pc.picks = new TextEncoder().encode('<svg>')
    expect(await pc.act('pickPicture')).toEqual(refused('bad_picture'))
    expect(pc.state().account?.picture).toBeNull()
  })

  it('may be made from a file of up to 20 MB, but is sent with 2 MB at most', async () => {
    const ofSize = (size: number): Uint8Array => {
      const file = new Uint8Array(size)
      file.set(PNG)
      return file
    }
    expect([PICTURE_FILE_MAX_BYTES, PICTURE_MAX_BYTES]).toEqual([20 * 1024 * 1024, 2 * 1024 * 1024])
    pc.picks = ofSize(PICTURE_FILE_MAX_BYTES)
    const picked = await pc.act('pickPicture') as { ok: boolean; data?: string }
    expect(picked.ok).toBe(true)
    // Compared by length: a mismatch would print the whole file.
    expect(picked.data?.length).toBe(Math.ceil(PICTURE_FILE_MAX_BYTES / 3) * 4)
    pc.picks = ofSize(PICTURE_FILE_MAX_BYTES + 1)
    expect(await pc.act('pickPicture')).toEqual(refused('bad_picture'))
    expect(await pc.act('setPicture', { data: bytesToBase64(ofSize(PICTURE_MAX_BYTES + 1)) })).toEqual(refused('bad_picture'))
    expect(await pc.act('setPicture', { data: bytesToBase64(ofSize(PICTURE_MAX_BYTES)) })).toEqual({ ok: true })
  })

  it('is not for an account that was signed in while the dialog was open', async () => {
    pc.picks = PNG
    pc.whilePicking = async () => {
      await pc.act('signOut', { agreed: true })
      another()
      await pc.signIn()
    }
    expect(await pc.act('pickPicture')).toEqual(refused('other_account'))
  })

  it('can be the one of a provider', async () => {
    expect(await pc.act('providerPicture', { provider: 'github' })).toEqual({ ok: true })
    expect(pc.state().account?.picture?.id).toBe('of-github')
  })

  it('is refused when it is no picture, and not shown when it is another than the account names', async () => {
    expect(await pc.act('setPicture', { data: btoa('<svg>') })).toEqual(refused('bad_picture'))
    const large = new Uint8Array(PICTURE_MAX_BYTES + 1)
    large.set(PNG)
    expect(await pc.act('setPicture', { data: bytesToBase64(large) })).toEqual(refused('bad_picture'))
    expect(pc.state().account?.picture).toBeNull()
    await pc.act('setPicture', { data: bytesToBase64(PNG) })
    const { id } = pc.state().account!.picture!
    pc.files.delete(`${keyIn('acc1')}/account-picture`)
    service.pictures.set(id, new Uint8Array([...PNG, 0]))
    expect(await pc.act('picture', { id })).toEqual(refused('unreachable'))
  })
})
