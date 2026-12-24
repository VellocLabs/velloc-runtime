// In-memory model of a plugin: its manifest, the loaded form, and load issues.

import type { NexusMcpServerLaunchConfig } from '../mcp/nativeBridge'
import type { MCPServerConfig } from '../mcp/types'
import type { HookTableByEvent } from '../lifecycleHooks/hookTypes'
import type { ProviderManifest, ResolvedProvider } from '../mods/provider/providerManifest'
import type { PluginTemplateDecl, PluginUiDecl } from '../mods/ui/uiManifest'
import type { PluginRequires } from './pluginRequirements'
import type { MessageKey } from '../browser/webview/i18n/messages/en'
import { createTranslate } from '../browser/webview/i18n/translate'

export type PluginUserConfigField = {
  type: 'string' | 'number' | 'boolean' | 'directory' | 'file'
  title: string
  description: string
  required?: boolean
  /** Not checked against `type`. */
  default?: string | number | boolean | string[]
  multiple?: boolean
  sensitive?: boolean
  min?: number
  max?: number
  options?: readonly string[]
}

type PathOrPaths = string | string[]

export type PluginDescriptor = {
  name: string
  version?: string
  description?: string
  author?: { name: string; email?: string; url?: string }
  homepage?: string
  repository?: string
  license?: string
  keywords?: string[]
  commands?: PathOrPaths
  agents?: PathOrPaths
  skills?: PathOrPaths
  hooks?: PathOrPaths | HookTableByEvent
  mcpServers?: PathOrPaths | Record<string, MCPServerConfig | NexusMcpServerLaunchConfig>
  userConfig?: Record<string, PluginUserConfigField>
  /** Provider mods: model providers this plugin adds, by provider key
   *  (`mods/provider/providerManifest.ts`). */
  providers?: Record<string, ProviderManifest>
  /** Session types offered in the launcher list, by key (`mods/ui/uiManifest.ts`). */
  templates?: Record<string, PluginTemplateDecl>
  /** Chrome contributions: topbar items (`mods/ui/uiManifest.ts`). */
  ui?: PluginUiDecl
  /** What must be true before the plugin's components take effect
   *  (`pluginRequirements.ts`); its providers are never gated. */
  requires?: PluginRequires
}

export type ActivePlugin = {
  name: string
  manifest: PluginDescriptor
  /** Absolute plugin directory. */
  path: string
  /** `user:<root>`, `project:<root>` or `marketplace:<id>`. */
  source: string
  enabled?: boolean
  commandFolder?: string
  commandFolders?: string[]
  agentsPath?: string
  agentsPaths?: string[]
  skillsPath?: string
  skillsPaths?: string[]
  hooksConfig?: HookTableByEvent
  /** Absolute hook module paths; absent when there are none. */
  hookModules?: string[]
  /** The plugin's provider mods, ids and module paths resolved; absent when
   *  there are none. A provider's module is a different kind from a hooks
   *  module — which it is, is decided by where the manifest lists it. */
  providers?: ResolvedProvider[]
  /** The plugin's templates whose `template.md` exists, folders resolved;
   *  absent when there are none. */
  templates?: ResolvedPluginTemplate[]
  mcpServers?: Record<string, MCPServerConfig>
  nativeMcpServers?: Record<string, NexusMcpServerLaunchConfig>
  /** `<name>@<marketplace>` for marketplace installs; turns on the settings enable check. */
  installIdentifier?: string
}

/** One template of an active plugin: its declaration, its id and its folder. */
export type ResolvedPluginTemplate = {
  key: string
  /** `<plugin>:<key>` */
  type: string
  decl: PluginTemplateDecl
  /** Absolute folder holding `template.md`. */
  dir: string
}

export type ComponentKind = 'commands' | 'agents' | 'skills' | 'hooks' | 'providers' | 'templates' | 'mcpServers'

export type PluginLoadIssue = { source: string } & (
  | { type: 'path-not-found'; plugin?: string; path: string; component: ComponentKind }
  | { type: 'manifest-parse-error'; plugin?: string; manifestPath: string; parseError: string }
  | {
      type: 'manifest-validation-error'
      plugin?: string
      manifestPath: string
      validationErrors: string[]
    }
  | { type: 'mcp-config-invalid'; plugin: string; serverName: string; validationError: string }
  | {
      type: 'mcp-server-suppressed-duplicate'
      plugin: string
      serverName: string
      duplicateOf: string
    }
  | { type: 'hook-load-failed'; plugin: string; hookPath: string; reason: string }
  | {
      type: 'component-load-failed'
      plugin: string
      component: ComponentKind
      path: string
      reason: string
    }
  | { type: 'generic-error'; plugin?: string; error: string }
  | { type: 'component-unsupported'; plugin: string; component: string; detail: string }
)

export type PluginScan = {
  enabled: ActivePlugin[]
  disabled: ActivePlugin[]
  errors: PluginLoadIssue[]
}

/** A load issue's text as a catalog entry, for output a person reads. */
export type PluginIssueText = { key: MessageKey; params: Record<string, string | number> }

/** The catalog entry and parameters that word `issue`. */
export function pluginIssueText(issue: PluginLoadIssue): PluginIssueText {
  switch (issue.type) {
    case 'generic-error':
      return { key: 'slash.out.plugins.issue.generic', params: { error: issue.error } }
    case 'path-not-found':
      return {
        key: 'slash.out.plugins.issue.pathNotFound',
        params: { path: issue.path, component: issue.component },
      }
    case 'manifest-parse-error':
      return { key: 'slash.out.plugins.issue.manifestParse', params: { error: issue.parseError } }
    case 'manifest-validation-error':
      return {
        key: 'slash.out.plugins.issue.manifestValidation',
        params: { errors: issue.validationErrors.join(', ') },
      }
    case 'mcp-config-invalid':
      return {
        key: 'slash.out.plugins.issue.mcpInvalid',
        params: { server: issue.serverName, error: issue.validationError },
      }
    case 'mcp-server-suppressed-duplicate':
      if (!issue.duplicateOf.startsWith('plugin:')) {
        return {
          key: 'slash.out.plugins.issue.mcpDuplicateConfigured',
          params: { server: issue.serverName, owner: issue.duplicateOf },
        }
      }
      return {
        key: 'slash.out.plugins.issue.mcpDuplicatePlugin',
        params: { server: issue.serverName, owner: issue.duplicateOf.split(':')[1] || '?' },
      }
    case 'hook-load-failed':
      return { key: 'slash.out.plugins.issue.hookLoad', params: { reason: issue.reason } }
    case 'component-load-failed':
      return {
        key: 'slash.out.plugins.issue.componentLoad',
        params: { component: issue.component, path: issue.path, reason: issue.reason },
      }
    case 'component-unsupported':
      return {
        key: 'slash.out.plugins.issue.componentUnsupported',
        params: { component: issue.component, detail: issue.detail },
      }
  }
}

const english = createTranslate('en')

/** One-line English text for a load issue, for the console and the model. */
export function describePluginError(issue: PluginLoadIssue): string {
  const { key, params } = pluginIssueText(issue)
  return english(key, params)
}
