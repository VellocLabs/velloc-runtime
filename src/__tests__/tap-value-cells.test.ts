import { afterEach, describe, expect, it } from 'vitest'
import {
  createResourceRoot,
  resource,
  tapCallback,
  tapConst,
  tapEffect,
  tapMemo,
  tapRef,
  tapState,
} from '@assistant-ui/tap'

/**
 * Pins the vendored `@assistant-ui/tap` patch (`patches/@assistant-ui+tap+*.patch`): a hook cell read only
 * through its value (memo, callback, ref, const) holds no update queue, and a state cell holds one only
 * while updates are pending. Every message in a long thread carries dozens of these cells (F-22).
 */

const RealSet = globalThis.Set
let setsMade = 0

class CountingSet<T> extends RealSet<T> {
  constructor(values?: Iterable<T> | null) {
    super(values)
    setsMade += 1
  }
}

/** Sets created while `run` executes. */
function setsDuring(run: () => void): number {
  setsMade = 0
  globalThis.Set = CountingSet as SetConstructor
  try {
    run()
  } finally {
    globalThis.Set = RealSet
  }
  return setsMade
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

const HOOKS = 40

afterEach(() => {
  globalThis.Set = RealSet
})

describe('tap value cells', () => {
  it('memo, callback, ref and const cells allocate no update queue', () => {
    const Bare = resource(() => 0)
    const Many = resource(() => {
      let sum = 0
      for (let i = 0; i < HOOKS / 4; i += 1) {
        sum += tapMemo(() => i, [i])
        sum += tapCallback(() => i, [i])() as number
        sum += tapRef(i).current
        sum += tapConst(() => i, [])
      }
      return sum
    })

    const bare = setsDuring(() => createResourceRoot().render(Bare()))
    const many = setsDuring(() => createResourceRoot().render(Many()))

    expect(many).toBe(bare)
  })

  it('a state cell allocates its queue only while it holds updates', () => {
    const Bare = resource(() => 0)
    const States = resource(() => {
      let sum = 0
      for (let i = 0; i < HOOKS; i += 1) sum += tapState(i)[0]
      return sum
    })

    const bare = setsDuring(() => createResourceRoot().render(Bare()))
    const states = setsDuring(() => createResourceRoot().render(States()))

    expect(states).toBe(bare)
  })
})

describe('tap hooks keep their behaviour', () => {
  it('applies queued state updates in order, before and after a commit', async () => {
    let set: ((next: number | ((prev: number) => number)) => void) | undefined
    const setters = new RealSet<unknown>()
    const Counter = resource(() => {
      const [count, setCount] = tapState(1)
      setters.add(setCount)
      tapEffect(() => {
        set = setCount
      }, [setCount])
      return count
    })
    const root = createResourceRoot()
    const handle = root.render(Counter())
    expect(handle.getValue()).toBe(1)

    set!(prev => prev + 1)
    set!(prev => prev * 10)
    await flush()
    expect(handle.getValue()).toBe(20)

    set!(prev => prev + 3)
    await flush()
    expect(handle.getValue()).toBe(23)

    set!(23)
    await flush()
    expect(handle.getValue()).toBe(23)
    expect(setters.size).toBe(1)
    root.unmount()
  })

  it('keeps ref and const identity, and recomputes a memo only when its deps change', async () => {
    const refs = new RealSet<object>()
    const consts = new RealSet<object>()
    let computed = 0
    let bump: ((next: number) => void) | undefined
    const Probe = resource(({ dep }: { dep: number }) => {
      const [tick, setTick] = tapState(0)
      tapEffect(() => {
        bump = setTick
      }, [setTick])
      const ref = tapRef({ dep: 0 })
      ref.current.dep = dep
      refs.add(ref)
      consts.add(tapConst(() => ({}), []))
      const memo = tapMemo(() => {
        computed += 1
        return dep * 2
      }, [dep])
      return `${tick}:${memo}:${ref.current.dep}`
    })
    const root = createResourceRoot()
    let handle = root.render(Probe({ dep: 1 }))
    expect(handle.getValue()).toBe('0:2:1')
    const firstComputed = computed

    bump!(1)
    await flush()
    expect(handle.getValue()).toBe('1:2:1')
    expect(computed).toBe(firstComputed)

    handle = root.render(Probe({ dep: 4 }))
    expect(handle.getValue()).toBe('1:8:4')
    expect(computed).toBeGreaterThan(firstComputed)
    expect(refs.size).toBe(1)
    expect(consts.size).toBe(1)
    root.unmount()
  })
})
