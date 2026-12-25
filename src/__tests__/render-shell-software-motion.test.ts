// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'

import { renderShell, type RenderableBootContext, type ShellComponent } from '../browser/boot/renderShell'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

/** Starts an endless animation on a new element of the page and returns what its timing is set to. */
function startEndless(): ReturnType<typeof vi.fn> {
  const updateTiming = vi.fn()
  const el = document.createElement('span')
  el.getAnimations = (() => [
    { effect: { getTiming: () => ({ duration: 1000, iterations: Infinity }), updateTiming } },
  ]) as unknown as Element['getAnimations']
  document.body.append(el)
  const event = new Event('animationstart', { bubbles: true })
  Object.defineProperty(event, 'pseudoElement', { value: '' })
  el.dispatchEvent(event)
  return updateTiming
}

it('a mounted shell steps endless animations without a GPU, until it is unmounted', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const container = document.createElement('div')
  document.body.append(container)
  const Shell = (() => createElement('main')) as ShellComponent
  const ctx = { initPayload: { locale: 'en-US', sessionId: 's' } } as unknown as RenderableBootContext

  let shell: { unmount: () => void } | undefined
  await act(async () => {
    shell = await renderShell(container, ctx, {
      reactPromise: import('react'),
      reactDomPromise: import('react-dom/client'),
      shellPromise: Promise.resolve(Shell),
      localePromise: Promise.resolve(),
    })
  })
  expect(container.querySelector('main')).not.toBeNull()
  expect(startEndless()).toHaveBeenCalledWith({ easing: 'steps(8)' })

  act(() => shell!.unmount())
  expect(startEndless()).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})
