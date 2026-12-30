import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { __setUiChannelForTest } from '../../branding/updateChannels'
import { registerAccountGate, type AccountGateDeps } from '../../browser/account/accountGate'
import { ACCOUNT_ACTIONS, ACCOUNT_TOPIC, type AccountState } from '../../browser/account/accountState'
import { makeRig } from '../_helpers/runtimeHubRig'
import { SRC, staticClosure } from '../_helpers/staticImportGraph'

const state: AccountState = { account: null, via: null, attempt: null, fullName: 'Mira', notice: null }

function rig(patch: Partial<AccountGateDeps> = {}) {
  const service = { state: () => state, act: vi.fn(async () => ({ ok: true as const })), profileChanged: vi.fn(), keyChanged: vi.fn(), dispose: vi.fn() }
  const start = vi.fn(async () => service)
  const log = vi.fn()
  const hub = makeRig()
  const publish = vi.spyOn(hub.broker, 'publish')
  const gate = registerAccountGate(hub.registry, hub.broker, { start, log, ...patch } as unknown as AccountGateDeps)
  return { service, start, log, publish, gate, client: hub.client }
}

beforeEach(() => __setUiChannelForTest('beta'))
afterEach(() => __setUiChannelForTest(null))

it('starts once, tells the state, and hands on names and actions', async () => {
  const { gate, start, publish, service } = rig()
  await Promise.all([gate.boot(), gate.boot()])
  await gate.boot()
  expect(start).toHaveBeenCalledTimes(1)
  expect(publish).toHaveBeenCalledWith(ACCOUNT_TOPIC, state, expect.anything())
  gate.profileChanged({ fullName: 'Mira', callName: 7 })
  expect(service.profileChanged).toHaveBeenCalledWith({ fullName: 'Mira', callName: '' })
  gate.keyInUse()
  expect(service.keyChanged).toHaveBeenCalledTimes(1)
  gate.dispose()
  expect(service.dispose).toHaveBeenCalled()
})

it('hands on a name that was changed while it started', async () => {
  const { gate, service } = rig()
  const started = gate.boot()
  gate.profileChanged({ fullName: 'Mira C.', callName: 'Mira' })
  await started
  expect(service.profileChanged).toHaveBeenCalledWith({ fullName: 'Mira C.', callName: 'Mira' })
})

it('starts nothing off the beta channel', async () => {
  __setUiChannelForTest('stable')
  const { gate, start, publish, client } = rig()
  await gate.boot()
  await client.hello()
  expect(await client.request('account.signIn', { provider: 'github' })).toMatchObject({ ok: false, error: { code: 'conflict' } })
  expect(start).not.toHaveBeenCalled()
  expect(publish).not.toHaveBeenCalled()
})

it('answers this person\u2019s own windows, and nobody below them', async () => {
  const own = rig()
  await own.client.hello()
  expect(await own.client.request('account.signIn', { provider: 'github' })).toMatchObject({ ok: true })
  expect(own.service.act).toHaveBeenCalledWith('signIn', { provider: 'github' })
  await own.client.request('topics.subscribe', { topics: [{ topic: ACCOUNT_TOPIC }] })
  expect((await own.client.eventsFor(ACCOUNT_TOPIC, 1))[0]!.payload).toEqual(state)

  const remote = rig()
  await remote.client.hello({ scopeCeiling: 'manager' })
  for (const action of ACCOUNT_ACTIONS) {
    expect(await remote.client.request(`account.${action}`, {}), action).toMatchObject({ ok: false, error: { code: 'forbidden_scope' } })
  }
  expect(remote.start).not.toHaveBeenCalled()
})

it('tries again after a start that failed, and never keeps one that ended meanwhile', async () => {
  const { gate, start, log, service } = rig()
  start.mockRejectedValueOnce(new Error('no file'))
  await gate.boot()
  expect(log).toHaveBeenCalled()
  const booting = gate.boot()
  gate.dispose()
  await booting
  expect(start).toHaveBeenCalledTimes(2)
  expect(service.dispose).toHaveBeenCalled()
})

it('is not part of what every start of the runtime loads', () => {
  const loaded = [...staticClosure([join(SRC, 'browser/account/accountGate.ts')])].map(file => file.replace(/\\/g, '/'))
  expect(loaded.filter(file => /account(?:Service|Host|Client)\.ts$/.test(file))).toEqual([])
})
