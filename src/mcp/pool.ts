import type { RuntimeFs } from '../utils/fs/runtimeFs'
import { loadMCPConfig } from './config'
import type * as McpClient from './client'
import {
  launchTransportKind,
  type McpBridgeOperations,
  type NexusMcpServerLaunchConfig,
} from './nativeBridge'
import { currentMcpOAuthService, onMcpOAuthServiceChanged, whenMcpOAuthService } from './oauth/mcpOAuthHolder'
import { McpSignInRenewalError, type McpConnectAuth, type McpOAuthService } from './oauth/McpOAuthService'
import { normalizeMcpServerUrl } from './oauth/oauthKeys'
import { NativeConnectRetries } from './nativeConnectRetry'
import { MCP_NOT_CONNECTED, mcpNoLaunchConfigText, mcpNotConnectedText } from './serverErrorText'
import { isMcpUnauthorized, mcpSignInRequiredMessage, mcpSignInUrl } from './unauthorized'
import type {
  LiveServerLink,
  McpResourceDescriptor,
  MCPServerConfig,
  MCPServerConfigWithName,
  MCPToolDescriptor,
} from './types'

/** The MCP client (SDK and schema validator), loaded with the first server a pool connects rather than with the worker. */
const loadMcpClient = (): Promise<typeof McpClient> => import('./client')

/** Like the client's connect, never rejects: a client that fails to load is a failed server. */
const connectMCPServer: typeof McpClient.connectMCPServer = async options => {
  let client: typeof McpClient
  try {
    client = await loadMcpClient()
  } catch (err) {
    console.warn(`[mcp] Connection to "${options.name}" failed:`, err)
    return {
      name: options.name,
      config: options.config,
      status: 'failed',
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    }
  }
  return client.connectMCPServer(options)
}

/** A server that never connected holds no client, so closing it needs no load. */
const disconnectMCPServer: typeof McpClient.disconnectMCPServer = async server => {
  if (!server.client) {
    server.status = 'closed'
    server.transport = undefined
    return
  }
  return (await loadMcpClient()).disconnectMCPServer(server)
}

const invokeServerTool: typeof McpClient.invokeServerTool = async (...args) =>
  (await loadMcpClient()).invokeServerTool(...args)

/** JSON-RPC "Method not found" (-32601): the server doesn't implement the
 *  resources capability. The SDK surfaces it as an McpError with `.code`. */
function isMethodNotFound(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  if (code === -32601) return true
  const msg = err instanceof Error ? err.message : String(err)
  return /-32601|method not found/i.test(msg)
}

/**
 * Equality of two `NexusMcpServerLaunchConfig` snapshots (pure data) via JSON
 * of sorted keys; drift means replace.
 */
function configsEqual(
  a: NexusMcpServerLaunchConfig | MCPServerConfig | undefined,
  b: NexusMcpServerLaunchConfig | MCPServerConfig | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b
  return stableJson(a) === stableJson(b)
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const sorted: Record<string, unknown> = {}
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sorted[k] = (val as Record<string, unknown>)[k]
      }
      return sorted
    }
    return val
  })
}

/**
 * Whether two launch configs describe the same server — browser-transport
 * (`MCPServerConfig`) or native (`NexusMcpServerLaunchConfig`). Exported for
 * `$.mcp.connect` (mods/modMcp.ts), which answers with the name the pool
 * already runs a plugin's server under.
 */
export function sameMCPServerConfig(
  a: NexusMcpServerLaunchConfig | MCPServerConfig | undefined,
  b: NexusMcpServerLaunchConfig | MCPServerConfig | undefined,
): boolean {
  return configsEqual(a, b)
}

export type MCPPoolOptions = {
  cwd: string
  /** The booting runtime's fs; omitted → the realm-global slot (tests). */
  fs?: RuntimeFs
  /** Additional servers (e.g. contributed by enabled plugins) merged after
   *  the project `.velloc/mcp.json`. On name collision the existing config
   *  wins and the plugin server is skipped. */
  extraServers?: MCPServerConfigWithName[]
  /**
   * Security: whether the pool reads the project's server file under `cwd`.
   * `false` for a session type confined to one plugin's servers (F-25); the
   * file is then never read. Default `true`.
   */
  projectServers?: boolean
  /**
   * How the settings-configured ("native") servers are driven — in the
   * worker, over the host's primitives (`createWorkerMcpOperations`,
   * workerServers.ts). Absent (mock host, browser mode) → the pool is
   * browser transports only.
   */
  nativeBridge?: McpBridgeOperations
  /**
   * Contract: no server of this pool connects before it settles (the pool
   * this one replaces has closed). A rejection counts as settled.
   */
  startAfter?: Promise<void>
  /**
   * The settings-configured servers (`mcp.servers` plus plugin stdio servers) with
   * full launch configs, re-read on every refresh. Required for any to connect.
   */
  loadNativeServers?: () => Promise<Array<{
    id: string
    config: NexusMcpServerLaunchConfig
  }>>
  /** Waits before each retry of a settings server whose connect failed; defaults to `NATIVE_CONNECT_RETRY_DELAYS_MS`. */
  nativeConnectRetryDelaysMs?: readonly number[]
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('MCP tool call aborted.')
}

/** Resolve when `previous` settles, or reject as soon as `signal` aborts. */
function waitForTurn(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous
  if (signal.aborted) return Promise.reject(abortError(signal))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    void previous.then(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    })
  })
}

/** The config carries its own `Authorization` header (an API key or token). */
function carriesAuthorization(headers: Record<string, string> | undefined): boolean {
  return Object.keys(headers ?? {}).some(name => name.toLowerCase() === 'authorization')
}

/** An `Authorization` value holding no credential: empty after its scheme
 *  (an empty variable) or still naming an unresolved `${...}` variable. */
function lacksCredential(value: string): boolean {
  if (/\$\{[^}]*\}/.test(value)) return true
  const trimmed = value.trim()
  return trimmed === '' || /^(bearer|basic)$/i.test(trimmed)
}

/** `headers` without an `Authorization` header that holds no credential, so
 *  the server is reached as unsigned and a sign-in applies (F-10). */
function withoutEmptyAuthorization(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!headers) return headers
  const kept = Object.entries(headers).filter(
    ([name, value]) => name.toLowerCase() !== 'authorization' || !lacksCredential(value),
  )
  return kept.length === Object.keys(headers).length ? headers : Object.fromEntries(kept)
}

/** `config` with `withoutEmptyAuthorization` applied to its headers. */
function withUsableHeaders<T extends { headers?: Record<string, string> }>(config: T): T {
  const headers = withoutEmptyAuthorization(config.headers)
  if (headers === config.headers) return config
  const { headers: _dropped, ...rest } = config
  return (Object.keys(headers ?? {}).length ? { ...rest, headers } : rest) as T
}

/** What a native connect sends for `config`: an http server's headers
 *  without an `Authorization` that holds no credential. */
function sentNativeConfig(config: NexusMcpServerLaunchConfig): NexusMcpServerLaunchConfig {
  return launchTransportKind(config) === 'http' ? withUsableHeaders(config) : config
}

/** `config` with a sign-in's headers laid over its own. */
function withSignInHeaders(
  config: NexusMcpServerLaunchConfig,
  auth: McpConnectAuth | undefined,
): NexusMcpServerLaunchConfig {
  if (!auth) return config
  return { ...config, headers: { ...(config.headers ?? {}), ...auth.headers } }
}

/** The host's in-band answer for a server its port service never connected. */
function isNativeServerNotConnected(error: string | undefined): boolean {
  return typeof error === 'string' && error.startsWith(MCP_NOT_CONNECTED)
}

export class MCPPool {
  private readonly cwd: string
  private fs?: RuntimeFs
  private extraServers: MCPServerConfigWithName[]
  private readonly projectServers: boolean
  private readonly projectNames = new Set<string>()
  private readonly nativeBridge?: McpBridgeOperations
  private readonly startAfter: Promise<void>
  private loadNativeServers?: NonNullable<MCPPoolOptions['loadNativeServers']>
  private readonly servers = new Map<string, LiveServerLink>()
  /** Set by `shutdown`; a connect that settles afterwards is undone. */
  private closed = false
  /** In-flight reconnects of native servers from `dispatchCall`, by name. */
  private readonly reconnecting = new Map<string, Promise<void>>()
  /**
   * The one `init` run, memoised so a second concurrent caller awaits the
   * first instead of returning before any server is registered. Cleared
   * when the run throws, so the next `init` starts over.
   */
  private initRun: Promise<void> | null = null
  /** Per-name in-flight connects (browser and native) — never two at once. */
  private readonly connecting = new Map<string, Promise<void>>()
  /** When each server last connected or finished a call; absent once parked. */
  private readonly lastActiveAt = new Map<string, number>()
  /** Calls running per server; a server with one is never parked. */
  private readonly callsRunning = new Map<string, number>()
  /** Tail of each server's exclusive-call queue. Never rejects. */
  private readonly exclusiveTails = new Map<string, Promise<void>>()
  private readonly serversChangedListeners = new Set<() => void>()
  private readonly authorizedListeners = new Set<() => void>()
  private readonly unwatchSignIns: () => void
  private readonly nativeRetries: NativeConnectRetries
  /** The config each server's retry count belongs to; another config starts the count again. */
  private readonly retryConfigs = new Map<string, NexusMcpServerLaunchConfig>()

  constructor(options: MCPPoolOptions) {
    this.cwd = options.cwd
    this.fs = options.fs
    this.extraServers = options.extraServers ?? []
    this.projectServers = options.projectServers ?? true
    this.nativeBridge = options.nativeBridge
    this.startAfter = options.startAfter?.catch(() => undefined) ?? Promise.resolve()
    this.loadNativeServers = options.loadNativeServers
    this.nativeRetries = new NativeConnectRetries(options.nativeConnectRetryDelaysMs)
    this.unwatchSignIns = this.watchSignIns()
  }

  /**
   * Read through another holder's fs and settings loader from now on. The
   * bridge, cwd and extra servers stay the creator's. Contract: a holder's
   * sources must stay usable while it holds the pool.
   */
  setSources(sources: Pick<MCPPoolOptions, 'fs' | 'loadNativeServers'>): void {
    this.fs = sources.fs
    this.loadNativeServers = sources.loadNativeServers
  }

  /** Names the project's `.nexus/mcp.json` holds; filled by `init`. */
  get projectServerNames(): ReadonlySet<string> {
    return this.projectNames
  }

  /**
   * Take a new plugin browser-track list: a server dropped or changed is
   * disconnected, a new or changed one connects. A name the project or a
   * native server holds stays theirs. Never rejects.
   */
  async setExtraServers(next: MCPServerConfigWithName[]): Promise<void> {
    const before = new Map(this.extraServers.map(entry => [entry.name, entry]))
    this.extraServers = next
    if (!this.initRun) return
    await this.initRun.catch(() => undefined)
    const wanted = new Map(next.map(entry => [entry.name, entry]))
    const names = new Set([...before.keys(), ...wanted.keys()])
    await Promise.all(
      Array.from(names, async name => {
        if (this.closed || this.projectNames.has(name)) return
        const { name: _old, ...oldConfig } = before.get(name) ?? { name }
        const target = wanted.get(name)
        const { name: _new, ...newConfig } = target ?? { name }
        if (before.has(name) && target && configsEqual(oldConfig as MCPServerConfig, newConfig as MCPServerConfig)) return
        const existing = this.servers.get(name)
        if (existing && existing.nativeServerId !== undefined) return
        if (existing) {
          this.servers.delete(name)
          this.lastActiveAt.delete(name)
          await disconnectMCPServer(existing)
          this.notifyServersChanged()
        }
        if (target && !this.closed) await this.connect(target)
      }),
    )
  }

  /**
   * Take a plugin reload: the new browser-track list, the native list as the
   * settings loader now returns it, and a relaunch of each native server
   * whose config names a stored secret in `changedSecrets` (a server reads
   * its secrets when it starts).
   */
  async followPluginReload(
    browserServers: MCPServerConfigWithName[],
    changedSecrets: ReadonlySet<string>,
  ): Promise<void> {
    await this.setExtraServers(browserServers)
    await this.refreshNativeServers()
    const readsChanged = this.listServers()
      .filter(server => {
        const config = server.nativeConfig ? JSON.stringify(server.nativeConfig) : ''
        return Array.from(changedSecrets).some(name => config.includes(`{{secret:${name}}}`))
      })
      .map(server => server.name)
    await this.restartNativeServers(readsChanged)
  }

  /** Relaunch the named native servers with their recorded config; a server
   *  reads its stored secrets when it starts. Never rejects. */
  async restartNativeServers(names: readonly string[]): Promise<void> {
    const bridge = this.nativeBridge
    if (!bridge) return
    await Promise.all(
      names.map(async name => {
        const server = this.servers.get(name)
        if (!server?.nativeConfig || server.nativeServerId === undefined) return
        const config = server.nativeConfig
        await this.disconnectAndEvict(bridge, server)
        if (!this.closed && !this.servers.has(name)) await this.connectNative(bridge, name, config)
      }),
    )
  }

  init(): Promise<void> {
    if (!this.initRun) {
      this.initRun = this.runInit().catch(err => {
        this.initRun = null
        throw err
      })
    }
    return this.initRun
  }

  private async runInit(): Promise<void> {
    const configs = this.projectServers ? await loadMCPConfig(this.cwd, this.fs) : []
    if (this.closed) return
    const names = new Set(configs.map(entry => entry.name))
    for (const name of names) this.projectNames.add(name)
    const merged = [...configs]
    for (const extra of this.extraServers) {
      if (names.has(extra.name)) {
        console.warn(
          `[mcp] Plugin server "${extra.name}" skipped — a server with that name is already configured.`,
        )
        continue
      }
      names.add(extra.name)
      merged.push(extra)
    }
    await Promise.all([
      ...merged.map(entry => this.connect(entry)),
      this.connectNativeServers(names),
    ])
  }

  /** Run `work` as the only connect for `name`, once `startAfter` settles; a
   *  concurrent caller for the same name shares the run already in flight. */
  private connectOnce(name: string, work: () => Promise<void>): Promise<void> {
    const inFlight = this.connecting.get(name)
    if (inFlight) return inFlight
    const run = this.startAfter.then(() => (this.closed ? undefined : work())).finally(() => {
      this.connecting.delete(name)
      if (!this.closed && this.servers.get(name)?.status === 'connected') this.notifyAuthorized()
      this.notifyServersChanged()
    })
    this.connecting.set(name, run)
    return run
  }

  private connect(entry: MCPServerConfigWithName): Promise<void> {
    const { name, ...config } = entry
    // The recorded config stays as given; only what is sent drops a header with no credential.
    const sent = config.type === 'http' ? withUsableHeaders(config) : config
    return this.connectOnce(name, async () => {
      const server = await this.withSignIn(
        sent.type === 'http' ? sent.url : undefined,
        sent.type === 'http' && carriesAuthorization(sent.headers),
        auth =>
          connectMCPServer({ cwd: this.cwd, name, config: sent, fs: this.fs, ...(auth ? { auth } : {}) })
            .then(server => ({ ...server, config })),
        () => ({ name, config, status: 'needs-auth', tools: [], error: mcpSignInRequiredMessage(name) }),
      )
      if (this.closed) {
        await disconnectMCPServer(server)
        return
      }
      this.servers.set(name, server)
    })
  }

  /**
   * Retry every server left in `status: 'failed'` — once per call. A failed
   * entry keeps its `error` until a retry replaces it (a new failure reason
   * or a connected server). Browser/plugin servers reconnect with their
   * stored config; settings-configured ones are retried inside
   * `refreshNativeServers`. Then reconcile the settings-configured list.
   * Never rejects.
   */
  async refresh(): Promise<void> {
    const failedBrowser = Array.from(this.servers.values()).filter(
      server =>
        server.nativeServerId === undefined
        && server.status === 'failed'
        && server.config !== undefined,
    )
    await Promise.all([
      ...failedBrowser.map(server =>
        this.addServer({ name: server.name, ...server.config! }).catch(err =>
          console.warn(`[mcp] Server "${server.name}" retry failed:`, err),
        ),
      ),
      this.refreshNativeServers().catch(err =>
        console.warn('[mcp] Native pool refresh failed:', err),
      ),
    ])
  }

  /**
   * Connect the settings-configured servers; best-effort (failures become
   * `status: 'failed'`). A name already taken by a browser/plugin server wins.
   */
  private async connectNativeServers(taken: Set<string>): Promise<void> {
    const bridge = this.nativeBridge
    if (!bridge || !this.loadNativeServers) return
    let entries: Array<{ id: string; config: NexusMcpServerLaunchConfig }>
    try {
      entries = await this.loadNativeServers()
    } catch (err) {
      console.warn('[mcp] loadNativeServers failed:', err)
      return
    }
    if (this.closed) return
    await this.addNativeServers(bridge, entries, taken)
  }

  /**
   * Connect each summary not already in `taken`, recording the outcome
   * (connected / failed) in the pool. `taken` is mutated as servers are
   * claimed so concurrent additions don't double-register a name. Shared
   * by initial discovery (`connectNativeServers`) and the per-new-session
   * `refreshNativeServers` add path.
   */
  private async addNativeServers(
    bridge: McpBridgeOperations,
    entries: Array<{ id: string; config: NexusMcpServerLaunchConfig }>,
    taken: Set<string>,
  ): Promise<void> {
    await Promise.all(
      entries.map(async entry => {
        const name = entry.id
        if (taken.has(name)) {
          console.warn(
            `[mcp] Native server "${name}" skipped — a server with that name is already configured.`,
          )
          return
        }
        taken.add(name)
        await this.connectNative(bridge, name, entry.config)
      }),
    )
  }

  /**
   * Connect one settings-configured server and record the outcome. Name-level
   * single-flight via `connectOnce`. A failed entry already in the pool stays
   * as it is (with its reason) until this attempt settles.
   */
  private connectNative(
    bridge: McpBridgeOperations,
    name: string,
    config: NexusMcpServerLaunchConfig,
  ): Promise<void> {
    return this.connectOnce(name, async () => {
      const server = await this.withSignIn(
        launchTransportKind(config) === 'http' ? config.url : undefined,
        carriesAuthorization(sentNativeConfig(config).headers),
        auth => this.connectNativeAttempt(bridge, name, config, auth),
        () => ({
          name,
          nativeServerId: name,
          nativeConfig: config,
          status: 'needs-auth',
          tools: [],
          error: mcpSignInRequiredMessage(name),
        }),
      )
      if (this.closed) {
        if (server.status === 'connected') await this.disconnectQuietly(bridge, name)
        return
      }
      this.servers.set(name, server)
      if (server.status === 'failed') this.armNativeRetry(bridge, name, config)
      else {
        this.nativeRetries.connected(name)
        this.retryConfigs.delete(name)
      }
    })
  }

  /** Connects `name` again later while it is still failed with this same config. */
  private armNativeRetry(bridge: McpBridgeOperations, name: string, config: NexusMcpServerLaunchConfig): void {
    if (!configsEqual(this.retryConfigs.get(name), config)) {
      this.nativeRetries.connected(name)
      this.retryConfigs.set(name, config)
    }
    this.nativeRetries.failed(name, () => {
      const current = this.servers.get(name)
      if (this.closed || current?.status !== 'failed' || current.nativeConfig !== config) return
      void this.connectNative(bridge, name, config).catch(err => {
        console.warn(`[mcp] Native server "${name}" retry threw:`, err)
      })
    })
  }

  /** One connect of a settings-configured server; `nativeConfig` stays the
   *  config without the sign-in, which is added per connect. */
  private async connectNativeAttempt(
    bridge: McpBridgeOperations,
    name: string,
    config: NexusMcpServerLaunchConfig,
    auth: McpConnectAuth | undefined,
  ): Promise<LiveServerLink> {
    const server: LiveServerLink = {
      name,
      nativeServerId: name,
      nativeConfig: config,
      status: 'connecting',
      tools: [],
    }
    try {
      const result = await bridge.connect(name, withSignInHeaders(sentNativeConfig(config), auth))
      if (result.ok) {
        server.status = 'connected'
        server.tools = result.tools
        if (result.instructions !== undefined) server.instructions = result.instructions
        this.lastActiveAt.set(name, Date.now())
      } else {
        server.status = isMcpUnauthorized(result.error) ? 'needs-auth' : 'failed'
        server.error = result.error ?? 'connect failed'
        console.warn(
          `[mcp] Native server "${name}" connect failed:`,
          server.error,
        )
      }
    } catch (err) {
      server.status = 'failed'
      server.error = err instanceof Error ? err.message : String(err)
      console.warn(`[mcp] Native server "${name}" connect threw:`, err)
    }
    return server
  }

  /**
   * Runs `attempt` with the sign-in `url` holds (F-10), waiting for the boot
   * to install the service. A missing sign-in the server asked for gives
   * `placeholder()` without connecting; a 401 is tried once more with a
   * sign-in renewed or usable by then, else records that the server asks for
   * one. A renewal that failed for a reason that may pass leaves the server
   * `failed`, still signed in, for a later refresh.
   */
  private async withSignIn(
    url: string | undefined,
    ownCredentials: boolean,
    attempt: (auth: McpConnectAuth | undefined) => Promise<LiveServerLink>,
    placeholder: () => LiveServerLink,
  ): Promise<LiveServerLink> {
    const service = !url ? null : ownCredentials ? currentMcpOAuthService() : await whenMcpOAuthService()
    if (!url || !service) {
      const server = await attempt(undefined)
      const late = !ownCredentials && server.status === 'needs-auth' ? currentMcpOAuthService() : null
      return url && late ? this.retryUnsigned(late, url, server, attempt) : server
    }
    if (ownCredentials) {
      // The person's own credential replaces any sign-in the server waited for.
      const server = await attempt(undefined)
      if (server.status === 'connected') await service.clearRequired(url).catch(() => {})
      else if (server.status === 'needs-auth') await service.markRequired(url).catch(() => {})
      return server
    }
    const renewalFailed = (err: unknown, link: LiveServerLink): LiveServerLink | null =>
      err instanceof McpSignInRenewalError ? { ...link, status: 'failed', error: err.message } : null
    let auth: McpConnectAuth | 'required' | null
    try {
      auth = await service.connectAuth(url)
    } catch (err) {
      const failed = renewalFailed(err, placeholder())
      if (failed) return failed
      auth = null
    }
    if (auth === 'required') return placeholder()
    let server = await attempt(auth ?? undefined)
    if (server.status !== 'needs-auth') return server
    if (!auth) return this.retryUnsigned(service, url, server, attempt)
    try {
      if (await service.handleUnauthorized(url)) {
        const renewed = await service.connectAuth(url).catch(() => null)
        if (renewed && renewed !== 'required') server = await attempt(renewed)
      }
    } catch (err) {
      const failed = renewalFailed(err, server)
      if (!failed) throw err
      server = failed
    }
    return server
  }

  /** An unsigned connect met 401: connect once more if a sign-in is usable
   *  now, else record that the server asks for one. */
  private async retryUnsigned(
    service: McpOAuthService,
    url: string,
    server: LiveServerLink,
    attempt: (auth: McpConnectAuth | undefined) => Promise<LiveServerLink>,
  ): Promise<LiveServerLink> {
    const auth = await service.connectAuth(url).catch(() => null)
    if (auth && auth !== 'required') return attempt(auth)
    await service.markRequired(url)
    return server
  }

  /** The launch config with the current sign-in's headers, if it has one. */
  private async signedInConfig(config: NexusMcpServerLaunchConfig): Promise<NexusMcpServerLaunchConfig> {
    const service = currentMcpOAuthService()
    const sent = sentNativeConfig(config)
    if (!service || !config.url || launchTransportKind(config) !== 'http') return sent
    const auth = await service.connectAuth(config.url).catch(() => null)
    return auth && auth !== 'required' ? withSignInHeaders(sent, auth) : sent
  }

  /** Follows the realm's sign-in service: a server signed in to reconnects
   *  with it, one signed out of stops and waits for a new sign-in (F-10). */
  private watchSignIns(): () => void {
    let off: (() => void) | null = null
    const attach = (): void => {
      off?.()
      off = currentMcpOAuthService()?.onAuthChanged((url, signedIn, stored) => {
        void this.followSignIn(url, signedIn, stored === true).catch(err =>
          console.warn('[mcp] following a sign-in failed:', err),
        )
      }) ?? null
    }
    const offHolder = onMcpOAuthServiceChanged(attach)
    attach()
    return () => {
      offHolder()
      off?.()
    }
  }

  /** A `stored` sign-in, announced at boot, leaves connected servers alone. */
  private async followSignIn(url: string, signedIn: boolean, stored = false): Promise<void> {
    if (this.closed) return
    const target = normalizeMcpServerUrl(url)
    const matches = Array.from(this.servers.values()).filter(server => {
      const own = mcpSignInUrl(server)
      return own !== undefined && normalizeMcpServerUrl(own) === target
    })
    if (signedIn) {
      const targets = stored ? matches.filter(server => server.status !== 'connected') : matches
      await Promise.all(targets.map(server => this.reconnectSignedIn(server)))
      return
    }
    await Promise.all(
      matches.filter(server => server.status === 'connected').map(server => this.parkNeedingSignIn(server)),
    )
  }

  /** Connect `server` again with the current sign-in, while it is still this pool's entry. */
  private async reconnectSignedIn(server: LiveServerLink): Promise<void> {
    if (this.closed || this.servers.get(server.name) !== server) return
    if (server.nativeServerId !== undefined) {
      if (!this.nativeBridge || !server.nativeConfig) return
      if (server.status === 'connected') await this.disconnectQuietly(this.nativeBridge, server.nativeServerId)
      await this.connectNative(this.nativeBridge, server.name, server.nativeConfig)
      return
    }
    if (!server.config) return
    if (server.status === 'connected') await disconnectMCPServer(server)
    await this.connect({ name: server.name, ...server.config })
  }

  /** Stop `server` and list it as needing a sign-in, or as `failed` with
   *  `failure` when its sign-in is kept but could not be renewed. */
  private async parkNeedingSignIn(server: LiveServerLink, failure?: string): Promise<void> {
    if (this.servers.get(server.name) !== server) return
    if (server.nativeServerId !== undefined) {
      if (this.nativeBridge && server.status === 'connected') {
        await this.disconnectQuietly(this.nativeBridge, server.nativeServerId)
      }
    } else if (server.client) {
      await disconnectMCPServer(server)
    }
    server.status = failure === undefined ? 'needs-auth' : 'failed'
    server.error = failure ?? mcpSignInRequiredMessage(server.name)
    this.notifyServersChanged()
  }

  /** A call met 401: true once a renewed sign-in reconnected the server;
   *  otherwise the server is listed as needing a sign-in. */
  private async recoverFromUnauthorized(server: LiveServerLink): Promise<boolean> {
    const url = mcpSignInUrl(server)
    const service = url ? currentMcpOAuthService() : null
    let renewed = false
    try {
      renewed = !!url && !!service && (await service.handleUnauthorized(url))
    } catch (err) {
      if (!(err instanceof McpSignInRenewalError)) throw err
      await this.parkNeedingSignIn(server, err.message)
      return false
    }
    if (renewed) {
      await this.reconnectSignedIn(server)
      return this.servers.get(server.name)?.status === 'connected'
    }
    if (url && service) await service.markRequired(url)
    await this.parkNeedingSignIn(server)
    return false
  }

  /**
   * Hear a server become connected — after a sign-in, a retry, or a connect
   * that was still in flight when the runtime was built — so a runtime can
   * offer its tools mid-session (F-10). Returns the unsubscribe.
   */
  onServersAuthorized(listener: () => void): () => void {
    this.authorizedListeners.add(listener)
    return () => {
      this.authorizedListeners.delete(listener)
    }
  }

  private notifyAuthorized(): void {
    for (const listener of Array.from(this.authorizedListeners)) {
      try {
        listener()
      } catch (err) {
        console.warn('[mcp] servers-authorized listener threw:', err)
      }
    }
  }

  /**
   * In-flight refresh: concurrent `refreshNativeServers` calls share it, so diff
   * passes never interleave.
   */
  private refreshInFlight: Promise<void> | null = null

  /**
   * Reconcile native servers against settings.json: add new, remove missing,
   * replace drifted configs. Browser-transport servers are never touched.
   * settings.json is authoritative: a call in flight on a removed server gets a
   * tool error. Serialised via `refreshInFlight`.
   */
  async refreshNativeServers(): Promise<void> {
    if (this.refreshInFlight) {
      return this.refreshInFlight
    }
    const bridge = this.nativeBridge
    const load = this.loadNativeServers
    if (!bridge || !load) return
    this.refreshInFlight = this.doRefreshNativeServers(bridge, load).finally(() => {
      this.refreshInFlight = null
    })
    return this.refreshInFlight
  }

  private async doRefreshNativeServers(
    bridge: McpBridgeOperations,
    load: NonNullable<MCPPoolOptions['loadNativeServers']>,
  ): Promise<void> {
    let entries: Array<{ id: string; config: NexusMcpServerLaunchConfig }>
    try {
      entries = await load()
    } catch (err) {
      console.warn('[mcp] loadNativeServers (refresh) failed:', err)
      return
    }
    if (this.closed) return

    // Build the "what should be live" set keyed by id, plus the
    // "what IS live and native" set. The native-only filter is
    // critical: we never touch browser-transport / plugin-extra
    // servers from this code path.
    const desired = new Map(entries.map(e => [e.id, e]))
    const liveNative = new Map<string, LiveServerLink>()
    for (const [name, server] of this.servers) {
      if (server.nativeServerId !== undefined) {
        liveNative.set(name, server)
      }
    }

    // Compute three buckets. `replaces` collapses to "disconnect then
    // re-add" so we run each id through a single connect path
    // (`addNativeServers`).
    const additions: Array<{ id: string; config: NexusMcpServerLaunchConfig }> = []
    const removals: LiveServerLink[] = []
    const replaces: Array<{ id: string; config: NexusMcpServerLaunchConfig }> = []
    // Same config, left failed by an earlier connect: retried once here.
    const retries: Array<{ id: string; config: NexusMcpServerLaunchConfig }> = []

    for (const [id, entry] of desired) {
      const existing = liveNative.get(id)
      if (!existing) {
        additions.push(entry)
        continue
      }
      if (
        existing.nativeConfig !== undefined
        && !configsEqual(existing.nativeConfig, entry.config)
      ) {
        replaces.push(entry)
      } else if (existing.status === 'failed') {
        retries.push(entry)
      }
    }
    for (const [id, server] of liveNative) {
      if (!desired.has(id)) {
        removals.push(server)
      }
    }

    if (
      additions.length === 0
      && removals.length === 0
      && replaces.length === 0
      && retries.length === 0
    ) {
      return
    }

    // Replaces and removes both disconnect first. Run them in
    // parallel so a slow disconnect on one server doesn't block the
    // reconnect of another. After the disconnects settle we run the
    // adds (which include the freshly-removed replaces) in one
    // batch so id collisions can't happen mid-reconnect.
    await Promise.all([
      ...removals.map(server => this.disconnectAndEvict(bridge, server)),
      ...replaces.map(entry => {
        const existing = liveNative.get(entry.id)
        return existing
          ? this.disconnectAndEvict(bridge, existing)
          : Promise.resolve()
      }),
    ])

    // Carry the just-evicted replaces into the add bucket; this is
    // the "reconnect with new config" step.
    const adds = [...additions, ...replaces]
    await Promise.all([
      // `taken` is built from the post-eviction `this.servers` so the
      // re-adds don't trip the collision warn-and-skip in
      // `addNativeServers`.
      adds.length > 0
        ? this.addNativeServers(bridge, adds, new Set(this.servers.keys()))
        : Promise.resolve(),
      ...retries.map(entry => this.connectNative(bridge, entry.id, entry.config)),
    ])
  }

  /**
   * Disconnect a native server via the bridge and drop it from
   * `this.servers`. Best-effort: a disconnect failure is logged but
   * still proceeds with eviction — leaving the entry around after a
   * removed-in-settings event would be worse than a leaked C++
   * connection (which the host process will reap on next browser
   * restart anyway). Mirrors `shutdown` for the disconnect call.
   */
  private async disconnectAndEvict(
    bridge: McpBridgeOperations,
    server: LiveServerLink,
  ): Promise<void> {
    if (server.nativeServerId === undefined) return
    // Marked first: a call arriving while the child stops must not relaunch it.
    server.status = 'closed'
    this.evicting.add(server)
    await this.reconnecting.get(server.name)
    // A launch already under way settles first; the entry it registered goes too.
    await this.launching.get(server.name)
    const current = this.servers.get(server.name)
    const launched =
      current !== server && current?.nativeServerId === server.nativeServerId ? current : undefined
    if (launched) {
      launched.status = 'closed'
      this.evicting.add(launched)
    }
    try {
      await bridge.disconnect(server.nativeServerId)
    } catch (err) {
      console.warn(
        `[mcp] Native server "${server.name}" disconnect (refresh) failed:`,
        err instanceof Error ? err.message : err,
      )
    }
    const held = this.servers.get(server.name)
    if (held !== undefined && (held === server || held === launched)) this.servers.delete(server.name)
    this.notifyServersChanged()
  }

  private async disconnectQuietly(bridge: McpBridgeOperations, id: string): Promise<void> {
    try {
      await bridge.disconnect(id)
    } catch (err) {
      console.warn(`[mcp] Native server "${id}" disconnect failed:`, err instanceof Error ? err.message : err)
    }
  }

  /** In-flight `addServer` connects, by name — see `addServer`. */
  private readonly adding = new Map<string, Promise<LiveServerLink>>()

  /**
   * Connect one browser-transport server after `init` (`$.mcp.connect`). A
   * registered name wins unless it is a failed or closed server with the same
   * config. Concurrent calls share one connect. Never rejects.
   */
  addServer(entry: MCPServerConfigWithName): Promise<LiveServerLink> {
    const inFlight = this.adding.get(entry.name)
    if (inFlight) return inFlight
    const { name, ...config } = entry
    const existing = this.servers.get(name)
    const retry =
      existing !== undefined
      && existing.nativeServerId === undefined
      && (existing.status === 'failed' || existing.status === 'closed')
      && configsEqual(existing.config, config as MCPServerConfig)
    if (existing && !retry) return Promise.resolve(existing)
    const run = (async () => {
      if (existing) await disconnectMCPServer(existing)
      await this.connect(entry)
      return this.servers.get(name)!
    })().finally(() => {
      this.adding.delete(name)
    })
    this.adding.set(name, run)
    return run
  }

  /** In-flight `launchNativeServer` runs, by name — see `launchNativeServer`. */
  private readonly launching = new Map<string, Promise<LiveServerLink | undefined>>()
  /** Native entries `disconnectAndEvict` is stopping; never relaunched. */
  private readonly evicting = new WeakSet<LiveServerLink>()

  /**
   * Launch one native server after `init` (`$.mcp.connect`): a failed or
   * closed native entry under `name` with the same config is relaunched
   * unless it is being evicted — with any config when the caller, having
   * checked the name is its own, passes `replaceConfig`; a name the pool does
   * not hold is launched. Any other entry is answered as it is. Concurrent
   * calls share one launch. Undefined without a bridge or after shutdown.
   */
  launchNativeServer(
    name: string,
    config: NexusMcpServerLaunchConfig,
    options: { replaceConfig?: boolean } = {},
  ): Promise<LiveServerLink | undefined> {
    const inFlight = this.launching.get(name)
    if (inFlight) return inFlight
    const bridge = this.nativeBridge
    const existing = this.servers.get(name)
    if (!bridge || this.closed) return Promise.resolve(bridge ? existing : undefined)
    const retry =
      existing !== undefined
      && existing.nativeServerId !== undefined
      && (existing.status === 'failed' || existing.status === 'closed')
      && !this.evicting.has(existing)
      && (options.replaceConfig === true || configsEqual(existing.nativeConfig, config))
    if (existing && !retry) return Promise.resolve(existing)
    const run = (async () => {
      // The failed entry stays listed, with its reason, until the launch settles.
      if (existing) await this.disconnectQuietly(bridge, existing.nativeServerId!)
      await this.connectNative(bridge, name, config)
      return this.servers.get(name)
    })().finally(() => {
      this.launching.delete(name)
    })
    this.launching.set(name, run)
    return run
  }

  /** Whether a server is registered under `name`, in any status. */
  hasServer(name: string): boolean {
    return this.servers.has(name)
  }

  listServers(): LiveServerLink[] {
    return Array.from(this.servers.values())
  }

  /**
   * Hear every change to `listServers()`: a connect settling (connected or
   * failed), a server removed, the pool shut down. Not called for an idle
   * stdio server being parked — its entry does not change. Returns the
   * unsubscribe.
   */
  onServersChanged(listener: () => void): () => void {
    this.serversChangedListeners.add(listener)
    return () => {
      this.serversChangedListeners.delete(listener)
    }
  }

  private notifyServersChanged(): void {
    for (const listener of Array.from(this.serversChangedListeners)) {
      try {
        listener()
      } catch (err) {
        console.warn('[mcp] servers-changed listener threw:', err)
      }
    }
  }

  getServer(name: string): LiveServerLink | undefined {
    return this.servers.get(name)
  }

  listAllTools(): Array<{ server: string; tool: MCPToolDescriptor }> {
    const result: Array<{ server: string; tool: MCPToolDescriptor }> = []
    for (const server of this.servers.values()) {
      if (server.status !== 'connected') continue
      for (const tool of server.tools) {
        result.push({ server: server.name, tool })
      }
    }
    return result
  }

  /**
   * Invoke one tool. A tool its server does not mark `readOnlyHint` starts
   * only after every earlier such call on the same server has settled (the
   * pool is shared by a session's agents, and one server holds one state); an
   * abort while waiting rejects without calling. Read-only calls never wait.
   */
  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const readOnly = this.servers
      .get(serverName)
      ?.tools.find(tool => tool.name === toolName)?.readOnlyHint === true
    if (readOnly) {
      return this.trackCall(serverName, () =>
        this.dispatchCall(serverName, toolName, args, signal),
      )
    }
    const previous = this.exclusiveTails.get(serverName) ?? Promise.resolve()
    let finish!: () => void
    const own = new Promise<void>(resolve => {
      finish = resolve
    })
    const tail = previous.then(() => own)
    this.exclusiveTails.set(serverName, tail)
    try {
      await waitForTurn(previous, signal)
      return await this.trackCall(serverName, () =>
        this.dispatchCall(serverName, toolName, args, signal),
      )
    } finally {
      finish()
      // Forget the tail only once it has settled: an aborted call still
      // queued behind a running one must keep the queue closed until then.
      void tail.then(() => {
        if (this.exclusiveTails.get(serverName) === tail) {
          this.exclusiveTails.delete(serverName)
        }
      })
    }
  }

  private async trackCall<T>(serverName: string, run: () => Promise<T>): Promise<T> {
    this.callsRunning.set(serverName, (this.callsRunning.get(serverName) ?? 0) + 1)
    try {
      return await run()
    } finally {
      const left = (this.callsRunning.get(serverName) ?? 1) - 1
      if (left > 0) this.callsRunning.set(serverName, left)
      else this.callsRunning.delete(serverName)
      this.lastActiveAt.set(serverName, Date.now())
    }
  }

  /**
   * Stop each connected stdio server that has run no call for `idleMs`. Its
   * entry keeps `status: 'connected'` and its tools, so the session's tool
   * list is unchanged; the next call meets "not connected" and reconnects in
   * `dispatchCall`. A parked server is not parked again until it is used.
   * Returns the names stopped.
   */
  async parkIdleStdioServers(idleMs: number, now: number = Date.now()): Promise<string[]> {
    const bridge = this.nativeBridge
    if (!bridge) return []
    const idle = Array.from(this.servers.values()).filter(server => {
      if (server.nativeServerId === undefined || server.status !== 'connected') return false
      if (!server.nativeConfig || launchTransportKind(server.nativeConfig) !== 'stdio') return false
      if (this.callsRunning.has(server.name) || this.connecting.has(server.name)) return false
      const since = this.lastActiveAt.get(server.name)
      return since !== undefined && now - since >= idleMs
    })
    await Promise.all(
      idle.map(async server => {
        this.lastActiveAt.delete(server.name)
        try {
          await bridge.disconnect(server.nativeServerId!)
        } catch (err) {
          console.warn(
            `[mcp] Native server "${server.name}" idle stop failed:`,
            err instanceof Error ? err.message : err,
          )
        }
      }),
    )
    return idle.map(server => server.name)
  }

  private async dispatchCall(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const server = this.servers.get(serverName)
    if (!server) {
      throw new Error(`MCP server "${serverName}" is not registered.`)
    }
    if (server.nativeServerId !== undefined) {
      if (!this.nativeBridge) {
        throw new Error(
          `MCP server "${serverName}" is native but no native bridge is available.`,
        )
      }
      if (server.status === 'needs-auth') throw new Error(mcpSignInRequiredMessage(serverName))
      if (server.status !== 'connected') {
        throw new Error(
          mcpNotConnectedText(serverName, server.status),
        )
      }
      const nativeBridge = this.nativeBridge
      const nativeServerId = server.nativeServerId
      let out = await nativeBridge.callTool(nativeServerId, toolName, args, signal)
      // "Not connected" means the frame never reached a server: its stdio
      // child exited or was parked idle, or the runtime's host port was
      // replaced under a live pool (a newer window hands the SharedWorker its
      // own) and the child died with the old connection. Connect it again on
      // the current port and retry once.
      if (!out.ok && isNativeServerNotConnected(out.error)) {
        await this.reconnectNative(nativeBridge, server)
        if (server.status !== 'connected' || this.servers.get(serverName) !== server) {
          throw new Error(
            server.error ?? mcpNotConnectedText(serverName, server.status),
          )
        }
        out = await nativeBridge.callTool(nativeServerId, toolName, args, signal)
      }
      if (!out.ok && isMcpUnauthorized(out.error)) {
        if (!(await this.recoverFromUnauthorized(server))) {
          throw new Error(mcpSignInRequiredMessage(serverName))
        }
        out = await nativeBridge.callTool(nativeServerId, toolName, args, signal)
      }
      if (!out.ok) {
        throw new Error(out.error ?? `MCP tool "${toolName}" failed.`)
      }
      return out.result
    }
    if (server.status === 'needs-auth') throw new Error(mcpSignInRequiredMessage(serverName))
    try {
      return await invokeServerTool(server, toolName, args, signal)
    } catch (err) {
      if (!isMcpUnauthorized(err)) throw err
      if (!(await this.recoverFromUnauthorized(server))) {
        throw new Error(mcpSignInRequiredMessage(serverName))
      }
      return invokeServerTool(this.servers.get(serverName)!, toolName, args, signal)
    }
  }

  /**
   * Relaunch `server` with its own config, once for concurrent callers. Only
   * while it is still this pool's live entry: a server being evicted or a
   * closed pool is never relaunched. A failure marks the entry failed with
   * its reason, so the list shows it and the next refresh retries it.
   */
  private reconnectNative(bridge: McpBridgeOperations, server: LiveServerLink): Promise<void> {
    const inFlight = this.reconnecting.get(server.name)
    if (inFlight) return inFlight
    const live = () =>
      !this.closed && server.status === 'connected' && this.servers.get(server.name) === server
    if (!live()) return Promise.resolve()
    const run = (async () => {
      const result = server.nativeConfig !== undefined
        ? await bridge.connect(server.nativeServerId!, await this.signedInConfig(server.nativeConfig))
        : { ok: false as const, tools: [], error: mcpNoLaunchConfigText(server.name) }
      if (!live()) return
      if (result.ok) {
        server.tools = result.tools
        if (result.instructions !== undefined) server.instructions = result.instructions
        else delete server.instructions
        this.lastActiveAt.set(server.name, Date.now())
      } else {
        server.status = 'failed'
        server.error = result.error ?? 'connect failed'
        console.warn(`[mcp] Native server "${server.name}" reconnect failed:`, server.error)
      }
      this.notifyServersChanged()
    })().finally(() => {
      this.reconnecting.delete(server.name)
    })
    this.reconnecting.set(server.name, run)
    return run
  }

  /**
   * List the resources advertised by a connected MCP server
   * (`resources/list`). Browser-transport servers go through the SDK
   * `client.listResources()`. Native (stdio) servers are not supported yet
   * (the native bridge has no resources route) and throw. A server that
   * doesn't implement resources (method-not-found) yields an empty list.
   */
  async listResources(serverName: string): Promise<McpResourceDescriptor[]> {
    const server = this.servers.get(serverName)
    if (!server) {
      throw new Error(`MCP server "${serverName}" is not registered.`)
    }
    if (server.nativeServerId !== undefined) {
      throw new Error(
        `MCP server "${serverName}" is native; resource access is not supported yet.`,
      )
    }
    if (!server.client) {
      throw new Error(
        `MCP server "${serverName}" has no client (status: ${server.status}).`,
      )
    }
    let result: { resources?: unknown[] }
    try {
      result = await server.client.listResources()
    } catch (err) {
      if (isMethodNotFound(err)) return []
      throw err
    }
    const resources = Array.isArray(result.resources) ? result.resources : []
    return resources.map(raw => {
      const r = (raw ?? {}) as Record<string, unknown>
      return {
        uri: String(r.uri ?? ''),
        name: typeof r.name === 'string' ? r.name : undefined,
        description:
          typeof r.description === 'string' ? r.description : undefined,
        mimeType: typeof r.mimeType === 'string' ? r.mimeType : undefined,
        server: serverName,
      }
    })
  }

  /**
   * Read a specific resource by URI from a connected MCP server
   * (`resources/read`). Returns the SDK result (`{ contents: [...] }`).
   */
  async readResource(serverName: string, uri: string): Promise<unknown> {
    const server = this.servers.get(serverName)
    if (!server) {
      throw new Error(`MCP server "${serverName}" is not registered.`)
    }
    if (server.nativeServerId !== undefined) {
      throw new Error(
        `MCP server "${serverName}" is native; resource access is not supported yet.`,
      )
    }
    if (!server.client) {
      throw new Error(
        `MCP server "${serverName}" has no client (status: ${server.status}).`,
      )
    }
    return server.client.readResource({ uri })
  }

  async shutdown(): Promise<void> {
    this.closed = true
    this.nativeRetries.close()
    this.retryConfigs.clear()
    this.unwatchSignIns()
    const servers = Array.from(this.servers.values())
    // A connect still under way: its server is stopped too, not left to come
    // up beside the next pool's copy. Settled connects are in `servers`.
    const opening = Array.from(this.connecting.keys()).filter(name => !this.servers.has(name))
    this.servers.clear()
    this.lastActiveAt.clear()
    this.notifyServersChanged()
    const bridge = this.nativeBridge
    await Promise.all([
      ...opening.map(async name => {
        if (!bridge) return
        try {
          await bridge.disconnect(name)
        } catch (err) {
          console.warn(`[mcp] Native server "${name}" disconnect failed:`, err)
        }
      }),
      ...servers.map(async server => {
        if (server.nativeServerId !== undefined) {
          const nativeBridge = this.nativeBridge
          if (!nativeBridge) return
          const stop = async () => {
            try {
              await nativeBridge.disconnect(server.nativeServerId!)
            } catch (err) {
              console.warn(
                `[mcp] Native server "${server.name}" disconnect failed:`,
                err,
              )
            }
          }
          // The first stop cancels a reconnect already connecting; the second
          // stops one that began connecting after it.
          await stop()
          const reconnect = this.reconnecting.get(server.name)
          if (reconnect) {
            await reconnect.catch(() => undefined)
            await stop()
          }
          server.status = 'closed'
          return
        }
        await disconnectMCPServer(server)
      }),
    ])
  }
}
