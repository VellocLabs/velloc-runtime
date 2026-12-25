// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { drawsInSoftware, SOFTWARE_DRAWN_RATE, stepMotionInSoftware } from '../browser/boot/softwareDrawnMotion'

type FakeAnimation = { effect: { getTiming: () => EffectTiming; updateTiming: ReturnType<typeof vi.fn> } }

function animation(duration: number, iterations: number): FakeAnimation {
  return { effect: { getTiming: () => ({ duration, iterations }), updateTiming: vi.fn() } }
}

/** An element whose own animations are `own`, and with its subtree and pseudo-elements also `below`. */
function animated(own: FakeAnimation[], below: FakeAnimation[] = []): HTMLElement {
  const el = document.createElement('span')
  el.getAnimations = ((options?: GetAnimationsOptions) =>
    options?.subtree ? [...own, ...below] : own) as unknown as Element['getAnimations']
  document.body.append(el)
  return el
}

function start(el: Element, pseudoElement = ''): void {
  const event = new Event('animationstart', { bubbles: true })
  Object.defineProperty(event, 'pseudoElement', { value: pseudoElement })
  el.dispatchEvent(event)
}

describe('endless animations on a machine without a GPU', () => {
  let stop: () => void = () => {}
  beforeEach(() => document.body.replaceChildren())
  afterEach(() => stop())

  it('are stepped to the software rate as they start', () => {
    stop = stepMotionInSoftware(document, () => true)
    const sheen = animation(2000, Infinity)
    start(animated([sheen]))
    expect(sheen.effect.updateTiming).toHaveBeenCalledWith({ easing: `steps(${2 * SOFTWARE_DRAWN_RATE})` })
  })

  it('keep moving when one round is very short', () => {
    stop = stepMotionInSoftware(document, () => true)
    const blink = animation(50, Infinity)
    start(animated([blink]))
    expect(blink.effect.updateTiming).toHaveBeenCalledWith({ easing: 'steps(2)' })
  })

  it('leave an animation that ends as it is', () => {
    stop = stepMotionInSoftware(document, () => true)
    const once = animation(900, 1)
    start(animated([once]))
    expect(once.effect.updateTiming).not.toHaveBeenCalled()
  })

  it('are found on a pseudo-element', () => {
    stop = stepMotionInSoftware(document, () => true)
    const ring = animation(1000, Infinity)
    const el = animated([], [ring])
    start(el)
    expect(ring.effect.updateTiming).not.toHaveBeenCalled()
    start(el, '::before')
    expect(ring.effect.updateTiming).toHaveBeenCalledTimes(1)
  })

  it('are untouched with a GPU, which is asked about once', () => {
    const inSoftware = vi.fn(() => false)
    stop = stepMotionInSoftware(document, inSoftware)
    const sheen = animation(2000, Infinity)
    const el = animated([sheen])
    start(el)
    start(el)
    expect(sheen.effect.updateTiming).not.toHaveBeenCalled()
    expect(inSoftware).toHaveBeenCalledTimes(1)
  })
})

describe('drawsInSoftware', () => {
  function docWith(getContext: (...args: unknown[]) => unknown): Document {
    return { createElement: () => ({ getContext }) } as unknown as Document
  }

  it('is true when the browser refuses a WebGL context that would be slow', () => {
    const getContext = vi.fn(() => null)
    expect(drawsInSoftware(docWith(getContext))).toBe(true)
    expect(getContext).toHaveBeenCalledWith('webgl', { failIfMajorPerformanceCaveat: true })
  })

  it('is false with a context, which it gives back', () => {
    const loseContext = vi.fn()
    expect(drawsInSoftware(docWith(() => ({ getExtension: () => ({ loseContext }) })))).toBe(false)
    expect(loseContext).toHaveBeenCalledTimes(1)
  })

  it('is false when the check itself fails', () => {
    expect(drawsInSoftware(docWith(() => { throw new Error('no canvas') }))).toBe(false)
  })
})
