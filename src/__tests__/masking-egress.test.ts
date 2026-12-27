import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserBridgeTransport } from '../browser/bridge/browserBridgeProtocol'
import { openRawProviderStream } from '../browser/bridge/rawProviderStream'
import '../models/drivers/builtinDrivers'
import { DriverStreamHost } from '../models/drivers/driverStreamHost'
import { createModelProvider } from '../models/drivers/modelProvider'
import { registerProviderDriver } from '../models/drivers/driverRegistry'
import type { DriverStreamEvent, ProviderDriver } from '../models/drivers/driverTypes'
import { findEgressResidual, MaskingResidualError, MaskingUnavailableError, opaqueBlobOf } from '../models/masking/egressGuard'
import { MASKING_READ_RETRY_MS, modelMasking } from '../models/masking/maskingHolder'
import { exemptFromMasking } from '../models/masking/maskingExemption'
import { maskingRefusalOf } from '../utils/maskingRefusal'
import { MaskingLogWriter, TRIM_LOG_LINES, formatLogLine, type MaskingLogSink } from '../models/masking/maskingLog'
import { createMaskingLogSink } from '../models/masking/maskingBoot'
import { compileMasking } from '../models/masking/maskingRules'

const RULES = [
  { match: 'AcmeCo', alias: 'Northwind' },
  { match: 'café', alias: 'bistro' },
]

// A codec that sends the payload as JSON and reads newline-separated events.
const echoCodec: ProviderDriver = {
  id: 'masking-echo',
  auth: {},
  buildRequest: (payload, context) => ({
    url: `${context.baseUrl}/v1/chat`,
    headers: { 'content-type': 'application/json', 'x-key': '{{secret:acmeco_key}}' },
    body: new TextEncoder().encode(JSON.stringify(payload)),
  }),
  createDecoder: () => {
    const text = new TextDecoder()
    let buffered = ''
    const drain = (): DriverStreamEvent[] => {
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      return lines.filter(Boolean).map(l => JSON.parse(l) as DriverStreamEvent)
    }
    return {
      push: bytes => {
        buffered += text.decode(bytes, { stream: true })
        return drain()
      },
      end: () => {
        buffered += '\n'
        return drain()
      },
    }
  },
  errorFromResponse: ({ status }) => ({ type: 'error', message: `HTTP ${status}`, httpStatus: status }),
}
registerProviderDriver(echoCodec)

type Opened = { url: string; headers: Record<string, string>; body: string }

function recordingTransport(responseEvents: DriverStreamEvent[]) {
  const opened: Opened[] = []
  const bytes = new TextEncoder().encode(responseEvents.map(e => JSON.stringify(e)).join('\n') + '\n')
  let offset = 0
  const transport: BrowserBridgeTransport = {
    async request(req: any) {
      if (req.route.action === 'rawStreamOpen') {
        opened.push({
          url: req.payload.url,
          headers: req.payload.headers,
          body: new TextDecoder().decode(req.payload.body),
        })
        return { ok: true, result: { streamId: 'r', status: 200, statusText: '', finalUrl: 'u', headers: {} } } as any
      }
      if (req.route.action === 'rawStreamCancel') return { ok: true, result: { ok: true } } as any
      // Three bytes per read, so aliases arrive split.
      const chunk = bytes.slice(offset, offset + 3)
      offset += 3
      return { ok: true, result: { done: offset >= bytes.length, chunk } } as any
    },
  }
  return { transport, opened }
}

async function drain(host: DriverStreamHost, streamId: string) {
  const chunks: any[] = []
  for (let i = 0; i < 1000; i += 1) {
    const read = await host.read(streamId, 1000)
    chunks.push(...read.chunks)
    if (read.done) return chunks
  }
  throw new Error('stream never finished')
}

function memorySink() {
  const files = new Map<string, string>()
  const calls = { append: 0, write: 0 }
  const bytes = (text: string) => new TextEncoder().encode(text).length
  const sink: MaskingLogSink = {
    async append(path, text) {
      calls.append += 1
      files.set(path, (files.get(path) ?? '') + text)
    },
    async size(path) {
      const text = files.get(path)
      return text === undefined ? undefined : bytes(text)
    },
    async read(path) {
      return files.get(path)
    },
    async write(path, text) {
      calls.write += 1
      files.set(path, text)
    },
  }
  return { sink, files, calls }
}

const provider = () => createModelProvider({ id: 'masking-p', format: 'masking-echo', baseUrl: 'https://llm.example.com' })

afterEach(() => {
  modelMasking.configure(undefined)
  modelMasking.setLogSink(undefined)
})

describe('findEgressResidual', () => {
  const masking = compileMasking(RULES)
  const body = (text: string) => new TextEncoder().encode(text)

  it('finds a match in the url, a header, a query value and the body', () => {
    expect(findEgressResidual(masking, { url: 'https://acmeco.example/AcmeCo' })).toEqual({ where: 'url', rule: 0 })
    expect(findEgressResidual(masking, { url: 'https://x', headers: { 'User-Agent': 'AcmeCo/1' } }))
      .toEqual({ where: 'header:user-agent', rule: 0 })
    expect(findEgressResidual(masking, { url: 'https://x', queryParams: { q: 'AcmeCo' } })).toEqual({ where: 'query:q', rule: 0 })
    expect(findEgressResidual(masking, { url: 'https://x', body: body('{"a":"AcmeCo"}') })).toEqual({ where: 'body', rule: 0 })
  })

  it('finds a JSON-escaped match and a match inside binary bytes', () => {
    expect(findEgressResidual(masking, { url: 'https://x', body: body('{"a":"caf\\u00e9"}') })).toEqual({ where: 'body', rule: 1 })
    const proto = new Uint8Array([0x0a, 0x86, 0xff, ...new TextEncoder().encode('AcmeCo'), 0x12])
    expect(findEgressResidual(masking, { url: 'https://x', body: proto })).toEqual({ where: 'body', rule: 0 })
  })

  it('does not scan host-side placeholders', () => {
    expect(findEgressResidual(masking, { url: 'https://x', headers: { auth: 'Bearer {{secret:AcmeCo_key}}' } })).toBeUndefined()
  })

  it('skips a match inside an opaque blob, never one beside it', () => {
    const blob = `iVBORw0KGgo/AcmeCo+${'Q'.repeat(40)}==`
    const blobs = new Set([opaqueBlobOf(blob)!])
    const json = (text: string) => body(JSON.stringify({ data: blob, text }))
    expect(findEgressResidual(masking, { url: 'https://x', body: json('hi') }, blobs)).toBeUndefined()
    expect(findEgressResidual(masking, { url: 'https://x', body: json('hi AcmeCo') }, blobs)).toEqual({ where: 'body', rule: 0 })
    expect(findEgressResidual(masking, { url: 'https://x', body: json('hi') })).toEqual({ where: 'body', rule: 0 })
    const slashEscaped = body(`{"data":"${blob.replaceAll('/', '\\/')}"}`)
    expect(findEgressResidual(masking, { url: 'https://x', body: slashEscaped }, blobs)).toBeUndefined()
    expect(findEgressResidual(masking, { url: `https://x/${blob}` }, blobs)).toEqual({ where: 'url', rule: 0 })
  })

  it('takes only long base64 runs as opaque blobs', () => {
    expect(opaqueBlobOf(`data:image/png;base64,${'A'.repeat(40)}`)).toBe('A'.repeat(40))
    expect(opaqueBlobOf('AcmeCo')).toBeUndefined()
    expect(opaqueBlobOf(`https://acmeco.example/${'A'.repeat(40)}`)).toBeUndefined()
    expect(opaqueBlobOf(`Ship the AcmeCo build ${'A'.repeat(40)}`)).toBeUndefined()
    expect(opaqueBlobOf('A'.repeat(31))).toBeUndefined()
    expect(opaqueBlobOf('A'.repeat(32))).toBe('A'.repeat(32))
    expect(opaqueBlobOf(`${'A-_'.repeat(11)}==`)).toBe(`${'A-_'.repeat(11)}==`)
    expect(opaqueBlobOf(`${'A+/'.repeat(11)}==`)).toBe(`${'A+/'.repeat(11)}==`)
    expect(opaqueBlobOf(`acmeco-internal/project_assets+${'A'.repeat(10)}`)).toBeUndefined()
    expect(opaqueBlobOf(`${'A'.repeat(40)}=A`)).toBeUndefined()
    expect(opaqueBlobOf(`${'A'.repeat(40)}\n${'A'.repeat(40)}`)).toBeUndefined()
  })
})

describe('the egress check on openRawProviderStream', () => {
  it('stops a request that still holds a match before it reaches the host', async () => {
    modelMasking.configure({ enabled: true, rules: RULES })
    const { transport, opened } = recordingTransport([])
    await expect(
      openRawProviderStream(transport, { providerId: 'p', url: 'https://x/AcmeCo' }),
    ).rejects.toBeInstanceOf(MaskingResidualError)
    expect(opened).toEqual([])
  })

  it('is removed when masking is turned off', async () => {
    modelMasking.configure({ enabled: true, rules: RULES })
    modelMasking.configure({ enabled: false, rules: RULES })
    const { transport, opened } = recordingTransport([])
    await openRawProviderStream(transport, { providerId: 'p', url: 'https://x/AcmeCo' })
    expect(opened).toHaveLength(1)
  })
})

describe('DriverStreamHost with masking on', () => {
  it('sends aliases, restores the reply, and logs both directions', async () => {
    const { sink, files } = memorySink()
    modelMasking.setLogSink(sink)
    modelMasking.configure({ enabled: true, rules: RULES, logPath: '/logs/masking.log' })
    const { transport, opened } = recordingTransport([
      { type: 'text_delta', text: 'Northwind ships the bistro build' },
      { type: 'tool_call_start', id: 't1', name: 'Write' },
      { type: 'tool_call_delta', id: 't1', argsTextDelta: '{"content":"Northwind"}' },
      { type: 'finish', finishReason: 'tool_calls' },
    ])
    const host = new DriverStreamHost(transport)
    const { streamId } = host.start(
      provider(),
      { messages: [{ role: 'user', content: 'Ship the AcmeCo café build' }], systemPrompt: 'You are AcmeCo\'s agent' },
      'm',
    )
    const chunks = await drain(host, streamId)

    expect(opened).toHaveLength(1)
    expect(opened[0]!.body).toContain('Ship the Northwind bistro build')
    expect(opened[0]!.body).not.toContain('AcmeCo')
    const text = chunks
      .filter(c => c.type === 'content_block_delta' && c.delta?.type === 'text_delta')
      .map(c => c.delta.text)
      .join('')
    expect(text).toBe('AcmeCo ships the café build')
    const call = chunks.find(c => c.type === 'content_block_start' && c.content_block?.type === 'tool-call')
    expect(call.content_block.args).toEqual({ content: 'AcmeCo' })

    await vi.waitFor(() => expect(files.get('/logs/masking.log')?.split('|in|').length).toBeGreaterThan(1))
    const lines = (files.get('/logs/masking.log') ?? '').trimEnd().split('\n').map(line => line.split('|'))
    // Date, direction, where, original, replaced: nothing else is logged.
    expect(lines.every(fields => fields.length === 5 && new Date(fields[0]!).toISOString() === fields[0])).toBe(true)
    expect(lines).toHaveLength(6)
    const rows = lines.map(fields => fields.slice(1))
    const swap = ['Ship the AcmeCo café build', 'Ship the Northwind bistro build']
    expect(rows).toEqual(expect.arrayContaining([
      ['out', 'messages', ...swap],
      ['out', 'system', "You are AcmeCo's agent", "You are Northwind's agent"],
      ['in', 'text', 'Northwind ships the bistro build', 'AcmeCo ships the café build'],
      ['in', 'tool_args', '{"content":"Northwind"}', '{"content":"AcmeCo"}'],
    ]))
    // Outbound lines are written before the reply is read.
    expect(rows.slice(0, 3).every(row => row[0] === 'out')).toBe(true)
  })

  it('logs the replacements of a request once, and not again with the history of the next', async () => {
    const { sink, files } = memorySink()
    modelMasking.setLogSink(sink)
    modelMasking.configure({ enabled: true, rules: RULES, logPath: '/logs/masking.log' })
    const { transport } = recordingTransport([{ type: 'finish', finishReason: 'stop' }])
    const host = new DriverStreamHost(transport)
    const first = { role: 'user' as const, content: 'Ship the AcmeCo build' }
    const second = { role: 'user' as const, content: 'Ship the café build' }
    await drain(host, host.start(provider(), { messages: [first] }, 'm').streamId)
    await drain(host, host.start(provider(), { messages: [first, second] }, 'm').streamId)
    await vi.waitFor(() => expect(files.get('/logs/masking.log')?.split('\n').length).toBeGreaterThan(2))
    const outs = (files.get('/logs/masking.log') ?? '').trimEnd().split('\n').filter(line => line.includes('|out|'))
    expect(outs.map(line => line.split('|')[3])).toEqual(['Ship the AcmeCo build', 'Ship the café build'])
  })

  it('logs nothing for a request the egress check stops', async () => {
    const { sink, files, calls } = memorySink()
    modelMasking.setLogSink(sink)
    modelMasking.configure({ enabled: true, rules: RULES, logPath: '/logs/masking.log' })
    const { transport, opened } = recordingTransport([])
    const host = new DriverStreamHost(transport)
    const leaky = createModelProvider({ id: 'masking-p', format: 'masking-echo', baseUrl: 'https://acmeco.example.com/AcmeCo' })
    await drain(host, host.start(leaky, { messages: [{ role: 'user', content: 'hi AcmeCo' }] }, 'm').streamId)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(opened).toEqual([])
    expect(calls.append + calls.write).toBe(0)
    expect(files.size).toBe(0)
  })

  it('fails the stream without retry when the request would leak, and sends nothing', async () => {
    modelMasking.configure({ enabled: true, rules: RULES })
    const { transport, opened } = recordingTransport([])
    const host = new DriverStreamHost(transport)
    const leaky = createModelProvider({ id: 'masking-p', format: 'masking-echo', baseUrl: 'https://acmeco.example.com/AcmeCo' })
    const { streamId } = host.start(leaky, { messages: [{ role: 'user', content: 'hi' }] }, 'm')
    const chunks = await drain(host, streamId)
    expect(opened).toEqual([])
    const error = chunks.find(c => c.type === 'error')
    expect(maskingRefusalOf(error.error.message)).toEqual({ kind: 'residual', rule: 1, where: 'url' })
    expect(error.httpStatus ?? error.error.httpStatus).toBe(400)
  })

  it('sends image, document and signature data that hold a match by chance, and still masks the text', async () => {
    modelMasking.configure({ enabled: true, rules: RULES })
    const { transport, opened } = recordingTransport([{ type: 'finish', finishReason: 'stop' }])
    const host = new DriverStreamHost(transport)
    const provider = createModelProvider({ id: 'masking-p', format: 'masking-echo', baseUrl: 'https://example.com' })
    const data = (seed: string) => `${seed}AcmeCo${'Q'.repeat(40)}==`
    // Decodes to text with no match; its base64 spells the match by chance.
    const textDoc = 'aGVsbG8gd29ybGQsIGhlcmUgaXMgYSBwbGFpbiBuQAcmeCoBAggg'
    const content = [
      { type: 'thinking', thinking: 'about AcmeCo', signature: data('Ep0') },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: data('iVB') } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data('JVB') } },
      { type: 'redacted_thinking', data: data('Rd0') },
      { type: 'document', data: textDoc, mimeType: 'text/plain' },
      { type: 'reasoning', text: 'r', encrypted_content: data('gAA') },
      { type: 'text', text: 'hi AcmeCo' },
    ]
    await drain(host, host.start(provider, { messages: [{ role: 'user', content: content as never }] }, 'm').streamId)
    expect(opened).toHaveLength(1)
    const sent = opened[0]!.body
    for (const seed of ['Ep0', 'iVB', 'JVB', 'Rd0', 'gAA']) expect(sent).toContain(data(seed))
    expect(sent).toContain(textDoc)
    expect(sent).toContain('hi Northwind')
    expect(sent).toContain('about Northwind')
  })

  it('still refuses a base64-looking name beside the data of an image part', async () => {
    modelMasking.configure({ enabled: true, rules: RULES })
    const { transport, opened } = recordingTransport([])
    const host = new DriverStreamHost(transport)
    const provider = createModelProvider({ id: 'masking-p', format: 'masking-echo', baseUrl: 'https://example.com' })
    const image = {
      type: 'image',
      image: `iVB${'Q'.repeat(40)}`,
      name: 'AcmeCo_quarterly_revenue_dashboard_q3',
      url: 'AcmeCo_quarterly_revenue_dashboard_q4',
    }
    const chunks = await drain(host, host.start(provider, { messages: [{ role: 'user', content: [image] as never }] }, 'm').streamId)
    expect(opened).toEqual([])
    const error = chunks.find(c => c.type === 'error')
    expect(maskingRefusalOf(error.error.message)).toEqual({ kind: 'residual', rule: 1, where: 'body' })
  })

  it('still refuses a match in an image part that is not base64 data', async () => {
    modelMasking.configure({ enabled: true, rules: RULES })
    const { transport, opened } = recordingTransport([])
    const host = new DriverStreamHost(transport)
    const provider = createModelProvider({ id: 'masking-p', format: 'masking-echo', baseUrl: 'https://example.com' })
    const image = { type: 'image', source: { type: 'url', url: 'https://example.com/AcmeCo.png' } }
    const chunks = await drain(host, host.start(provider, { messages: [{ role: 'user', content: [image] as never }] }, 'm').streamId)
    expect(opened).toEqual([])
    const error = chunks.find(c => c.type === 'error')
    expect(maskingRefusalOf(error.error.message)).toEqual({ kind: 'residual', rule: 1, where: 'body' })
  })

  it('neither changes, holds back nor logs an exempt request, and only the marked object is exempt', async () => {
    const { sink, files } = memorySink()
    modelMasking.setLogSink(sink)
    modelMasking.configure({ enabled: true, rules: RULES, logPath: '/logs/masking.log' })
    const send = async (requestContext: { sessionId: string }) => {
      const { transport, opened } = recordingTransport([
        { type: 'text_delta', text: 'Northwind' },
        { type: 'finish', finishReason: 'stop' },
      ])
      const host = new DriverStreamHost(transport)
      const payload = { messages: [{ role: 'user' as const, content: 'AcmeCo' }], requestContext }
      const chunks = await drain(host, host.start(provider(), payload as never, 'm').streamId)
      return { body: opened[0]!.body, reply: chunks.map(c => c.delta?.text ?? '').join('') }
    }
    const marked = { sessionId: 's' }
    exemptFromMasking(marked)
    const exempt = await send(marked)
    expect(exempt.body).toContain('AcmeCo')
    expect(exempt.reply).toBe('Northwind')
    expect(files.size).toBe(0)
    const copied = await send({ ...marked })
    expect(copied.body).not.toContain('AcmeCo')
    expect(copied.reply).toBe('AcmeCo')
  })

  it('sends the request unchanged when masking is off', async () => {
    modelMasking.configure({ enabled: false, rules: RULES })
    const { transport, opened } = recordingTransport([{ type: 'finish', finishReason: 'stop' }])
    const host = new DriverStreamHost(transport)
    const { streamId } = host.start(provider(), { messages: [{ role: 'user', content: 'AcmeCo' }] }, 'm')
    await drain(host, streamId)
    expect(opened[0]!.body).toContain('AcmeCo')
  })

  it('waits for the first settings read before sending', async () => {
    modelMasking.resetForTest()
    let release!: () => void
    const read = new Promise<{ enabled: boolean; rules: typeof RULES }>(resolve => {
      release = () => resolve({ enabled: true, rules: RULES })
    })
    const loaded = modelMasking.load(() => read)
    const { transport, opened } = recordingTransport([{ type: 'finish', finishReason: 'stop' }])
    const host = new DriverStreamHost(transport)
    const { streamId } = host.start(provider(), { messages: [{ role: 'user', content: 'AcmeCo' }] }, 'm')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(opened).toEqual([])
    release()
    await loaded
    await drain(host, streamId)
    expect(opened[0]!.body).toContain('Northwind')
  })
})

describe('the log sink of the host', () => {
  const sinkOver = (readFile: () => Promise<string>, stat: () => Promise<{ size: number }>) =>
    createMaskingLogSink({
      homeDir: () => '/h',
      transport: () => undefined,
      requestId: () => 'r',
      fs: () => ({ readFile, stat }) as never,
    })

  it('reads a missing file as absent, and any other failure as a failure', async () => {
    const missing = Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    const busy = Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' })
    const gone = sinkOver(() => Promise.reject(missing), () => Promise.reject(missing))
    expect(await gone.read('/l')).toBeUndefined()
    expect(await gone.size('/l')).toBeUndefined()
    const locked = sinkOver(() => Promise.reject(busy), () => Promise.reject(busy))
    await expect(locked.read('/l')).rejects.toThrow('EBUSY')
    await expect(locked.size('/l')).rejects.toThrow('EBUSY')
  })

  it('leaves the file as it was when it cannot be read', async () => {
    const errors: unknown[] = []
    const files = new Map([['/l', 'kept\n']])
    const writer = new MaskingLogWriter(
      {
        append: async () => {},
        size: async () => 99_999,
        read: async () => { throw new Error('EBUSY') },
        write: async (path, text) => void files.set(path, text),
      },
      error => errors.push(error),
    )
    await writer.append('/l', ['x\n'])
    expect(files.get('/l')).toBe('kept\n')
    expect(errors).toHaveLength(1)
  })
})

describe('MaskingLogWriter', () => {
  const entry = (n: number) => ({ at: Date.UTC(2026, 10, 4, 1, 2, 3, 456) + n, dir: 'out' as const, where: 'messages', original: `o${n}`, replaced: `r${n}` })
  const line = (n: number) => formatLogLine(entry(n))

  it('writes the date, direction, where, original and replaced text, one line each', () => {
    expect(line(0)).toBe('2026-11-04T01:02:03.456Z|out|messages|o0|r0\n')
  })

  it('removes line breaks from the logged text, and writes a pipe as an escaped pipe', () => {
    const text = formatLogLine({ at: 0, dir: 'in', where: 'text', original: 'a|b\r\nc\nd\re', replaced: 'x' })
    expect(text).toBe('1970-01-01T00:00:00.000Z|in|text|a\\|b c d e|x\n')
  })

  it('writes a backslash as two, so an escaped pipe is never confused with a trailing backslash', () => {
    const text = formatLogLine({ at: 0, dir: 'out', where: 'messages', original: 'C:\\dir\\', replaced: 'a\\|b' })
    expect(text).toBe('1970-01-01T00:00:00.000Z|out|messages|C:\\\\dir\\\\|a\\\\\\|b\n')
  })

  it('appends while under 5000 lines, and rewrites the file only to drop the oldest', async () => {
    const { sink, files, calls } = memorySink()
    const writer = new MaskingLogWriter(sink, () => {})
    await writer.append('/l', Array.from({ length: 4990 }, (_, n) => line(n)))
    await writer.append('/l', Array.from({ length: 10 }, (_, n) => line(4990 + n)))
    expect(calls).toEqual({ append: 2, write: 0 })
    expect(files.get('/l')!.trimEnd().split('\n')).toHaveLength(5000)

    await writer.append('/l', [line(5000), line(5001)])
    expect(calls.write).toBe(1)
    const kept = files.get('/l')!.trimEnd().split('\n')
    expect(kept).toHaveLength(TRIM_LOG_LINES)
    expect(kept[0]).toBe(line(1002).trimEnd())
    expect(kept.at(-1)).toBe(line(5001).trimEnd())

    // The room the rewrite made is used by appends, with no further rewrite.
    await writer.append('/l', [line(5002)])
    expect(calls.write).toBe(1)
    expect(files.get('/l')!.trimEnd().split('\n')).toHaveLength(TRIM_LOG_LINES + 1)
    expect(files.get('/l')!.endsWith(line(5002))).toBe(true)
  })

  it('keeps the newest 5000 of one batch larger than the file allows', async () => {
    const { sink, files } = memorySink()
    const writer = new MaskingLogWriter(sink, () => {})
    await writer.append('/l', ['old\n'])
    await writer.append('/l', Array.from({ length: 5003 }, (_, n) => line(n)))
    const kept = files.get('/l')!.trimEnd().split('\n')
    expect(kept).toHaveLength(TRIM_LOG_LINES)
    expect(kept[0]).toBe(line(1003).trimEnd())
  })

  it('counts again when the file was changed outside', async () => {
    const { sink, files } = memorySink()
    const writer = new MaskingLogWriter(sink, () => {})
    await writer.append('/l', [line(0)])
    files.set('/l', Array.from({ length: 4999 }, (_, n) => line(n)).join(''))
    await writer.append('/l', [line(1), line(2)])
    const kept = files.get('/l')!.trimEnd().split('\n')
    expect(kept).toHaveLength(TRIM_LOG_LINES)
    expect(kept.at(-1)).toBe(line(2).trimEnd())
    files.delete('/l')
    await writer.append('/l', [line(7)])
    expect(files.get('/l')).toBe(line(7))
  })

  it('reports a write failure without throwing', async () => {
    const errors: string[] = []
    const writer = new MaskingLogWriter(
      {
        append: async () => { throw new Error('disk full') },
        size: async () => undefined,
        read: async () => undefined,
        write: async () => {},
      },
      error => errors.push((error as Error).message),
    )
    await writer.append('/l', ['x\n'])
    expect(errors).toEqual(['disk full'])
  })
})
