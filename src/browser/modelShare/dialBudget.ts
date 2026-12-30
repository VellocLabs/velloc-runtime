/**
 * Contract: when a connection to the relay may be opened (F-47). An
 * open connection costs nothing and opening one does, so every dial of this
 * runtime but a sharer's leg, which answers a dial, is asked for here. Each
 * side of sharing has one for as long as the runtime runs, also over a
 * sharing that stops and starts again. That a connection was accepted proves
 * nothing: only one that stood for `STOOD_MS` counts as made.
 */
import { isOffline } from './networkReturn'
import type { LinkFailure } from './consumer/relayDial'

export const STOOD_MS = 60_000

const MINUTE = 60_000
/** Between tries for the control connection. */
const CONTROL_STEPS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000, 120_000, 300_000]
/** How long a failed try answers for the next ones. The first applies to a connection that was made and then cut, once. */
const HOLD_MS = [0, 10_000, 20_000, 40_000, 60_000]
/** A failure this long ago is no reason to wait longer after the next. */
const FORGOTTEN_MS = 5 * MINUTE
const PRESS_APART_MS = 5_000
const PRESSES = { most: 10, inMs: 10 * MINUTE }

/** `ms`, give or take a fifth, so that many computers do not come at once. */
export const jittered = (ms: number, random: () => number = Math.random): number => ms * (0.8 + 0.4 * random())

/** So many at once, then one more after each `everyMs`. */
export type Allowance = { take(): boolean; waitMs(): number }

export function createAllowance(atOnce: number, everyMs: number): Allowance {
  /** Milliseconds saved up; one use costs `everyMs`. */
  let saved = atOnce * everyMs
  let at = Date.now()
  const waitMs = (): number => {
    const now = Date.now()
    saved = Math.min(atOnce * everyMs, saved + Math.max(0, now - at))
    at = now
    return Math.max(0, everyMs - saved)
  }
  return {
    waitMs,
    take() {
      if (waitMs() > 0) return false
      saved -= everyMs
      return true
    },
  }
}

/** What a person asks for by hand: a little apart, and not without end. */
function createPresses(): Allowance {
  let times: number[] = []
  const waitMs = (): number => {
    const now = Date.now()
    // The clock may have been set back.
    times = times.filter(at => at <= now && now - at < PRESSES.inMs)
    const last = times.at(-1)
    const apart = last === undefined ? 0 : last + PRESS_APART_MS - now
    return Math.max(0, apart, times.length < PRESSES.most ? 0 : times[0]! + PRESSES.inMs - now)
  }
  return {
    waitMs,
    take() {
      if (waitMs() > 0) return false
      times.push(Date.now())
      return true
    },
  }
}

/** The sharer's control connection. */
export type ControlPace = {
  /** Sharing starts: turned on, with the app, or with another key. */
  starts: Allowance
  /** The network is back or the computer woke. */
  returns: Allowance
  presses: Allowance
  /** One ended or never came about; answers how long to wait. `askedMs`: what the relay asked for. */
  failed(askedMs?: number): number
  /** What is still left of the time the relay asked for. */
  owedMs(): number
  stood(): void
}

/** Connections to one sharer, for one place there. */
export type GuestPace = {
  /**
   * How the last try ended when that still answers for this one; null: dial,
   * which is then counted. `pressed`: a person asked for it by hand.
   */
  held(pressed?: boolean): LinkFailure | null
  /** How long the last try goes on answering. */
  heldMs(): number
  /**
   * `wasPaired`: the sharer was reached and the connection ended soon after.
   * `ofPlace`: a failure that says nothing about other places.
   */
  failed(failure: LinkFailure, wasPaired: boolean, ofPlace?: boolean): void
  stood(): void
}

export type DialBudget = {
  control: ControlPace
  /** What a guest's side dials without anybody waiting for it, to all sharers together. */
  background: Allowance
  /**
   * `place`: the credential or the invite. That the sharer is not reached holds for every place in the
   * room; what the sharer said to one of them says nothing about another.
   */
  guest(room: string, place: string): GuestPace
}

function createControlPace(random: () => number): ControlPace {
  let failures = 0
  let askedAt = 0
  let owed = 0
  return {
    starts: createAllowance(6, MINUTE),
    returns: createAllowance(6, 2 * MINUTE),
    presses: createPresses(),
    owedMs() {
      const passed = Date.now() - askedAt
      return passed < 0 ? 0 : Math.max(0, owed - passed)
    },
    failed(askedMs = 0) {
      const step = CONTROL_STEPS_MS[Math.min(failures, CONTROL_STEPS_MS.length - 1)]!
      failures += 1
      askedAt = Date.now()
      owed = askedMs
      return Math.max(askedMs, jittered(step, random))
    },
    stood: () => void (failures = 0),
  }
}

type Hold = {
  /** The last failure, while it still answers. */
  last(now: number): LinkFailure | null
  leftMs(now: number): number
  failed(failure: LinkFailure, wasPaired: boolean): void
  clear(): void
}

function createHold(): Hold {
  let last: { failure: LinkFailure; at: number; until: number } | null = null
  let failures = 0
  // One from the future is from before the clock was set back.
  const leftMs = (now: number): number => (last === null || now < last.at ? 0 : Math.max(0, last.until - now))
  return {
    leftMs,
    last: now => (last !== null && leftMs(now) > 0 ? last.failure : null),
    failed(failure, wasPaired) {
      const now = Date.now()
      if (last && now - last.at >= FORGOTTEN_MS) failures = 0
      failures += 1
      const step = wasPaired ? failures - 1 : failures
      last = { failure, at: now, until: now + HOLD_MS[Math.min(step, HOLD_MS.length - 1)]! }
    },
    clear() {
      last = null
      failures = 0
    },
  }
}

type Room = { presses: Allowance; way: Hold; places: Map<string, Hold> }

function createGuestPace({ presses, way, places }: Room, place: string): GuestPace {
  const own = (): Hold | undefined => places.get(place)
  return {
    held(pressed = false) {
      if (!pressed && isOffline()) return 'relay_unreachable'
      const now = Date.now()
      const failure = own()?.last(now) ?? way.last(now)
      return pressed && failure !== null && presses.take() ? null : failure
    },
    heldMs() {
      const now = Date.now()
      return Math.max(own()?.leftMs(now) ?? 0, way.leftMs(now))
    },
    failed(failure, wasPaired, ofPlace = false) {
      if (!ofPlace && (failure === 'relay_unreachable' || failure === 'sharer_offline')) return way.failed(failure, wasPaired)
      const hold = own() ?? createHold()
      places.set(place, hold)
      hold.failed(failure, wasPaired)
    },
    stood() {
      way.clear()
      places.delete(place)
    },
  }
}

export function createDialBudget(random: () => number = Math.random): DialBudget {
  const rooms = new Map<string, Room>()
  return {
    control: createControlPace(random),
    background: createAllowance(6, 2 * MINUTE),
    guest(room, place) {
      let kept = rooms.get(room)
      if (!kept) rooms.set(room, (kept = { presses: createPresses(), way: createHold(), places: new Map() }))
      return createGuestPace(kept, place)
    },
  }
}
