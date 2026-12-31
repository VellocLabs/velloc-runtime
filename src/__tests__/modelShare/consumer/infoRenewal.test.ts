import { expect, it } from 'vitest'

import { createInfoRenewal } from '../../../browser/modelShare/consumer/infoRenewal'
import type { SharedProviderRecord } from '../../../browser/modelShare/consumer/sharedProviders'

const rig = () => {
  const record = { knock: 'k1', credentialId: 'c1', renewsInfo: true, tellToForget: false, told: ['device', 'country'] } as unknown as SharedProviderRecord
  const sent: Record<string, unknown>[] = []
  const state = { fails: false }
  const renewal = createInfoRenewal({
    record: () => record,
    system: () => ({ os: 'Ubuntu 26.04' }),
    send: async (_id, info) => {
      if (state.fails) throw new Error('away')
      sent.push(info)
    },
  })
  const connect = (country: string) => {
    renewal.paired('p', { country, ip: '203.0.113.7' })
    return renewal.reached('p')
  }
  return { renewal, record, sent, state, connect }
}

it('waits for what the relay says, also when an earlier connection brings an offer while it is dialled', async () => {
  const { renewal, sent } = rig()
  expect(renewal.asksWhere('p')).toBe(true)
  await renewal.reached('p')
  expect(sent).toEqual([])
  renewal.paired('p', { country: 'CA', ip: '203.0.113.7' })
  await renewal.reached('p')
  expect(sent).toEqual([{ country: 'CA' }])
})

it('says once per connection what changed, and again what did not arrive', async () => {
  const { renewal, sent, state, connect } = rig()
  await connect('CA')
  await renewal.reached('p')
  await connect('CA')
  expect(sent).toEqual([{ country: 'CA' }])
  state.fails = true
  await connect('NZ')
  state.fails = false
  await connect('NZ')
  expect(sent).toEqual([{ country: 'CA' }, { country: 'NZ' }])
})

it('says nothing once they want it deleted, also between the two steps', async () => {
  const { renewal, record, sent } = rig()
  renewal.paired('p', { country: 'CA' })
  record.tellToForget = true
  await renewal.reached('p')
  expect([sent, renewal.asksWhere('p')]).toEqual([[], false])
})
