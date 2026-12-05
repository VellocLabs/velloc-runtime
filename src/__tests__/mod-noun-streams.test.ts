/**
 * Plugin nouns that stream, who called a noun, and providers starting first
 * (F-25), through a real `ModRuntime` whose workers are `ModWorkerHost` on
 * MessageChannels: `next.origin` names the loop and the tool call a `$` call
 * was made in; an `async *` noun method streams to its caller, generator
 * hooks rewrite its pieces and plain hooks hear the call and the result; a
 * provider's first `session.start` finishes before its caller's; the plugin
 * row lists who uses a provider. Also `callerOrigin` and the start layers.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type * as TS from 'typescript'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import { loadTypeScript } from '../mods/modCompiler'
import { scanModuleUses } from '../mods/modScan'
import { callerOrigin, settledFrameOf } from '../mods/modTypes'
import type { ModNounHost } from '../mods/modNouns'
import type { ModHttpHost } from '../mods/modHttp'
import { HTTP_STREAM_PIECE_BYTES, httpStreamCore, modelStreamCore } from '../mods/modHeardStreams'
import { modModelHost, type ModelOneShot } from '../mods/modModel'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

let tsModule: typeof TS | undefined

function world(sources: Record<string, string>, options: { serveTimeoutMs?: number; host?: Partial<ModNounHost> } = {}) {
  const reports: string[] = []
  const modules: ModModuleRef[] = Object.keys(sources).map(path => ({
    plugin: path.split('/')[0]!,
    path,
    root: `/plugins/${path.split('/')[0]!}`,
  }))
  const runtime = new ModRuntime({
    modules,
    readModule: async path => {
      const source = sources[path]
      if (source === undefined) throw new Error('ENOENT')
      return source
    },
    scan: async (ref, source) => {
      tsModule ??= await loadTypeScript()
      return scanModuleUses(tsModule, [{ path: ref.path, text: source }])
    },
    openWorker: async (): Promise<ModWorkerHandle> => {
      const channel = new MessageChannel()
      open.push(channel.port1, channel.port2)
      installModWorkerHost(channel.port2)
      let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
      const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
        settle = resolve
      })
      return { port: channel.port1, closed, close: () => settle({ reason: 'closed' }) }
    },
    session: { id: () => 'session-1', cwd: () => '/work/project', ...options.host },
    report: line => reports.push(line),
    ...(options.serveTimeoutMs !== undefined ? { serveTimeoutMs: options.serveTimeoutMs } : {}),
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

/** `$.ticker.count({ to })` streams 1..to and returns `done`; its signal is
 *  logged when it fires. `$.ticker.once()` answers once. */
const TICKER = `
  export function register(on) {
    on('engine.create', async ($, e, next) => {
      const built = await next(e)
      return {
        ...built,
        ticker: {
          async *count(e, { signal }) {
            signal.addEventListener('abort', () => { globalThis.__tickerAborted = true })
            for (let n = 1; n <= e.to; n++) yield { n }
            return 'done'
          },
          once: () => 'once',
          aborted: () => globalThis.__tickerAborted === true,
        },
      }
    })
  }
`

describe('callerOrigin', () => {
  it('carries the loop and the tool call the handled event names, and a settled frame drops them', () => {
    const link = { plugin: 'lab', tier: 'user' as const }
    expect(callerOrigin(link, { agentId: 'a-1', tool_use_id: 'tu-1', tool: 'Read' })).toEqual({
      plugin: 'lab',
      tier: 'user',
      agentId: 'a-1',
      tool_use_id: 'tu-1',
    })
    expect(callerOrigin(link, { agentId: '', tool_use_id: 3 })).toEqual({ plugin: 'lab', tier: 'user' })
    expect(callerOrigin(link, 'text')).toEqual({ plugin: 'lab', tier: 'user' })
    const frame = settledFrameOf({ origin: callerOrigin(link, { agentId: 'a-1', tool_use_id: 'tu-1' }), depth: 2 })
    expect(frame.origin).toEqual({ plugin: 'lab', tier: 'user' })
  })
})

describe('next.origin on a noun\'s event', () => {
  it('a call made while handling a subagent\'s tool call names that loop and tool call; one from the main prompt names neither', async () => {
    const { runtime, reports } = world({
      'voice/hooks/register.js': `
        export function register(on) {
          on('engine.create', async ($, e, next) => ({ ...(await next(e)), voice: { say: (t) => 'said ' + t } }))
          on('voice.say', async ($, e, next) => {
            await $.ui.log(JSON.stringify(next.origin))
            return next(e)
          })
        }
      `,
      'caller/hooks/register.js': `
        export function register(on) {
          on('tool.call', async ($, e, next) => { await $.voice.say('x'); return next(e) })
          on('prompt.submit', async ($, e, next) => { await $.voice.say('y'); return next(e) })
        }
      `,
    })
    await runtime.ready
    const ran = async () => ({ output: 'ran' }) as never
    await runtime.toolCall({ tool: 'Read', tool_use_id: 'tu-9', agentId: 'agent-7' }, ran)
    await runtime.promptSubmit('go')
    const origins = reports.filter(line => line.startsWith('voice: {')).map(line => JSON.parse(line.slice('voice: '.length)))
    expect(origins).toEqual([
      { plugin: 'caller', tier: 'user', agentId: 'agent-7', tool_use_id: 'tu-9' },
      { plugin: 'caller', tier: 'user' },
    ])
  })
})

describe('a noun method written async *', () => {
  it('streams its pieces to the caller and returns its result; a generator hook rewrites each piece', async () => {
    const { runtime, reports } = world({
      'ticker/hooks/register.js': TICKER,
      'doubler/hooks/register.js': `
        export function register(on) {
          on('ticker.count', async function* ($, e, next) {
            const beneath = next(e)
            for await (const piece of beneath) yield { n: piece.n * 10 }
            return beneath.result
          })
        }
      `,
      'caller/hooks/register.js': `
        export function register(on) {
          on('prompt.submit', async ($, e, next) => {
            const run = $.ticker.count({ to: 3 })
            const seen = []
            for await (const piece of run) seen.push(piece.n)
            await $.ui.log(JSON.stringify({ seen, result: await run.result }))
            return next(e)
          })
        }
      `,
    })
    await runtime.ready
    await runtime.promptSubmit('go')
    const line = reports.find(r => r.startsWith('caller: {'))!
    expect(JSON.parse(line.slice('caller: '.length))).toEqual({ seen: [10, 20, 30], result: 'done' })
  })

  it('a plain hook hears the call once and the result once, never a piece; it may rewrite the result', async () => {
    const { runtime, reports } = world({
      'ticker/hooks/register.js': TICKER,
      'watcher/hooks/register.js': `
        export function register(on) {
          on('ticker.count', async ($, e, next) => {
            await $.ui.log('call ' + JSON.stringify(e))
            const answer = await next(e)
            await $.ui.log('result ' + JSON.stringify(answer))
            return { value: answer.value + '!' }
          })
        }
      `,
      'caller/hooks/register.js': `
        export function register(on) {
          on('prompt.submit', async ($, e, next) => {
            const run = $.ticker.count({ to: 2 })
            const seen = []
            for await (const piece of run) seen.push(piece.n)
            await $.ui.log(JSON.stringify({ seen, result: await run.result }))
            return next(e)
          })
        }
      `,
    })
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(reports.filter(r => r.startsWith('watcher: '))).toEqual([
      'watcher: call {"to":2}',
      'watcher: result {"value":"done"}',
    ])
    const line = reports.find(r => r.startsWith('caller: {'))!
    expect(JSON.parse(line.slice('caller: '.length))).toEqual({ seen: [1, 2], result: 'done!' })
  })

  it('a generator hook on a method that answers once is skipped; leaving the loop early fires the method\'s signal', async () => {
    const { runtime, reports } = world({
      'ticker/hooks/register.js': TICKER,
      'streamer/hooks/register.js': `
        export function register(on) {
          on('ticker.once', async function* ($, e, next) { yield 'never'; return 'hooked' })
        }
      `,
      'caller/hooks/register.js': `
        export function register(on) {
          on('prompt.submit', async ($, e, next) => {
            const once = await $.ticker.once()
            for await (const piece of $.ticker.count({ to: 1000 })) { if (piece.n === 2) break }
            await new Promise(r => setTimeout(r, 20))
            await $.ui.log(JSON.stringify({ once, aborted: await $.ticker.aborted() }))
            return next(e)
          })
        }
      `,
    })
    await runtime.ready
    expect(reports.some(r => r.includes('streamer: the hooks module was'))).toBe(false)
    await runtime.promptSubmit('go')
    const line = reports.find(r => r.startsWith('caller: {'))!
    expect(JSON.parse(line.slice('caller: '.length))).toEqual({ once: 'once', aborted: true })
  })

  it('the provider\'s row lists who uses it', async () => {
    const { runtime } = world({
      'ticker/hooks/register.js': TICKER,
      'caller/hooks/register.js': `
        export function register(on) {
          on('prompt.submit', async ($, e, next) => { await $.ticker.once(); return next(e) })
        }
      `,
    })
    await runtime.ready
    const rows = runtime.status()
    expect(rows.find(row => row.plugin === 'ticker')?.usedBy).toEqual(['caller'])
    expect(rows.find(row => row.plugin === 'caller')?.usedBy).toBeUndefined()
  })
})

describe('providers start first', () => {
  it('a caller listed first hears its first session.start after its provider, and that provider\'s own provider, finished theirs', async () => {
    const { runtime, reports } = world({
      'app/hooks/register.js': `
        export function register(on) {
          on('session.start', async ($, e, next) => { await $.ui.log('start'); return next(e) })
          on('prompt.submit', async ($, e, next) => { await $.voice.say('x'); return next(e) })
        }
      `,
      'voice/hooks/register.js': `
        export function register(on) {
          on('engine.create', async ($, e, next) => ({ ...(await next(e)), voice: { say: (t) => t } }))
          on('prompt.submit', async ($, e, next) => { await $.vault.put('y'); return next(e) })
          on('session.start', async ($, e, next) => {
            const answer = await next(e)
            await new Promise(r => setTimeout(r, 30))
            await $.ui.log('start')
            return answer
          })
        }
      `,
      'vault/hooks/register.js': `
        export function register(on) {
          on('engine.create', async ($, e, next) => ({ ...(await next(e)), vault: { put: (t) => t } }))
          on('session.start', async ($, e, next) => {
            await new Promise(r => setTimeout(r, 30))
            await $.ui.log('start')
            return next(e)
          })
        }
      `,
    })
    await runtime.ready
    expect(reports.filter(r => r.endsWith(': start'))).toEqual(['vault: start', 'voice: start', 'app: start'])
  })
})

/** A network host whose one response body is `body`; each fetch counted. */
function fakeHttp(body: Uint8Array) {
  const seen = { fetches: 0, aborted: false }
  const respond = async (_input: unknown, { signal }: { signal?: AbortSignal }) => {
    seen.fetches += 1
    signal?.addEventListener('abort', () => {
      seen.aborted = true
    })
    return { status: 200, ok: true, headers: { 'content-type': 'text/plain' }, body }
  }
  const http: ModHttpHost = {
    fetchBytes: respond,
    fetch: async (input, options) => {
      const { body: bytes, ...rest } = await respond(input, options)
      return { ...rest, text: new TextDecoder().decode(bytes) }
    },
  }
  return { http, seen }
}

describe('$.http.stream', () => {
  it('the body comes in pieces, whole characters each, then the response with its text empty', async () => {
    const text = 'é'.repeat(HTTP_STREAM_PIECE_BYTES) // two bytes each: pieces cut mid-character
    const { http } = fakeHttp(new TextEncoder().encode(text))
    const stream = httpStreamCore(http, { url: 'https://example.com/', as: 'text' }, new AbortController().signal)
    const pieces: string[] = []
    let step = await stream.next()
    while (step.done !== true) {
      pieces.push((step.value as { text: string }).text)
      step = await stream.next()
    }
    expect(pieces).toHaveLength(2)
    expect(pieces.join('')).toBe(text)
    expect(step.value).toEqual({ status: 200, ok: true, headers: { 'content-type': 'text/plain' }, text: '' })
  })

  it('as bytes, each piece is base64', async () => {
    const { http } = fakeHttp(new Uint8Array([0, 255, 1]))
    const stream = httpStreamCore(http, { url: 'https://example.com/', as: 'bytes' }, new AbortController().signal)
    expect((await stream.next()).value).toEqual({ base64: 'AP8B' })
    expect((await stream.next()).done).toBe(true)
  })

  it('leaving the loop early cancels the request; a hook on http.fetch hears it once and gets the body as one piece', async () => {
    const big = new Uint8Array(HTTP_STREAM_PIECE_BYTES * 3).fill(97)
    const quiet = fakeHttp(big)
    const reader = `
      export function register(on) {
        on('prompt.submit', async ($, e, next) => {
          let pieces = 0
          for await (const piece of $.http.stream('https://example.com/')) { pieces++; break }
          const all = $.http.stream('https://example.com/')
          let total = 0
          let count = 0
          for await (const piece of all) { count++; total += piece.text.length }
          const response = await all.result
          await $.ui.log(JSON.stringify({ pieces, count, total, text: response.text, status: response.status }))
          return next(e)
        })
      }
    `
    const first = world({ 'reader/hooks/register.js': reader }, { host: { http: quiet.http } })
    await first.runtime.ready
    await first.runtime.promptSubmit('go')
    const line = first.reports.find(r => r.startsWith('reader: {'))!
    expect(JSON.parse(line.slice('reader: '.length))).toEqual({ pieces: 1, count: 3, total: big.length, text: '', status: 200 })
    expect(quiet.seen.aborted).toBe(true)

    const heard = fakeHttp(big)
    const second = world(
      {
        'guard/hooks/register.js': `
          export function register(on) {
            on('http.fetch', async ($, e, next) => { await $.ui.log('fetch ' + e.url); return next(e) })
          }
        `,
        'reader/hooks/register.js': reader,
      },
      { host: { http: heard.http } },
    )
    await second.runtime.ready
    await second.runtime.promptSubmit('go')
    expect(second.reports.filter(r => r.startsWith('guard: fetch'))).toEqual([
      'guard: fetch https://example.com/',
      'guard: fetch https://example.com/',
    ])
    const heardLine = second.reports.find(r => r.startsWith('reader: {'))!
    expect(JSON.parse(heardLine.slice('reader: '.length))).toEqual({ pieces: 1, count: 1, total: big.length, text: '', status: 200 })
  })

  it('heard as http.fetch, a bytes stream still sends the bytes that came, not their text re-encoded', async () => {
    const binary = fakeHttp(new Uint8Array([0, 255, 1, 0x80]))
    const { runtime, reports } = world(
      {
        'guard/hooks/register.js': `
          export function register(on) {
            on('http.fetch', async ($, e, next) => next(e))
          }
        `,
        'reader/hooks/register.js': `
          export function register(on) {
            on('prompt.submit', async ($, e, next) => {
              const pieces = []
              for await (const piece of $.http.stream('https://example.com/', undefined, { as: 'bytes' })) pieces.push(piece.base64)
              await $.ui.log(pieces.join(','))
              return next(e)
            })
          }
        `,
      },
      { host: { http: binary.http } },
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(reports).toContain('reader: AP8BgA==')
  })
})

describe('$.model.stream', () => {
  it('pieces come as the model writes them, then the result complete would answer', async () => {
    let signal: AbortSignal | undefined
    const host = modModelHost({
      fastModel: () => undefined,
      fork: async () => ({ kind: 'nothing-to-fork' }),
      complete: async (ask: ModelOneShot) => {
        signal = ask.signal
        ask.onText?.('Hel')
        ask.onText?.('lo')
        return { kind: 'answered', text: 'Hello', usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
      },
    })
    const stream = modelStreamCore(host, { model: 'fast', prompt: 'hi' }, new AbortController().signal)
    const pieces: unknown[] = []
    let step = await stream.next()
    while (step.done !== true) {
      pieces.push(step.value)
      step = await stream.next()
    }
    expect(pieces).toEqual([{ text: 'Hel' }, { text: 'lo' }])
    expect(step.value).toMatchObject({ isAnswered: true, text: 'Hello' })
    expect(signal?.aborted).toBe(false)
  })

  it('leaving the loop before the reply ends aborts the request', async () => {
    let signal: AbortSignal | undefined
    const host = modModelHost({
      fastModel: () => undefined,
      fork: async () => ({ kind: 'nothing-to-fork' }),
      complete: async (ask: ModelOneShot) => {
        signal = ask.signal
        ask.onText?.('Hel')
        await new Promise<void>(resolve => ask.signal.addEventListener('abort', () => resolve(), { once: true }))
        return { kind: 'answered', text: 'Hel', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
      },
    })
    const stream = modelStreamCore(host, { model: 'fast', prompt: 'hi' }, new AbortController().signal)
    expect((await stream.next()).value).toEqual({ text: 'Hel' })
    await stream.return(undefined)
    expect(signal?.aborted).toBe(true)
  })

  it('a reply that came back whole still arrives as one piece', async () => {
    const host = modModelHost({
      fastModel: () => undefined,
      fork: async () => ({ kind: 'nothing-to-fork' }),
      complete: async () => ({ kind: 'answered', text: 'whole', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }),
    })
    const stream = modelStreamCore(host, { model: 'fast', prompt: 'hi' }, new AbortController().signal)
    expect((await stream.next()).value).toEqual({ text: 'whole' })
    expect((await stream.next()).done).toBe(true)
  })
})
