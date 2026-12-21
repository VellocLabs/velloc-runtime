/**
 * The glue between one `terminal/<id>` subscription and one emulator (F-31),
 * free of xterm.js so it is unit-testable: a snapshot resets the screen and
 * replays the scrollback, deltas are written or update the mirrored record;
 * the replay gate holds back answers to queries in replayed text. Also the
 * input batcher, the console sizer (which of several views the console is
 * sized for) and which view answers the console's queries.
 */
import {
  TERMINAL_WRITE_MAX_BYTES,
  isTerminalState,
  type TerminalSnapshot,
  type TerminalState,
} from '@/terminal/protocol'

/** What the binding needs from the emulator. `parsed` runs once `data` has been parsed. */
export interface EmulatorLike {
  reset(): void
  write(data: string, parsed?: () => void): void
}

const ESC = 0x1b

/**
 * Closed while a snapshot's scrollback is being parsed. The scrollback can
 * hold console queries (device attributes, cursor position) answered long
 * ago; the emulator answers them again as it replays, and those answers are
 * not input, and let through they would be typed at the shell's prompt
 * on every re-open.
 * Keystrokes still pass; only escape-led data is held back while closed.
 */
export class ReplayGate {
  private replays = 0

  /** A replay begins; the returned function ends it (once). */
  begin(): () => void {
    this.replays++
    let ended = false
    return () => {
      if (ended) return
      ended = true
      this.replays--
    }
  }

  get replaying(): boolean {
    return this.replays > 0
  }

  /** Whether `data` the emulator produced may go to the shell now. */
  admits(data: string): boolean {
    return !this.replaying || data.charCodeAt(0) !== ESC
  }
}

export type TerminalSize = { cols: number; rows: number }

const sameSize = (a: TerminalSize, b: TerminalSize): boolean => a.cols === b.cols && a.rows === b.rows

/**
 * Contract: which size one view shows and asks for, when several views share
 * a console that has one size. A view asks for its own box. While the console
 * is at another size, another view asked last and this one is displaced: it
 * shows the console's size and asks for nothing, until the person acts in it
 * again (`reclaim`). A view never answers another view's size with its own,
 * so two views cannot resize the console back and forth. While an ask of this
 * view is on its way the console's size says nothing yet; `landed` ends that,
 * and the caller reads the console's size again. An ask that `failed` was
 * never asked: the console's size is not another view's, and the view asks
 * again the next time it fits.
 */
export class SizeClaim {
  private asked: TerminalSize | null = null
  private isDisplaced = false
  private onTheWay = 0

  /** The console is sized for another view. */
  get displaced(): boolean {
    return this.isDisplaced
  }

  /** This view has asked for a size at least once since it last reclaimed. */
  get hasAsked(): boolean {
    return this.asked !== null
  }

  /** The view measured `size` for itself: whether to ask the console for it. A true answer is paired with one `landed`. */
  wants(size: TerminalSize): boolean {
    if (this.isDisplaced) return false
    if (this.asked && sameSize(this.asked, size)) return false
    this.asked = { cols: size.cols, rows: size.rows }
    this.onTheWay += 1
    return true
  }

  /** An ask was answered. */
  landed(): void {
    if (this.onTheWay > 0) this.onTheWay -= 1
  }

  /** The ask for `size` did not reach the console. */
  failed(size: TerminalSize): void {
    this.landed()
    if (this.asked && sameSize(this.asked, size)) this.asked = null
  }

  /** The console is at `size` (a snapshot or a resize delta). Returns whether this view is displaced. */
  consoleAt(size: TerminalSize): boolean {
    if (this.onTheWay > 0) return this.isDisplaced
    this.isDisplaced = this.asked !== null && !sameSize(this.asked, size)
    return this.isDisplaced
  }

  /** The person acted in this view. Returns whether it was displaced, and so must fit and ask again. */
  reclaim(): boolean {
    if (!this.isDisplaced) return false
    this.isDisplaced = false
    this.asked = null
    return true
  }
}

export type ConsoleSizerDeps = {
  /** Fit the emulator to the view's own box and return that size; null while the box cannot be measured. */
  fitOwn(): TerminalSize | null
  /** Show the emulator at `size`, the console's. */
  show(size: TerminalSize): void
  /** Ask the console for `size`; resolves once the runtime applied it, rejects when it did not. */
  ask(size: TerminalSize): Promise<unknown>
}

/**
 * One view's part in sizing a console several views share, over a
 * `SizeClaim`: `fit` when the view's box may have changed, `consoleAt` for
 * every size the topic reports, `acted` when the person uses the view's page.
 * The console's deltas up to an ask's answer arrive before that answer, so
 * the size last reported is read again once the ask landed.
 */
export class ConsoleSizer {
  private readonly claim = new SizeClaim()
  private reported: TerminalSize | null = null
  private disposed = false

  constructor(private readonly deps: ConsoleSizerDeps) {}

  /** The console is sized for another view; this one shows that size. */
  get displaced(): boolean {
    return this.claim.displaced
  }

  fit(): void {
    if (this.disposed || this.claim.displaced) return
    const own = this.deps.fitOwn()
    if (!own || !this.claim.wants(own)) return
    const landed = (): void => {
      this.claim.landed()
      if (this.reported) this.consoleAt(this.reported)
    }
    // Not asked after all: show the size the console has; the next fit asks again.
    const failed = (): void => {
      this.claim.failed(own)
      if (this.reported && !this.disposed && !this.claim.hasAsked) this.deps.show(this.reported)
    }
    void this.deps.ask(own).then(landed, failed)
  }

  consoleAt(size: TerminalSize): void {
    if (this.disposed) return
    this.reported = { cols: size.cols, rows: size.rows }
    // Another view's size, or any size before this view has measured itself, is shown as it is.
    if (this.claim.consoleAt(size) || !this.claim.hasAsked) this.deps.show(size)
    if (!this.claim.displaced) this.fit()
  }

  acted(): void {
    if (this.disposed || !this.claim.displaced) return
    // A view that cannot be measured is out of sight: not the one in use.
    if (!this.deps.fitOwn()) return
    this.claim.reclaim()
    this.fit()
  }

  dispose(): void {
    this.disposed = true
  }
}

type SequenceId = { prefix?: string; intermediates?: string; final: string }

/** The part of xterm.js's parser the binding hooks. */
export interface QueryParserLike {
  registerCsiHandler(id: SequenceId, callback: () => boolean): { dispose(): void }
  registerDcsHandler(id: SequenceId, callback: () => boolean): { dispose(): void }
  registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void }
}

/** Device attributes (primary, secondary), device status (plain, private), a mode's state (plain, private). */
const QUERY_CSI: readonly SequenceId[] = [
  { final: 'c' },
  { prefix: '>', final: 'c' },
  { final: 'n' },
  { prefix: '?', final: 'n' },
  { intermediates: '$', final: 'p' },
  { prefix: '?', intermediates: '$', final: 'p' },
]
/** A status string request. */
const QUERY_DCS: readonly SequenceId[] = [{ intermediates: '$', final: 'q' }]
/** A palette colour, the foreground, the background, the cursor: a query when a `?` stands for the colour. */
const QUERY_OSC: readonly number[] = [4, 10, 11, 12]

/**
 * Contract: an emulator answers the console's queries (device attributes,
 * cursor position, modes, colours) only while `silent()` is false. Every view
 * of a terminal parses the same output, so each would answer and the shell
 * would read one answer per view. The caller passes "this view is displaced":
 * the view the console is sized for answers, in the order the queries came,
 * and the others consume them unanswered. Returns the undo.
 */
export function answerQueriesUnless(parser: QueryParserLike, silent: () => boolean): () => void {
  const hooks = [
    ...QUERY_CSI.map(id => parser.registerCsiHandler(id, silent)),
    ...QUERY_DCS.map(id => parser.registerDcsHandler(id, silent)),
    ...QUERY_OSC.map(ident => parser.registerOscHandler(ident, data => data.includes('?') && silent())),
  ]
  return () => {
    for (const hook of hooks) hook.dispose()
  }
}

/** The terminal as the topic last described it. */
export interface MirroredTerminal {
  cols: number
  rows: number
  title: string
  state: TerminalState
}

export type TerminalTopicEventLike = {
  form: 'snapshot' | 'delta' | 'deltas'
  type?: string
  payload: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export function isTerminalSnapshot(value: unknown): value is TerminalSnapshot {
  return (
    isRecord(value) &&
    typeof value.cols === 'number' &&
    typeof value.rows === 'number' &&
    typeof value.title === 'string' &&
    typeof value.scrollback === 'string' &&
    isTerminalState(value.state)
  )
}

/**
 * Apply one topic event. Returns the mirrored record after the event (the
 * same reference when the event changed nothing of it). A snapshot's replay
 * keeps `gate` closed until the emulator has parsed it.
 */
export function applyTerminalTopicEvent(
  emulator: EmulatorLike,
  mirror: MirroredTerminal | null,
  event: TerminalTopicEventLike,
  gate?: ReplayGate,
): MirroredTerminal | null {
  if (event.form === 'snapshot') {
    if (!isTerminalSnapshot(event.payload)) return mirror
    emulator.reset()
    const scrollback = event.payload.scrollback
    if (scrollback && gate) emulator.write(scrollback, gate.begin())
    else if (scrollback) emulator.write(scrollback)
    return {
      cols: event.payload.cols,
      rows: event.payload.rows,
      title: event.payload.title,
      state: event.payload.state,
    }
  }
  const payload = event.payload
  switch (event.type) {
    case 'output':
      if (isRecord(payload) && typeof payload.data === 'string' && payload.data) {
        emulator.write(payload.data)
      }
      return mirror
    case 'resize':
      if (mirror && isRecord(payload) && typeof payload.cols === 'number' && typeof payload.rows === 'number') {
        if (payload.cols === mirror.cols && payload.rows === mirror.rows) return mirror
        return { ...mirror, cols: payload.cols, rows: payload.rows }
      }
      return mirror
    case 'title':
      if (mirror && isRecord(payload) && typeof payload.title === 'string') {
        return payload.title === mirror.title ? mirror : { ...mirror, title: payload.title }
      }
      return mirror
    case 'state':
      if (mirror && isRecord(payload) && isTerminalState(payload.state)) {
        // A restart: the runtime starts the scrollback afresh, so does the screen.
        if (payload.state.kind === 'starting' && mirror.state.kind !== 'starting') emulator.reset()
        return { ...mirror, state: payload.state }
      }
      return mirror
    default:
      return mirror
  }
}

const utf8 = new TextEncoder()

/**
 * Split `data` into pieces of at most `maxBytes` of UTF-8, never inside a
 * surrogate pair. One piece for anything that fits.
 */
export function splitForWire(data: string, maxBytes: number = TERMINAL_WRITE_MAX_BYTES): string[] {
  if (utf8.encode(data).byteLength <= maxBytes) return data ? [data] : []
  const pieces: string[] = []
  let piece = ''
  let bytes = 0
  for (const ch of data) {
    const size = utf8.encode(ch).byteLength
    if (bytes + size > maxBytes && piece) {
      pieces.push(piece)
      piece = ''
      bytes = 0
    }
    piece += ch
    bytes += size
  }
  if (piece) pieces.push(piece)
  return pieces
}

/**
 * How long a batch waits for an animation frame before a timer sends it:
 * a covered window renders no frame at all.
 */
export const INPUT_FLUSH_FALLBACK_MS = 32

/** The default batch tick: the next animation frame, or the fallback timer, whichever comes first. */
export function scheduleInputFlush(flush: () => void): void {
  let done = false
  const once = (): void => {
    if (done) return
    done = true
    flush()
  }
  const timer = setTimeout(once, INPUT_FLUSH_FALLBACK_MS)
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      clearTimeout(timer)
      once()
    })
  }
}

/**
 * Collects input and flushes it once per `schedule` tick (the default tick
 * in the view, a manual tick in tests) through `send`, in wire-sized
 * pieces. Data that begins with ESC (a key sequence, or the emulator's reply
 * to a console query such as the cursor position, which the host waits for
 * only briefly) is flushed at once. `dispose` drops anything pending.
 */
export class InputBatcher {
  private pending = ''
  private scheduled = false
  private disposed = false

  constructor(
    private readonly send: (data: string) => void,
    private readonly schedule: (flush: () => void) => void = scheduleInputFlush,
  ) {}

  push(data: string): void {
    if (this.disposed || !data) return
    this.pending += data
    if (data.charCodeAt(0) === ESC) {
      this.flush()
      return
    }
    if (this.scheduled) return
    this.scheduled = true
    this.schedule(() => this.flush())
  }

  flush(): void {
    this.scheduled = false
    if (this.disposed) return
    const data = this.pending
    this.pending = ''
    for (const piece of splitForWire(data)) this.send(piece)
  }

  dispose(): void {
    this.disposed = true
    this.pending = ''
  }
}
