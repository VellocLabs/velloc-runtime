/** How often a computer asks the account service in each state that lasts, and how soon it learns that its key was ended elsewhere. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mayBeUsed, noteSharingUsed } from '../../browser/modelShare/sharingUse'
import { fakeHours, type Hours } from '../modelShare/hours'
import { computer, fakeService, type Computer, type FakeService } from './fakeService'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

let hours: Hours
let service: FakeService
let pc: Computer
beforeEach(async () => {
  hours = fakeHours()
  // One of the test before is from another time.
  noteSharingUsed()
  service = fakeService()
  pc = computer(service)
  await pc.start()
  await pc.signIn()
  await hours.pass(MINUTE)
})
afterEach(() => {
  pc.service!.dispose()
  vi.unstubAllGlobals()
  hours.end()
})
/** The fake service goes by a clock of its own. */
const pass = async (ms: number): Promise<void> => {
  for (let left = ms; left > 0; left -= MINUTE) {
    service.now = Date.now()
    await hours.pass(Math.min(MINUTE, left))
  }
}
const asksOf = async (work: () => Promise<void>): Promise<number> => {
  const before = service.seen.filter(line => line === 'GET /v1/account').length
  await work()
  return service.seen.filter(line => line === 'GET /v1/account').length - before
}
const used = async (forMs: number): Promise<void> => {
  for (let at = 0; at < forMs; at += 2 * MINUTE) {
    noteSharingUsed()
    await pass(2 * MINUTE)
  }
}

describe('a signed-in computer', () => {
  it('asks about once an hour while nothing is shared', async () => {
    const asks = await asksOf(() => pass(24 * HOUR))
    expect(asks).toBeGreaterThanOrEqual(16)
    expect(asks).toBeLessThanOrEqual(24)
  }, 60_000)

  it('asks every quarter of an hour while models are shared or used', async () => {
    const asks = await asksOf(() => used(2 * HOUR))
    expect(asks).toBeGreaterThanOrEqual(7)
    expect(asks).toBeLessThanOrEqual(9)
  }, 60_000)

  it('learns within a quarter of an hour of use that it was signed out elsewhere, and at once after a pause', async () => {
    await used(20 * MINUTE)
    service.devices[0].signedIn = false
    await used(16 * MINUTE)
    expect(pc.state().account).toBeNull()

    await pc.signIn()
    // It asked at the first look, a quarter of an hour in, and at no later one.
    await pass(35 * MINUTE)
    service.devices.at(-1)!.signedIn = false
    noteSharingUsed()
    await hours.pass(SECOND)
    expect(pc.state().account).toBeNull()
  }, 60_000)

  it('says after a pause whether it may still let somebody in, to all that ask at once', async () => {
    await pass(35 * MINUTE)
    service.devices[0].signedIn = false
    const first = mayBeUsed()
    const second = mayBeUsed()
    await hours.pass(SECOND)
    expect(await Promise.all([first, second])).toEqual([false, false])
  }, 60_000)

  it('may let somebody in when the service is not reached', async () => {
    await pass(35 * MINUTE)
    service.down = true
    const answer = mayBeUsed()
    await hours.pass(SECOND)
    expect(await answer).toBe(true)
    expect(pc.state().account).not.toBeNull()

    // It is there again and says that the session is over, long before the next try by itself.
    await pass(40 * MINUTE)
    // A try of the last minute would stand for this one.
    let tries = 1
    while (tries > 0) tries = await asksOf(() => pass(MINUTE + SECOND))
    service.down = false
    service.devices[0].signedIn = false
    const late = mayBeUsed()
    await hours.pass(SECOND)
    expect(await late).toBe(false)
  }, 60_000)

  it('lets nobody in while the answer that ends the sign-in is on its way, or when signing out here fails', async () => {
    await pass(35 * MINUTE)
    service.devices[0].signedIn = false
    let answer = (): void => undefined
    service.holdNext['/v1/account'] = new Promise(resolve => (answer = resolve))
    void pc.act('refresh')
    await hours.settle()
    const late = mayBeUsed()
    vi.spyOn(pc.slots, 'use').mockRejectedValue(new Error('no room'))
    answer()
    await hours.pass(SECOND)
    expect(await late).toBe(false)
    expect(await mayBeUsed()).toBe(false)
  }, 60_000)

  it('may let somebody in after another profile confirmed the sign-in, which makes a new session of the same key', async () => {
    await pass(35 * MINUTE)
    const file = [...pc.files.keys()].find(name => name.endsWith('/account.json'))!
    const kept = JSON.parse(new TextDecoder().decode(pc.files.get(file)!)) as Record<string, unknown>
    pc.files.set(file, new TextEncoder().encode(JSON.stringify({ ...kept, session: 'a-newer-session' })))
    const answer = mayBeUsed()
    await hours.pass(SECOND)
    expect(await answer).toBe(true)
  }, 60_000)

  it('asks less and less often while the service is not reached, and stays signed in', async () => {
    service.down = true
    noteSharingUsed()
    const asks = await asksOf(() => pass(3 * HOUR))
    expect(asks).toBeGreaterThanOrEqual(10)
    expect(asks).toBeLessThanOrEqual(18)
    expect(await asksOf(() => used(HOUR))).toBeLessThanOrEqual(5)
    expect(pc.state().account).not.toBeNull()
  }, 60_000)

  it('asks every minute while the answer to a renewal is missing, whatever failed before', async () => {
    service.down = true
    noteSharingUsed()
    await pass(HOUR)
    service.down = false
    service.access.clear()
    const renewals = (): number => service.seen.filter(line => line === 'POST /v1/session/renew').length
    service.refuseNext['/v1/session/renew'] = 'unavailable'
    await pc.act('refresh')
    expect(renewals()).toBe(1)
    await hours.pass(65 * SECOND)
    expect(renewals()).toBe(2)
    expect(pc.state().account).not.toBeNull()
  }, 60_000)

  it('does not ask more often because its name is refused', async () => {
    pc.names.fullName = 'Mira K.'
    const asks = await asksOf(async () => {
      for (let minute = 0; minute < 180; minute += 1) {
        service.refuseNext['/v1/account/name'] = 'slow_down'
        await pass(MINUTE)
      }
    })
    expect(asks).toBeLessThanOrEqual(4)
  }, 60_000)

  it('asks nothing on no network, and soon when it is back', async () => {
    pc.service!.dispose()
    let online = (): void => undefined
    vi.stubGlobal('addEventListener', (type: string, listener: () => void) => { if (type === 'online') online = listener })
    vi.stubGlobal('removeEventListener', () => undefined)
    await pc.start()
    await hours.pass(MINUTE)
    vi.stubGlobal('navigator', { onLine: false })
    expect(await asksOf(() => pass(5 * HOUR))).toBe(0)
    // Awake before the network is there.
    online()
    await hours.pass(5 * SECOND)
    vi.stubGlobal('navigator', { onLine: true })
    online()
    expect(await asksOf(() => hours.pass(3 * SECOND))).toBe(1)

    service.down = true
    await pc.act('refresh')
    // Back every 10 s: one question about every minute, whatever is waiting already.
    const asks = await asksOf(async () => {
      for (let i = 0; i < 30; i += 1) {
        online()
        await hours.pass(10 * SECOND)
      }
    })
    expect(asks).toBeGreaterThanOrEqual(4)
    expect(asks).toBeLessThanOrEqual(8)
  }, 60_000)
})
