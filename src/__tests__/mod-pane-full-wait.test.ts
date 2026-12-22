/**
 * `$.ui.open`'s `placement: 'full'` and `wait`, `$.ui.close`'s `value`, the bar toast, the punctuation hotkey
 * and `consent` on a press (F-25): a full pane holds the window while the person asked for it and nothing asks
 * them; a waited open resolves with whose close it was and what it carried.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { isPaneCloseValue, ModPaneRegistry, PANE_CLOSE_VALUE_MAX_CHARS } from '../mods/modPanes'
import { ModUiState, type ModUiEvent } from '../mods/modUi'
import { toastArgsOf } from '../mods/modUiNouns'
import { isHotkey, validateRenderTree } from '../mods/modRenderValidate'
import { pluginPromptArgsOf } from '../mods/promptNouns'

let uniqueLoad = 0
const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

function world(modules: Record<string, string>) {
  const reports: string[] = []
  const events: ModUiEvent[] = []
  const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
  const runtime = new ModRuntime({
    modules: refs,
    readModule: async path => `export function register(on) {\n${modules[path.split('/')[2]!]}\n}\n// load ${++uniqueLoad}`,
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      return { port: channel.port1, closed: new Promise(() => {}), close: () => {} }
    },
    session: { id: () => 'sess-full', cwd: () => '/work/project' },
    // A page draws the session, so `$.ui.ask` has someone to ask.
    drawsComposer: true,
    report: line => reports.push(line),
    respawnBackoffMs: [10],
    onUiChanged: event => events.push(event),
  })
  runtimes.push(runtime)
  type Row = { id: string; isFull?: true; wantsFull?: true }
  const panes = (): Row[] => {
    const last = [...events].reverse().find(e => e.kind === 'state') as { state: { panes?: Row[] } } | undefined
    return last?.state.panes ?? []
  }
  const logged = (prefix: string): unknown[] =>
    reports.filter(line => line.includes(`: ${prefix} `)).map(line => JSON.parse(line.slice(line.indexOf(`: ${prefix} `) + prefix.length + 3)))
  return { runtime, reports, panes, logged }
}

describe("placement: 'full' — the whole window while the person asked for it", () => {
  it('an asked open takes the window; an unasked one does not earn it; leaving returns it to its seat; the person re-enters', () => {
    const panes = new ModPaneRegistry()
    panes.open('p', { id: 'board', placement: 'full' }, false)
    expect(panes.get('p', 'board')).toMatchObject({ wantsFull: true, isFull: false })
    panes.open('p', { id: 'board', placement: 'full' }, true)
    expect(panes.get('p', 'board')?.isFull).toBe(true)
    // A retitle the plugin makes on its own keeps the standing seat.
    panes.open('p', { id: 'board', title: 'Board 2', placement: 'full' }, false)
    expect(panes.get('p', 'board')?.isFull).toBe(true)
    expect(panes.leaveFull('p', 'board')).toBe(true)
    expect(panes.get('p', 'board')).toMatchObject({ isFull: false, wantsFull: true })
    expect(panes.enterFull('p', 'board')).toBe(true)
    expect(panes.get('p', 'board')?.isFull).toBe(true)
    // An open without `full` gives the seat up; the person cannot re-enter one never asked for.
    panes.open('p', { id: 'board' }, false)
    expect(panes.get('p', 'board')).toMatchObject({ isFull: false, wantsFull: false })
    expect(panes.enterFull('p', 'board')).toBe(false)
  })

  it('anything asking the person returns it, and the ask ending seats nothing full again; one pane holds the window', () => {
    const panes = new ModPaneRegistry()
    panes.open('p', { id: 'a', placement: 'full' }, true)
    panes.open('q', { id: 'b', placement: 'full' }, true)
    expect([panes.get('p', 'a')?.isFull, panes.get('q', 'b')?.isFull]).toEqual([false, true])
    panes.setAsking(true)
    expect(panes.get('q', 'b')?.isFull).toBe(false)
    // Not while something asks: neither an asked open nor the person's own re-entry.
    panes.open('q', { id: 'b', placement: 'full' }, true)
    expect(panes.enterFull('q', 'b')).toBe(false)
    expect(panes.get('q', 'b')?.isFull).toBe(false)
    panes.setAsking(false)
    expect(panes.get('q', 'b')?.isFull).toBe(false)
    expect(panes.enterFull('q', 'b')).toBe(true)
  })

  it('through the runtime: a command opens it full; the page leaving and a $.ui.ask return it to its seat', async () => {
    const { runtime, panes } = world({
      board: `
        on('command.run', { command: 'board' }, async ($) => {
          await $.ui.open({ id: 'board', placement: 'full' })
          return { text: 'opened' }
        })
        on('command.run', { command: 'ask' }, async ($) => {
          void $.ui.ask('Which?', ['One', 'Two']).catch(() => {})
          return { text: 'asked' }
        })
      `,
    })
    await runtime.ready
    await runtime.commandRun({ command: 'board', args: '' }, undefined)
    expect(panes()).toEqual([expect.objectContaining({ id: 'board', isFull: true, wantsFull: true })])
    expect(runtime.setPaneFull('board', 'board', false)).toBe(true)
    expect(panes()[0]).not.toHaveProperty('isFull')
    expect(runtime.setPaneFull('board', 'board', true)).toBe(true)
    expect(panes()[0]).toMatchObject({ isFull: true })
    await runtime.commandRun({ command: 'ask', args: '' }, undefined)
    await vi.waitFor(() => expect(panes()[0]).not.toHaveProperty('isFull'))
    // The ask is still open: the person cannot take the window back meanwhile.
    expect(runtime.setPaneFull('board', 'board', true)).toBe(false)
  })
})

describe('wait — the open resolves once the pane has closed', () => {
  const WAITER = `
    on('command.run', { command: 'pick' }, async ($) => {
      const closed = await $.ui.open({ id: 'pick', wait: true })
      await $.ui.log('closed ' + JSON.stringify(closed))
      return { text: 'done' }
    })
    on('prompt.submit', async ($, e, next) => {
      if (e.text === 'close') await $.ui.close({ id: 'pick', value: { choice: 'b', n: 2 } })
      return next(e)
    })
  `
  const opened = async (runtime: ModRuntime): Promise<void> => {
    for (let i = 0; i < 200 && runtime.panes.get('waiter', 'pick') === undefined; i += 1) await new Promise(r => setTimeout(r, 5))
  }

  it("resolves with the close's value and origin plugin; the person's close carries none", async () => {
    const { runtime, logged } = world({ waiter: WAITER })
    await runtime.ready
    const first = runtime.commandRun({ command: 'pick', args: '' }, undefined)
    await opened(runtime)
    expect(runtime.isBusy()).toBe(true)
    await runtime.promptSubmit('close')
    await first
    expect(logged('closed')).toEqual([{ isPlaced: true, origin: { kind: 'plugin' }, value: { choice: 'b', n: 2 } }])
    const second = runtime.commandRun({ command: 'pick', args: '' }, undefined)
    await opened(runtime)
    expect(await runtime.closePane('waiter', 'pick')).toBe(true)
    await second
    expect(logged('closed')[1]).toEqual({ isPlaced: true, origin: { kind: 'person' } })
  })

  it('an aborted turn closes the pane with origin unload', async () => {
    const { runtime, logged } = world({ waiter: WAITER })
    await runtime.ready
    const abort = new AbortController()
    const running = runtime.commandRun({ command: 'pick', args: '' }, undefined, abort.signal).catch(() => undefined)
    await opened(runtime)
    abort.abort()
    await running
    expect(runtime.panes.get('waiter', 'pick')).toBeUndefined()
    await vi.waitFor(() => expect(logged('closed')).toEqual([{ isPlaced: true, origin: { kind: 'unload' } }]))
  })

  it('the registry answers a waited open with unload when its plugin goes, and with the value when it closes', async () => {
    const panes = new ModPaneRegistry()
    panes.open('p', { id: 'a' })
    panes.open('p', { id: 'b' })
    const a = panes.waitClose('p', 'a')
    const b = panes.waitClose('p', 'b')
    panes.close('p', 'a', 'plugin', ['x'])
    panes.clearPlugin('p')
    await expect(a).resolves.toEqual({ isPlaced: true, origin: { kind: 'plugin' }, value: ['x'] })
    await expect(b).resolves.toEqual({ isPlaced: true, origin: { kind: 'unload' } })
  })

  it('where no surface places panes it answers { isPlaced: false, reason } at once and opens none', async () => {
    const { runtime, logged } = world({
      shy: `
        on('turn.start', async ($, e, next) => {
          await $.ui.log('opened ' + JSON.stringify(await $.ui.open({ id: 'pick', wait: true })))
          return next(e)
        })
      `,
    })
    await runtime.ready
    // The only window hides its panes: a mod's own open is placed nowhere.
    runtime.seat('c1', { kind: 'dock-hidden' })
    await runtime.turnStart({ text: 'go', turnId: 't1' })
    expect(logged('opened')).toEqual([{ isPlaced: false, reason: expect.any(String) }])
    expect(runtime.panes.get('shy', 'pick')).toBeUndefined()
  })

  it('a close value is plain JSON of at most 100000 characters, else $.ui.close refuses it', async () => {
    expect(isPaneCloseValue({ a: [1, 'x', null, true] })).toBe(true)
    expect(isPaneCloseValue('x'.repeat(PANE_CLOSE_VALUE_MAX_CHARS))).toBe(false)
    expect(isPaneCloseValue(new Date())).toBe(false)
    expect(isPaneCloseValue(Number.NaN)).toBe(false)
    const { runtime, logged } = world({
      big: `
        on('prompt.submit', async ($, e, next) => {
          await $.ui.open({ id: 'p' })
          await $.ui.log('refused ' + JSON.stringify(await $.ui.close({ id: 'p', value: 'x'.repeat(100001) }).then(() => 'no', why => why.name)))
          return next(e)
        })
      `,
    })
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logged('refused')).toEqual(['TypeError'])
    expect(runtime.panes.get('big', 'p')).toBeDefined()
  })
})

describe("$.ui.toast with place: 'bar' — one line, no plugin name", () => {
  const stateOf = (events: ModUiEvent[]) => {
    const last = [...events].reverse().find(e => e.kind === 'state') as { state: { bar?: unknown } } | undefined
    return last?.state
  }

  it('the bar carries the text alone; a toast with no place keeps the name', () => {
    vi.useFakeTimers()
    const events: ModUiEvent[] = []
    const ui = new ModUiState(event => events.push(event))
    ui.toast('lint', '3 checks failed', { place: 'bar', key: 'checks' })
    expect(stateOf(events)?.bar).toEqual({ text: '3 checks failed' })
    expect(JSON.stringify(stateOf(events))).not.toContain('lint')
    ui.toast('lint', 'saved')
    expect(events.at(-1)).toEqual({ kind: 'toast', toast: { plugin: 'lint', text: 'saved', timeoutMs: 4_000 } })
  })

  it('a blank text draws nothing and takes its key away; a line waits its turn; its stay ends it; unload clears it', () => {
    vi.useFakeTimers()
    const events: ModUiEvent[] = []
    const ui = new ModUiState(event => events.push(event))
    ui.toast('a', '   ', { place: 'bar' })
    expect(stateOf(events)).toBeUndefined()
    ui.toast('a', 'first', { place: 'bar', key: 'k', timeoutMs: 1_000 })
    ui.toast('b', 'later', { place: 'bar', priority: 'low' })
    ui.toast('c', 'sooner', { place: 'bar' })
    expect(stateOf(events)?.bar).toEqual({ text: 'first' })
    ui.toast('a', '', { place: 'bar', key: 'k' })
    // The medium line steps ahead of the low one that waited longer.
    expect(stateOf(events)?.bar).toEqual({ text: 'sooner' })
    vi.advanceTimersByTime(4_000)
    expect(stateOf(events)?.bar).toEqual({ text: 'later' })
    ui.clearPlugin('b')
    expect(stateOf(events)?.bar).toBeUndefined()
  })

  it('key and priority are refused without the bar; undefined text only removes a keyed bar line', () => {
    expect(() => toastArgsOf('x', { key: 'k' })).toThrow(TypeError)
    expect(() => toastArgsOf('x', { priority: 'low' })).toThrow(TypeError)
    expect(() => toastArgsOf('x', { place: 'stack' })).toThrow(TypeError)
    expect(() => toastArgsOf(undefined, { place: 'bar' })).toThrow(TypeError)
    expect(() => toastArgsOf(undefined, undefined)).toThrow(TypeError)
    expect(toastArgsOf(undefined, { place: 'bar', key: 'checks' })).toEqual({ place: 'bar', key: 'checks' })
    expect(toastArgsOf('x', { place: 'bar', priority: 'low', timeoutMs: 10 })).toEqual({ text: 'x', place: 'bar', priority: 'low', timeoutMs: 10 })
  })
})

describe("a Button's hotkey and a press's consent", () => {
  const press = { plugin: 'p', handle: 1 }

  it('a hotkey is one digit, lowercase letter or ASCII punctuation mark', () => {
    for (const key of ['1', 'w', '/', '?', '[', '`', '~', '!']) expect(isHotkey(key)).toBe(true)
    for (const key of ['W', ' ', 'ab', 'é', '', '\t']) expect(isHotkey(key)).toBe(false)
    expect(validateRenderTree({ type: 'Button', props: { key: 'k', label: 'Find', hotkey: '/' }, press })).toMatchObject({ ok: true })
    expect(validateRenderTree({ type: 'Button', props: { key: 'k', label: 'L', hotkey: ' ' }, press })).toMatchObject({
      ok: false,
      reason: "Button's hotkey is not one digit, lowercase letter or ASCII punctuation mark",
    })
  })

  it('no press backs a consent: a dismiss press that submits a prompt sends the plugin\'s framed turn', () => {
    expect(validateRenderTree({ type: 'Button', props: { key: 'x', label: 'Dismiss', role: 'dismiss' }, press })).toMatchObject({ ok: true })
    expect(pluginPromptArgsOf({ text: 'Run the plan.', consent: 'pressed Dismiss' })).toEqual({ text: 'Run the plan.' })
  })
})
