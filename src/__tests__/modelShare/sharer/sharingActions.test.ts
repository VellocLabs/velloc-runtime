import { beforeEach, describe, expect, it, vi } from 'vitest'

import { HALF_ACTIONS } from '../../../browser/modelShare/modelShareGate'
import { redeemPlace, type Change, type ShareContext } from '../../../browser/modelShare/sharer/people'
import { importShareKey } from '../../../browser/modelShare/sharer/shareStore'
import type { ModelSource } from '../../../browser/modelShare/sharer/sharedModels'
import type { ShareState } from '../../../browser/modelShare/sharer/shareState'
import { createSharingActions } from '../../../browser/modelShare/sharer/sharingActions'
import { dayStartOf } from '../../../browser/modelShare/sharer/spending'
import type { InsightPersonDay } from '../../../models/usage/requestLogInsights'
import { DAY, NOW, at, deviceKeyText, facts, freshState, sourceOf } from './fixtures'

let state: ShareState
let act: (action: string, payload?: unknown) => Promise<Record<string, unknown>>
let log: InsightPersonDay[]
let askedFrom: number
let models: ModelSource
const retryRelay = vi.fn()

beforeEach(async () => {
  state = await freshState()
  log = []
  models = sourceOf(facts())
  retryRelay.mockClear()
  const { publicKey } = await importShareKey(state.longTermKey)
  const run = createSharingActions({
    state: () => state,
    change: async <T>(step: (state: ShareState, ctx: ShareContext) => Change<T>) => {
      const changed = step(state, at(NOW))
      if (changed.ok) state = changed.state
      return changed
    },
    models,
    offered: () => [],
    refresh: async () => undefined,
    longTermPublic: publicKey,
    retryRelay,
    usage: async from => {
      askedFrom = from
      return log
    },
    now: () => NOW * 1000,
  })
  act = (action, payload) => run(action, payload) as Promise<Record<string, unknown>>
})

const invite = (patch = {}) => act('createInvite', {
  label: 'Dana', places: 1, needsApproval: false, tier: 'regular', dailyAllowance: 30_000, sharingEnds: 0, ...patch,
})
const join = async (patch = {}): Promise<string> => {
  const { inviteId } = await invite(patch)
  const joined = redeemPlace(state, at(NOW), inviteId as string, { deviceKey: deviceKeyText(state.credentials.length + 1), name: 'Mia' })
  if (!joined.value.ok) throw new Error(joined.value.refusal)
  state = joined.state
  return joined.value.credential.id
}
const person = (id: string) => state.credentials.find(row => row.id === id)!

describe('acting on a person', () => {
  it('pauses and lets go on', async () => {
    const id = await join()
    expect(await act('pausePerson', { id, paused: true })).toEqual({ ok: true })
    expect(person(id).paused).toBe(true)
    await act('pausePerson', { id, paused: false })
    expect(person(id).paused).toBe(false)
  })

  it('changes all that was asked or nothing', async () => {
    const id = await join()
    const before = state
    expect(await act('changePerson', { id, name: 'Dana', tier: 'light', dailyAllowance: 10_000, sharingEnds: NOW - 1 }))
      .toEqual({ ok: false, reason: 'bad_value' })
    expect(state).toBe(before)
    expect(await act('changePerson', { id, name: 'Dana B', tier: 'light', dailyAllowance: 10_000, sharingEnds: NOW + DAY })).toEqual({ ok: true })
    expect(person(id)).toMatchObject({ name: 'Dana B', tier: 'light', dailyAllowance: 10_000, sharingEnds: NOW + DAY })
    expect(await act('changePerson', { id: 'nobody' })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('lets in or turns away someone who waits', async () => {
    const ask = { places: 2, needsApproval: true, label: 'Team' }
    const [one, two] = [await join(ask), await join(ask)]
    await act('answerPerson', { id: one, allow: true })
    await act('answerPerson', { id: two, allow: false })
    expect([person(one).status, person(two).status]).toEqual(['active', 'declined'])
    expect(await act('answerPerson', { id: one, allow: false })).toEqual({ ok: false, reason: 'wrong_state' })
  })

  it('stops someone, takes them off the list, or gives a new link for the same person', async () => {
    const id = await join()
    await act('stopPerson', { id })
    expect(await act('inviteAgain', { id })).toMatchObject({ ok: true, link: expect.stringContaining('#') })
    expect(await act('hidePerson', { id })).toEqual({ ok: false, reason: 'wrong_state' })
    await act('stopPerson', { id })
    expect(await act('hidePerson', { id })).toEqual({ ok: true })
    expect(person(id)).toMatchObject({ status: 'revoked', hidden: true })
  })
})

describe('acting on an invite', () => {
  it('changes, renews and cancels one', async () => {
    const { inviteId: id, link } = await invite()
    expect(await act('changeInvite', { id, tier: 'custom', dailyAllowance: 5 })).toEqual({ ok: true })
    const renewed = await act('renewInvite', { id })
    expect(renewed).toMatchObject({ ok: true })
    expect(renewed.link).not.toBe(link)
    expect(state.invites).toMatchObject([{ dailyAllowance: 5, cancelled: false }])
    await act('cancelInvite', { id: renewed.inviteId })
    expect(state.invites[0]!.cancelled).toBe(true)
  })
})

describe('listing the models', () => {
  it('shows a change made while it waited for prices', async () => {
    let arrive = (): void => undefined
    const { list } = models
    models.list = () => new Promise<void>(resolve => { arrive = resolve }).then(list)
    const listed = act('listModels')
    const { providerId, modelId } = facts()
    await act('setModel', { providerId, modelId, shared: true })
    arrive()
    expect(await listed).toMatchObject({ models: [{ modelId, shared: true }] })
  })
})

describe('ticking a model', () => {
  it('reads its list price after the wait for prices', async () => {
    let arrived = false
    models.medianPrice = async () => {
      arrived = true
      return { input: 9, output: 9, cacheRead: 9 }
    }
    models.find = async () => facts({ listPrice: arrived ? facts().listPrice : null })
    const { providerId, modelId } = facts()
    expect(await act('setModel', { providerId, modelId, shared: true })).toMatchObject({ ok: true })
    expect(state.models).toMatchObject([{ modelId, shared: true, defaultPrice: { input: 1, output: 2, cacheRead: 0.1 } }])
  })
})

describe('what is asked for', () => {
  it.each([
    ['pausePerson', { id: 'x' }],
    ['pausePerson', { id: 'x', paused: 1 }],
    ['stopPerson', {}],
    ['stopPerson', { id: 'x', why: 'y' }],
    ['answerPerson', { id: 'x', allow: 'yes' }],
    ['changePerson', { id: 'x', tier: 'light' }],
    ['changePerson', { id: 'x', tier: 'huge', dailyAllowance: 1 }],
    ['changeInvite', { id: 'x', name: 'y' }],
    ['inviteAgain', { id: 'x', sharingEnds: '1' }],
    ['usage', { days: 365 }],
    ['usage', null],
  ])('has the shape %s wants, unlike %o', async (action, payload) => {
    await expect(act(action, payload)).rejects.toMatchObject({ code: 'bad_payload' })
  })

  it('is known for every action a window may send', async () => {
    for (const action of HALF_ACTIONS) {
      const failure = await act(action, null).then(() => null, (error: { code: string }) => error.code)
      expect(failure, action).not.toBe('unknown_route')
    }
    await expect(act('other')).rejects.toMatchObject({ code: 'unknown_route' })
    expect(retryRelay).toHaveBeenCalledTimes(1)
  })
})

describe('usage', () => {
  const row = (patch: Partial<InsightPersonDay>): InsightPersonDay => ({
    person: 'invite:gone', start: 1, provider: 'acme', model: 'acme-large-2031', aborted: 1, lastMs: 2, costMicros: 40_049,
    requests: 3, failures: 1, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, ...patch,
  })

  it('is per person, day and model, by the names shown now', async () => {
    const id = await join()
    log = [row({ person: `invite:${id}` }), row({ model: 'old-model' })]
    expect(await act('usage', { days: 7 })).toEqual({
      rows: [
        {
          person: id, name: 'Dana', day: 1, lastMs: 2, modelName: 'Acme Large', requests: 2, cost: 400,
          tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
        },
        expect.objectContaining({ person: null, name: null, modelName: 'old-model' }),
      ],
    })
    // Seven days with today as the last of them.
    expect(askedFrom).toBe(dayStartOf(NOW * 1000, 6))
  })
})
