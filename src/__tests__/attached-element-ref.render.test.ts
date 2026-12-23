// @vitest-environment happy-dom
import { createElement, useLayoutEffect, type RefObject } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'

import { useAttachedElementRef } from '../components/assistant-ui/useAttachedElementRef'

/** The element of a parent whose ref callback is new on every render, as its child's layout effect sees it. */
const seen: (string | null)[] = []

function Child({ elementRef }: { elementRef: RefObject<HTMLDivElement | null> }) {
  useLayoutEffect(() => {
    seen.push(elementRef.current?.id ?? null)
  })
  return null
}

function Parent({ id }: { id: string }) {
  const { elementRef, attach } = useAttachedElementRef<HTMLDivElement>()
  return createElement(
    'div',
    { key: id, id, ref: (element: HTMLDivElement | null) => { attach(element) } },
    createElement(Child, { elementRef }),
  )
}

afterEach(() => {
  cleanup()
  seen.length = 0
})

describe('useAttachedElementRef', () => {
  it('gives a child its element in the layout effect of every later commit', () => {
    const { rerender } = render(createElement(Parent, { id: 'a' }))
    rerender(createElement(Parent, { id: 'a' }))
    rerender(createElement(Parent, { id: 'a' }))
    // The first mount runs the child before the element is attached.
    expect(seen).toEqual([null, 'a', 'a'])
  })

  it('moves to a new element once that is attached', () => {
    const { rerender } = render(createElement(Parent, { id: 'a' }))
    rerender(createElement(Parent, { id: 'b' }))
    rerender(createElement(Parent, { id: 'b' }))
    expect(seen.at(-1)).toBe('b')
  })
})
