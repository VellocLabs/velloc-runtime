/**
 * Endless animations on a machine that draws without a GPU. There every redraw is CPU work, and one
 * running indicator redraws the page at the display's rate, so each endless CSS animation of the
 * document is stepped to a few redraws a second instead. With a GPU nothing changes. (F-22)
 */

/** Redraws a second of one endless animation. */
export const SOFTWARE_DRAWN_RATE = 8

/** Whether the page is drawn without a GPU: the browser refuses a WebGL context that would be slow. */
export function drawsInSoftware(doc: Document): boolean {
  try {
    const gl = doc.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: true })
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return gl === null
  } catch {
    return false
  }
}

function stepEndless(animation: Animation): void {
  const effect = animation.effect
  if (!effect) return
  const { iterations, duration } = effect.getTiming()
  if (iterations !== Infinity || typeof duration !== 'number') return
  const steps = Math.max(2, Math.round((duration / 1000) * SOFTWARE_DRAWN_RATE))
  effect.updateTiming({ easing: `steps(${steps})` })
}

/**
 * Steps the endless animations of `doc` as they start. The GPU check runs once, at the first animation
 * of any kind. Animations inside shadow roots are left alone. Returns a disposer.
 */
export function stepMotionInSoftware(
  doc: Document,
  inSoftware: (doc: Document) => boolean = drawsInSoftware,
): () => void {
  let software: boolean | undefined
  const onStart = (event: AnimationEvent) => {
    software ??= inSoftware(doc)
    if (!software) {
      stop()
      return
    }
    const target = event.target
    if (!(target instanceof Element)) return
    for (const animation of target.getAnimations({ subtree: event.pseudoElement !== '' })) stepEndless(animation)
  }
  const stop = () => doc.removeEventListener('animationstart', onStart, true)
  doc.addEventListener('animationstart', onStart, true)
  return stop
}
