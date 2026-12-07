import { describe, expect, it } from 'vitest'
import {
  createResourceRoot,
  resource,
  tapEffect,
  tapResources,
  tapState,
  withKey,
} from '@assistant-ui/tap'

type Item = { id: string; label: string; meta?: { group: string } }

function rig() {
  const renders = new Map<string, number>()
  const setters = new Map<string, (value: number) => void>()
  const Child = resource(({ item }: { item: Item }) => {
    renders.set(item.id, (renders.get(item.id) ?? 0) + 1)
    const [count, setCount] = tapState(0)
    tapEffect(() => {
      setters.set(item.id, setCount)
    }, [setCount])
    return `${item.label}:${count}`
  })
  const List = resource(({ items }: { items: readonly Item[] }) =>
    tapResources(() => items.map(item => withKey(item.id, Child({ item }))), [items]),
  )
  const root = createResourceRoot()
  const render = (items: readonly Item[]) => root.render(List({ items }))
  return { renders, setters, render, root }
}

const items = (labels: Record<string, string>): Item[] =>
  Object.entries(labels).map(([id, label]) => ({ id, label, meta: { group: 'g' } }))

describe('tapResources over a long list', () => {
  it('renders again only the child whose props changed', () => {
    const { renders, render, root } = rig()
    render(items({ a: 'A', b: 'B', c: 'C' }))
    const before = new Map(renders)

    // New element and prop objects throughout; only b's content differs.
    const handle = render(items({ a: 'A', b: 'B2', c: 'C' }))

    expect(handle.getValue()).toEqual(['A:0', 'B2:0', 'C:0'])
    expect(renders.get('a')).toBe(before.get('a'))
    expect(renders.get('c')).toBe(before.get('c'))
    expect(renders.get('b')!).toBeGreaterThan(before.get('b')!)
    root.unmount()
  })

  it('renders again a child whose own state changed, and only it', async () => {
    const { renders, setters, render, root } = rig()
    const handle = render(items({ a: 'A', b: 'B', c: 'C' }))
    const before = new Map(renders)

    setters.get('c')!(5)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(handle.getValue()).toEqual(['A:0', 'B:0', 'C:5'])
    expect(renders.get('a')).toBe(before.get('a'))
    expect(renders.get('b')).toBe(before.get('b'))
    expect(renders.get('c')!).toBeGreaterThan(before.get('c')!)
    root.unmount()
  })

  it('keeps reused outputs, removals and re-additions in step with the list', () => {
    const { renders, render, root } = rig()
    render(items({ a: 'A', b: 'B', c: 'C' }))
    const before = new Map(renders)
    expect(render(items({ a: 'A', c: 'C' })).getValue()).toEqual(['A:0', 'C:0'])
    const back = render(items({ a: 'A', b: 'B', c: 'C', d: 'D' }))

    expect(back.getValue()).toEqual(['A:0', 'B:0', 'C:0', 'D:0'])
    // b was unmounted, so it mounts afresh; a and c never render again.
    expect(renders.get('a')).toBe(before.get('a'))
    expect(renders.get('c')).toBe(before.get('c'))
    expect(renders.get('b')!).toBeGreaterThan(before.get('b')!)
    expect(renders.get('d')).toBeGreaterThan(0)
    root.unmount()
  })
})
