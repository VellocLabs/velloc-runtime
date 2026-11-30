/**
 * The realm's UI contributions (F-25): the templates and topbar items of the
 * person's plugins (user directory and marketplace, never a project's), read
 * from the manifest scan the provider-mod boot already makes. No worker
 * starts. Published on `mods/contributions`; a plugin whose `requires` is not
 * met contributes nothing and is listed as waiting.
 */

import type {
  ContributedApp,
  ContributedAppSettingsAsk,
  ContributedAppView,
  ModelsSettingsTarget,
  ContributedTemplate,
  ContributedTopbarItem,
  ContributionIcon,
  ContributionWelcome,
  ModContributionsState,
  WaitingPlugin,
} from '../../browser/runtimeProtocol/modContributions'
import { joinRuntimePath } from '../../utils/runtimePaths'
import { isBuiltinMarketplace } from '../../pluginHost/builtinMarketplace'
import { readStrictPluginRef } from '../../pluginHost/pluginRef'
import { normalizeMcpServerUrl } from '../../mcp/oauth/oauthKeys'
import { pluginMcpServerListings } from '../../pluginHost/pluginMcpServerList'
import type { ActivePlugin } from '../../pluginHost/pluginModel'
import {
  pluginOwnerId,
  requirementsSignature,
  splitByRequirements,
  type ProviderGateState,
} from '../../pluginHost/pluginRequirements'
import { parseWelcome } from '../../prompting/templateParsing'
import { appBackgroundMcpOwner, type AppBackgroundMcpOwner } from '../app/appBackgroundMcp'
import { safeIconSvg } from '../provider/modProviderDefinition'
import { modProviderId, type ProviderManifest } from '../provider/providerManifest'
import type { SettingsAppBinding } from '../app/appProviderCalls'
import { publishModContributions, setModContributionsSyncGate, setTopbarResolver } from './contributionsState'
import { appIdOf, modUiId, type ModUiIconDecl, type PluginAppDecl } from './uiManifest'

export type ContributingPlugin = Pick<
  ActivePlugin,
  'name' | 'path' | 'source' | 'installIdentifier' | 'manifest' | 'providers' | 'templates' | 'mcpServers' | 'nativeMcpServers'
>

export type ContributionsHostOptions = {
  readText(path: string): Promise<string>
  /** File names directly under `path`; [] when it is absent. */
  listFiles(path: string): Promise<string[]>
  gate(): ProviderGateState
  report(line: string): void
}

/** Where a plugin's template is served from, for a session that uses it. */
export type PluginTemplateSource = { type: string; plugin: string; owner: string; dir: string }

export type PluginTemplateStatus =
  | { state: 'ready'; source: PluginTemplateSource }
  | { state: 'waiting'; plugin: string; providers: WaitingPlugin['providers'] }
  | { state: 'absent'; plugin: string }

/** An app a session of its type opens in (F-40). */
export type AppTemplate = {
  appId: string
  plugin: string
  decl: PluginAppDecl
  seedDir: string
  /** The plugin's directory, absolute. */
  root?: string
  /** The plugin's id in the consent file (`<name>@<catalog>`); absent for a hand-placed plugin. */
  consentId?: string
  /** A hand-placed plugin (a folder, not a catalog install): its seed is
   *  compared with the app's folder at each press, not only on a new version. */
  devSeed?: boolean
}

/** A published app with a background module or a script (F-40): the module and the plugin it belongs to. */
export type AppBackgroundTemplate = {
  appId: string
  type: string
  plugin: string
  /** The plugin's directory, absolute. */
  root: string
  /** The module file, absolute. */
  module: string
  /** The module is the app's script: it runs only while the app is on screen. */
  shown?: true
  /** `pluginOwnerId` of the plugin: the module's provenance. */
  owner: string
  decl: PluginAppDecl
  /** The plugin's manifest as the module's `$.mcp.connect` resolves its servers. */
  mcp: AppBackgroundMcpOwner
  /** The plugin's id in the consent file (`<name>@<catalog>`); absent for a hand-placed plugin, which needs no consent. */
  consentId?: string
  /** The provider that names this app as its settings app (F-27). */
  settingsFor?: SettingsAppBinding
  /** An app that reads every usage grouping (`readsAllUsage`); never read from a manifest. */
  builtin?: true
}

const MARKETPLACE_SOURCE = 'marketplace:'

/**
 * Security: the apps that read every usage grouping. A plugin the person
 * placed in their own plugins folder (`user:`, the same plugins that need no
 * consent), and one installed from the built-in marketplace (`<name>@velloc`),
 * which only the product's origin may register. A plugin from a project's
 * folder or any other marketplace is not one, and no manifest field can claim it.
 * A router's settings app stays narrowed to its own router.
 */
function readsAllUsage(source: string, binding: { settingsFor?: SettingsAppBinding }): boolean {
  if (binding.settingsFor?.router) return false
  if (source.startsWith('user:')) return true
  if (!source.startsWith(MARKETPLACE_SOURCE)) return false
  const id = source.slice(MARKETPLACE_SOURCE.length)
  const ref = readStrictPluginRef(id)
  return ref.ok && `${ref.value.name}@${ref.value.marketplace}` === id && isBuiltinMarketplace(ref.value.marketplace)
}

/** The provider of `plugin` whose `settingsApp` is the template of `type`; the manifest check lets one provider at most name it. */
function settingsBindingOf(
  plugin: string,
  providers: Readonly<Record<string, ProviderManifest>> | undefined,
  type: string,
): { settingsFor?: SettingsAppBinding } {
  const key = type.slice(type.indexOf(':') + 1)
  for (const [providerKey, provider] of Object.entries(providers ?? {})) {
    if (provider.settingsApp !== key) continue
    const router = provider.kind === 'router'
    return {
      settingsFor: {
        providerId: modProviderId(plugin, providerKey),
        router,
        ...(router && provider.routesTo !== undefined ? { routesTo: provider.routesTo } : {}),
      },
    }
  }
  return {}
}

/** What a topbar press runs, as the runtime resolved it. */
export type TopbarTarget = { plugin: string; command: string; args?: string }

const WELCOME_FILE = /^welcome(?:-([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*))?\.md$/

const isGlobalSource = (source: string): boolean => source.startsWith('user:') || source.startsWith('marketplace:')

/** A `./`-relative plugin path resolved under the plugin's folder. */
export const insideRoot = (root: string, relative: string): string =>
  joinRuntimePath(root, ...relative.replace(/^\.\//, '').split('/'))

async function contentHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].slice(0, 12).map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** One plugin's files the state is built from, read at the scan. */
type PluginAssets = {
  /** Plugin-relative svg path → content hash; absent when unreadable or refused. */
  icons: Map<string, string>
  /** Template key → locale → welcome. */
  welcome: Map<string, Record<string, ContributionWelcome>>
}

export class ModUiContributionsHost {
  private options: ContributionsHostOptions | undefined
  private plugins: ContributingPlugin[] = []
  private assets = new Map<string, PluginAssets>()
  private iconTexts = new Map<string, string>()
  private current: ModContributionsState = { templates: [], topbar: [], icons: {}, waiting: [] }
  /** App template types left out because an earlier plugin in scan order holds their app id. */
  private leftOutApps = new Set<string>()
  private currentJson = JSON.stringify(this.current)
  private gateSignature = ''
  private readonly changed = new Set<(state: ModContributionsState) => void>()
  private readonly gateChanged = new Set<() => void>()
  private syncing: Promise<void> = Promise.resolve()
  private synced = false
  /** The last scan has a gated plugin and the provider configs are not read
   *  yet: nothing is judged or published until they are. */
  private unjudged = false
  private readonly syncedWaiters = new Set<() => void>()
  /** Lines `publish` reported, so a republish does not repeat them. */
  private readonly reported = new Set<string>()
  /** The badge each app's background module set, by app id; kept across a scan, cleared by the module. */
  private readonly badges = new Map<string, number>()
  /** What each app's background module asked of the pages last, by app id; kept across a scan. */
  private readonly views = new Map<string, ContributedAppView>()
  private viewSeq = 0
  /** Where each app's background module asked the Models settings to open last, by app id; kept across a scan. */
  private readonly settingsAsks = new Map<string, ContributedAppSettingsAsk>()
  /** The apps whose background module said it is at work, by app id; kept across a scan, cleared by the module. */
  private readonly busy = new Set<string>()

  configure(options: ContributionsHostOptions): void {
    this.options = options
    setModContributionsSyncGate(() => this.whenSynced())
    setTopbarResolver(id => {
      const target = this.topbarTarget(id)
      if (target === 'waiting') return { kind: 'waiting' }
      return target ? { kind: 'run', ...target } : { kind: 'unknown' }
    })
  }

  state(): ModContributionsState {
    return this.current
  }

  onChanged(listener: (state: ModContributionsState) => void): () => void {
    this.changed.add(listener)
    return () => this.changed.delete(listener)
  }

  /** The count on app `appId`'s icon, or null for none: published on its entry, now and after each scan. */
  setAppBadge(appId: string, count: number | null): void {
    if (count === null) this.badges.delete(appId)
    else this.badges.set(appId, count)
    this.republishApp(appId)
  }

  /**
   * `$.app.view` of app `appId`: published on its entry with a `seq` above
   * every one before it, in this realm or an earlier one, so a page that
   * outlives the realm still reads it as new.
   */
  setAppView(appId: string, want: ContributedAppView['want'], client: string | undefined): void {
    this.viewSeq = Math.max(Date.now(), this.viewSeq + 1)
    this.views.set(appId, { seq: this.viewSeq, want, ...(client !== undefined ? { client } : {}) })
    this.republishApp(appId)
  }

  /** `$.provider.openSettings` of app `appId`: published on its entry, numbered with its `$.app.view` asks. */
  setAppSettingsAsk(appId: string, target: ModelsSettingsTarget, client: string | undefined): void {
    this.viewSeq = Math.max(Date.now(), this.viewSeq + 1)
    this.settingsAsks.set(appId, { seq: this.viewSeq, target, ...(client !== undefined ? { client } : {}) })
    this.republishApp(appId)
  }

  /** Whether app `appId`'s module is at work: published on its entry, now and after each scan. */
  setAppBusy(appId: string, busy: boolean): void {
    if (busy) this.busy.add(appId)
    else this.busy.delete(appId)
    this.republishApp(appId)
  }

  /** Publishes app `appId`'s entry again with its module's overlays, when the app is listed. */
  private republishApp(appId: string): void {
    if (!this.current.apps?.some(app => app.appId === appId)) return
    this.commit({ ...this.current, apps: this.current.apps.map(app => this.withModuleState(app)) })
  }

  /** An app's entry with what its background module set on it: the badge, the at-work mark, the last ask. */
  private withModuleState(app: ContributedApp): ContributedApp {
    const { badge: _dropped, view: _asked, settingsAsk: _landing, busy: _working, ...rest } = app
    const badge = this.badges.get(app.appId)
    const view = this.views.get(app.appId)
    const settingsAsk = this.settingsAsks.get(app.appId)
    return {
      ...rest,
      ...(badge !== undefined ? { badge } : {}),
      ...(this.busy.has(app.appId) ? { busy: true as const } : {}),
      ...(view ? { view } : {}),
      ...(settingsAsk ? { settingsAsk } : {}),
    }
  }

  /** Publishes `next` when it differs from the current state. */
  private commit(next: ModContributionsState): void {
    const json = JSON.stringify(next)
    if (json === this.currentJson) return
    this.current = next
    this.currentJson = json
    publishModContributions(next)
    for (const listener of [...this.changed]) listener(next)
  }

  /** `listener` runs when some plugin moved between in effect and waiting. */
  onGateChanged(listener: () => void): () => void {
    this.gateChanged.add(listener)
    return () => this.gateChanged.delete(listener)
  }

  /** Take the plugins of a new scan. Serialized; never rejects. */
  sync(scan: { enabled: readonly ContributingPlugin[] }): Promise<void> {
    const run = this.syncing.then(() => this.syncNow(scan))
    this.syncing = run.catch(() => undefined)
    return run
  }

  /**
   * Settles once the first scan was taken and judged (or failed), so a session restored
   * at boot does not read "absent" before the plugins were scanned. A host not
   * configured yet counts as not scanned: the boot can ask before the scan is
   * set up. At most `capMs`.
   */
  whenSynced(capMs = 10_000): Promise<void> {
    if (this.synced) return Promise.resolve()
    return new Promise(resolve => {
      const done = (): void => {
        clearTimeout(timer)
        this.syncedWaiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, capMs)
      this.syncedWaiters.add(done)
    })
  }

  /** The files `registerPluginType` takes for one template, keyed `<type>/…`. */
  async readTemplateFiles(source: PluginTemplateSource): Promise<Array<[string, string]>> {
    const options = this.options
    if (!options) throw new Error('the plugin contributions are not configured')
    const files: Array<[string, string]> = []
    files.push([`${source.type}/template.md`, await options.readText(joinRuntimePath(source.dir, 'template.md'))])
    const names = await options.listFiles(source.dir)
    if (names.includes('template-beta.md')) {
      files.push([`${source.type}/template-beta.md`, await options.readText(joinRuntimePath(source.dir, 'template-beta.md'))])
    }
    const includes = joinRuntimePath(source.dir, 'includes')
    for (const name of await options.listFiles(includes)) {
      if (!name.endsWith('.md')) continue
      files.push([`${source.type}/includes/${name}`, await options.readText(joinRuntimePath(includes, name))])
    }
    return files
  }

  /** The provider state changed: re-judge the gate over the last scan. */
  recheckGate(): void {
    if (!this.options) return
    const gate = this.options.gate()
    if (this.unjudged) {
      // The first judgment is not a move between in effect and waiting.
      if (!this.judgeable(gate)) return
      this.unjudged = false
      this.gateSignature = requirementsSignature(this.plugins, gate)
      this.publish()
      this.markSynced()
      return
    }
    const signature = requirementsSignature(this.plugins, gate)
    if (signature === this.gateSignature) return
    this.gateSignature = signature
    this.publish()
    for (const listener of [...this.gateChanged]) listener()
  }

  /** The template `type` as a session would get it now. */
  templateStatus(type: string): PluginTemplateStatus {
    const plugin = type.slice(0, type.indexOf(':'))
    const owner = this.plugins.find(entry => entry.name === plugin)
    if (!owner || !owner.templates?.some(template => template.type === type) || this.leftOutApps.has(type)) {
      return { state: 'absent', plugin }
    }
    const waiting = this.current.waiting.find(entry => entry.plugin === plugin)
    if (waiting) return { state: 'waiting', plugin, providers: waiting.providers }
    const template = owner.templates.find(entry => entry.type === type)!
    return { state: 'ready', source: { type, plugin, owner: pluginOwnerId(owner), dir: template.dir } }
  }

  /** The app a session of `type` opens in; undefined when `type` is no published app. */
  appOf(type: string): AppTemplate | undefined {
    const app = this.current.apps?.find(entry => entry.type === type)
    const owner = app && this.plugins.find(entry => entry.name === app.plugin)
    const decl = owner?.templates?.find(entry => entry.type === type)?.decl.app
    if (!app || !owner || !decl) return undefined
    return {
      appId: app.appId,
      plugin: owner.name,
      decl,
      seedDir: insideRoot(owner.path, decl.seed),
      root: owner.path,
      ...(owner.source.startsWith(MARKETPLACE_SOURCE) ? { consentId: owner.source.slice(MARKETPLACE_SOURCE.length) } : { devSeed: true }),
    }
  }

  /** The published apps that declare a background module or a script, in publish order. */
  backgroundApps(): AppBackgroundTemplate[] {
    const list: AppBackgroundTemplate[] = []
    for (const app of this.current.apps ?? []) {
      const owner = this.plugins.find(entry => entry.name === app.plugin)
      const decl = owner?.templates?.find(entry => entry.type === app.type)?.decl.app
      const module = decl?.background ?? decl?.script
      if (!owner || !decl || !module) continue
      const binding = settingsBindingOf(owner.name, owner.manifest.providers, app.type)
      list.push({
        appId: app.appId,
        type: app.type,
        plugin: owner.name,
        root: owner.path,
        module: insideRoot(owner.path, module),
        ...(decl.background ? {} : { shown: true as const }),
        owner: pluginOwnerId(owner),
        decl,
        mcp: appBackgroundMcpOwner(owner),
        ...binding,
        ...(owner.source.startsWith(MARKETPLACE_SOURCE) ? { consentId: owner.source.slice(MARKETPLACE_SOURCE.length) } : {}),
        ...(readsAllUsage(owner.source, binding) ? { builtin: true as const } : {}),
      })
    }
    return list
  }

  /** What the topbar item `id` runs; undefined when no plugin in effect offers it. */
  topbarTarget(id: string): TopbarTarget | 'waiting' | undefined {
    const plugin = id.slice(0, id.indexOf(':'))
    const key = id.slice(id.indexOf(':') + 1)
    const owner = this.plugins.find(entry => entry.name === plugin)
    const decl = owner?.manifest.ui?.topbar?.[key]
    if (!owner || !decl) return undefined
    if (this.current.waiting.some(entry => entry.plugin === plugin)) return 'waiting'
    return { plugin, command: decl.command, ...(decl.args !== undefined ? { args: decl.args } : {}) }
  }

  private async syncNow(scan: { enabled: readonly ContributingPlugin[] }): Promise<void> {
    try {
      await this.take(scan)
    } finally {
      if (!this.unjudged) this.markSynced()
    }
  }

  private markSynced(): void {
    this.synced = true
    for (const waiter of [...this.syncedWaiters]) waiter()
  }

  /** Whether `gate` can judge every plugin of the last scan. */
  private judgeable(gate: ProviderGateState): boolean {
    return gate.loaded || !this.plugins.some(plugin => plugin.manifest.requires)
  }

  private async take(scan: { enabled: readonly ContributingPlugin[] }): Promise<void> {
    const options = this.options
    if (!options) return
    const plugins = scan.enabled.filter(
      plugin => isGlobalSource(plugin.source) && (plugin.templates?.length || plugin.manifest.ui?.topbar || plugin.manifest.requires),
    )
    const assets = new Map<string, PluginAssets>()
    for (const plugin of plugins) {
      try {
        assets.set(plugin.name, await this.readAssets(plugin, options))
      } catch (error) {
        options.report(`${plugin.name}: its icons and welcome pages were not read: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    this.plugins = plugins
    this.assets = assets
    const kept = new Set([...assets.values()].flatMap(entry => [...entry.icons.values()]))
    for (const hash of [...this.iconTexts.keys()]) if (!kept.has(hash)) this.iconTexts.delete(hash)
    const gate = options.gate()
    this.unjudged = !this.judgeable(gate)
    if (this.unjudged) return
    this.gateSignature = requirementsSignature(plugins, gate)
    this.publish()
  }

  private async readAssets(plugin: ContributingPlugin, options: ContributionsHostOptions): Promise<PluginAssets> {
    const icons = new Map<string, string>()
    const decls: ModUiIconDecl[] = [
      ...(plugin.templates ?? []).flatMap(template => (template.decl.icon ? [template.decl.icon] : [])),
      ...Object.values(plugin.manifest.ui?.topbar ?? {}).flatMap(item => (item.icon ? [item.icon] : [])),
    ]
    const paths = new Set(decls.flatMap(icon => (icon.kind === 'file' ? [icon.src, ...(icon.dark ? [icon.dark] : [])] : [])))
    for (const relative of paths) {
      let text: string | undefined
      try {
        text = await options.readText(insideRoot(plugin.path, relative))
      } catch {
        options.report(`${plugin.name}: icon ${relative} not found; the generic icon is shown`)
        continue
      }
      const svg = safeIconSvg(text)
      if (svg === undefined) {
        options.report(`${plugin.name}: icon ${relative} is not a plain SVG of at most 64 KiB; the generic icon is shown`)
        continue
      }
      const hash = await contentHash(svg)
      this.iconTexts.set(hash, svg)
      icons.set(relative, hash)
    }
    const welcome = new Map<string, Record<string, ContributionWelcome>>()
    for (const template of plugin.templates ?? []) {
      const pages: Record<string, ContributionWelcome> = {}
      for (const name of await options.listFiles(template.dir)) {
        const match = WELCOME_FILE.exec(name)
        if (!match) continue
        try {
          pages[match[1] ?? ''] = parseWelcome(await options.readText(joinRuntimePath(template.dir, name)))
        } catch {
          options.report(`${plugin.name}: ${template.key}/${name} could not be read`)
        }
      }
      if (Object.keys(pages).length > 0) welcome.set(template.key, pages)
    }
    return { icons, welcome }
  }

  private reportOnce(line: string): void {
    if (this.reported.has(line)) return
    this.reported.add(line)
    this.options?.report(line)
  }

  private publish(): void {
    const options = this.options
    if (!options) return
    const { effective, waiting } = splitByRequirements(this.plugins, options.gate())
    const used = new Set<string>()
    const iconOf = (plugin: string, decl: ModUiIconDecl | undefined): ContributionIcon | undefined => {
      if (!decl) return undefined
      if (decl.kind === 'lucide') return { lucide: decl.name }
      const icons = this.assets.get(plugin)?.icons
      const ref = icons?.get(decl.src)
      if (!ref) return undefined
      used.add(ref)
      const dark = decl.dark ? icons?.get(decl.dark) : undefined
      if (dark) used.add(dark)
      return { ref, ...(dark ? { dark } : {}), ...(decl.mask ? { mask: true as const } : {}) }
    }
    const templates: ContributedTemplate[] = []
    const topbar: ContributedTopbarItem[] = []
    const apps: ContributedApp[] = []
    // Two apps naming one folder: the first in scan order keeps it, whether or not its plugin waits.
    const appIds = new Map<string, string>()
    const leftOut = new Set<string>()
    for (const plugin of this.plugins) {
      for (const template of plugin.templates ?? []) {
        if (!template.decl.app) continue
        const appId = appIdOf(plugin.name, template.key)
        const holder = appIds.get(appId)
        if (holder === undefined) {
          appIds.set(appId, plugin.name)
          continue
        }
        leftOut.add(template.type)
        this.reportOnce(`${plugin.name}: app "${template.key}" is left out; its id "${appId}" is ${holder}'s`)
      }
    }
    this.leftOutApps = leftOut
    for (const plugin of effective) {
      const owner = pluginOwnerId(plugin)
      for (const template of plugin.templates ?? []) {
        if (leftOut.has(template.type)) continue
        const icon = iconOf(plugin.name, template.decl.icon)
        if (template.decl.app) {
          const appId = appIdOf(plugin.name, template.key)
          const signInUrls = appSignInUrls(plugin)
          apps.push({
            type: template.type,
            appId,
            plugin: plugin.name,
            title: template.decl.title,
            ...(signInUrls.length > 0 ? { signInUrls } : {}),
            ...(icon ? { icon } : {}),
            ...(template.decl.app.page ? { page: true as const } : {}),
            ...(template.decl.app.topbar === false ? { topbar: false as const } : {}),
          })
        }
        const welcome = this.assets.get(plugin.name)?.welcome.get(template.key)
        templates.push({
          type: template.type,
          plugin: plugin.name,
          owner,
          title: template.decl.title,
          ...(template.decl.description ? { description: template.decl.description } : {}),
          ...(icon ? { icon } : {}),
          launcher: template.decl.launcher,
          ...(template.decl.projectFolder ? { projectFolder: template.decl.projectFolder } : {}),
          ...(welcome ? { welcome } : {}),
        })
      }
      for (const [key, item] of Object.entries(plugin.manifest.ui?.topbar ?? {})) {
        const icon = iconOf(plugin.name, item.icon)
        topbar.push({ id: modUiId(plugin.name, key), plugin: plugin.name, title: item.title, ...(icon ? { icon } : {}) })
      }
    }
    // An app that is gone takes its module's last ask with it, so the app coming back does not replay it.
    for (const appId of [...this.views.keys()]) if (!apps.some(app => app.appId === appId)) this.views.delete(appId)
    for (const appId of [...this.settingsAsks.keys()]) if (!apps.some(app => app.appId === appId)) this.settingsAsks.delete(appId)
    const next: ModContributionsState = {
      templates,
      topbar,
      ...(apps.length > 0 ? { apps: apps.map(app => this.withModuleState(app)) } : {}),
      icons: Object.fromEntries([...used].sort().map(hash => [hash, this.iconTexts.get(hash)!])),
      waiting: waiting.map(({ plugin, unmet }) => {
        const unknown = unmet.flatMap(entry => (entry.kind === 'unknown' ? [entry.word] : []))
        return {
          plugin: plugin.name,
          owner: pluginOwnerId(plugin),
          providers: unmet.flatMap(entry =>
            entry.kind === 'provider' ? [{ key: entry.key, ...(entry.providerId ? { id: entry.providerId } : {}) }] : [],
          ),
          ...(unknown.length > 0 ? { unknown } : {}),
        }
      }),
    }
    this.commit(next)
  }
}

const host = new ModUiContributionsHost()

export function getModUiContributionsHost(): ModUiContributionsHost {
  return host
}

/**
 * The plugin's http MCP server URLs as the installed-plugin listing gives
 * them (no `${...}` left to resolve), http(s) only, one per server.
 */
export function appSignInUrls(plugin: Pick<ContributingPlugin, 'name' | 'mcpServers' | 'nativeMcpServers'>): string[] {
  const byServer = new Map<string, string>()
  for (const listing of pluginMcpServerListings([plugin])) {
    const key = listing.url ? normalizeMcpServerUrl(listing.url) : null
    if (key && !byServer.has(key)) byServer.set(key, listing.url!)
  }
  return [...byServer.values()]
}
