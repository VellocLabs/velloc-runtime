/**
 * A settings server that fails to connect is retried a bounded number of times
 * and announces its tools whenever it connects, including a connect that was
 * still in flight when the pool was built (F-10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpBridgeConnectResult, McpBridgeOperations } from '../mcp/nativeBridge'
import type { MCPServerConfigWithName } from '../mcp/types'

vi.mock('../mcp/config', () => ({
  loadMCPConfig: async (): Promise<MCPServerConfigWithName[]> => [],
}))
vi.mock('../mcp/client', () => ({
  connectMCPServer: async () => {
    throw new Error('no browser servers here')
  },
  disconnectMCPServer: async () => {},
  invokeServerTool: async () => ({}),
}))

const { MCPPool } = await import('../mcp/pool')
const { NativeConnectRetries } = await import('../mcp/nativeConnectRetry')

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

async function until(check: () => boolean, ms = 2_000): Promise<void> {
  for (const end = Date.now() + ms; !check(); await wait(5)) {
    if (Date.now() > end) throw new Error('condition not met')
  }
}

function scriptedBridge(outcomes: Array<'ok' | 'fail'>) {
  const connects: string[] = []
  let i = 0
  const bridge: McpBridgeOperations = {
    async connect(id) {
      connects.push(id)
      const outcome = outcomes[Math.min(i++, outcomes.length - 1)]
      return outcome === 'ok' ? { ok: true, tools: [{ name: 'echo' }] } : { ok: false, tools: [], error: `boom ${i}` }
    },
    async callTool() {
      return { ok: true, result: {} }
    },
    async disconnect() {},
  }
  return { bridge, connects }
}

const nativeList = async () => [{ id: 'gh', config: { transport: 'stdio' as const, command: 'gh-mcp' } }]

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('native connect retry', () => {
  it('connects a failed server again on its own until it connects', async () => {
    const { bridge, connects } = scriptedBridge(['fail', 'fail', 'ok'])
    const pool = new MCPPool({ cwd: '/w', nativeBridge: bridge, loadNativeServers: nativeList, nativeConnectRetryDelaysMs: [10, 10, 10] })
    await pool.init()
    expect(pool.getServer('gh')?.status).toBe('failed')
    await until(() => pool.getServer('gh')?.status === 'connected')
    expect(connects).toEqual(['gh', 'gh', 'gh'])
    await wait(50)
    expect(connects).toHaveLength(3)
    await pool.shutdown()
  })

  it('stops after the last delay and leaves the server failed', async () => {
    const { bridge, connects } = scriptedBridge(['fail'])
    const pool = new MCPPool({ cwd: '/w', nativeBridge: bridge, loadNativeServers: nativeList, nativeConnectRetryDelaysMs: [10, 10] })
    await pool.init()
    await until(() => connects.length === 3)
    await wait(60)
    expect(connects).toHaveLength(3)
    expect(pool.getServer('gh')?.status).toBe('failed')
    await pool.shutdown()
  })

  it('a retry that connects tells the card and the tool offer', async () => {
    const { bridge } = scriptedBridge(['fail', 'ok'])
    const pool = new MCPPool({ cwd: '/w', nativeBridge: bridge, loadNativeServers: nativeList, nativeConnectRetryDelaysMs: [10] })
    await pool.init()
    const seen: string[] = []
    let offered = 0
    pool.onServersChanged(() => seen.push(pool.getServer('gh')?.status ?? 'none'))
    pool.onServersAuthorized(() => {
      offered++
    })
    await until(() => seen.includes('connected') && offered === 1)
    await pool.shutdown()
  })

  it('a retry that fails again offers nothing', async () => {
    const { bridge, connects } = scriptedBridge(['fail'])
    const pool = new MCPPool({ cwd: '/w', nativeBridge: bridge, loadNativeServers: nativeList, nativeConnectRetryDelaysMs: [10] })
    await pool.init()
    let offered = 0
    pool.onServersAuthorized(() => {
      offered++
    })
    await until(() => connects.length === 2)
    await wait(30)
    expect(offered).toBe(0)
    await pool.shutdown()
  })

  it('a replaced config starts the retry count again', async () => {
    const { bridge, connects } = scriptedBridge(['fail'])
    let config = { transport: 'stdio' as const, command: 'gh-mcp' }
    const pool = new MCPPool({
      cwd: '/w',
      nativeBridge: bridge,
      loadNativeServers: async () => [{ id: 'gh', config }],
      nativeConnectRetryDelaysMs: [10],
    })
    await pool.init()
    await until(() => connects.length === 2)
    await wait(40)
    expect(connects).toHaveLength(2)
    config = { transport: 'stdio' as const, command: 'gh-mcp-2' }
    await pool.refreshNativeServers()
    await until(() => connects.length === 4)
    await pool.shutdown()
  })

  it('reloading the same config does not start the count again', async () => {
    const { bridge, connects } = scriptedBridge(['fail'])
    const pool = new MCPPool({
      cwd: '/w',
      nativeBridge: bridge,
      loadNativeServers: async () => [{ id: 'gh', config: { transport: 'stdio' as const, command: 'gh-mcp' } }],
      nativeConnectRetryDelaysMs: [10],
    })
    await pool.init()
    await until(() => connects.length === 2)
    await pool.refreshNativeServers()
    await wait(40)
    expect(connects).toHaveLength(3)
    await pool.shutdown()
  })

  it('makes no retry after shutdown', async () => {
    const { bridge, connects } = scriptedBridge(['fail', 'ok'])
    const pool = new MCPPool({ cwd: '/w', nativeBridge: bridge, loadNativeServers: nativeList, nativeConnectRetryDelaysMs: [20] })
    await pool.init()
    await pool.shutdown()
    await wait(60)
    expect(connects).toEqual(['gh'])
  })
})

describe('native connect announcement', () => {
  it('an initial connect still in flight when the pool is built tells the tool offer', async () => {
    let finish!: (value: McpBridgeConnectResult) => void
    const bridge: McpBridgeOperations = {
      connect: () => new Promise<McpBridgeConnectResult>(resolve => {
        finish = resolve
      }),
      async callTool() {
        return { ok: true, result: {} }
      },
      async disconnect() {},
    }
    const pool = new MCPPool({ cwd: '/w', nativeBridge: bridge, loadNativeServers: nativeList })
    void pool.init()
    await until(() => finish !== undefined)
    let offered = 0
    pool.onServersAuthorized(() => {
      offered++
    })
    finish({ ok: true, tools: [{ name: 'echo', description: 'Echo.' }] })
    await until(() => pool.getServer('gh')?.status === 'connected' && offered === 1)
    await pool.shutdown()
  })
})

describe('NativeConnectRetries', () => {
  it('runs each armed retry once, uses each delay once, and resets on connect', async () => {
    const retries = new NativeConnectRetries([5, 5])
    let runs = 0
    const retry = () => {
      runs++
    }
    retries.failed('a', retry)
    expect(retries.pending('a')).toBe(true)
    await wait(30)
    expect(runs).toBe(1)
    retries.failed('a', retry)
    await wait(30)
    retries.failed('a', retry)
    expect(retries.pending('a')).toBe(false)
    expect(runs).toBe(2)
    retries.connected('a')
    retries.failed('a', retry)
    await wait(30)
    expect(runs).toBe(3)
  })

  it('cancel and close drop armed retries', async () => {
    const retries = new NativeConnectRetries([5])
    let runs = 0
    retries.failed('a', () => runs++)
    retries.cancel('a')
    retries.failed('b', () => runs++)
    retries.close()
    retries.failed('c', () => runs++)
    await wait(30)
    expect(runs).toBe(0)
  })
})
