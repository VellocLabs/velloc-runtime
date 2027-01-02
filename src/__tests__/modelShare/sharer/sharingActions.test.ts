import { beforeEach, describe, expect, it, vi } from 'vitest'

import { HALF_ACTIONS } from '../../../browser/modelShare/modelShareGate'
import { leave, redeemPlace, type Change, type ShareContext } from '../../../browser/modelShare/sharer/people'
import { readInvite } from '../../../browser/modelShare/invite/inviteCode'
import type { ModelSource } from '../../../browser/modelShare/sharer/sharedModels'
import type { ShareState } from '../../../browser/modelShare/sharer/shareState'
import { createSharingActions } from '../../../browser/modelShare/sharer/sharingActions'
import { dayStartOf } from '../../../browser/modelShare/sharer/spending'
import type { InsightPersonDay } from '../../../models/usage/requestLogInsights'
import { DAY, NOW, at, deviceKeyText, draft, facts, freshState, sourceOf } from './fixtures'

let state: ShareState
let act: (action: string, payload?: unknown) => Promise<Record<string, unknown>>
let log: InsightPersonDay[]
let askedFrom: number
let models: ModelSource
const retryRelay = vi.fn()
const onName = vi.fn()
const copy = vi.fn(async (_text: string) => true)

beforeEach(async () => {
  state = await freshState()
  log = []
  models = sourceOf(facts())
  retryRelay.mockClear()
  onName.mockClear()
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
    fingerprint: state.keyFingerprint,
    copy,
    retryRelay,
    usage: async from => {
      askedFrom = from
      return log
    },
    now: () => NOW * 1000,
    onName,
  })
  act = (action, payload) => run(action, payload) as Promise<Record<string, unknown>>
})

const LARGE = { providerId: 'acme', modelId: 'acme-large-2031', highestTier: null }
const share = (patch = {}) => act('createShare', { sharerName: 'Sam', models: [LARGE], ...draft({ label: 'Dana' }), ...patch })
const join = async (patch = {}): Promise<string> => {
  const { inviteId } = await share(patch)
  const joined = redeemPlace(state, at(NOW), inviteId as string, deviceKeyText(state.credentials.length + 1), { name: 'Mia' })
  if (!joined.value.ok) throw new Error(joined.value.refusal)
  state = joined.state
  return joined.value.credential.id
}
const person = (id: string) => state.credentials.find(row => row.id === id)!

it('tells the name given with a new share, and none that was refused', async () => {
  await share({ sharerName: 'Sam Lee' })
  await share({ sharerName: ' ' })
  expect(onName.mock.calls).toEqual([['Sam Lee']])
})

it('takes approval with a new share and with a change, and only as yes or no', async () => {
  const { inviteId: id } = await share({ approval: true })
  const wanted = () => state.invites[0]!.rules!.space.approval
  expect(wanted()).toBe(true)
  expect(await act('changeShare', { id, label: 'Kim' })).toEqual({ ok: true })
  expect(wanted()).toBe(true)
  await act('changeShare', { id, approval: false })
  expect(wanted()).toBe(false)
  await expect(act('changeShare', { id, approval: 'yes' })).rejects.toThrow()
})

it('lets in somebody who waits', async () => {
  const id = await join({ approval: true })
  expect(person(id).awaiting).toBe(true)
  expect(await act('changePerson', { id, approved: true })).toEqual({ ok: true })
  expect(person(id).awaiting).toBeUndefined()
})

describe('acting on a person', () => {
  it('stops, lets on and deletes one computer', async () => {
    const id = await join()
    expect(await act('pauseComputer', { id, paused: true })).toEqual({ ok: true })
    expect(person(id)).toMatchObject({ computerPaused: true, paused: false })
    expect(await act('pauseComputer', { id, paused: false })).toEqual({ ok: true })
    expect(person(id).computerPaused).toBe(false)
    expect(await act('removeComputer', { id })).toEqual({ ok: true })
    expect(person(id)).toMatchObject({ status: 'revoked', hidden: true })
    expect(await act('pauseComputer', { id, paused: true })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('changes what was sent and nothing else', async () => {
    const id = await join()
    const before = person(id)
    expect(await act('changePerson', { id, paused: true })).toEqual({ ok: true })
    // With every place taken the link stays, and is kept as known to them.
    expect(person(id)).toEqual({ ...before, paused: true, knownLink: before.joinedBy })
    expect(await act('changePerson', { id, paused: false, name: 'Mia B', allowance: 5, extraToday: 2 })).toEqual({ ok: true })
    expect(person(id)).toMatchObject({ paused: false, name: 'Mia B', nameTyped: false, ownStart: 5, added: { amount: 2 } })
    await act('changePerson', { id, allowance: null })
    expect(person(id)).toMatchObject({ ownStart: null, added: { amount: 2 } })
    expect(await act('changePerson', { id, name: '' })).toEqual({ ok: false, reason: 'bad_value' })
    expect(await act('changePerson', { id: 'nobody', name: 'x' })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('gives a new link for the same person, which states their own allowance', async () => {
    const id = await join()
    await act('changePerson', { id, allowance: 12_345 })
    const { link } = await act('inviteAgain', { id })
    expect(await readInvite(link as string, NOW)).toMatchObject({ result: 'ok', invite: { snapshot: { dailyAllowance: 12_345, isFixed: true } } })
  })

  it('makes a share with a budget, says so in its links, and adds to it', async () => {
    const isBudget = async (link: unknown) => {
      const read = await readInvite(link as string, NOW)
      return read.result === 'ok' ? read.invite.snapshot.isBudget === true : null
    }
    expect(await isBudget((await share()).link)).toBe(false)
    const { inviteId, link } = await share({ period: 'none' })
    expect(await isBudget(link)).toBe(true)
    const joined = redeemPlace(state, at(NOW), inviteId as string, deviceKeyText(7), { name: 'Mia' }, 'mia')
    if (!joined.value.ok) throw new Error(joined.value.refusal)
    state = joined.state
    const { id } = joined.value.credential
    expect(await act('changePerson', { id, added: 500 })).toEqual({ ok: true })
    expect(await act('changePerson', { id, extraToday: 500 })).toEqual({ ok: false, reason: 'wrong_state' })
    expect(await isBudget((await act('inviteAgain', { id })).link)).toBe(true)
    await expect(share({ period: 'week' })).rejects.toMatchObject({ code: 'bad_payload' })
  })

  it('says in a link whether its allowance is halved for who is not signed in', async () => {
    const isFixed = async (link: unknown) => {
      const read = await readInvite(link as string, NOW)
      return read.result === 'ok' ? read.invite.snapshot.isFixed === true : null
    }
    const { link } = await share({ places: 3 })
    expect(await isFixed(link)).toBe(false)
    const id = await join()
    expect(await isFixed((await act('inviteAgain', { id })).link)).toBe(false)
    state = { ...state, credentials: state.credentials.map(row => ({ ...row, user: { id: 'mia', checkedAt: NOW } })) }
    expect(await isFixed((await act('inviteAgain', { id })).link)).toBe(true)
  })

  it('takes someone off the list in one step, whoever they are', async () => {
    const id = await join()
    await act('inviteAgain', { id })
    expect(await act('removePerson', { id })).toEqual({ ok: true })
    expect(person(id)).toMatchObject({ status: 'revoked', hidden: true, name: 'Mia' })
  })
})

describe('acting on a share', () => {
  const rules = () => state.invites[0]!.rules!

  it('makes one with its models and limits, and answers its link', async () => {
    const made = await share({ places: 2, totalLimit: 7, sharerName: 'Kim' })
    expect(made).toMatchObject({ ok: true, useBy: NOW + 7 * DAY, link: expect.stringContaining('#') })
    expect(state).toMatchObject({ sharerName: 'Kim', invites: [{ id: made.inviteId, label: 'Dana', places: 2, rules: { totalLimit: 7, models: [LARGE] } }] })
  })

  it('answers a link that can be read also with more places than one may say, and keeps them all', async () => {
    const { inviteId } = await share({ places: 8 })
    const joined = redeemPlace(state, at(NOW), inviteId as string, deviceKeyText(1), { name: 'Mia' })
    if (!joined.value.ok) throw new Error(joined.value.refusal)
    state = joined.state
    // Who left has their place for when they come back, and counts for nobody until then.
    state = leave(state, NOW, joined.value.credential.id)
    expect(await act('changeShare', { id: inviteId, places: 9 })).toEqual({ ok: true })
    const { link } = await act('inviteLink', { id: inviteId })
    expect(await readInvite(link as string, NOW)).toMatchObject({ result: 'ok', invite: { snapshot: { places: 8 } } })
    expect(state.invites[0]).toMatchObject({ places: 9, used: 1 })
  })

  it('asks for nothing when that is not said, and goes on asking for the same when a change does not say', async () => {
    const { inviteId } = await share({ asks: undefined })
    expect(rules().asks).toEqual([])
    await act('changeShare', { id: inviteId, asks: ['country', 'ip'] })
    await act('changeShare', { id: inviteId, label: 'Mia' })
    expect(rules().asks).toEqual(['country', 'ip'])
  })

  it.each([
    [{ models: [] }, 'bad_value'], [{ sharerName: '' }, 'bad_value'], [{ label: '' }, 'bad_value'],
    [{ models: [{ ...LARGE, modelId: 'gone' }] }, 'wrong_state'],
  ])('makes none with %j, and leaves everything as it was', async (patch, reason) => {
    const before = state
    expect(await share(patch)).toEqual({ ok: false, reason })
    expect(state).toBe(before)
  })

  it('changes only what was sent', async () => {
    const { inviteId: id } = await share()
    const { row } = rules().models[0]!
    expect(await act('changeShare', { id, label: 'Team', totalLimit: 5 })).toEqual({ ok: true })
    expect(state.invites[0]).toMatchObject({ label: 'Team', start: 30_000, rules: { totalLimit: 5, effortCapped: true, balance: { period: 'day', floor: 0, adders: 'creator' } } })
    expect(await act('changeShare', { id, models: [{ ...LARGE, highestTier: 'low' }] })).toEqual({ ok: true })
    expect(rules().models).toEqual([{ ...LARGE, row, highestTier: 'low', price: { input: 1, output: 2, cacheRead: 0.1 } }])
    expect(await act('changeShare', { id, models: [] })).toEqual({ ok: false, reason: 'bad_value' })
    expect(await act('changeShare', { id: 'gone', label: 'x' })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('pauses it, lets it go on, counts from nothing again and deletes it', async () => {
    const { inviteId: id } = await share()
    await act('pauseShare', { id, paused: true })
    expect(rules().paused).toBe(true)
    await act('pauseShare', { id, paused: false })
    expect(rules().paused).toBe(false)
    state = { ...state, invites: [{ ...state.invites[0]!, rules: { ...rules(), spent: 9 } }] }
    await act('restartShare', { id })
    expect(rules()).toMatchObject({ spent: 0, since: NOW })
    expect(await act('deleteShare', { id })).toEqual({ ok: true })
    expect(await act('pauseShare', { id, paused: true })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('gives the same link again while it is open, also when no place is left, and none once sharing ended', async () => {
    const { inviteId: id, link } = await share({ places: 2 })
    expect(await act('inviteLink', { id })).toMatchObject({ ok: true, inviteId: id, link })
    const single = await join()
    const full = person(single).share
    expect(await act('inviteLink', { id: full })).toMatchObject({ ok: true, inviteId: full })
    state = { ...state, invites: state.invites.map(invite => ({ ...invite, sharingEnds: NOW - 1, useBy: NOW - 1 })) }
    expect(await act('inviteLink', { id: full })).toEqual({ ok: false, reason: 'wrong_state' })
  })
})

describe('the price of a model', () => {
  it('is today\u2019s when the share is made, and stays, also when the share is changed', async () => {
    const { inviteId } = await share()
    const first = { input: 1, output: 2, cacheRead: 0.1 }
    const dearer = [facts({ listPrice: { input: 5, output: 6, cacheRead: 1 } }), facts({ modelId: 'other', listPrice: { input: 7, output: 8, cacheRead: 1 } })]
    Object.assign(models, sourceOf(...dearer))
    await act('changeShare', { id: inviteId, models: [LARGE, { ...LARGE, modelId: 'other' }] })
    expect(state.invites[0]!.rules!.models.map(({ price }) => price)).toEqual([first, dearer[1]!.listPrice])
    expect(await act('listModels', { share: inviteId })).toMatchObject({ models: [{ price: first }, { price: dearer[1]!.listPrice }] })
    expect(await act('listModels')).toMatchObject({ models: [{ price: dearer[0]!.listPrice }, {}] })
  })

  it('has to be known: without a price list no share is made', async () => {
    models.lacksPrices = async () => true
    expect(await share()).toEqual({ ok: false, reason: 'no_prices' })
    expect(state.invites).toEqual([])
  })

  it('is told with the list and cannot be set', async () => {
    models.list = async () => [facts(), facts({ modelId: 'other', listPrice: null })]
    expect(await act('listModels')).toMatchObject({
      models: [{ price: { input: 1, output: 2, cacheRead: 0.1 } }, { price: { input: 0.15, output: 0.6, cacheRead: 0.01 } }],
    })
    await expect(share({ models: [{ ...LARGE, ownPrice: { input: 9, output: 9, cacheRead: 9 } }] })).rejects.toMatchObject({ code: 'bad_payload' })
  })
})

describe('the list of models', () => {
  it('has what a share holds although it is no longer picked, for that share only', async () => {
    const { inviteId } = await share()
    models.list = async () => [facts({ modelId: 'other' })]
    const ids = async (payload: object) => ((await act('listModels', payload)).models as Array<{ modelId: string }>).map(({ modelId }) => modelId)
    expect(await ids({ share: inviteId })).toEqual(['other', 'acme-large-2031'])
    expect(await ids({})).toEqual(['other'])
    models.find = async () => null
    expect(await ids({ share: inviteId })).toEqual(['other'])
  })
})

describe('what is asked for', () => {
  it('puts a text on the clipboard, and says whether it is there', async () => {
    expect(await act('copyText', { text: 'a link' })).toEqual({ ok: true, copied: true })
    copy.mockResolvedValueOnce(false)
    expect(await act('copyText', { text: 'a link' })).toEqual({ ok: true, copied: false })
    expect(copy).toHaveBeenCalledWith('a link')
  })

  it.each([
    ['changePerson', { paused: true }],
    ['changePerson', { id: 'x', paused: 1 }],
    ['changePerson', { id: 'x', allowance: '5' }],
    ['changePerson', { id: 'x', extraToday: null }],
    ['changePerson', { id: 'x', dailyAllowance: 5 }],
    ['removePerson', {}],
    ['removePerson', { id: 'x', why: 'y' }],
    ['createShare', { ...draft(), sharerName: 'Sam' }],
    ['createShare', { ...draft(), models: [LARGE] }],
    ['changeShare', { label: 'x' }],
    ['changeShare', { id: 'x', tier: 'huge' }],
    ['changeShare', { id: 'x', places: '2' }],
    ['changeShare', { id: 'x', paused: true }],
    ['changeShare', { id: 'x', asks: 'ip' }],
    ['changeShare', { id: 'x', asks: ['ip', 'country'] }],
    ['createShare', { ...draft(), sharerName: 'Sam', models: [LARGE], asks: ['serial'] }],
    ['changeShare', { id: 'x', models: [{ providerId: 'acme' }] }],
    ['pauseShare', { id: 'x' }],
    ['inviteAgain', { id: 'x', sharingEnds: 1 }],
    ['copyText', { text: '' }],
    ['copyText', { text: 'x'.repeat(8_193) }],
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
    person: 'invite:gone', start: 1, provider: 'acme', model: 'acme-large-2031', aborted: 1, unanswered: 1, lastMs: 2, costMicros: 40_049,
    requests: 4, failures: 1, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, ...patch,
  })

  it('is per person, day and model, by the names shown now', async () => {
    const id = await join()
    log = [row({ person: `invite:${id}`, rate: '4 15 0.4 5 272000' }), row({ model: 'old-model' })]
    expect(await act('usage', { days: 7 })).toEqual({
      rows: [
        {
          person: id, name: 'Mia', removed: false, day: 1, lastMs: 2, modelName: 'Acme Large', requests: 2, cost: 400,
          tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
          rate: { input: 4, output: 15, cacheRead: 0.4, cacheWrite: 5, above: 272_000 },
        },
        expect.objectContaining({ person: null, name: null, removed: true, modelName: 'old-model', rate: null }),
      ],
    })
    // Seven days with today as the last of them.
    expect(askedFrom).toBe(dayStartOf(NOW * 1000, 6))
  })

  it('is one row for a day, model and price', async () => {
    const one = { person: `invite:${await join()}`, aborted: 0, unanswered: 0, requests: 1 }
    log = [
      row({ ...one, rate: '4 15 0.4 5 0', lastMs: 5 }), row({ ...one, rate: '4 15 0.4 5 0', provider: 'other' }), row({ ...one, rate: '3 15 0.4 5 0' }), row({ ...one }), row({ ...one, rate: '8 30 0.8 5 272000' }),
      row({ ...one, start: 86_400_001, rate: '4 15 0.4 5 0' }),
    ]
    models.find = async () => facts()
    const { rows } = (await act('usage', { days: 7 })) as { rows: Record<string, unknown>[] }
    expect(rows).toMatchObject([
      { day: 1, requests: 2, cost: 801, lastMs: 5, tokens: { input: 2, output: 4, cacheRead: 6, cacheWrite: 8 }, rate: { input: 4, above: 0 } },
      { day: 1, requests: 1, rate: { input: 3, above: 0 } },
      { day: 1, requests: 1, rate: null },
      { day: 1, requests: 1, rate: { above: 272_000 } },
      { day: 86_400_001, requests: 1, rate: { input: 4 } },
    ])
  })

  it('keeps the name of someone taken off the list or whose share was deleted', async () => {
    const [mia, lee] = [await join(), await join()]
    await act('removePerson', { id: mia })
    await act('deleteShare', { id: person(lee).share })
    log = [row({ person: `invite:${mia}` }), row({ person: `invite:${lee}` })]
    expect(await act('usage', { days: 7 })).toMatchObject({
      rows: [{ person: mia, name: 'Mia', removed: true }, { person: lee, name: person(lee).name, removed: true }],
    })
  })

  it('leaves out a model that never answered, and keeps one that failed after using tokens', async () => {
    const nothing = { aborted: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicros: 0 }
    log = [
      row({ model: 'refused', requests: 7, failures: 7, unanswered: 7, ...nothing }),
      row({ model: 'broke-off', requests: 1, failures: 1, aborted: 0, unanswered: 0 }),
      row({ model: 'cancelled', requests: 1, failures: 0, aborted: 1, unanswered: 0 }),
    ]
    const { rows } = (await act('usage', { days: 7 })) as { rows: { modelName: string; requests: number }[] }
    expect(rows.map(({ modelName, requests }) => [modelName, requests])).toEqual([['broke-off', 1], ['cancelled', 0]])
  })
})
