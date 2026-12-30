/**
 * Bridge namespace: `providers` — provider configs in the `providers` section of
 * `~/.velloc/settings.json`, JS-served on the WebUI bridge. `upsert` rejects
 * unknown top-level keys (`webui_handler_error`); `remove` is idempotent and
 * clears a dangling `activeProviderId`; `setActive` accepts only a built-in or a
 * configured custom provider. `providers.changed` follows every successful write.
 */

import type { NexusProviderConfig } from '../../../settings/settingsTypes'
import type { UserModelDef } from '../../../config/nexusModelConfig/userModels'
import type { ProviderModelFamilies } from '../../../models/drivers/modelFamilies'
import type { ClearPeerStatePayload, ClearPeerStateResult } from '../../../mods/provider/nouns/providerPeersTypes'

/** Re-export for convenience — the WebUI protocol uses the same
 *  provider-config shape that settings.json persists. */
export type { NexusProviderConfig } from '../../../settings/settingsTypes'

export type ProvidersBridgeActionMap = {
  list: {
    payload: Record<string, never>
    result: {
      /** Sparse map keyed by provider id. Empty `{}` means "no
       *  providers configured" — the UI shows the empty state. */
      configs: Record<string, NexusProviderConfig>
      /** Current default provider id, or `undefined` when no
       *  provider has been activated. UI consults this to render the
       *  "Active" badge / radio selection. */
      activeProviderId?: string
      /** `'file'` once the settings file has a `providers` section,
       *  `'default'` before the first write (so the UI can
       *  distinguish "user has saved nothing" from "user explicitly
       *  removed all"). */
      source: 'file' | 'default'
      /** The user's provider display order (`[]` when never set). */
      order: string[]
    }
  }
  upsert: {
    payload: {
      id: string
      config: NexusProviderConfig
      /** `config` holds only what changes, laid over the entry as stored at the write. */
      patch?: boolean
      /** The write is skipped unless this is the stored base URL then (`''`: none). */
      onlyAt?: string
      /** Written only while the stored key at its address is this `connectionId`; `''`: while none is stored. */
      over?: string
    }
    result: {
      ok: true
      skipped?: true
      /** Effective `configs` + `activeProviderId` after the upsert —
       *  saves the UI one round-trip. */
      configs: Record<string, NexusProviderConfig>
      activeProviderId?: string
    }
  }
  remove: {
    payload: { id: string }
    result: {
      ok: true
      configs: Record<string, NexusProviderConfig>
      activeProviderId?: string
    }
  }
  setActive: {
    payload: { id: string }
    result: {
      ok: true
      configs: Record<string, NexusProviderConfig>
      activeProviderId?: string
    }
  }
  verify: {
    payload: { id: string }
    result:
      | { ok: true; verifiedAtMs: number }
      | {
          ok: false
          /** The host `providerAuth.verify` error vocabulary. */
          errorCode: string
          message: string
          httpStatus?: number
        }
  }
  /**
   * Check a connection of a provider verified in the runtime, and store it whole
   * once the check passed. Absent fields are the stored ones. A stored
   * connection stays when the check fails; `kept` says that a first one was
   * stored unverified.
   */
  connect: {
    payload: {
      id: string
      apiKey?: string
      /** Without `apiKey`: the `connectionId` of the stored key to check with, as the asker saw it. Another one stored since is not sent anywhere. */
      over?: string
      /** `''`: the default address. Not for a provider mod. */
      baseUrl?: string
      trust?: 'trusted' | 'untrusted'
      /** Named secrets entered with the key; `''` removes one. */
      secrets?: Record<string, string>
      /** Plugin options entered with the key. */
      options?: {
        plugin: string
        owned: string[]
        values: Record<string, string | number | boolean | string[]>
        keep?: string[]
      }
    }
    result:
      | { ok: true; verifiedAtMs: number; connectionId?: string }
      /** `isOutdated`: nothing was checked, for `over` is not the stored connection any more. */
      | { ok: false; errorCode: string; message: string; httpStatus?: number; kept: boolean; isOutdated?: true }
  }
  modelFamilies: {
    payload: { id: string; force?: boolean }
    result: ProviderModelFamilies
  }
  setModelEntries: {
    payload: {
      id: string
      entries: Array<{ family: string; version: string; id?: string }>
      /** Make this entry id the provider's default model. */
      defaultModel?: string
    }
    result: {
      ok: true
      configs: Record<string, NexusProviderConfig>
      activeProviderId?: string
    }
  }
  setUserModels: {
    payload: {
      id: string
      /** The whole list of models the person added by hand. */
      models: UserModelDef[]
    }
    result: {
      ok: true
      configs: Record<string, NexusProviderConfig>
      activeProviderId?: string
    }
  }
  dismissRemoved: {
    payload: { id: string }
    result: { ok: true }
  }
  /**
   * Forget what the runtime recorded about a provider instance from its
   * failed requests (a cooldown, a used-up allowance, a disabled key), or
   * about one of its models alone: a router may use it again at once.
   */
  clearPeerState: {
    payload: ClearPeerStatePayload
    result: ClearPeerStateResult
  }
  freshModelIds: {
    payload: { id: string }
    result: { ok: true; ids: string[] } | { ok: false; error: string }
  }
  /**
   * The stored `pluginConfigs.<plugin>.options` of the plugin a provider mod
   * comes from (`plugin` is the catalog row's `mod.configId`). The runtime
   * decides what may be read from the plugin's DECLARED settings, not the
   * caller: a declared sensitive option is never returned (it is named in
   * `storedSensitive` when a value is stored), an undeclared option is not
   * returned, and `signin.*` answers are; an unknown plugin returns nothing.
   */
  modOptions: {
    payload: { plugin: string }
    result: {
      ok: true
      options: Record<string, string | number | boolean | string[]>
      storedSensitive: string[]
    }
  }
  /**
   * Write some of a plugin's options: `owned` names the options the caller's
   * form covers (cleared first, so a blank field really unsets), `values`
   * is what to store for them, and `keep` names owned options whose stored
   * value stays. Options outside `owned` are untouched. Every session's
   * plugins then reload, so the module loads again with the new values.
   */
  setModOptions: {
    payload: {
      plugin: string
      owned: string[]
      values: Record<string, string | number | boolean | string[]>
      keep?: string[]
    }
    result: { ok: true }
  }
  /**
   * Set a provider mod's base URL (`null`: back to the manifest's default).
   * Only a provider whose manifest binds a settings field to `baseUrl` takes
   * it. A host outside the manifest's domains is stored only when
   * `confirmedHost` names it: the person's answer to the confirmation the
   * `needs-confirmation` result asks for.
   */
  setModBaseUrl: {
    payload: { id: string; baseUrl: string | null; confirmedHost?: string }
    result:
      | { ok: true; baseUrl: string; overridden: boolean }
      | { ok: false; reason: 'needs-confirmation'; host: string }
      | {
          ok: false
          reason: 'refused'
          problem: 'not-a-url' | 'scheme' | 'credentials' | 'query-or-fragment' | 'not-editable'
        }
  }
  setOrder: {
    payload: { order: string[] }
    result: {
      ok: true
      /** The order as stored — normalised (deduplicated, empties dropped). */
      order: string[]
    }
  }
}
