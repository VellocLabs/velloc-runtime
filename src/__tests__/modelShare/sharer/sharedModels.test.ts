import { describe, expect, it } from 'vitest'

import { inviteLinks } from '../../../browser/modelShare/sharer/sharingActions'
import {
  allowedTiers, choiceProblem, createSharedModelView, liveModel, modelsFrom, offerRow, priceOf, tierFor, withPrices, withoutRemovedProviders,
} from '../../../browser/modelShare/sharer/sharedModels'
import { rebuildSpending, rebuildTotals } from '../../../browser/modelShare/sharer/sharerHalf'
import { readShareState, type ShareRules, type ShareState } from '../../../browser/modelShare/sharer/shareState'
import { tokensWithin } from '../../../browser/modelShare/bill/price'
import { DEFAULT_PRICE, MICROS_PER_UNIT, addCost, costMicros, dayOf, isSpendingMissing, limitReached, reserve, spentToday, withRebuilt } from '../../../browser/modelShare/sharer/spending'
import { roomLeft, usedPercent, type Account } from '../../../browser/modelShare/space/balance'
import { INVITE_SPACE, inviteTerms } from '../../../browser/modelShare/space/settings'
import { readInvite } from '../../../browser/modelShare/invite/inviteCode'
import { NOW, at, credential, facts, freshState, shared, sharedModel, sourceOf } from './fixtures'

const PRICE = { input: 3, output: 15, cacheRead: 0.3 }
const NOW_MS = NOW * 1000
const rules = (patch: Partial<ShareRules> = {}): ShareRules => ({
  models: [sharedModel()], asks: [], effortCapped: true, windowLimit: 400_000, totalLimit: 500_000, spotCount: 8, balance: INVITE_SPACE.balance, space: inviteTerms(), paused: false, spent: 0, since: 0, ...patch,
})

describe('choosing the models of a share', () => {
  const large = { providerId: 'acme', modelId: 'acme-large-2031', highestTier: null }
  const small = { ...large, modelId: 'acme-small' }

  it('needs at least one, each once', async () => {
    const source = sourceOf(facts())
    expect(await choiceProblem(source, [large], [])).toBeNull()
    expect(await choiceProblem(source, [], [])).toBe('bad_value')
    expect(await choiceProblem(source, [large, { ...large, highestTier: 'low' }], [])).toBe('bad_value')
    expect(await choiceProblem(source, [{ ...large, highestTier: 'huge' }], [])).toBe('bad_value')
  })

  it('refuses one there is not, unless the share holds it already', async () => {
    expect(await choiceProblem(sourceOf(facts()), [small], [])).toBe('wrong_state')
    expect(await choiceProblem(sourceOf(), [large], [sharedModel()])).toBeNull()
  })

  it('refuses one whose price is not known because there is no price list, unless the share holds it already', async () => {
    const source = { ...sourceOf(facts()), lacksPrices: async (added: readonly unknown[]) => added.length > 0 }
    expect(await choiceProblem(source, [large], [])).toBe('no_prices')
    expect(await choiceProblem(source, [large], [sharedModel()])).toBeNull()
  })

  it('goes on at the price a model was put in at when the price list changes; a router has none', async () => {
    const dearer = facts({ listPrice: { input: 7, output: 9, cacheRead: 1 } })
    const held = sharedModel({ price: facts().listPrice })
    expect(liveModel(held, dearer)!.price).toEqual(held.price)
    expect(offerRow(rules(), held, dearer)).toMatchObject({ billed: held.price, price: { input: 1, output: 2 } })
    expect((await withPrices(sourceOf(dearer), [large]))[0]!.price).toEqual(dearer.listPrice)
    expect((await withPrices(sourceOf(facts({ router: true, listPrice: null })), [large]))[0]!.price).toBeNull()
    // Put in before a price was kept.
    expect(liveModel(sharedModel({ price: null }), dearer)!.price).toEqual(dearer.listPrice)
  })

  it('keeps the row of a model that stays, also under another tier, so nobody has to pick it again, and its price', () => {
    const held = sharedModel({ price: facts().listPrice })
    const [kept, added] = modelsFrom(at(NOW), [{ ...large, highestTier: 'low', price: PRICE }, { ...small, price: PRICE }], [held])
    expect(kept).toEqual({ ...held, highestTier: 'low' })
    expect(added).toMatchObject({ modelId: 'acme-small', price: PRICE })
    expect(added!.row).not.toBe(held.row)
  })

  it('forgets the models of a provider that was removed, in every share, and only those', async () => {
    const [gone, kept] = [sharedModel(), sharedModel({ providerId: 'other' })]
    const { state } = shared(shared(await freshState(), {}, [gone, kept]).state, {}, [gone])
    const after = withoutRemovedProviders(state, { hasProvider: id => id !== 'acme' })
    expect(after.invites.map(invite => invite.rules!.models)).toEqual([[kept], []])
    expect(withoutRemovedProviders(state, { hasProvider: () => true })).toBe(state)
  })

  it('counts at the list price, and without one at the fixed default', () => {
    expect(priceOf(facts())).toEqual(facts().listPrice)
    expect(priceOf(facts({ listPrice: null }))).toEqual({ input: 0.15, output: 0.6, cacheRead: 0.01 })
  })
})

describe('thinking effort', () => {
  it('goes no higher than the default tier, or the tier set for the model', () => {
    expect(allowedTiers(rules(), sharedModel(), facts())).toEqual(['low', 'medium'])
    expect(allowedTiers({ effortCapped: false }, sharedModel(), facts())).toEqual(['low', 'medium', 'high'])
    expect(allowedTiers(rules(), sharedModel({ highestTier: 'high' }), facts())).toEqual(['low', 'medium', 'high'])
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
  it('names neither the provider nor the model, and shows a price only when it is the list price', () => {
    const row = offerRow(rules(), sharedModel(), facts())
    expect(row).toMatchObject({ displayName: 'Acme Large', effortCapped: true, providerTools: false, price: { input: 1, output: 2, cacheRead: 0.1 } })
    expect(JSON.stringify(row)).not.toMatch(/acme-large|providerId/)
    expect(offerRow(rules(), sharedModel({ price: DEFAULT_PRICE }), facts({ listPrice: null }))).not.toHaveProperty('price')
  })

  it.each([
    [400_000, 1_048_576, 400_000], [400_000, 200_000, 200_000], [1_000_000, 1_048_576, 1_000_000], [0, 1_048_576, 1_048_576],
  ])('with a window limit of %d and a window of %d offers %d', (windowLimit, contextLength, offered) => {
    expect(offerRow(rules({ windowLimit }), sharedModel(), facts({ contextLength })).contextLength).toBe(offered)
  })

  it('leaves out a model that is gone, and says when that changed', async () => {
    const { state, value } = shared(await freshState())
    const list: (ReturnType<typeof facts> | null)[] = [facts()]
    const view = createSharedModelView(() => state, { ...sourceOf(), find: async () => list[0] ?? null })
    expect(await view.refresh()).toBe(true)
    expect(view.offer(value.rules!)).toHaveLength(1)
    expect(await view.refresh()).toBe(false)
    list[0] = null
    expect(await view.refresh()).toBe(true)
    expect(view.offer(value.rules!)).toEqual([])
  })

  it('says how fast a model answers here, and that it changed', async () => {
    const { state, value } = shared(await freshState())
    let speed: { firstTokenMs: number; tokensPerSecond: number } | undefined
    const view = createSharedModelView(() => state, sourceOf(facts()), () => speed)
    await view.refresh()
    expect(view.offer(value.rules!)[0]).not.toHaveProperty('speed')
    speed = { firstTokenMs: 1450, tokensPerSecond: 133 }
    expect(view.offer(value.rules!)[0]!.speed).toEqual(speed)
  })

  it('keeps what a later read found when an earlier one ends after it', async () => {
    const one = shared(await freshState())
    const two = shared(one.state, {}, [sharedModel({ row: 'two', modelId: 'acme-small' })])
    let state = one.state
    let answerFirst!: () => void
    const held = new Promise<void>(resolve => { answerFirst = resolve })
    let reads = 0
    const known = sourceOf(facts(), facts({ modelId: 'acme-small' }))
    const view = createSharedModelView(() => state, {
      ...known,
      find: async (providerId, modelId) => {
        if (reads++ === 0) await held
        return known.find(providerId, modelId)
      },
    })
    const early = view.refresh()
    state = two.state
    await view.refresh()
    answerFirst()
    await early
    expect(view.offer(two.value.rules!)).toHaveLength(1)
  })

  it('keeps the newer figures when two reads of one model end in the other order', async () => {
    const { state, value } = shared(await freshState())
    let answerFirst!: () => void
    const held = new Promise<void>(resolve => { answerFirst = resolve })
    let reads = 0
    const view = createSharedModelView(() => state, {
      ...sourceOf(),
      find: async () => {
        if (reads++ > 0) return facts({ contextLength: 1_048_576 })
        await held
        return facts({ contextLength: 200_000 })
      },
    })
    const early = view.refresh()
    expect(await view.refresh()).toBe(true)
    answerFirst()
    expect(await early).toBe(false)
    expect(view.offer(value.rules!)).toMatchObject([{ contextLength: 400_000 }])
  })

  it('is of their own share only', async () => {
    const one = shared(await freshState(), {}, [sharedModel({ row: 'one' })])
    const two = shared(one.state, {}, [sharedModel({ row: 'two', modelId: 'acme-small' })])
    const view = createSharedModelView(() => two.state, sourceOf(facts(), facts({ modelId: 'acme-small' })))
    await view.refresh()
    expect([one, two].map(({ value }) => view.offer(value.rules!).map(({ row }) => row))).toEqual([['one'], ['two']])
  })
})

describe('the two limits', () => {
  const ask = (patch: object = {}) => ({
    share: rules(), person: 'ada', dailyAllowance: 100, price: PRICE, inputTokens: 100, maxOutputTokens: 8000, ...patch,
  })
  const none = { person: 0, share: 0 }
  /** The person's day in `state`: what `dailyAllowance` allows them, and what they used of it. */
  const dayIn = (state: ShareState, nowMs: number, person: string, dailyAllowance: number): Account =>
    ({ start: dailyAllowance * MICROS_PER_UNIT, added: 0, earned: 0, spent: spentToday(state, nowMs)(person) })
  const reserveIn = (state: ShareState, nowMs: number, held: typeof none, { person, dailyAllowance, ...request }: ReturnType<typeof ask>) =>
    reserve(held, { ...request, room: roomLeft(INVITE_SPACE.balance, dayIn(state, nowMs, person, dailyAllowance)) })

  it('counts in whole millionths of a dollar, a cache write as input unless it has a price', () => {
    const tokens = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }
    expect(costMicros(PRICE, tokens)).toBe(22)
    expect(costMicros({ ...PRICE, cacheWrite: 10 }, tokens)).toBe(29)
  })

  it('rounds up exactly, and only when there is a fraction', () => {
    const cost = (input: number, output: number, cacheRead: number) => costMicros(DEFAULT_PRICE, { input, output, cacheRead, cacheWrite: 0 })
    // 105.9 + 1225.2 + 196.9, which as fractions add up to a little more than 1528.
    expect(cost(706, 2042, 19_690)).toBe(1528)
    expect([cost(707, 2042, 19_690), cost(0, 0, 1), cost(0, 0, 100), cost(0, 0, 0)]).toEqual([1529, 1, 1, 0])
    // Every whole amount stays what it is.
    for (let count = 100; count <= 200_000; count += 100) expect(cost(count, count, count)).toBe((count / 100) * 76)
    // More than a fraction can hold to the unit.
    expect(costMicros({ input: 0.3, output: 0, cacheRead: 0 }, { input: 9_007_199_254_740_990, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe(2_702_159_776_422_297)
    expect(costMicros({ input: 1_000_000, output: 0, cacheRead: 0 }, { input: 1_000_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe(1e15)
  })

  it('finds as many tokens as an amount pays for, and no more', () => {
    const price = { input: 0, output: 0.6, cacheRead: 0 }
    const costOf = (output: number) => costMicros(price, { input: 0, output, cacheRead: 0, cacheWrite: 0 })
    for (const micros of [1, 3, 100, 1_528, 6_000_000]) {
      const most = tokensWithin(price.output, micros)
      expect(costOf(most)).toBeLessThanOrEqual(micros)
      expect(costOf(most + 1)).toBeGreaterThan(micros)
    }
    expect([tokensWithin(0.6, 0), tokensWithin(0, 5)]).toEqual([0, Infinity])
  })

  it('lowers the output to what is left, and refuses when that is too little', async () => {
    const state = await freshState()
    // $0.10 less the input leaves 6646 output tokens.
    for (const within of [{ dailyAllowance: 1000 }, { dailyAllowance: 9000, share: rules({ totalLimit: 1000 }) }]) {
      const taken = reserveIn(state, NOW_MS, none, ask(within))
      expect(taken).toMatchObject({ ok: true, maxOutputTokens: 6646 })
      expect((taken as { micros: number }).micros).toBeLessThanOrEqual(100_000)
    }
    expect(reserveIn(state, NOW_MS, none, ask())).toEqual({ ok: false, refusal: 'allowance_used' })
  })

  it('tells a limit that is used up from one that running requests fill', async () => {
    const state = await freshState()
    const wide = ask({ dailyAllowance: 1000 })
    expect(reserveIn(state, NOW_MS, { person: 90_000, share: 90_000 }, wide)).toEqual({ ok: false, refusal: 'busy' })
    expect(reserveIn(addCost(state, NOW_MS, 'ada', 90_000), NOW_MS, none, wide)).toEqual({ ok: false, refusal: 'allowance_used' })
    const small = rules({ totalLimit: 1000 })
    expect(reserveIn(state, NOW_MS, { person: 0, share: 90_000 }, { ...wide, share: small })).toEqual({ ok: false, refusal: 'busy' })
    expect(reserveIn(state, NOW_MS, none, { ...wide, share: { ...small, spent: 90_000 } })).toEqual({ ok: false, refusal: 'paused' })
  })

  it('reserves a long prompt, and the reply to it, at the higher price', async () => {
    const price = { input: 1, output: 2, cacheRead: 0.1, longer: [{ above: 1000, input: 3, output: 5, cacheRead: 0.3 }] }
    const at = async (inputTokens: number) => reserveIn(await freshState(), NOW_MS, none, ask({ price, inputTokens, maxOutputTokens: 100 }))
    expect(await at(1000)).toEqual({ ok: true, micros: 1200, maxOutputTokens: 100 })
    expect(await at(1001)).toEqual({ ok: true, micros: 3503, maxOutputTokens: 100 })
  })

  it('lets a free model through while a limit has room', async () => {
    const free = ask({ price: { input: 0, output: 0, cacheRead: 0 } })
    expect(reserveIn(await freshState(), NOW_MS, none, free)).toEqual({ ok: true, micros: 0, maxOutputTokens: 8000 })
  })

  it('counts for the person\u2019s day and for the total of their share, which no new day clears', async () => {
    const one = shared(await freshState(), { totalLimit: 1 })
    const two = shared(one.state, { totalLimit: 1 })
    const ada = credential(one.value.id)
    const state = addCost({ ...two.state, credentials: [ada] }, NOW_MS, `invite:${ada.id}`, 100)
    const spent = (from: ShareState) => from.invites.map(({ rules: share }) => share!.spent)
    expect(spent(state)).toEqual([100, 0])
    expect(state.invites.map(({ rules: share }) => limitReached(share!))).toEqual([true, false])
    expect(spentToday(state, NOW_MS)(`invite:${ada.id}`)).toBe(100)
    expect(spentToday(state, NOW_MS + 24 * 3600_000)(`invite:${ada.id}`)).toBe(0)
    expect(spent(addCost(state, NOW_MS + 24 * 3600_000, `invite:${ada.id}`, 5))).toEqual([105, 0])
  })

  it('shows 100 percent only when nothing is left', async () => {
    const state = await freshState()
    expect(usedPercent(dayIn(addCost(state, NOW_MS, 'ada', 9_999), NOW_MS, 'ada', 100))).toBe(99)
    expect(usedPercent(dayIn(addCost(state, NOW_MS, 'ada', 10_000), NOW_MS, 'ada', 100))).toBe(100)
  })

  it('rebuilds a lost record from the day\u2019s usage rows', async () => {
    let asked: number[] = []
    const spending = await rebuildSpending(NOW_MS, async (from, to) => {
      asked = [from, to]
      return [{ person: 'ada', costMicros: 40 }, { person: 'bob', costMicros: 2 }]
    })
    expect(spending).toEqual({ day: dayOf(NOW_MS), people: { ada: 40, bob: 2 } })
    expect(new Date(asked[0]!).getHours()).toBe(0)
    expect(asked[1]).toBeGreaterThan(NOW_MS)
  })

  it('goes on missing what came before once more is counted, over a restart too, until it is rebuilt', async () => {
    const lost = addCost({ ...await freshState(), spending: null }, NOW_MS, 'ada', 5)
    const state = readShareState(JSON.parse(JSON.stringify(addCost(lost, NOW_MS, 'eve', 9))))!
    expect(isSpendingMissing(state, NOW_MS)).toBe(true)
    // The log has the new ones too, or not yet.
    const spending = withRebuilt(state, NOW_MS, { day: dayOf(NOW_MS), people: { ada: 40, bob: 2 } })
    expect(spending).toEqual({ day: dayOf(NOW_MS), people: { ada: 40, bob: 2, eve: 9 } })
    expect(isSpendingMissing({ spending }, NOW_MS)).toBe(false)
    // Read before a midnight and kept after it, the log's day is not this one's.
    const after = NOW_MS + 24 * 3600_000
    expect(withRebuilt({ spending: null, credentials: [] }, after, { day: dayOf(NOW_MS), people: { ada: 40 } })).toEqual({ day: dayOf(after), people: {}, partial: true })
    // The next day is whole by itself.
    const next = NOW_MS + 24 * 3600_000
    expect(isSpendingMissing(state, next)).toBe(false)
    expect(addCost(state, next, 'ada', 1).spending).toEqual({ day: dayOf(next), people: { ada: 1 } })
  })
})

it('sums what people used since they joined from a log that answers for 90 days at once', async () => {
  const day = 24 * 3600
  const made = shared(await freshState())
  const [ada, bob] = [
    credential(made.value.id, { total: null, joinedAt: NOW - 200 * day }), credential(made.value.id, { total: 5, joinedAt: NOW - 900 * day }),
  ]
  const asked: number[][] = []
  const totals = await rebuildTotals({ ...made.state, credentials: [ada, bob] }, NOW_MS, async (from, to) => {
    asked.push([from, to])
    return [{ person: `invite:${ada.id}`, costMicros: 10.5 }, { person: `invite:${bob.id}`, costMicros: 1 }]
  })
  expect([...totals]).toEqual([[`invite:${ada.id}`, 33]])
  expect(asked).toHaveLength(3)
  expect(asked.at(-1)![0]).toBe((NOW - 200 * day) * 1000)
  for (const [index, [from, to]] of asked.entries()) {
    expect(to! - from!).toBeLessThanOrEqual(90 * day * 1000)
    if (index > 0) expect(to).toBe(asked[index - 1]![0])
  }
})

it('a link reads back as the invite it was made for', async () => {
  const { state, value } = shared(await freshState(), { places: 3 })
  const row = offerRow(rules(), sharedModel(), facts())
  const links = await inviteLinks(state, value, Array.from({ length: 12 }, () => row), ['system', 'country'], state.keyFingerprint)
  const back = await readInvite(links.link, NOW)
  expect(back).toMatchObject({ result: 'ok', expired: false, invite: { snapshot: { sharerName: 'Sam', modelCount: 12, places: 3, asks: ['system', 'country'] } } })
  expect(back.result === 'ok' && back.invite.snapshot.modelNames).toHaveLength(8)
})
