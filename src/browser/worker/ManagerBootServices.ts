import { installRuntimeMcpOAuth, markMcpOAuthUnavailable } from '../../mcp/oauth/mcpOAuthHolder'
import type { DirectPortBridgeTransport } from '../bridge/DirectPortBridgeTransport'
import type { BrowserHostManifest } from '../bridge/protocol/manifest'
import { createBridgeRoute } from '../bridge/protocol/core'
import { askHostHome, maskingStepAfterHomeAnswer } from './hostHomeAnswer'
import { lendProviderHostSources } from '../../mods/provider/providerHostSources'
import { withLentBuiltInBaseUrls } from '../../mods/provider/lentBuiltIns'
import { createBrowserFsOperations } from '../../utils/BrowserFsOperations'
import {
  processFs,
  type RuntimeFs,
} from '../../utils/fs/runtimeFs'
import { readLayerSettled } from '../../settings/settingsStore'
import { SETTINGS_REREAD_CAP_MS } from '../../settings/settingsReadFailure'
import type { NexusSettingsV1 } from '../../settings/settingsTypes'
import {
  makeBridgeSecretSealer,
  sealPersistedProviderApiKeys,
} from '../bridge/adapter/providersBridgeAdapter'
import {
  hostListShowsProviderSetUp,
  seedOpencodeZenProvider,
} from './seedOpencodeZen'
import { NEXUS_MODEL_CONFIG } from '../../config/nexusModelConfig'
import { serializeNexusModelConfig } from '../../config/nexusModelConfigWire'
import { setCustomProviderRecords } from '../../config/customProviderRegistry'
import {
  publishListingsChanged,
  setRuntimeProviderConfigs,
  withDeclaredProviderHosts,
  withRuntimeProviderBaseUrls,
} from '../../models/drivers/runtimeProviders'
import { withProviderUserAgents } from '../../config/providerUserAgent'
import { withProviderSecretMirror } from '../../config/providerSecrets'
import { withConcreteDefaultModels } from '../../models/drivers/modelEntryCatalog'
import type { NexusProviderConfig } from '../../settings/settingsTypes'
import { publishProviderBaseUrlsFromConfigs } from '../../models/endpoints/endpointTrust'
import { refreshBrokerProviderBaseUrls } from './brokerProviderView'
import {
  initializeRoutineRuntime,
  type RoutineRuntimeHandle,
} from '../../routines/routineRuntime'
import { getRoutineRegistry } from '../../routines/RoutineRegistry'
import type {
  CanDeliverRoutineToSession,
  DeliverRoutineToSession,
} from '../../routines/SessionDeliveryRunner'
import { reconcileNightlyTidyCron } from '../../routines/nightlyTidyCron'
import { parseMemoryMaintenance } from '../../memory/memoryPaths'
import {
  TeamRegistry,
  setTeamRegistry,
} from '../../team/TeamRegistry'
import type {
  NotificationEvent,
  NotificationSink,
} from '../../routines/NotificationHub'
import type { RoutineCoordinator } from './RoutineCoordinator'
import { followKeyInUse } from '../deviceKey/keyInUse'
import { followAccountLinks } from '../account/accountLinks'
import { followUsersHost } from '../modelShare/usersToHost'
import { followShareInvites } from '../modelShare/waitingInvite'
import { installRuntimeRenderCache } from '../../renderCache/runtimeRenderCache'
import { readIdlePurgeEnabled } from '../../renderCache/idlePurgeFlag'
import { installRuntimeShellSandbox } from '../../shellSandbox/runtimeShellSandbox'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { readGuardHostVariables } from '../../shellGuard/guardHostEnvironment'
import { createNativePrimitives } from '../bridge/nativePrimitives'
import { TerminalService, type CliConversationStore } from '../../terminal/TerminalService'
import { readSessionEnvironment } from '../../sessions/sessionEnvironment'
import { settleWithoutSettings, startModelMasking } from '../../models/masking/maskingBoot'
import { MASKING_READ_RETRY_MS, modelMasking } from '../../models/masking/maskingHolder'

export interface ManagerBootServicesHost {
  getDirectBridgeTransport(): DirectPortBridgeTransport | null
  createBridgeRequestId(): string
  getHomeDir(): string | null
  /** The host's home, asked before storage is up (the probe storage itself
   *  awaits); null when the host does not answer. Absent: only `getHomeDir`. */
  resolveHomeDir?(): Promise<string | null>
  /** The most recently attached window's locale, if any window has said. */
  getLocale?(): string | undefined
  /** Every session's plugins load again (a plugin's `requires` was met or lost). */
  reloadPluginsOnAllSessions?(): void
  /** The host half of the init payload the desktop page published, if any
   *  (a provider mod's `$.provider.device()` reads the user agent and locale). */
  getHostEnvironment?(): { userAgent?: string; locale?: string; env?: Record<string, string> } | null
  /** The host manifest from the latest init payload, if any (F-30 reads `primitives`). */
  getHostManifest?(): Pick<BrowserHostManifest, 'capabilities' | 'primitives'> | null
  storageRoot(): string | null
  spawnHeadlessSession: RoutineCoordinator['spawnHeadlessSession']
  /** An app's agent run for its background module's `$.app.analyze` (F-40). Absent: such runs fail as unavailable. */
  spawnAppRun?: RoutineCoordinator['spawnAppRun']
  deliverRoutineToSession: DeliverRoutineToSession
  canDeliverRoutineToSession: CanDeliverRoutineToSession
  scheduleSummary(): void
  /** Some session is running a turn (the render-cache purge waits for none). */
  isAnySessionBusy?(): boolean
  /** Drops runtime caches held for sessions not running a turn; called before each render-cache purge. */
  releaseIdleSessionCaches?(): void
  /** Where a session's terminal starts (F-31): its worktree when it runs in one, else its project
   *  root; undefined for a session the runtime does not hold. Absent: no terminal can be created. */
  getSessionCwd?(sessionId: string): string | undefined
  /** Where a CLI session's conversation id is kept (F-34). Absent: no CLI can be started. */
  cliConversations?: CliConversationStore
  trace(event: string, data?: Record<string, unknown>): void
}

/**
 * Owns manager-wide services that boot after storage and the direct bridge are
 * available. None of these responsibilities participate in session routing.
 */
export class ManagerBootServices {
  private managerFs: RuntimeFs | null = null
  private routineRuntimeHandle: RoutineRuntimeHandle | null = null
  /** The routine runtime boot while it runs; null once it has settled. */
  private routineRuntimeBoot: Promise<void> | null = null
  private teamRegistryBooted = false
  /** The write guard's variables as the host process holds them (F-45 G28). */
  private guardHostVariables: Record<string, string> = {}
  private guardVariablesReadOn: DirectPortBridgeTransport | null = null
  private storageReady = false
  private maskingBoot: Promise<void> | null = null
  /** Counts masking boots; only the latest acts on its home answer. */
  private maskingRun = 0
  private maskingRetry: ReturnType<typeof setTimeout> | null = null
  private providerModsBoot: Promise<void> | null = null
  private appBackgroundBoot: Promise<void> | null = null
  private homeAsk: Promise<string | null> | null = null
  private modelCatalogInstalled = false
  /**
   * The runtime's terminals (F-31), on the runtime's host port: the port and
   * the manifest are read per call, so a replaced port is the one used and
   * no long-lived service is stranded on a disposed transport.
   */
  readonly terminals: TerminalService

  constructor(private readonly host: ManagerBootServicesHost) {
    this.terminals = new TerminalService({
      host: () => ({
        transport: host.getDirectBridgeTransport(),
        manifest: host.getHostManifest?.() ?? null,
      }),
      createRequestId: () => host.createBridgeRequestId(),
      sessionCwd: sessionId => host.getSessionCwd?.(sessionId),
      sessionEnv: async sessionId => (await readSessionEnvironment(sessionId))?.env,
      cliConversations: host.cliConversations,
    })
  }

  onStorageReady(): void {
    this.storageReady = true
    void this.bootRoutineRuntimeOnce()
    void this.bootTeamRuntimeOnce()
    void this.publishProviderConfigsAtBoot()
    void this.startModelMasking()
    void this.bootProviderModsOnce()
    void this.bootAppBackgroundOnce()
    void this.installModelCatalogOnce()
    // MCP server sign-in (F-10) needs the home, which storage may learn after
    // the port attached; its records are read through that port.
    if (this.host.getDirectBridgeTransport()) {
      this.installMcpOAuth()
      this.installShellSandbox()
    }
  }

  onDirectTransportAttached(transport: DirectPortBridgeTransport): void {
    this.managerFs = null
    // Every host port needs the catalog, not just the first: each window's
    // guest brings its own port service, and a newer one replaces this.
    void this.publishModelCatalog(transport)
    // The team registry needs a transport (below); if storage became ready
    // before one existed, this is the retry. Idempotent.
    void this.bootTeamRuntimeOnce()
    // …and model egress masking (F-39): its settings read and its log.
    void this.startModelMasking(true)
    // …and so does the provider-mod scan: it reads plugins through the fs. It
    // starts here, not at storage ready, so the plugin launchers are published
    // before the first window subscribes (F-25).
    void this.bootProviderModsOnce()
    // …and the apps' background modules (F-40), which follow that scan's apps.
    void this.bootAppBackgroundOnce()
    // …and the model catalog (its cache lives under the home, read by the fs).
    void this.installModelCatalogOnce()
    // Client auto-update (F-30) needs the port and the manifest; retried per port and per manifest until it starts.
    void this.installAppUpdate()
    // The render-cache purge policy needs the port and the manifest too.
    this.installRenderCache()
    this.followLinksAndKey()
    // MCP server sign-in (F-10): its availability follows the manifest.
    this.installMcpOAuth()
    // …and the shell write sandbox (F-44): its backend is asked of each new port.
    this.installShellSandbox()
    // …and the terminals: availability follows the manifest's primitives and the
    // shell list is asked of each new port.
    this.terminals.refreshHost()
  }

  /** The host manifest may have arrived after the port: retry what gates on it. */
  onHostManifestChanged(): void {
    this.terminals.refreshHost()
    if (!this.host.getDirectBridgeTransport()) return
    void this.installAppUpdate()
    this.installRenderCache()
    this.followLinksAndKey()
    this.installMcpOAuth()
    this.installShellSandbox()
  }

  /** The host port went away: the streams it carried died with it. */
  onDirectTransportDetached(): void {
    this.terminals.hostGone()
    // Lets go of the closed port.
    this.followLinksAndKey()
  }

  /**
   * Security: starts masking with the home sessions use, which flat storage
   * may not know (its home probe can miss the boot budget). Masking is settled
   * off only when storage is up and the host itself answers that there is no
   * home; until it answers masking stays `unknown`, and an ask that failed is
   * made again after `MASKING_READ_RETRY_MS` (F-39).
   */
  private startModelMasking(onNewPort = false): Promise<void> {
    // A boot still asking a port that has been replaced is not joined: the
    // new port gets its own, and the older one's answer is then ignored.
    if (this.maskingBoot && !onNewPort) return this.maskingBoot
    const boot = this.bootModelMasking().finally(() => {
      if (this.maskingBoot === boot) this.maskingBoot = null
    })
    this.maskingBoot = boot
    return boot
  }

  private async bootModelMasking(): Promise<void> {
    const run = ++this.maskingRun
    if (this.maskingRetry !== null) clearTimeout(this.maskingRetry)
    this.maskingRetry = null
    if (!this.host.getDirectBridgeTransport()) return
    let homeDir = this.host.getHomeDir()
    if (!homeDir && this.host.resolveHomeDir) homeDir = await this.host.resolveHomeDir().catch(() => null)
    const started = startModelMasking({
      homeDir: () => homeDir || undefined,
      transport: () => this.host.getDirectBridgeTransport() ?? undefined,
      requestId: () => this.host.createBridgeRequestId(),
      fs: () => this.getManagerFs(),
    })
    if (started || !this.storageReady) return
    const noHome = await askHostHome(this.host.getDirectBridgeTransport(), () =>
      this.host.createBridgeRequestId(),
    )
    if (run !== this.maskingRun) return
    const step = maskingStepAfterHomeAnswer(noHome, modelMasking.status().state !== 'unknown')
    if (step === 'settle-off') {
      settleWithoutSettings()
    } else if (step === 'ask-again') {
      // A home the host named late, or an ask that failed: try again.
      this.maskingRetry = setTimeout(() => {
        this.maskingRetry = null
        void this.startModelMasking()
      }, MASKING_READ_RETRY_MS)
    }
  }

  getManagerFs(): RuntimeFs {
    const transport = this.host.getDirectBridgeTransport()
    if (!transport) {
      return processFs()
    }
    if (!this.managerFs) {
      this.managerFs = createBrowserFsOperations({
        transport,
        createRequestId: () => this.host.createBridgeRequestId(),
        initialCwd: '.',
      })
    }
    return this.managerFs
  }

  /**
   * Stable fs facade for long-lived services. Every method invocation resolves
   * the current transport-bound manager fs, so replacing the direct port does
   * not strand a routine registry on a disposed adapter.
   */
  private createTransportResolvingFs(): RuntimeFs {
    return new Proxy({} as RuntimeFs, {
      get: (_target, property) => {
        const current = this.getManagerFs()
        const value = Reflect.get(current as object, property)
        if (typeof value !== 'function') {
          return value
        }
        return (...args: unknown[]) => {
          const latest = this.getManagerFs()
          const method = Reflect.get(latest as object, property)
          return Reflect.apply(method, latest, args)
        }
      },
    })
  }

  /**
   * Model catalog (F-28): point the hub's catalog capability (the Model data
   * settings row) at the realm's one catalog service, the same one `$.catalog`
   * reads. Nothing is fetched here: the built-in rows' figures are read
   * from what the cache or the bundle snapshot holds, passively. The fs resolves the current port on every call, so a reconnect does
   * not strand the long-lived service on a disposed transport. Once only.
   */
  private async installModelCatalogOnce(): Promise<void> {
    if (this.modelCatalogInstalled) return
    const homeDir = this.host.getHomeDir()
    if (!homeDir || !this.host.getDirectBridgeTransport()) return
    this.modelCatalogInstalled = true
    try {
      const { installRuntimeModelCatalog, getRuntimeModelCatalog } = await import('../../catalog/runtimeModelCatalog')
      const deps = {
        homeDir,
        fs: this.createTransportResolvingFs(),
        transport: () => this.host.getDirectBridgeTransport(),
      }
      installRuntimeModelCatalog(deps)
      // Built-in providers read the figures their rows leave unset from the
      // catalog (config/nexusModelConfig/catalogFigures.ts). The first read
      // starts now; the catalog fetch waits for it. When figures change, the
      // host gets the model config again and the surfaces re-read.
      const { startBuiltinCatalogFill } = await import('../../catalog/builtinCatalogFill')
      startBuiltinCatalogFill({
        catalog: getRuntimeModelCatalog(deps),
        publish: async providerIds => {
          const transport = this.host.getDirectBridgeTransport()
          if (transport) await this.publishModelCatalog(transport)
          await publishListingsChanged(providerIds)
        },
        report: line => console.warn(line),
      })
    } catch (error) {
      this.modelCatalogInstalled = false
      console.warn('[ManagerBootServices] model catalog install failed:', error instanceof Error ? error.message : error)
    }
  }

  /** The invite links (F-47) and account links (F-48) opened on this computer, which of its keys is in use (P-3), and who uses its models (F-47). */
  private followLinksAndKey(): void {
    const host = {
      transport: () => this.host.getDirectBridgeTransport(),
      manifest: () => this.host.getHostManifest?.() ?? null,
      createRequestId: () => this.host.createBridgeRequestId(),
    }
    followShareInvites(host)
    followAccountLinks(host)
    followKeyInUse(host)
    followUsersHost(host)
  }

  private installRenderCache(): void {
    const skipped = installRuntimeRenderCache({
      transport: () => this.host.getDirectBridgeTransport(),
      manifest: () => this.host.getHostManifest?.() ?? null,
      createRequestId: () => this.host.createBridgeRequestId(),
      isAnyBusy: () => this.host.isAnySessionBusy?.() ?? false,
      releaseIdleCaches: () => this.host.releaseIdleSessionCaches?.(),
      idlePurgeEnabled: async () => {
        const homeDir = this.host.getHomeDir()
        if (!homeDir) return true
        return readIdlePurgeEnabled(homeDir, this.getManagerFs())
      },
    })
    if (skipped) this.host.trace('render_cache.skipped', { reason: skipped })
  }

  /** Once a home is known; later calls republish availability for a new port or manifest.
   *  Storage ready without a home means this realm never has a service (F-10). */
  private installMcpOAuth(): void {
    if (!this.host.getHomeDir()) {
      if (this.storageReady) markMcpOAuthUnavailable()
      return
    }
    const service = installRuntimeMcpOAuth({
      homeDir: () => this.host.getHomeDir(),
      fs: () => this.createTransportResolvingFs(),
      createRequestId: () => this.host.createBridgeRequestId(),
    })
    void service.load().catch(() => {})
  }

  /** Once a home, a port and a manifest are known; later calls reload the service (F-44). */
  private installShellSandbox(): void {
    // The write guard (F-45) resolves its default folders from the host's
    // published environment, read when a call is planned.
    configureGuardEnvironment(() => ({ ...this.guardHostVariables, ...(this.host.getHostEnvironment?.()?.env ?? {}) }))
    const manifest = this.host.getHostManifest?.() ?? null
    const transport = this.host.getDirectBridgeTransport()
    if (transport && manifest && this.guardVariablesReadOn !== transport) {
      this.guardVariablesReadOn = transport
      void readGuardHostVariables(createNativePrimitives({ transport, createRequestId: () => this.host.createBridgeRequestId(), manifest }).shell)
        .then(values => {
          // A failed read keeps what an earlier one found; the variables are the host process's own.
          if (Object.keys(values).length > 0) this.guardHostVariables = values
          else if (this.guardVariablesReadOn === transport) this.guardVariablesReadOn = null
        })
    }
    if (!this.host.getHomeDir() || !transport || !manifest) return
    installRuntimeShellSandbox({
      transport: () => this.host.getDirectBridgeTransport(),
      manifest: () => this.host.getHostManifest?.() ?? null,
      createRequestId: () => this.host.createBridgeRequestId(),
      homeDir: () => this.host.getHomeDir(),
      fs: () => this.createTransportResolvingFs(),
    })
  }

  private async installAppUpdate(): Promise<void> {
    try {
      const { installRuntimeAppUpdate } = await import('../../appUpdate/runtimeAppUpdate')
      const skipped = await installRuntimeAppUpdate({
        transport: () => this.host.getDirectBridgeTransport(),
        manifest: () => this.host.getHostManifest?.() ?? null,
        createRequestId: () => this.host.createBridgeRequestId(),
      })
      if (skipped) this.host.trace('app_update.skipped', { reason: skipped })
    } catch (error) {
      console.warn('[ManagerBootServices] app update install failed:', error instanceof Error ? error.message : error)
    }
  }

  /**
   * Provider mods (F-27): scan the person's plugins and register the
   * providers they add. Manifests only: no worker starts, except to list a
   * ready-made (`autoCreate`) instance that was never listed. A realm with no
   * provider plugin never loads the runtime's code. Needs the fs and the home,
   * not storage: it starts as soon as a transport is attached. Once
   * only; a boot that found no home is retried by the next trigger.
   */
  private bootProviderModsOnce(): Promise<void> {
    if (this.providerModsBoot) return this.providerModsBoot
    if (!this.host.getDirectBridgeTransport()) return Promise.resolve()
    const boot = this.bootProviderMods()
    this.providerModsBoot = boot
    return boot
  }

  /** The home, as the host knows it or asked of it once; a null answer is asked again next time. */
  private async askHomeDir(): Promise<string | null> {
    const known = this.host.getHomeDir()
    if (known) return known
    if (!this.host.resolveHomeDir) return null
    this.homeAsk ??= this.host.resolveHomeDir().catch(() => null)
    const home = await this.homeAsk
    if (!home) this.homeAsk = null
    return home
  }

  private async bootProviderMods(): Promise<void> {
    const homeDir = await this.askHomeDir()
    if (!homeDir || !this.host.getDirectBridgeTransport()) {
      this.providerModsBoot = null
      return
    }
    // What a provider module's nouns reach for, read when they are called.
    lendProviderHostSources({
      transport: () => this.host.getDirectBridgeTransport(),
      hostEnvironment: () => this.host.getHostEnvironment?.() ?? null,
    })
    try {
      const { bootProviderMods } = await import('../../mods/provider/providerModBoot')
      await bootProviderMods({
        homeDir,
        fs: this.createTransportResolvingFs(),
        transport: () => this.host.getDirectBridgeTransport(),
        locale: () => this.host.getLocale?.(),
        onRequirementsChanged: () => this.host.reloadPluginsOnAllSessions?.(),
      })
    } catch (error) {
      this.host.trace('providerMods.boot_failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * The apps' background modules (F-40): the published apps that declare one
   * are synced into the realm's runtime, created only when there is such an
   * app. Needs the fs and the home; once only, retried while either is missing.
   */
  private bootAppBackgroundOnce(): Promise<void> {
    if (this.appBackgroundBoot) return this.appBackgroundBoot
    if (!this.host.getDirectBridgeTransport()) return Promise.resolve()
    const boot = this.bootAppBackground()
    this.appBackgroundBoot = boot
    return boot
  }

  private async bootAppBackground(): Promise<void> {
    const homeDir = await this.askHomeDir()
    if (!homeDir || !this.host.getDirectBridgeTransport()) {
      this.appBackgroundBoot = null
      return
    }
    try {
      const { bootAppBackground } = await import('../../mods/app/appBackgroundBoot')
      await bootAppBackground({
        homeDir,
        fs: this.createTransportResolvingFs(),
        transport: () => this.host.getDirectBridgeTransport(),
        locale: () => this.host.getLocale?.(),
        env: () => this.host.getHostEnvironment?.()?.env,
        report: line => this.host.trace('appBackground.report', { line }),
        ...(this.host.spawnAppRun ? { runAgent: this.host.spawnAppRun } : {}),
      })
    } catch (error) {
      this.host.trace('appBackground.boot_failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * The user's settings once their content is known, read on whichever host
   * port is current. A file that has not answered yet is waited for; a file
   * that cannot be read is traced once and read again at a steady pace until
   * someone repairs it. There is no deadline: the caller acts on nothing
   * until the file reads.
   */
  private async knownUserSettings(homeDir: string): Promise<NexusSettingsV1> {
    let traced = false
    for (;;) {
      const result = await readLayerSettled(
        'userSettings',
        { homeDir },
        this.createTransportResolvingFs(),
      )
      if (!result.failure) return result.settings
      if (!traced) {
        traced = true
        this.host.trace('nexus_user_settings_unread', {
          path: result.failure.path,
          kind: result.failure.kind,
          cause: result.failure.kind === 'permanent' ? result.failure.reason : result.failure.code,
        })
      }
      await new Promise<void>(resolve => setTimeout(resolve, SETTINGS_REREAD_CAP_MS))
    }
  }

  /**
   * Contract: provider configuration reaches the host only from settings
   * that were read. While the user's settings file is unreadable nothing is
   * sealed, registered or published, so what the host holds (configs, keys,
   * named secrets) stays as it is; the publish goes out once the file reads.
   */
  private async publishProviderConfigsAtBoot(): Promise<void> {
    const homeDir = this.host.getHomeDir()
    if (!this.host.getDirectBridgeTransport() || !homeDir) {
      return
    }
    await this.knownUserSettings(homeDir)
    // The wait above can outlast the port it started on.
    const attached = this.host.getDirectBridgeTransport()
    if (!attached) {
      return
    }
    let transport: DirectPortBridgeTransport = attached
    try {
      // First run: give a profile with no provider the keyless OpenCode Zen
      // free tier. Best-effort and once per profile; ahead of the load so
      // this boot already publishes it, and of the sealing, which seals it.
      // The host is asked too: a provider held only in the broker pref is
      // invisible to settings.json but is still the user's setup.
      // A no-op while Zen is switched off (`OPENCODE_ZEN_ENABLED`).
      await seedOpencodeZenProvider(homeDir, this.getManagerFs(), async () => {
        const res = await transport.request({
          id: this.host.createBridgeRequestId(),
          route: createBridgeRoute('providerAuth', 'list'),
          payload: {},
        })
        if (!res.ok) {
          throw new Error(`${res.error.code}: ${res.error.message}`)
        }
        return hostListShowsProviderSetUp(res.result.providers ?? [])
      }).catch(() => {})
      // Read again: the seeding above may have written the file.
      const settings = await this.knownUserSettings(homeDir)
      transport = this.host.getDirectBridgeTransport() ?? transport
      const providers = settings.providers
      // Migration: seal any plaintext api key still on disk (a settings.json
      // from before sealing existed, or one edited by hand) BEFORE the
      // configs are published anywhere. No-op when every key is already
      // sealed, which is every boot after the first.
      const userConfigs = await sealPersistedProviderApiKeys({
        settings,
        homeDir,
        fs: this.getManagerFs(),
        encryptSecret: makeBridgeSecretSealer(
          req => transport.request(req),
          () => this.host.createBridgeRequestId(),
        ),
      })
      setCustomProviderRecords(userConfigs)
      setRuntimeProviderConfigs(userConfigs)

      // Stream guards are curated catalog properties, not settings fields.
      const configs: Record<string, NexusProviderConfig> = {}
      for (const provider of NEXUS_MODEL_CONFIG.providers) {
        const streamGuard: Record<string, number> = {}
        if (provider.streamIdleTimeoutSeconds !== undefined) {
          streamGuard.streamIdleTimeoutSeconds =
            provider.streamIdleTimeoutSeconds
        }
        if (provider.maxConcurrentStreams !== undefined) {
          streamGuard.maxConcurrentStreams = provider.maxConcurrentStreams
        }
        configs[provider.providerId] = {
          ...(userConfigs[provider.providerId] ?? {}),
          ...streamGuard,
        } as NexusProviderConfig
      }
      for (const [id, config] of Object.entries(userConfigs)) {
        if (!(id in configs)) {
          configs[id] = config
        }
      }
      publishProviderBaseUrlsFromConfigs(withLentBuiltInBaseUrls(configs))
      if (Object.keys(configs).length === 0) {
        return
      }
      await transport.request({
        id: this.host.createBridgeRequestId(),
        route: createBridgeRoute('model', 'publishProviderConfigs'),
        payload: {
          configs: withConcreteDefaultModels(
            withDeclaredProviderHosts(
              withRuntimeProviderBaseUrls(withProviderSecretMirror(withProviderUserAgents(configs))),
            ),
          ),
          ...(providers?.activeProviderId
            ? { activeProviderId: providers.activeProviderId }
            : {}),
        },
      })
    } catch {
      // Best-effort — never block worker boot on broker synchronization.
    }
    // After the publish, so the broker's answer already has settings.json
    // overlaid: what remains is what only the broker holds.
    await refreshBrokerProviderBaseUrls(transport, this.host.createBridgeRequestId())
  }

  /**
   * Push the curated model catalog (`NEXUS_MODEL_CONFIG`) to the host on every host port; it is the
   * catalog session selections are checked against. Published by the runtime, not a client.
   */
  private async publishModelCatalog(
    transport: DirectPortBridgeTransport,
  ): Promise<void> {
    try {
      await transport.request({
        id: this.host.createBridgeRequestId(),
        route: createBridgeRoute('model', 'publishCatalog'),
        payload: { catalog: serializeNexusModelConfig(NEXUS_MODEL_CONFIG) },
      })
    } catch {
      // Best-effort: an older host without the route leaves the popup on its
      // prefs-cached copy.
    }
  }

  /**
   * Starts the routine runtime once. A call while a boot is running joins
   * it; a boot that failed is started again by the next call.
   */
  private async bootRoutineRuntimeOnce(): Promise<void> {
    if (this.routineRuntimeHandle) {
      return
    }
    if (this.routineRuntimeBoot) {
      return this.routineRuntimeBoot
    }
    const storagePath = this.host.storageRoot()
    if (!storagePath || !this.host.getDirectBridgeTransport()) {
      return
    }
    const boot = this.bootRoutineRuntime(storagePath).finally(() => {
      this.routineRuntimeBoot = null
    })
    this.routineRuntimeBoot = boot
    return boot
  }

  private async bootRoutineRuntime(storagePath: string): Promise<void> {
    const fs = this.createTransportResolvingFs()
    try {
      this.routineRuntimeHandle = await initializeRoutineRuntime({
        fs,
        storageBasePath: storagePath,
        spawnHeadlessSession: params =>
          this.host.spawnHeadlessSession(params),
        sessionDelivery: {
          deliver: params => this.host.deliverRoutineToSession(params),
          canDeliver: sessionId =>
            this.host.canDeliverRoutineToSession(sessionId),
        },
        notificationSinks: this.buildNotificationSinks(),
        logEvent: (event, data) => this.host.trace(event, data),
      })
      // Loop timers ride the summary feed (F-15): re-publish on every registry change.
      this.routineRuntimeHandle.registry.onChange(() => this.host.scheduleSummary())
      this.host.scheduleSummary()
      try {
        const registry = getRoutineRegistry()
        const homeDir = this.host.getHomeDir()
        if (registry && homeDir) {
          // An unread file says nothing about the mode: the routine stays
          // as it is until the file reads.
          const settings = await this.knownUserSettings(homeDir)
          await reconcileNightlyTidyCron({
            registry,
            mode: parseMemoryMaintenance(settings.memoryMaintenance),
          })
        }
      } catch (error) {
        this.host.trace('nexus_nightly_tidy_cron_boot_reconcile_failed', {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    } catch (error) {
      this.host.trace('nexus_routine_runtime_boot_failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * The team registry is a manager-owned singleton, so it uses the manager's own transport-resolving fs,
   * never the shared process slot a disposed session can leave on a dead transport.
   */
  private async bootTeamRuntimeOnce(): Promise<void> {
    if (this.teamRegistryBooted) {
      return
    }
    const storagePath = this.host.storageRoot()
    // Gated on the transport like `bootRoutineRuntimeOnce`: the resolving fs
    // falls back to the process slot while there is none, and a registry
    // loaded through that fallback is the bug this method exists to avoid.
    if (!storagePath || !this.host.getDirectBridgeTransport()) {
      return
    }
    this.teamRegistryBooted = true
    try {
      const registry = await TeamRegistry.load(
        this.createTransportResolvingFs(),
        storagePath,
      )
      setTeamRegistry(registry)
    } catch (error) {
      this.teamRegistryBooted = false
      this.host.trace('nexus_team_runtime_boot_failed', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  private buildNotificationSinks(): NotificationSink {
    return {
      inApp: (event: NotificationEvent) => {
        this.host.trace('nexus_routine_notify_inapp', {
          routineId: event.routine.id,
          status: event.status,
          sessionId: event.sessionId,
        })
        this.host.scheduleSummary()
      },
      logEvent: (event, data) => this.host.trace(event, data),
    }
  }
}
