/**
 * `providers.connect`: a connection (key, address, *Official connection* marker,
 * what was entered with them) is checked while it is only a candidate and
 * stored in one write.
 *
 * Contract: a stored connection is replaced only by one whose check passed. Where
 * none is stored, a first key also stays, unverified, when its check failed (no
 * answer, a 403); only one the provider turned down (401) does not. A stored key
 * counts as a connection also without a passed check: whether it works is not known.
 */
import { getProviderDefinition } from '../../../config/nexusModelConfig/providers'
import { verifiesInRuntime } from '../../../models/drivers/driverRegistry'
import { isModProviderId } from '../../../mods/provider/providerManifest'
import { getPluginConfigsMap } from '../../../pluginHost/pluginConfigs'
import { holdsModSignIn } from '../../../settings/providerSignIn'
import { defaultProviderTrust } from '../../../settings/providerTrust'
import { readUserLayer } from '../../../settings/settingsStore'
import type { NexusProviderConfig } from '../../../settings/settingsTypes'
import type { ProvidersBridgeActionMap } from '../protocol'
import {
  checkModOptions,
  entryWith,
  handleSetModOptions,
  connectionIdOf,
  handleRemove,
  handleUpsert,
  sealEntry,
  validateId,
  type ProvidersAdapterContext,
} from './providersBridgeAdapter'
import { beginCheck, removalsOf } from './candidateEntries'

type Connect = ProvidersBridgeActionMap['connect']

/** Whether an entry is a connection of its own: a key, a sign-in, the keyless mode, or one that has worked. */
function isConnection(entry: NexusProviderConfig | undefined): boolean {
  return !!entry?.apiKey || !!entry?.lastVerification || entry?.credentialMode === 'anonymous' || holdsModSignIn(entry)
}

/** How the entry connects without a key. */
const signInOf = (entry: NexusProviderConfig | undefined) =>
  JSON.stringify([entry?.credentialMode, entry?.account, entry?.signedIn, entry?.webProfile])

/** The plugin options entered with the key; one that was emptied is undefined. */
function enteredOptions(options: NonNullable<Connect['payload']['options']>): Record<string, unknown> {
  const kept = new Set(options.keep)
  return Object.fromEntries(
    options.owned.filter(name => !kept.has(name) || name in options.values).map(name => [name, options.values[name]]),
  )
}

/**
 * Takes a stored key that never passed a check and was turned down out again, with its
 * address and marker; an entry that holds nothing else goes. One changed meanwhile stays,
 * and so does an 'untrusted' set for the default address, which the next key gets too.
 */
async function dropRefusedKey(
  id: string,
  stored: NexusProviderConfig,
  isLast: () => boolean,
  ctx: ProvidersAdapterContext,
): Promise<void> {
  const isSame = (now: NexusProviderConfig | undefined) =>
    isLast()
    && now?.apiKey === stored.apiKey
    && (now?.baseUrl ?? '') === (stored.baseUrl ?? '')
    && JSON.stringify(now?.secrets) === JSON.stringify(stored.secrets)
    && !now?.lastVerification
  // The address of a provider mod has its own writer.
  const isMod = isModProviderId(id)
  // Asked of the entry as it is by then: what was added during the check stays.
  const isBare = (now: NexusProviderConfig | undefined) => {
    const {
      apiKey: _key, secretFingerprint: _fingerprint, trust, source: _source, modVersion: _version, baseUrl, ...others
    } = now ?? {}
    return Object.values(others).every(value => value === undefined) && !(isMod && baseUrl) && (!!baseUrl || trust !== 'untrusted')
  }
  await handleRemove({ id }, ctx, now => isSame(now) && isBare(now))
  const config: NexusProviderConfig = { apiKey: '', ...(isMod || !stored.baseUrl ? {} : { baseUrl: undefined, trust: undefined }) }
  await handleUpsert({ id, config, patch: true }, ctx, { onlyIf: isSame, promote: false })
}

export async function handleConnect(payload: Connect['payload'], ctx: ProvidersAdapterContext): Promise<Connect['result']> {
  const { id, options } = payload
  const idError = validateId(id)
  if (idError) throw new Error(idError)
  if (!verifiesInRuntime(id)) throw new Error(`${id} is not checked in the runtime`)
  if (!ctx.checkCandidate) return { ok: false, errorCode: 'system_unexpected', message: 'no host transport', kept: false }
  // Its writer holds the address to what the plugin declares.
  if (isModProviderId(id) && payload.baseUrl !== undefined) {
    throw new Error('the base URL of a provider mod is set with `providers.setModBaseUrl`')
  }
  if (options) checkModOptions(options)

  const removalsBefore = removalsOf(id)
  const stored = (await readUserLayer(ctx.homeDir, ctx.fs)).settings.providers?.configs?.[id]
  const apiKey = payload.apiKey?.trim() ? payload.apiKey : undefined
  // Security: the stored key goes to the address asked for only if it is the one the asker saw.
  if (!apiKey && (payload.over ?? '') !== (connectionIdOf(id, stored) ?? '')) {
    return { ok: false, errorCode: 'system_unexpected', message: 'another connection was stored meanwhile', kept: false, isOutdated: true }
  }
  // An earlier check that ends later stores nothing.
  const isLast = beginCheck(id, removalsBefore)
  const baseUrl = payload.baseUrl?.trim()
  const isMoved = baseUrl !== undefined && baseUrl !== (stored?.baseUrl ?? '').trim()
  const pluginConfigs = () => getPluginConfigsMap({ homeDir: ctx.homeDir }, ctx.fs)
  const pluginsBefore = await pluginConfigs()
  const optionsBefore = options ? (pluginsBefore[options.plugin]?.options ?? {}) : undefined
  const mod = getProviderDefinition(id)?.catalogMod
  const change: NexusProviderConfig = {
    ...(mod && !stored ? { source: 'mod', ...(mod.version ? { modVersion: mod.version } : {}) } : {}),
    ...(apiKey ? { apiKey, credentialMode: undefined } : {}),
    ...(payload.secrets ? { secrets: { ...payload.secrets } } : {}),
    ...(baseUrl !== undefined ? { baseUrl: baseUrl || undefined } : {}),
    ...(payload.trust ? { trust: payload.trust } : {}),
  }
  // Security: a marker speaks for one address; another one starts from its own default.
  if (isMoved && !payload.trust) {
    change.trust = defaultProviderTrust({ configs: { [id]: { ...stored, ...change, trust: undefined } } }, id)
  }
  const sealed = await sealEntry(id, change, ctx)
  const { secrets: found, whenStored = [], ...verdict } = await ctx.checkCandidate({
    providerId: id,
    entry: entryWith(id, sealed, stored),
    stored,
    ...(options ? { options: enteredOptions(options) } : {}),
  })

  /** Removed while it was checked: nothing brings it back. */
  const isRemoved = (now: NexusProviderConfig | undefined) => !!stored && !now

  /** Writes `config` over what is stored by then, with the options entered beside it; answers the new entry's view. */
  const write = async (config: NexusProviderConfig, onlyIf: (now: NexusProviderConfig | undefined) => boolean) => {
    const { skipped, configs } = await handleUpsert({ id, config, patch: true }, ctx, {
      sealed: { ...sealed, config },
      onlyIf,
      ...(options ? { modOptions: options, modOptionsBefore: optionsBefore } : {}),
    })
    return skipped ? undefined : (configs[id] ?? {})
  }

  if (verdict.ok) {
    const verifiedAtMs = (ctx.now ?? Date.now)()
    const secretNames = Object.keys({ ...payload.secrets, ...found })
    // A connection stored since is newer than what was checked.
    const isAsChecked = (now: NexusProviderConfig | undefined) =>
      isLast()
      && !isRemoved(now)
      && now?.apiKey === stored?.apiKey
      && (now?.baseUrl ?? '') === (stored?.baseUrl ?? '')
      && signInOf(now) === signInOf(stored)
      && secretNames.every(name => now?.secrets?.[name] === stored?.secrets?.[name])
    const whole: NexusProviderConfig = {
      ...sealed.config,
      ...(found ? { secrets: { ...sealed.config.secrets, ...found } } : {}),
      lastVerification: { providerId: id, verifiedAtMs },
    }
    const optionsNow = options ? (await pluginConfigs())[options.plugin]?.options : undefined
    const isOptionChanged = !!options?.owned.some(name => JSON.stringify(optionsNow?.[name]) !== JSON.stringify(optionsBefore?.[name]))
    const written = isOptionChanged ? undefined : await write(whole, isAsChecked)
    if (!written) {
      return { ok: false, errorCode: 'system_unexpected', message: 'the connection changed during its check', kept: false }
    }
    for (const apply of whenStored) apply()
    await ctx.listAfterCheck?.(id)
    return { ok: true, verifiedAtMs, ...(written.connectionId ? { connectionId: written.connectionId } : {}) }
  }

  const failure = {
    ok: false as const,
    errorCode: verdict.code,
    message: verdict.message,
    ...(verdict.httpStatus !== undefined ? { httpStatus: verdict.httpStatus } : {}),
  }
  // Whether the stored key failed as it is stored: typed again or not, with nothing new beside it.
  const isStoredKey = !isMoved
    && !payload.secrets
    && Object.entries(options ? enteredOptions(options) : {}).every(([name, value]) => JSON.stringify(value) === JSON.stringify(optionsBefore?.[name]))
    && (!apiKey || (!!sealed.fingerprint && sealed.fingerprint === stored?.secretFingerprint))
  if (verdict.code === 'auth_unauthorized' && stored?.apiKey && !stored.lastVerification && isStoredKey) {
    // One whose plugin was set up anew meanwhile was not refused as it is now.
    if (JSON.stringify(await pluginConfigs()) === JSON.stringify(pluginsBefore)) await dropRefusedKey(id, stored, isLast, ctx)
    return { ...failure, kept: false }
  }
  if (isConnection(stored) || (await ctx.hostHoldsKey?.(id))) return { ...failure, kept: false }
  const isFree = (now: NexusProviderConfig | undefined) =>
    isLast()
    && !isRemoved(now)
    && !isConnection(now)
    && (now?.baseUrl ?? '') === (stored?.baseUrl ?? '')
    && Object.keys({ ...payload.secrets, ...found }).every(name => now?.secrets?.[name] === stored?.secrets?.[name])
  const isRefused = !!apiKey && verdict.code === 'auth_unauthorized'
  // What was entered beside a refused key stays; the key and its address go.
  const { apiKey: _key, baseUrl: _address, trust: _marker, secrets: entered, ...beside } = sealed.config
  // A stored secret may be the one in use: a refused key does not replace it.
  const secrets = Object.fromEntries(Object.entries(entered ?? {}).filter(([name]) => !stored?.secrets?.[name]))
  const first = isRefused ? { ...beside, secrets } : { ...sealed.config, secrets: { ...entered, ...found } }
  const isKept = isRefused && Object.keys(secrets).length === 0 ? false : !!(await write(first, isFree))
  if (options && !isKept && isRefused) {
    const now = (await readUserLayer(ctx.homeDir, ctx.fs)).settings.providers?.configs?.[id]
    if (isFree(now)) await handleSetModOptions(options, ctx, optionsBefore)
  }
  if (isKept && !isRefused) for (const apply of whenStored) apply()
  return { ...failure, kept: isKept && !isRefused }
}
