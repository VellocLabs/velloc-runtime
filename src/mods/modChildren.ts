/**
 * `$.process.open` and its five companions (F-25): a child held open on both its
 * pipes, named by a token. Its output is the stream of one `process.spawn`, so
 * the hooks there see every piece; each send is raised there too. A token is good
 * for the module copy that opened it: when that copy goes, the child is killed.
 */

import type { ModDispatcher } from './ModDispatcher'
import type { ModCall } from './ModInstance'
import { fromBase64, toBase64 } from './modBytes'
import { isRecord } from './modNounKit'
import { deniable, isDenial, raiseOp } from './modRaise'
import {
  processOptionRefusal,
  processSpawnInput,
  type HeldHostChild,
  type ModProcessSpawnChunk,
  type ModProcessSpawnRequest,
  type ModProcessSpawnResult,
} from './modProcess'

/** The most bytes one `$.process.send` writes. */
export const CHILD_SEND_LIMIT = 4 * 1_048_576
/** The sends, and their bytes, that may wait for one child at once. */
export const CHILD_WAITING_SENDS = 256
export const CHILD_WAITING_BYTES = 16 * 1_048_576
/** How many pieces a hook may write of its own before the child it wraps runs. */
const PIECES_BEFORE_START = 64

const SIGNALS = ['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR1', 'SIGUSR2', 'SIGSTOP', 'SIGCONT', 'SIGWINCH'] as const
type ChildSignalName = (typeof SIGNALS)[number]

/** The child as it was started: `e.subject`. */
export type ChildSubject = { argv: readonly string[]; cwd: string }
export type ChildUse = { token: string; subject: ChildSubject }
export type ChildPiece = ModProcessSpawnChunk | { stream: 'stdout' | 'stderr'; base64: string } | { exit: ModProcessSpawnResult }

type Step = IteratorResult<ModProcessSpawnChunk, ModProcessSpawnResult | undefined>
type Output = AsyncIterator<ModProcessSpawnChunk, ModProcessSpawnResult | undefined>

/** One `process.spawn` beneath an open. A hook decides when its `next` starts
 *  the host's child, and may start another in its place. */
type Run = {
  /** The request of the newest child that runs, else as it was asked. */
  request: ModProcessSpawnRequest
  /** Every child asked of the host; none where a hook answered instead. */
  readonly links: HeldHostChild[]
  /** Those of them that came up, the newest first. */
  readonly up: HeldHostChild[]
  readonly output: Output
  /** Pulls made and not yet handed to a read, in order. */
  readonly pulled: Array<Promise<Step>>
  hasEnded: boolean
  hasClosedInput: boolean
}

type Held = {
  readonly token: string
  /** Names the child on `process.spawn`; opens nothing. */
  readonly child: string
  readonly plugin: string
  readonly seat: string | undefined
  readonly subject: ChildSubject
  readonly run: Run
  waitingSends: number
  waitingBytes: number
  writes: Promise<unknown>
  reads: Promise<unknown>
  /** Takes run one after another, so two never share a piece. */
  takes: Promise<unknown>
}

/** What a call on a child needs of the noun layer. */
export type ChildCall = {
  call: ModCall
  dispatcher: ModDispatcher
  /** Starts the host's child; absent where the session cannot hold one. */
  hold: ((request: ModProcessSpawnRequest) => HeldHostChild) | undefined
  cwd: string
}

function refusal(name: string, message: string): Error {
  return Object.assign(new Error(message), { name })
}

function lossyText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

/** The bytes a `text` and the `base64` beside it stand for: the `base64` while
 *  it still reads as the text, else the text's own. */
function bytesOf(text: string, base64: unknown, what: string): Uint8Array {
  if (base64 !== undefined) {
    const bytes = fromBase64(base64, `${what}: base64`, CHILD_SEND_LIMIT)
    if (lossyText(bytes) === text) return bytes
  }
  return new TextEncoder().encode(text)
}

function argsOf(call: ModCall, method: string): Record<string, unknown> {
  const args = call.args[0]
  if (!isRecord(args) || typeof args.token !== 'string') throw new TypeError(`$.process.${method}: token must be what $.process.open answered`)
  return args
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Takes nothing but void back. */
const isVoid = (value: unknown): boolean => value === undefined || value === null

/** The children one session's modules hold open. */
export class HeldChildren {
  private readonly held = new Map<string, Held>()
  /** How often each seat's children were taken: an open that straddles one is refused. */
  private readonly takings = new Map<string | undefined, number>()
  private isDisposed = false

  /** The module copy in `seat` is gone: its children are killed. */
  closeSeat(seat: string): void {
    this.takings.set(seat, (this.takings.get(seat) ?? 0) + 1)
    for (const held of [...this.held.values()]) if (held.seat === seat) this.end(held)
  }

  dispose(): void {
    this.isDisposed = true
    for (const held of [...this.held.values()]) this.end(held)
  }

  async open(context: ChildCall): Promise<{ token: string }> {
    const { call } = context
    const taking = this.takings.get(call.seat)
    const child = `child-${crypto.randomUUID()}`
    const request = openInput(call.args[0])
    let run: Run | undefined
    let isOver = false
    try {
      await raiseOp(context, 'process.open', request, async arrived => {
        if (isOver) throw refusal('AbortError', '$.process.open: the call is over')
        if (run) throw refusal('InvalidStateError', 'process.open: next starts one child; it already did')
        const mine = this.begin(openInput(arrived), child, context)
        run = mine.run
        try {
          await mine.isUp
        } catch (error) {
          stop(mine.run)
          run = undefined
          throw error
        }
        return {}
      }, isRecord)
    } catch (error) {
      if (run) stop(run)
      throw error
    } finally {
      isOver = true
    }
    // A hook answered in the child's place: one that ended before it wrote.
    run ??= {
      request,
      links: [],
      up: [],
      output: { next: async () => ({ done: true as const, value: { code: null, signal: null } }) },
      pulled: [],
      hasEnded: false,
      hasClosedInput: false,
    }
    const held: Held = {
      token: crypto.randomUUID(),
      child,
      plugin: call.plugin,
      seat: call.seat,
      subject: Object.freeze({ argv: run.request.argv, cwd: run.request.cwd ?? context.cwd }),
      run,
      waitingSends: 0,
      waitingBytes: 0,
      writes: Promise.resolve(),
      reads: Promise.resolve(),
      takes: Promise.resolve(),
    }
    this.held.set(held.token, held)
    if (this.isDisposed || call.signal?.aborted || this.takings.get(call.seat) !== taking) {
      this.end(held)
      throw refusal('AbortError', '$.process.open: the call was abandoned; the child was stopped')
    }
    return { token: held.token }
  }

  /** Raise `process.spawn` for the child. `isUp` settles once it runs, or a
   *  hook has answered for it. */
  private begin(request: ModProcessSpawnRequest, child: string, { call, dispatcher, hold }: ChildCall): { run: Run; isUp: Promise<void> } {
    let markUp!: () => void
    const up = new Promise<true>(resolve => {
      markUp = () => resolve(true)
    })
    const output: Output = deniable(dispatcher.dispatchStream<ModProcessSpawnChunk, ModProcessSpawnResult>(
      'process.spawn',
      { ...request, child },
      arrived => {
        const { child: named, ...rest } = isRecord(arrived) ? arrived : {}
        if (named !== child) throw new TypeError('process.spawn: child is pinned')
        if (rest.input !== undefined) throw new TypeError('$.process.open: takes no input; send it once the child is open')
        const asked = processSpawnInput([rest])
        const refused = processOptionRefusal('$.process.open', asked)
        if (refused !== null) throw refusal('NotSupportedError', refused)
        if (!hold) throw refusal('NotSupportedError', '$.process.open is not available: this session cannot start a child')
        if (run.hasEnded) throw refusal('AbortError', '$.process.open: the child was closed')
        const link = hold(asked)
        run.links.push(link)
        const isUp = (): void => {
          run.request = asked
          run.up.unshift(link)
          if (run.hasClosedInput) void link.closeStdin()
          markUp()
        }
        void link.started.then(isUp, () => undefined)
        return link.pieces
      },
      {
        context: call.context,
        scope: call.scope,
        budgetPer: 'pull',
        accepts: value => isDenial(value) || (isRecord(value) && 'code' in value && 'signal' in value),
      },
    ))
    const run: Run = { request, links: [], up: [], output, pulled: [], hasEnded: false, hasClosedInput: false }
    // The first pull is what starts the child; each answer waits for a read.
    const pullUntilUp = async (): Promise<void> => {
      for (let pulls = 0; pulls < PIECES_BEFORE_START; pulls += 1) {
        const pulled = output.next()
        pulled.catch(() => undefined)
        run.pulled.push(pulled)
        if (await Promise.race([up, pulled.then(step => step.done === true)])) return
      }
    }
    return { run, isUp: pullUntilUp() }
  }

  private find(token: unknown, call: ModCall, method: string): Held {
    const held = typeof token === 'string' ? this.held.get(token) : undefined
    if (!held || held.plugin !== call.plugin || held.seat !== call.seat) {
      throw refusal('NotFoundError', `$.process.${method}: no child is held under that token (it exited, was closed, or another module opened it)`)
    }
    return held
  }

  /** The token is spent, and the child killed if it still runs. */
  private end(held: Held): void {
    this.held.delete(held.token)
    stop(held.run)
  }

  /** `e`'s token and subject as they reached core are the call's own. */
  private pinned(held: Held, arrived: unknown, event: string): Record<string, unknown> {
    if (!isRecord(arrived) || arrived.token !== held.token || !sameJson(arrived.subject, held.subject)) {
      throw new TypeError(`${event}: token and subject are pinned`)
    }
    return arrived
  }

  /** Run `work` behind the sends and the end asked for before it. */
  private queued<T>(held: Held, bytes: number, work: () => Promise<T>): Promise<T> {
    if (held.waitingSends >= CHILD_WAITING_SENDS || held.waitingBytes + bytes > CHILD_WAITING_BYTES) {
      return Promise.reject(refusal('QuotaExceededError', '$.process.send: too much is waiting for this child; wait for earlier sends'))
    }
    held.waitingSends += 1
    held.waitingBytes += bytes
    const done = held.writes.then(work).finally(() => {
      held.waitingSends -= 1
      held.waitingBytes -= bytes
    })
    held.writes = done.catch(() => undefined)
    return done
  }

  async send(context: ChildCall): Promise<void> {
    const args = argsOf(context.call, 'send')
    const held = this.find(args.token, context.call, 'send')
    if ((args.text === undefined) === (args.base64 === undefined)) throw new TypeError('$.process.send: give text or base64')
    if (args.text !== undefined && typeof args.text !== 'string') throw new TypeError('$.process.send: text must be a string')
    const isText = typeof args.text === 'string'
    const bytes = isText ? new TextEncoder().encode(args.text as string) : fromBase64(args.base64, '$.process.send: base64', CHILD_SEND_LIMIT)
    checkSendSize(bytes)
    const e = {
      token: held.token,
      subject: held.subject,
      text: isText ? (args.text as string) : lossyText(bytes),
      ...(isText ? {} : { base64: args.base64 as string }),
    }
    await this.queued(held, bytes.length, () =>
      raiseOp(context, 'process.send', e, async arrived => {
        const { text, base64 } = this.pinned(held, arrived, 'process.send')
        if (typeof text !== 'string') throw new TypeError('process.send: text must be a string')
        await this.write(held, bytesOf(text, base64, 'process.send'), context)
      }, isVoid),
    )
  }

  /** Put `bytes` on the child's input, past the hooks on `process.spawn`. */
  private async write(held: Held, bytes: Uint8Array, { call, dispatcher }: ChildCall): Promise<void> {
    const put = async (data: Uint8Array): Promise<void> => {
      checkSendSize(data)
      if (held.run.hasClosedInput) throw refusal('InvalidStateError', "$.process.send: the child's input is closed")
      if (!(await reach(held, link => link.write(data)))) {
        throw refusal('InvalidStateError', '$.process.send: the child has ended')
      }
    }
    if (!dispatcher.hasHooksFor('process.spawn')) return put(bytes)
    const input = lossyText(bytes)
    const isExact = toBase64(new TextEncoder().encode(input)) === toBase64(bytes)
    const fixed = { ...held.run.request, child: held.child }
    const stream = deniable(dispatcher.dispatchStream<never, ModProcessSpawnResult>(
      'process.spawn',
      { ...fixed, input, ...(isExact ? {} : { base64: toBase64(bytes) }) },
      async function* (arrived) {
        const { input: said, base64, ...rest } = isRecord(arrived) ? arrived : {}
        if (typeof said !== 'string' || !sameFields(rest, fixed)) {
          throw new TypeError('process.spawn: a hook may change only the input and base64 of a send')
        }
        await put(bytesOf(said, base64, 'process.spawn'))
        return { code: null, signal: null }
      },
      { context: call.context, scope: call.scope, budgetPer: 'pull', accepts: isRecord, ...(call.signal ? { signal: call.signal } : {}) },
    ))
    while ((await stream.next()).done !== true);
  }

  async endInput(context: ChildCall): Promise<void> {
    const held = this.find(argsOf(context.call, 'end').token, context.call, 'end')
    await this.queued(held, 0, () =>
      raiseOp(context, 'process.end', { token: held.token, subject: held.subject }, async arrived => {
        this.pinned(held, arrived, 'process.end')
        if (held.run.hasClosedInput || held.run.hasEnded) return
        held.run.hasClosedInput = true
        await Promise.all(held.run.up.map(link => link.closeStdin()))
      }, isVoid),
    )
  }

  async read(context: ChildCall): Promise<ChildPiece> {
    const args = argsOf(context.call, 'read')
    const held = this.find(args.token, context.call, 'read')
    const as = args.as ?? 'text'
    if (as !== 'text' && as !== 'bytes') throw new TypeError('$.process.read: as is "text" or "bytes"')
    const done = held.reads.then(async () => {
      // A `next` its hook gave up on takes no piece from the read after this one.
      const over = new AbortController()
      const given = context.call.signal
      const signal = given ? AbortSignal.any([given, over.signal]) : over.signal
      try {
        return await raiseOp(context, 'process.read', { token: held.token, subject: held.subject, as }, async arrived => {
          const { as: wanted } = this.pinned(held, arrived, 'process.read')
          const taken = held.takes.then(() => this.take(held, wanted === 'bytes', signal))
          held.takes = taken.catch(() => undefined)
          return taken
        }, value => isRecord(value) && (isRecord(value.exit) || typeof value.stream === 'string'))
      } finally {
        over.abort()
      }
    })
    held.reads = done.catch(() => undefined)
    return (await done) as ChildPiece
  }

  /** The next piece, or the exit, which spends the token. A wait cut by
   *  `signal` leaves the piece for the next read. */
  private async take(held: Held, asBytes: boolean, signal: AbortSignal | undefined): Promise<ChildPiece> {
    for (;;) {
      if (held.run.hasEnded) throw refusal('NotFoundError', '$.process.read: the child was closed')
      const { run } = held
      if (run.pulled.length === 0) run.pulled.push(run.output.next())
      const pulled = run.pulled[0]!
      let step: Step
      try {
        step = await unlessAborted(pulled, signal)
      } catch (error) {
        if (!signal?.aborted) this.end(held)
        throw error
      }
      run.pulled.shift()
      if (step.done) {
        const wasClosed = run.hasEnded || !step.value
        this.end(held)
        if (wasClosed) throw refusal('NotFoundError', '$.process.read: the child was closed')
        return { exit: { code: step.value!.code, signal: step.value!.signal } }
      }
      const { stream, text, base64 } = step.value
      // Half a character alone reads as no text; the rest of it follows.
      if (!asBytes && text === '') continue
      if (!asBytes) return { stream, text }
      const isWhole = base64 !== undefined && run.links.some(link => link.isPieceOf(text, base64))
      return { stream, base64: isWhole ? base64! : toBase64(new TextEncoder().encode(text)) }
    }
  }

  async signal(context: ChildCall): Promise<void> {
    const args = argsOf(context.call, 'signal')
    const held = this.find(args.token, context.call, 'signal')
    if (!(SIGNALS as readonly unknown[]).includes(args.signal)) throw new TypeError(`$.process.signal: signal is one of ${SIGNALS.join(', ')}`)
    const to = args.to ?? 'child'
    if (to !== 'child' && to !== 'group') throw new TypeError('$.process.signal: to is "child" or "group"')
    await raiseOp(context, 'process.signal', { token: held.token, subject: held.subject, signal: args.signal as ChildSignalName, to }, async arrived => {
      const { signal, to: target } = this.pinned(held, arrived, 'process.signal')
      if ((signal !== 'SIGTERM' && signal !== 'SIGKILL') || target === 'group') {
        throw refusal('NotSupportedError', '$.process.signal: this host ends a child whole; send SIGTERM or SIGKILL to the child')
      }
      if (!(await reach(held, link => link.kill()))) throw refusal('InvalidStateError', '$.process.signal: the child has ended')
    }, isVoid)
  }

  async close(context: ChildCall): Promise<void> {
    const held = this.find(argsOf(context.call, 'close').token, context.call, 'close')
    await raiseOp(context, 'process.close', { token: held.token, subject: held.subject }, async arrived => {
      this.pinned(held, arrived, 'process.close')
      this.end(held)
    }, isVoid)
  }
}

function checkSendSize(bytes: Uint8Array): void {
  if (bytes.length > CHILD_SEND_LIMIT) throw new RangeError(`$.process.send: ${bytes.length} bytes is over the ${CHILD_SEND_LIMIT}-byte limit of one send`)
}

function sameFields(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const names = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...names].every(name => sameJson(a[name], b[name]))
}

function openInput(value: unknown): ModProcessSpawnRequest {
  if (isRecord(value) && value.input !== undefined) throw new TypeError('$.process.open: takes no input; send it once the child is open')
  return processSpawnInput([value], '$.process.open')
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      // The pull stays for the next read; its failure is that read's.
      work.catch(() => undefined)
      reject(refusal('AbortError', '$.process.read: the wait was abandoned'))
    }
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** Kill what `run` started. A child still starting is killed once it is up. */
function stop(run: Run): void {
  run.hasEnded = true
  for (const link of run.links) void Promise.resolve(link.pieces.return?.()).catch(() => undefined)
  void Promise.resolve(run.output.return?.()).catch(() => undefined)
}

/** Do `act` on the newest child that still takes it. False when none does. */
async function reach(held: Held, act: (link: HeldHostChild) => Promise<boolean>): Promise<boolean> {
  if (held.run.hasEnded) return false
  for (const link of held.run.up) if (await act(link)) return true
  return false
}

const fallback = new WeakMap<object, HeldChildren>()

/** The session's held children: its own, or ones kept for a host that brings none. */
export function heldChildrenOf(session: { children?: HeldChildren }): HeldChildren {
  if (session.children) return session.children
  let kept = fallback.get(session)
  if (!kept) {
    kept = new HeldChildren()
    fallback.set(session, kept)
  }
  return kept
}
