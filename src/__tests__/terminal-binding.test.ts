/**
 * The topic → emulator glue, the input batcher, the size claim of a view
 * among several, and the queries a view leaves to the runtime (F-31). The
 * glue runs without xterm.js; the query hooks run on a real headless emulator.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/headless'

import {
  answerQueriesUnless,
  INPUT_FLUSH_FALLBACK_MS,
  InputBatcher,
  ReplayGate,
  ConsoleSizer,
  SizeClaim,
  applyTerminalTopicEvent,
  scheduleInputFlush,
  splitForWire,
  type MirroredTerminal,
} from '@/browser/webview/terminal/xtermBinding'

function emulator() {
  return { reset: vi.fn(), write: vi.fn() }
}

const snapshot = (over: Partial<Record<string, unknown>> = {}) => ({
  form: 'snapshot' as const,
  payload: { cols: 100, rows: 30, title: 'pwsh', state: { kind: 'running' }, scrollback: 'hello\r\n', ...over },
})

describe('applyTerminalTopicEvent', () => {
  it('a snapshot resets the screen, replays the scrollback and mirrors the record', () => {
    const em = emulator()
    const mirror = applyTerminalTopicEvent(em, null, snapshot())
    expect(em.reset).toHaveBeenCalledTimes(1)
    expect(em.write).toHaveBeenCalledWith('hello\r\n')
    expect(mirror).toEqual({ cols: 100, rows: 30, title: 'pwsh', state: { kind: 'running' } })
  })

  it('an empty scrollback writes nothing; a malformed snapshot changes nothing', () => {
    const em = emulator()
    applyTerminalTopicEvent(em, null, snapshot({ scrollback: '' }))
    expect(em.write).not.toHaveBeenCalled()
    const before: MirroredTerminal = { cols: 1, rows: 1, title: 'x', state: { kind: 'starting' } }
    expect(applyTerminalTopicEvent(em, before, { form: 'snapshot', payload: { cols: 'wide' } })).toBe(before)
    expect(em.reset).toHaveBeenCalledTimes(1)
  })

  it('output is written; resize, title and state update the mirror; unknown deltas are ignored', () => {
    const em = emulator()
    const base = applyTerminalTopicEvent(em, null, snapshot())
    expect(applyTerminalTopicEvent(em, base, { form: 'delta', type: 'output', payload: { data: 'ab' } })).toBe(base)
    expect(em.write).toHaveBeenLastCalledWith('ab')
    const resized = applyTerminalTopicEvent(em, base, { form: 'delta', type: 'resize', payload: { cols: 80, rows: 24 } })
    expect(resized).toEqual({ ...base, cols: 80, rows: 24 })
    expect(applyTerminalTopicEvent(em, resized, { form: 'delta', type: 'resize', payload: { cols: 80, rows: 24 } })).toBe(resized)
    const titled = applyTerminalTopicEvent(em, resized, { form: 'delta', type: 'title', payload: { title: 'vim' } })
    expect(titled?.title).toBe('vim')
    const exited = applyTerminalTopicEvent(em, titled, { form: 'delta', type: 'state', payload: { state: { kind: 'exited', exitCode: 1 } } })
    expect(exited?.state).toEqual({ kind: 'exited', exitCode: 1 })
    expect(applyTerminalTopicEvent(em, exited, { form: 'delta', type: 'bell', payload: {} })).toBe(exited)
    expect(em.write).toHaveBeenCalledTimes(2)
  })

  it('a restart (exited → starting) clears the screen; a repeated starting does not', () => {
    const em = emulator()
    const base = applyTerminalTopicEvent(em, null, snapshot({ state: { kind: 'exited', exitCode: 0 } }))
    expect(em.reset).toHaveBeenCalledTimes(1)
    const starting = applyTerminalTopicEvent(em, base, { form: 'delta', type: 'state', payload: { state: { kind: 'starting' } } })
    expect(starting?.state).toEqual({ kind: 'starting' })
    expect(em.reset).toHaveBeenCalledTimes(2)
    applyTerminalTopicEvent(em, starting, { form: 'delta', type: 'state', payload: { state: { kind: 'starting' } } })
    expect(em.reset).toHaveBeenCalledTimes(2)
    const running = applyTerminalTopicEvent(em, starting, { form: 'delta', type: 'state', payload: { state: { kind: 'running' } } })
    expect(running?.state).toEqual({ kind: 'running' })
    expect(em.reset).toHaveBeenCalledTimes(2)
  })
})

/**
 * An emulator that answers a device-attributes query found in written text
 * at once and reports the text parsed only later, as a real one does.
 */
function answeringEmulator(onData: (data: string) => void) {
  const parsed: Array<() => void> = []
  return {
    parsed,
    reset: vi.fn(),
    write: vi.fn((data: string, done?: () => void) => {
      if (data.includes('[c')) onData('[?1;2c')
      if (done) parsed.push(done)
    }),
  }
}

describe('ReplayGate', () => {
  it("holds back the emulator's answers to queries in a replayed scrollback until it is parsed", () => {
    const gate = new ReplayGate()
    const sent: string[] = []
    const em = answeringEmulator(data => {
      if (gate.admits(data)) sent.push(data)
    })
    applyTerminalTopicEvent(em, null, snapshot({ scrollback: 'PS> [c' }), gate)
    expect(sent).toEqual([])
    expect(gate.replaying).toBe(true)
    // Typed text still passes during the replay; key sequences wait for its end.
    expect(gate.admits('ls')).toBe(true)
    expect(gate.admits('[A')).toBe(false)
    em.parsed.forEach(done => done())
    expect(gate.replaying).toBe(false)
    // A query in live output is answered.
    applyTerminalTopicEvent(em, null, { form: 'delta', type: 'output', payload: { data: '[c' } }, gate)
    expect(sent).toEqual(['[?1;2c'])
  })

  it('stays closed until every replay has ended; ending one twice counts once', () => {
    const gate = new ReplayGate()
    const first = gate.begin()
    const second = gate.begin()
    first()
    first()
    expect(gate.replaying).toBe(true)
    second()
    expect(gate.replaying).toBe(false)
  })

  it('an empty scrollback opens no replay', () => {
    const gate = new ReplayGate()
    applyTerminalTopicEvent(emulator(), null, snapshot({ scrollback: '' }), gate)
    expect(gate.replaying).toBe(false)
  })
})

describe('splitForWire', () => {
  it('one piece when it fits, none for the empty string', () => {
    expect(splitForWire('abc', 10)).toEqual(['abc'])
    expect(splitForWire('', 10)).toEqual([])
  })

  it('splits on UTF-8 byte size without cutting a character', () => {
    // '€' is three bytes: six of them are 18 bytes, a cap of 7 fits two per piece.
    expect(splitForWire('€€€€€€', 7)).toEqual(['€€', '€€', '€€'])
    // An astral character (four bytes) is never split across a surrogate pair.
    expect(splitForWire('a😀b', 4)).toEqual(['a', '😀', 'b'])
  })
})

describe('InputBatcher', () => {
  it('collects pushes into one send per tick, in wire-sized pieces', () => {
    const send = vi.fn()
    let tick: (() => void) | null = null
    const batcher = new InputBatcher(send, flush => {
      tick = flush
    })
    batcher.push('a')
    batcher.push('b')
    expect(send).not.toHaveBeenCalled()
    tick!()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('ab')
    tick = null
    batcher.push('c')
    expect(tick).not.toBeNull()
    batcher.dispose()
    tick!()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('an escape sequence is sent at once, with what was pending before it', () => {
    const send = vi.fn()
    let tick: (() => void) | null = null
    const batcher = new InputBatcher(send, flush => {
      tick = flush
    })
    batcher.push('a')
    expect(send).not.toHaveBeenCalled()
    batcher.push('\u001b[2;9R')
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('a\u001b[2;9R')
    // The tick that was pending finds nothing left.
    tick!()
    expect(send).toHaveBeenCalledTimes(1)
    batcher.push('\u001b[A')
    expect(send).toHaveBeenLastCalledWith('\u001b[A')
  })

  describe('the default tick', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })

    it('flushes on the animation frame when one comes', () => {
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
      const flush = vi.fn()
      scheduleInputFlush(flush)
      expect(flush).not.toHaveBeenCalled()
      frames.forEach(cb => cb(16))
      expect(flush).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(INPUT_FLUSH_FALLBACK_MS * 2)
      expect(flush).toHaveBeenCalledTimes(1)
    })

    it('flushes on the timer when no frame comes, once', () => {
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
      const flush = vi.fn()
      scheduleInputFlush(flush)
      vi.advanceTimersByTime(INPUT_FLUSH_FALLBACK_MS - 1)
      expect(flush).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(flush).toHaveBeenCalledTimes(1)
      // A frame that arrives late does not flush again.
      frames.forEach(cb => cb(5000))
      expect(flush).toHaveBeenCalledTimes(1)
    })

    it('a batcher on the default tick sends its input without any frame', () => {
      vi.stubGlobal('requestAnimationFrame', () => 0)
      const send = vi.fn()
      const batcher = new InputBatcher(send)
      batcher.push('ls')
      batcher.push('\r')
      vi.advanceTimersByTime(INPUT_FLUSH_FALLBACK_MS)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith('ls\r')
    })
  })
})

describe('SizeClaim', () => {
  const wide = { cols: 120, rows: 30 }
  const narrow = { cols: 40, rows: 20 }

  it('asks for its own size once, and again only when it changes', () => {
    const claim = new SizeClaim()
    expect(claim.hasAsked).toBe(false)
    expect(claim.wants(wide)).toBe(true)
    claim.landed()
    expect(claim.hasAsked).toBe(true)
    expect(claim.wants(wide)).toBe(false)
    expect(claim.wants({ cols: 121, rows: 30 })).toBe(true)
  })

  it('a console at another size displaces the view: it asks for nothing until the person acts in it', () => {
    const claim = new SizeClaim()
    claim.wants(wide)
    claim.landed()
    expect(claim.consoleAt(wide)).toBe(false)
    expect(claim.consoleAt(narrow)).toBe(true)
    expect(claim.displaced).toBe(true)
    // Its own box changing, or the console moving again, asks for nothing.
    expect(claim.wants(wide)).toBe(false)
    expect(claim.wants({ cols: 130, rows: 40 })).toBe(false)
    expect(claim.consoleAt({ cols: 50, rows: 20 })).toBe(true)

    expect(claim.reclaim()).toBe(true)
    expect(claim.displaced).toBe(false)
    expect(claim.wants(wide)).toBe(true)
    // Acting in a view that already has the console is nothing to do.
    expect(claim.reclaim()).toBe(false)
  })

  it('a console that comes back to the size the view asked for is its own again', () => {
    const claim = new SizeClaim()
    claim.wants(wide)
    claim.landed()
    claim.consoleAt(narrow)
    expect(claim.consoleAt(wide)).toBe(false)
    expect(claim.displaced).toBe(false)
  })

  it('before the view has asked for any size, no console size displaces it', () => {
    const claim = new SizeClaim()
    expect(claim.consoleAt(narrow)).toBe(false)
    expect(claim.wants(wide)).toBe(true)
  })

  it("an ask that failed was never asked: the console's size is not another view's, and the view asks again", () => {
    const claim = new SizeClaim()
    expect(claim.wants(wide)).toBe(true)
    claim.failed(wide)
    expect(claim.hasAsked).toBe(false)
    expect(claim.consoleAt(narrow)).toBe(false)
    expect(claim.wants(wide)).toBe(true)
    // An older ask failing does not undo a newer one.
    expect(claim.wants({ cols: 110, rows: 30 })).toBe(true)
    claim.failed(wide)
    expect(claim.hasAsked).toBe(true)
    expect(claim.wants({ cols: 110, rows: 30 })).toBe(false)
  })

  it("while its own ask is on the way, the console's old size says nothing; once it landed, the console's size decides", () => {
    const claim = new SizeClaim()
    expect(claim.wants(wide)).toBe(true)
    // The snapshot taken before the ask was applied still carries the old size.
    expect(claim.consoleAt({ cols: 80, rows: 24 })).toBe(false)
    claim.landed()
    expect(claim.consoleAt(wide)).toBe(false)

    // Another view asked while a second ask of this one was on its way, and won.
    expect(claim.wants({ cols: 110, rows: 30 })).toBe(true)
    expect(claim.consoleAt(narrow)).toBe(false)
    claim.landed()
    expect(claim.consoleAt(narrow)).toBe(true)
  })
})

describe('ConsoleSizer', () => {
  type Size = { cols: number; rows: number }

  /** Views on one console behind a fake runtime: asks are applied in order, each change told to every view before the ask is answered. */
  function sharedConsole(initial: Size) {
    let size = initial
    const views: Array<{ sizer: ConsoleSizer; shown: Size[] }> = []
    const queue: Array<{ size: Size; answered: () => void }> = []
    const asks: string[] = []
    const view = (name: string, box: { own: Size | null }) => {
      const shown: Size[] = []
      const sizer = new ConsoleSizer({
        fitOwn: () => box.own,
        show: next => shown.push(next),
        ask: next =>
          new Promise<void>(resolve => {
            asks.push(`${name}:${next.cols}x${next.rows}`)
            queue.push({ size: next, answered: resolve })
          }),
      })
      views.push({ sizer, shown })
      return { sizer, shown, box }
    }
    /** The runtime works through what was asked, and whatever the views ask in return. */
    const drain = async (limit = 20): Promise<void> => {
      for (let i = 0; queue.length > 0; i += 1) {
        if (i >= limit) throw new Error('the views keep resizing the console')
        const next = queue.shift()!
        if (next.size.cols !== size.cols || next.size.rows !== size.rows) {
          size = next.size
          for (const each of views) each.sizer.consoleAt(size)
        }
        next.answered()
        await Promise.resolve()
        await Promise.resolve()
      }
    }
    return { view, drain, asks, size: () => size }
  }

  const wide = { cols: 120, rows: 30 }
  const narrow = { cols: 40, rows: 20 }

  it('a lone view sizes the console to its box, and again when the box changes', async () => {
    const shared = sharedConsole({ cols: 80, rows: 24 })
    const a = shared.view('a', { own: wide })
    a.sizer.consoleAt({ cols: 80, rows: 24 })
    a.sizer.fit()
    await shared.drain()
    expect(shared.size()).toEqual(wide)
    a.box.own = { cols: 100, rows: 30 }
    a.sizer.fit()
    a.sizer.fit()
    await shared.drain()
    expect(shared.asks).toEqual(['a:120x30', 'a:100x30'])
    expect(a.sizer.displaced).toBe(false)
  })

  it('a second view takes the console; the first shows that size and asks for nothing until the person acts in it', async () => {
    const shared = sharedConsole({ cols: 80, rows: 24 })
    const a = shared.view('a', { own: wide })
    a.sizer.fit()
    await shared.drain()

    const b = shared.view('b', { own: narrow })
    b.sizer.consoleAt(shared.size())
    b.sizer.fit()
    await shared.drain()
    expect(shared.size()).toEqual(narrow)
    expect(a.sizer.displaced).toBe(true)
    expect(a.shown.at(-1)).toEqual(narrow)
    expect(b.sizer.displaced).toBe(false)

    // The first view's box changing is not the person acting in it.
    a.box.own = { cols: 130, rows: 30 }
    a.sizer.fit()
    await shared.drain()
    expect(shared.size()).toEqual(narrow)

    a.sizer.acted()
    await shared.drain()
    expect(shared.size()).toEqual({ cols: 130, rows: 30 })
    expect(a.sizer.displaced).toBe(false)
    expect(b.sizer.displaced).toBe(true)
    expect(b.shown.at(-1)).toEqual({ cols: 130, rows: 30 })
    expect(shared.asks).toEqual(['a:120x30', 'b:40x20', 'a:130x30'])
  })

  it('two views asking at the same moment settle on the later ask, with no ask in return', async () => {
    const shared = sharedConsole({ cols: 80, rows: 24 })
    const a = shared.view('a', { own: wide })
    const b = shared.view('b', { own: narrow })
    a.sizer.fit()
    b.sizer.fit()
    await shared.drain()
    expect(shared.asks).toEqual(['a:120x30', 'b:40x20'])
    expect(shared.size()).toEqual(narrow)
    expect(a.sizer.displaced).toBe(true)
    expect(a.shown.at(-1)).toEqual(narrow)
    expect(b.sizer.displaced).toBe(false)
    // Acting in the view that has the console asks for nothing.
    b.sizer.acted()
    await shared.drain()
    expect(shared.asks).toHaveLength(2)
  })

  it('a view whose box cannot be measured yet shows the console as it is and asks for nothing', async () => {
    const shared = sharedConsole(wide)
    const hidden = shared.view('hidden', { own: null })
    hidden.sizer.fit()
    hidden.sizer.consoleAt(wide)
    await shared.drain()
    expect(shared.asks).toEqual([])
    expect(hidden.shown).toEqual([wide])
    // Laid out, it takes the console.
    hidden.box.own = narrow
    hidden.sizer.fit()
    await shared.drain()
    expect(shared.size()).toEqual(narrow)
  })

  it('a displaced view that is out of sight stays displaced when the person uses the page', async () => {
    const shared = sharedConsole({ cols: 80, rows: 24 })
    const a = shared.view('a', { own: wide })
    const b = shared.view('b', { own: narrow })
    a.sizer.fit()
    await shared.drain()
    b.sizer.fit()
    await shared.drain()
    expect(a.sizer.displaced).toBe(true)
    // Its pane is hidden: it cannot be measured, so it is not the view in use.
    a.box.own = null
    a.sizer.acted()
    await shared.drain()
    expect(a.sizer.displaced).toBe(true)
    expect(shared.size()).toEqual(narrow)
    // In sight again, the person's next key or press takes the console back.
    a.box.own = wide
    a.sizer.acted()
    await shared.drain()
    expect(a.sizer.displaced).toBe(false)
    expect(shared.size()).toEqual(wide)
  })

  it('an ask that fails is not taken for another view: the view shows the console and asks again when it next fits', async () => {
    const shown: Size[] = []
    const asks: Size[] = []
    let up = false
    const sizer = new ConsoleSizer({
      fitOwn: () => wide,
      show: size => shown.push(size),
      ask: size => {
        asks.push(size)
        return up ? Promise.resolve() : Promise.reject(new Error('reconnecting'))
      },
    })
    sizer.consoleAt(narrow)
    await Promise.resolve()
    await Promise.resolve()
    // The link was down: one ask, no retry on its own, and the console's size on show.
    expect(asks).toEqual([wide])
    expect(sizer.displaced).toBe(false)
    expect(shown.at(-1)).toEqual(narrow)

    // The snapshot after the link is back: the view asks for its box again and keeps it.
    up = true
    sizer.consoleAt(narrow)
    sizer.consoleAt(wide)
    await Promise.resolve()
    await Promise.resolve()
    expect(asks).toEqual([wide, wide])
    expect(sizer.displaced).toBe(false)
  })

  it('a disposed view does nothing', () => {
    const shown: Size[] = []
    const sizer = new ConsoleSizer({ fitOwn: () => wide, show: size => shown.push(size), ask: () => Promise.resolve() })
    sizer.dispose()
    sizer.fit()
    sizer.acted()
    sizer.consoleAt(narrow)
    expect(shown).toEqual([])
  })
})

describe('answerQueriesUnless', () => {
  const QUERIES = ['\x1b[c', '\x1b[>c', '\x1b[5n', '\x1b[6n', '\x1b[?6n', '\x1b[4$p', '\x1b[?25$p', '\x1bP$qm\x1b\\']
  const written = (term: Terminal, data: string): Promise<void> => new Promise(resolve => term.write(data, resolve))

  it('an emulator answers each query while it may; silent, it answers none and still draws and types', async () => {
    const view = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
    const sent: string[] = []
    view.onData(data => sent.push(data))
    let silent = false
    const undo = answerQueriesUnless(view.parser, () => silent)
    for (const query of QUERIES) await written(view, query)
    expect(sent).toHaveLength(QUERIES.length)

    // Silent: the queries are consumed, and the sequences around them still act on the screen.
    silent = true
    sent.length = 0
    await written(view, `\x1b[Htext${QUERIES.join('')}\x1b[2;5Hmore`)
    expect(sent).toEqual([])
    expect(view.buffer.active.getLine(0)!.translateToString(true)).toBe('text')
    expect(view.buffer.active.getLine(1)!.translateToString(true)).toBe('    more')
    // What the person types is not a query's answer.
    view.input('\x1b[A', true)
    expect(sent).toEqual(['\x1b[A'])

    // The answer is in the order the queries came, from the one emulator that may answer.
    silent = false
    sent.length = 0
    await written(view, '\x1b[6n\x1b[c')
    expect(sent).toEqual(['\x1b[2;9R', '\x1b[?1;2c'])

    silent = true
    undo()
    await written(view, '\x1b[6n')
    expect(sent).toHaveLength(3)
    view.dispose()
  })

  it('a silent emulator is not asked a colour, and is still told one', async () => {
    const view = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
    // Stands in for the emulator's own colour handling, which only the browser build has.
    const reached: string[] = []
    const own = [4, 10, 11, 12].map(ident =>
      view.parser.registerOscHandler(ident, data => {
        reached.push(`${ident};${data}`)
        return true
      }),
    )
    let silent = true
    const undo = answerQueriesUnless(view.parser, () => silent)
    await written(view, '\x1b]10;?\x1b\\\x1b]11;?\x07\x1b]12;?\x07\x1b]4;1;?\x07')
    expect(reached).toEqual([])
    await written(view, '\x1b]11;rgb:10/20/30\x07\x1b]4;1;rgb:ff/00/00\x07')
    expect(reached).toEqual(['11;rgb:10/20/30', '4;1;rgb:ff/00/00'])

    silent = false
    reached.length = 0
    await written(view, '\x1b]11;?\x07')
    expect(reached).toEqual(['11;?'])
    undo()
    for (const hook of own) hook.dispose()
    view.dispose()
  })
})
