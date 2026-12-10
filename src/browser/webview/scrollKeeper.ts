import { nextFrame } from './revealThreadMessage'
import { SCROLL_RESTORE_CONTENT_WAIT_MS, SCROLL_RESTORE_KEEP_MS } from './scrollMemory'

/** Frames a corrected position must hold before it counts as landed. */
const LANDED_STILL_FRAMES = 3
const PERSON_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

/** `yielded`: the page took the region over on purpose (a pin to the bottom). */
export type ScrollKeepEnd = 'input' | 'time' | 'stopped' | 'yielded'

export type ScrollKeeperOptions = {
  /** Holds the scroll region; its scrolls (captured) and mutations below it trigger corrections. */
  scope: HTMLElement
  /** The elements whose size changes trigger corrections, asked again after each mutation. */
  watched: () => readonly Element[]
  /**
   * Moves the scroll region toward the kept position and returns how far it still is in px, or null
   * when it cannot tell yet (the content is not there). Called again on every change that can move it.
   */
  correct: () => number | null
  /** Called once: true when the position has held for a few frames, false when the content wait ran out. */
  onLanded: (landed: boolean) => void
  /** Called once when keeping ends. */
  onEnd: (reason: ScrollKeepEnd) => void
  /**
   * Whether the scroll region has a box. Until it first has one (a page or pane not yet sized or
   * shown) nothing is corrected and neither clock runs; default: always.
   */
  shown?: () => boolean
  /** Whether an input event is the person's own; default: a trusted event. */
  isPersonInput?: (event: Event) => boolean
}

export type ScrollKeeper = { stop(reason?: ScrollKeepEnd): void }

/**
 * Contract: keeps a scroll position while the content around it loads, grows and re-renders, even
 * when the scroll region inside `scope` is replaced. It corrects once per frame after any size change
 * of a `watched` element, any element added or removed under `scope`, or any scroll the page makes,
 * and each frame until it has landed. It ends on the person's first wheel, touch, pointer press or
 * key anywhere in the document, `SCROLL_RESTORE_KEEP_MS` after the region first has a box, or on
 * `stop()`. (P-6)
 */
export function keepScroll(options: ScrollKeeperOptions): ScrollKeeper {
  const { scope, watched, correct } = options
  const isPersonInput = options.isPersonInput ?? ((event: Event) => event.isTrusted)
  const shown = options.shown ?? (() => true)
  const doc = scope.ownerDocument
  let ended = false
  let landedSent = false
  let correcting = false
  let scheduled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let landingDeadline = 0

  // Both clocks start the first time the region has a box.
  const startClocks = (): boolean => {
    if (timer !== undefined) return true
    if (!shown()) return false
    timer = setTimeout(() => end('time'), SCROLL_RESTORE_KEEP_MS)
    landingDeadline = Date.now() + SCROLL_RESTORE_CONTENT_WAIT_MS
    queueMicrotask(() => void land())
    return true
  }

  const run = (): number | null => {
    if (ended || correcting || !startClocks() || !shown()) return null
    correcting = true
    try {
      return correct()
    } finally {
      correcting = false
    }
  }
  const sendLanded = (landed: boolean) => {
    if (landedSent) return
    landedSent = true
    options.onLanded(landed)
  }

  // Observers and scrolls can fire many times a frame (a streaming turn); one correction a frame.
  const schedule = () => {
    if (scheduled || ended) return
    scheduled = true
    void nextFrame().then(() => {
      scheduled = false
      run()
    })
  }
  const resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
  let observed: readonly Element[] = []
  const observeTree = () => {
    if (!resizes) return
    const next = watched()
    if (next.length === observed.length && next.every((el, i) => el === observed[i])) return
    resizes.disconnect()
    for (const el of next) resizes.observe(el)
    observed = next
  }
  const mutations =
    typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
          observeTree()
          schedule()
        })
      : null
  const onScroll = schedule
  const onInput = (event: Event) => {
    if (isPersonInput(event)) end('input')
  }

  function end(reason: ScrollKeepEnd): void {
    if (ended) return
    ended = true
    clearTimeout(timer)
    resizes?.disconnect()
    mutations?.disconnect()
    scope.removeEventListener('scroll', onScroll, { capture: true })
    for (const type of PERSON_INPUT_EVENTS) doc.removeEventListener(type, onInput, { capture: true })
    sendLanded(false)
    options.onEnd(reason)
  }

  observeTree()
  mutations?.observe(scope, { childList: true, subtree: true })
  scope.addEventListener('scroll', onScroll, { capture: true, passive: true })
  for (const type of PERSON_INPUT_EVENTS) {
    doc.addEventListener(type, onInput, { capture: true, passive: true })
  }

  // Corrects every frame until the position holds, or the content wait runs out.
  async function land(): Promise<void> {
    let still = 0
    while (!ended && !landedSent && Date.now() < landingDeadline) {
      const drift = run()
      still = drift !== null && Math.abs(drift) < 2 ? still + 1 : 0
      if (still >= LANDED_STILL_FRAMES) {
        sendLanded(true)
        return
      }
      await nextFrame()
    }
    if (!ended) sendLanded(false)
  }
  startClocks()

  return { stop: (reason: ScrollKeepEnd = 'stopped') => end(reason) }
}
