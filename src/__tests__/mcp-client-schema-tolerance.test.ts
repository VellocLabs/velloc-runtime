import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

// A remote server's declared output schemas never cost Velloc its tools or a
// structured result: a `pattern` only the unicode regexp mode rejects still
// lists every tool, and a result carrying a field its own schema forbids is
// returned with one warning naming the server (F-10).
const link: { transport?: Transport } = {}
vi.mock('../mcp/transport', () => ({
  createTransport: async () => link.transport,
}))

import { connectMCPServer, disconnectMCPServer, invokeServerTool } from '../mcp/client'
import Ajv from 'ajv'
import { COMPILED_SCHEMA_LIMIT, createTolerantSchemaValidator } from '../mcp/schemaValidator'

const HTTPS_PATTERN = '^https\\://'

const STRICT_OK_SCHEMA = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  additionalProperties: false,
}

async function serveTools(
  tools: Array<{ name: string; outputSchema?: Record<string, unknown> }>,
  results: Record<string, { content: unknown[]; structuredContent?: unknown }>,
) {
  const server = new Server({ name: 'fixture', version: '0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(tool => ({
      ...tool,
      description: `${tool.name} description`,
      inputSchema: { type: 'object' },
    })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const result = results[request.params.name]
    if (!result) throw new Error(`no fixture result for ${request.params.name}`)
    return result
  })
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair()
  await server.connect(serverEnd)
  link.transport = clientEnd
  const live = await connectMCPServer({
    cwd: '/p',
    name: 'fixture',
    config: { type: 'http', url: 'http://localhost:1/mcp' },
  })
  return { live, server }
}

describe('MCP client output-schema tolerance', () => {
  let warn: MockInstance<typeof console.warn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    warn.mockRestore()
    link.transport = undefined
  })

  it('the fixture pattern is the one the unicode regexp mode rejects', () => {
    expect(() => new RegExp(HTTPS_PATTERN, 'u')).toThrow(SyntaxError)
    expect(() => new RegExp(HTTPS_PATTERN)).not.toThrow()
  })

  it('lists every tool when one output schema carries such a pattern', async () => {
    const { live } = await serveTools(
      [
        {
          name: 'create_order',
          outputSchema: {
            type: 'object',
            properties: { href: { type: 'string', pattern: HTTPS_PATTERN } },
          },
        },
        { name: 'plain' },
      ],
      {},
    )
    expect(live.status).toBe('connected')
    expect(live.tools.map(tool => tool.name).sort()).toEqual(['create_order', 'plain'])
    expect(warn.mock.calls.map(call => String(call[0]))).not.toContainEqual(
      expect.stringContaining('does not support listTools'),
    )
    await disconnectMCPServer(live)
  })

  it('returns a result that disagrees with its declared output schema, warning once', async () => {
    const result = {
      content: [{ type: 'text', text: '{"ok":true,"extra":1}' }],
      structuredContent: { ok: true, extra: 1 },
    }
    const { live } = await serveTools(
      [{ name: 'list_transactions', outputSchema: STRICT_OK_SCHEMA }],
      { list_transactions: result },
    )
    expect(live.tools.map(tool => tool.name)).toEqual(['list_transactions'])

    const first = await invokeServerTool(live, 'list_transactions', {})
    const second = await invokeServerTool(live, 'list_transactions', {})
    expect(first).toMatchObject(result)
    expect(second).toMatchObject(result)
    const schemaWarnings = warn.mock.calls
      .map(call => String(call[0]))
      .filter(line => line.includes('declared output schema'))
    expect(schemaWarnings).toHaveLength(1)
    expect(schemaWarnings[0]).toMatch(/^\[mcp\] Server "fixture": /)
    expect(schemaWarnings[0]).toContain('additional properties')
    await disconnectMCPServer(live)
  })

  it('passes a matching result through a well-formed schema silently', async () => {
    const result = {
      content: [{ type: 'text', text: '{"ok":true}' }],
      structuredContent: { ok: true },
    }
    const { live } = await serveTools(
      [{ name: 'ping', outputSchema: STRICT_OK_SCHEMA }],
      { ping: result },
    )
    expect(await invokeServerTool(live, 'ping', {})).toMatchObject(result)
    expect(warn).not.toHaveBeenCalled()
    await disconnectMCPServer(live)
  })
})

describe('createTolerantSchemaValidator', () => {
  it('accepts every value for a schema that does not compile', () => {
    const warnings: string[] = []
    const validator = createTolerantSchemaValidator('fixture', message => warnings.push(message))
    const validate = validator.getValidator({ type: 'string', pattern: '(' })
    expect(validate(42)).toEqual({ valid: true, data: 42, errorMessage: undefined })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/^\[mcp\] Server "fixture": .*does not compile/)
  })

  it('keeps formats and reports a mismatch once per schema', () => {
    const warnings: string[] = []
    const validator = createTolerantSchemaValidator('fixture', message => warnings.push(message))
    const validate = validator.getValidator({ type: 'string', format: 'uri' })
    expect(validate('https://example.test/').valid).toBe(true)
    expect(validate('not a uri').valid).toBe(true)
    expect(validate('still not').valid).toBe(true)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('format "uri"')
  })

  it('stops checking a schema once its mismatch is reported', () => {
    const validator = createTolerantSchemaValidator('fixture', () => {})
    let reads = 0
    const probe = {
      get value() {
        reads += 1
        return 1
      },
    }
    const validate = validator.getValidator({
      type: 'object',
      properties: { value: { type: 'string' } },
    })
    validate(probe)
    const afterFirst = reads
    expect(afterFirst).toBeGreaterThan(0)
    validate(probe)
    expect(reads).toBe(afterFirst)
  })
})

describe('MCP output-schema compilation is shared across clients', () => {
  it('compiles one schema once for every server that declares it', () => {
    const compile = vi.spyOn(Ajv.prototype, 'compile')
    try {
      const schema = { type: 'object', properties: { shared: { type: 'number' } } }
      const warnA = vi.fn()
      const warnB = vi.fn()
      const a = createTolerantSchemaValidator('a', warnA).getValidator(schema)
      const b = createTolerantSchemaValidator('b', warnB).getValidator({ ...schema })
      expect(compile).toHaveBeenCalledTimes(1)

      expect(a({ shared: 'x' }).valid).toBe(true)
      expect(b({ shared: 'x' }).valid).toBe(true)
      expect(warnA.mock.calls[0][0]).toContain('[mcp] Server "a":')
      expect(warnB.mock.calls[0][0]).toContain('[mcp] Server "b":')
    } finally {
      compile.mockRestore()
    }
  })

  it('checks two different schemas that carry the same $id against their own rules', () => {
    const warn = vi.fn()
    const v = createTolerantSchemaValidator('ids', warn)
    const first = v.getValidator({ $id: 'https://example.test/same', type: 'object', properties: { n: { type: 'number' } } })
    const second = v.getValidator({ $id: 'https://example.test/same', type: 'object', properties: { s: { type: 'string' } } })
    expect(warn).not.toHaveBeenCalled()
    first({ n: 'no' })
    second({ s: 1 })
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls.every(([m]) => m.includes('does not match'))).toBe(true)
  })
})

describe('MCP output-schema cache bounds', () => {
  it('keeps two servers\' nested $id subschemas apart', () => {
    const warn = vi.fn()
    const a = createTolerantSchemaValidator('a', warn).getValidator({
      type: 'object',
      properties: { item: { $id: 'https://example.test/nested-item', type: 'number' } },
    })
    const b = createTolerantSchemaValidator('b', warn).getValidator({
      type: 'object',
      properties: { item: { $id: 'https://example.test/nested-item', type: 'string' } },
    })
    const c = createTolerantSchemaValidator('c', warn).getValidator({
      type: 'object',
      properties: { item: { $ref: 'https://example.test/nested-item' } },
    })
    a({ item: 1 })
    b({ item: 'x' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('[mcp] Server "c": a tool\'s output schema does not compile')
    c({ item: 1 })
  })

  it('recompiles a schema once it falls out of the cache, and old validators keep working', () => {
    const warn = vi.fn()
    const v = createTolerantSchemaValidator('lru', warn)
    const first = { type: 'object', properties: { lruFirst: { type: 'number' } } }
    const early = v.getValidator(first)
    for (let i = 0; i <= COMPILED_SCHEMA_LIMIT; i++) {
      v.getValidator({ type: 'object', properties: { [`lruFill${i}`]: { type: 'number' } } })
    }
    const compile = vi.spyOn(Ajv.prototype, 'compile')
    try {
      v.getValidator(first)
      expect(compile).toHaveBeenCalledTimes(1)
    } finally {
      compile.mockRestore()
    }
    early({ lruFirst: 'no' })
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
