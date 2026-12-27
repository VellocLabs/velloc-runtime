import { describe, expect, it } from 'vitest'

import { changeRules, inviteLinks } from '../../../browser/modelShare/sharer/sharingActions'
import { allowedTiers, createSharedModelView, editSharedModel, offerRow, priceOf, tierFor, withoutRemovedProviders } from '../../../browser/modelShare/sharer/sharedModels'
import { createInvite } from '../../../browser/modelShare/sharer/people'
import { rebuildSpending } from '../../../browser/modelShare/sharer/sharerHalf'
import { readShareState } from '../../../browser/modelShare/sharer/shareState'
import {
  addCost, costMicros, cumulativeReached, dayOf, reserve, restartCumulative, spentToday, usedPercentOf,
} from '../../../browser/modelShare/sharer/spending'
import { readInvite } from '../../../browser/modelShare/invite/inviteCode'
import { NOW, at, draft, facts, freshState, must, sharedModel, sourceOf } from './fixtures'

const MEDIAN = { input: 3, output: 15, cacheRead: 0.3 }
const NOW_MS = NOW * 1000

describe('choosing models', () => {
  const pick = { providerId: 'acme', modelId: 'acme-large-2031' }

  it('keeps the row, price and tier of a model that is unticked', async () => {
    const state = await freshState()
    const on = must(editSharedModel(state, at(NOW), { ...pick, shared: true, ownPrice: { input: 0, output: 0, cacheRead: 0 }, highestTier: 'low' }, facts(), MEDIAN))
    const off = must(editSharedModel(on.state, at(NOW), { ...pick, shared: false }, null, null))
    expect(off.value).toEqual({ ...on.value, shared: false })
    expect(readShareState(JSON.parse(JSON.stringify(off.state)))!.models).toEqual([off.value])
  })

  it('stands in with the list price it had when ticked, not the median', async () => {
    const ticked = must(editSharedModel(await freshState(), at(NOW), { ...pick, shared: true }, facts(), MEDIAN)).value
    expect(priceOf(ticked, facts({ listPrice: null }))).toEqual(facts().listPrice)
  })

  it('forgets the models of a provider that was removed, and only those', async () => {
    const [gone, kept] = [sharedModel(), sharedModel({ providerId: 'other' })]
    const state = await freshState({ models: [gone, kept] })
    expect(withoutRemovedProviders(state, { hasProvider: id => id !== 'acme' }).models).toEqual([kept])
    expect(withoutRemovedProviders(state, { hasProvider: () => true })).toBe(state)
  })

  it.each(['router', 'shared_provider', 'mod_hooks', 'not_allowed', 'not_set_up'] as const)('refuses one that is %s', async unshareable => {
    expect(editSharedModel(await freshState(), at(NOW), { ...pick, shared: true }, facts({ unshareable }), MEDIAN))
      .toEqual({ ok: false, reason: 'wrong_state' })
  })

  it('takes the own price first, then the list price, then the recorded stand-in, and needs one of them', async () => {
    const state = await freshState()
    const noList = facts({ listPrice: null })
    const ticked = must(editSharedModel(state, at(NOW), { ...pick, shared: true }, noList, MEDIAN)).value
    expect(priceOf(ticked, noList)).toEqual(MEDIAN)
    expect(priceOf(ticked, facts())).toEqual(facts().listPrice)
    const own = { input: 0, output: 0, cacheRead: 0 }
    expect(priceOf({ ...ticked, ownPrice: own }, facts())).toEqual(own)
    expect(editSharedModel(state, at(NOW), { ...pick, shared: true }, noList, null)).toEqual({ ok: false, reason: 'price_needed' })
    expect(editSharedModel(state, at(NOW), { ...pick, ownPrice: { input: -1, output: 0, cacheRead: 0 } }, facts(), null))
      .toEqual({ ok: false, reason: 'bad_value' })
  })
})

describe('thinking effort', () => {
  it('goes no higher than the default tier, or the tier set for the model', async () => {
    const capped = await freshState()
    expect(allowedTiers(capped, sharedModel(), facts())).toEqual(['low', 'medium'])
    expect(allowedTiers({ effortCapped: false }, sharedModel(), facts())).toEqual(['low', 'medium', 'high'])
    expect(allowedTiers(capped, sharedModel({ highestTier: 'high' }), facts())).toEqual(['low', 'medium', 'high'])
  })

  it('is lowered, not refused, when more is asked', () => {
    expect(tierFor(['low', 'medium'], facts(), 'high')).toBe('medium')
    expect(tierFor(['low', 'medium'], facts(), 'low')).toBe('low')
  })

  it('is named under a cap also when the consumer names none, and left to the provider without one', () => {
    for (const asked of [undefined, 'made-up']) {
      expect(tierFor(['low', 'medium'], facts(), asked)).toBe('medium')
      expect(tierFor(['low'], facts(), asked)).toBe('low')
      expect(tierFor(['low'], facts({ defaultThinkingTier: null }), asked)).toBe('low')
      expect(tierFor(facts().thinkingTiers, facts(), asked)).toBeUndefined()
    }
    expect(tierFor([], facts({ thinkingTiers: [], defaultThinkingTier: null }), 'high')).toBeUndefined()
  })
})

describe('what a consumer sees of a model', () => {
  it('names neither the provider nor the model, and shows a price only when it is the list price', async () => {
    const state = await freshState()
    const row = offerRow(state, sharedModel(), facts())
    expect(row).toMatchObject({ displayName: 'Acme Large', effortCapped: true, providerTools: false, price: { input: 1, output: 2, cacheRead: 0.1 } })
    expect(JSON.stringify(row)).not.toMatch(/acme-large|providerId/)
    expect(offerRow(state, sharedModel({ ownPrice: MEDIAN }), facts())).not.toHaveProperty('price')
    expect(offerRow(state, sharedModel({ defaultPrice: MEDIAN }), facts({ listPrice: null }))).not.toHaveProperty('price')
  })

  it('leaves out a model that is gone or no longer shareable, and says when that changed', async () => {
    const state = await freshState({ models: [sharedModel()] })
    const list = [facts()]
    const view = createSharedModelView(() => state, { ...sourceOf(), find: async () => list[0] ?? null })
    expect(await view.refresh()).toBe(true)
    expect(view.offer()).toHaveLength(1)
    expect(await view.refresh()).toBe(false)
    list[0] = facts({ unshareable: 'router' })
    expect(await view.refresh()).toBe(true)
    expect(view.offer()).toEqual([])
  })
})

describe('the three limits', () => {
  const ask = (patch: object = {}) => ({ identity: 'ada', dailyAllowance: 100, price: MEDIAN, inputTokens: 100, maxOutputTokens: 8000, ...patch })
  const none = { person: 0, total: 0 }

  it('counts in whole millionths of a dollar, a cache write as input unless it has a price', () => {
    const tokens = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }
    expect(costMicros(MEDIAN, tokens)).toBe(22)
    expect(costMicros({ ...MEDIAN, cacheWrite: 10 }, tokens)).toBe(29)
  })

  it('lowers the output to what is left, and refuses when that is too little', async () => {
    const state = await freshState()
    // $0.10 less the input leaves 6646 output tokens.
    const taken = reserve(state, NOW_MS, none, ask({ dailyAllowance: 1000 }))
    expect(taken).toMatchObject({ ok: true, maxOutputTokens: 6646 })
    expect((taken as { micros: number }).micros).toBeLessThanOrEqual(100_000)
    expect(reserve(state, NOW_MS, none, ask())).toEqual({ ok: false, refusal: 'allowance_used' })
  })

  it('tells a limit that is used up from one that running requests fill', async () => {
    const state = await freshState()
    const wide = ask({ dailyAllowance: 1000 })
    expect(reserve(state, NOW_MS, { person: 90_000, total: 90_000 }, wide)).toEqual({ ok: false, refusal: 'busy' })
    expect(reserve(addCost(state, NOW_MS, 'ada', 90_000), NOW_MS, none, wide)).toEqual({ ok: false, refusal: 'allowance_used' })
    expect(reserve(addCost({ ...state, totalDailyLimit: 1000 }, NOW_MS, 'bob', 90_000), NOW_MS, none, wide)).toEqual({ ok: false, refusal: 'allowance_used' })
    expect(reserve(addCost({ ...state, cumulativeLimit: 1000 }, NOW_MS, 'bob', 90_000), NOW_MS, none, wide)).toEqual({ ok: false, refusal: 'paused' })
  })

  it('lets a free model through while a limit has room', async () => {
    const free = ask({ price: { input: 0, output: 0, cacheRead: 0 } })
    expect(reserve(await freshState(), NOW_MS, none, free)).toEqual({ ok: true, micros: 0, maxOutputTokens: 8000 })
  })

  it('starts the day again but not the cumulative figure, which the sharer restarts', async () => {
    const state = addCost(await freshState({ cumulativeLimit: 1 }), NOW_MS, 'ada', 100)
    const tomorrow = NOW_MS + 24 * 3600_000
    expect(spentToday(state, tomorrow).total).toBe(0)
    expect(cumulativeReached(state)).toBe(true)
    const again = restartCumulative(state, NOW_MS)
    expect(cumulativeReached(again)).toBe(false)
    expect(spentToday(again, NOW_MS).of('ada')).toBe(100)
  })

  it('shows 100 percent only when nothing is left', async () => {
    const state = await freshState()
    expect(usedPercentOf(addCost(state, NOW_MS, 'ada', 9_999), NOW_MS, 'ada', 100)).toBe(99)
    expect(usedPercentOf(addCost(state, NOW_MS, 'ada', 10_000), NOW_MS, 'ada', 100)).toBe(100)
  })

  it('rebuilds a lost record from the day\u2019s usage rows', async () => {
    let asked: number[] = []
    const spending = await rebuildSpending(NOW_MS, async (from, to) => {
      asked = [from, to]
      return [{ person: 'ada', costMicros: 40 }, { person: 'bob', costMicros: 2 }]
    })
    expect(spending).toEqual({ day: dayOf(NOW_MS), people: { ada: 40, bob: 2 }, cumulative: 42, since: NOW })
    expect(new Date(asked[0]!).getHours()).toBe(0)
    expect(asked[1]).toBeGreaterThan(NOW_MS)
  })
})

describe('the sharer\u2019s rules and links', () => {
  it('applies all of a change or none of it', async () => {
    const state = await freshState()
    expect(must(changeRules(state, { sharerName: 'Kim', totalDailyLimit: 5, effortCapped: false })).state)
      .toMatchObject({ sharerName: 'Kim', totalDailyLimit: 5, effortCapped: false })
    for (const bad of [{ sharerName: '' }, { totalDailyLimit: -1 }, { cumulativeLimit: 1.5 }, { sharerName: 'Kim', peopleLimit: 99 }]) {
      expect(changeRules(state, bad).ok, JSON.stringify(bad)).toBe(false)
    }
  })

  it('makes a link that reads back as the invite', async () => {
    const { state, value } = must(createInvite(await freshState(), at(NOW), draft({ places: 3 })))
    const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const row = offerRow(state, sharedModel(), facts())
    const links = await inviteLinks(state, value, Array.from({ length: 12 }, () => row), key.publicKey)
    const back = await readInvite(links.link, NOW)
    expect(back).toMatchObject({ result: 'ok', expired: false, invite: { snapshot: { sharerName: 'Sam', modelCount: 12, places: 3 } } })
    expect(back.result === 'ok' && back.invite.snapshot.modelNames).toHaveLength(8)
  })
})
