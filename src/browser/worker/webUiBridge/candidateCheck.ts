/**
 * Checks a provider connection before it is stored (F-12). The host fills a key
 * into a request from the entry the request names, so the candidate is published
 * under an entry of its own, checked there, and blanked again.
 *
 * Security: an entry is not a provider: it is in no settings, list or event.
 * Its key is sealed as a stored one is. A file names the entry in use and its
 * secrets (never a value) for as long as it holds any, so what a crash left
 * is blanked at the next start, or before the entry is used again.
 */
import { NEXUS_MODEL_CONFIG } from '../../../config/nexusModelConfig'
import type { ProviderVerifyResult } from '../../../config/nexusModelConfig/providerDefinition'
import { hostProviderConfigs } from '../../../models/drivers/hostProviderConfigs'
import { resolveProviderSpec } from '../../../models/drivers/driverRegistry'
import type { ProviderCandidate } from '../../../models/drivers/providerCandidate'
import { verifyProvider } from '../../../models/drivers/providerDocuments'
import { createProviderKeyVault } from '../../../mods/provider/nouns/keyVault'
import { getBrokerProviderBaseUrl } from '../../../models/endpoints/endpointTrust'
import type { NexusProviderConfig } from '../../../settings/settingsTypes'
import { NEXUS_DIR_NAME } from '../../../settings/settingSources'
import { answerWithin } from '../../../utils/answerWithin'
import { traceLine } from '../../../utils/debugLog'
import { isFsNotFoundError } from '../../../utils/fsTransportFailure'
import type { RuntimeFs } from '../../../utils/fs/runtimeFs'
import { CANDIDATE_ENTRY_PREFIX } from '../../bridge/adapter/candidateEntries'
import type { BrowserBridgeTransport } from '../../bridge/browserBridgeProtocol'
import { createBridgeRoute } from '../../bridge/protocol'

const ENTRY_IDS = [1, 2, 3].map(count => `${CANDIDATE_ENTRY_PREFIX}${count}`)
const PUBLISH_MS = 10_000
/** Longer than the host takes to write a publish to disk. */
const NOTE_KEPT_MS = 30_000

/** The host's entries, and where the files that name what they hold are. */
export type HostEntries = { transport: BrowserBridgeTransport; fs: RuntimeFs; homeDir: string }

export type CandidateHost = HostEntries & {
  /** Seals named secrets a check sets, as the write path does. */
  sealSecrets: (record: Readonly<Record<string, string>>) => Promise<Record<string, string>>
}

export type CandidateToCheck = {
  providerId: string
  /** The entry as it would be stored, its secrets sealed. */
  entry: NexusProviderConfig
  /** The entry it would replace. */
  stored: NexusProviderConfig | undefined
  options?: Readonly<Record<string, unknown>>
}

/** The verdict, the sealed named secrets the check set (`''`: removed), and what to do once the connection is stored. */
export type CandidateVerdict = ProviderVerifyResult & {
  secrets?: Record<string, string>
  whenStored?: ReadonlyArray<() => void>
}

const inUse = new Set<string>()
const waiting: Array<() => void> = []

async function takeEntry(): Promise<string> {
  for (;;) {
    const free = ENTRY_IDS.find(id => !inUse.has(id))
    if (free) {
      inUse.add(free)
      return free
    }
    await new Promise<void>(resolve => waiting.push(resolve))
  }
}

function giveBack(entryId: string): void {
  inUse.delete(entryId)
  waiting.shift()?.()
}

async function publish({ transport }: HostEntries, entryId: string, config: NexusProviderConfig): Promise<void> {
  const request = transport.request({
    id: `check-provider-${crypto.randomUUID()}`,
    route: createBridgeRoute('model', 'publishProviderConfigs'),
    payload: { configs: { [entryId]: config } },
  })
  const answer = await answerWithin(request, PUBLISH_MS, undefined)
  if (!answer) throw new Error('the host did not take the connection in time')
  if (!answer.ok) throw new Error(answer.error.message)
}

// ── the file that names what an entry holds ──

/** The pending removals of notes, by entry. */
const forgetting = new Map<string, ReturnType<typeof setTimeout>>()

const cacheDir = (host: HostEntries) => `${host.homeDir.replace(/[\\/]+$/, '')}/${NEXUS_DIR_NAME}/cache`

/** The host's entries are each browser profile's own, the folder of the notes is not: a note is named for its profile. */
let profileId: Promise<string> | undefined
async function noteOf(host: HostEntries, entryId: string): Promise<string> {
  profileId ??= createProviderKeyVault().installId('provider-check').catch(() => 'default')
  return `${cacheDir(host)}/${entryId}.${await profileId}.json`
}

async function writeNote(host: HostEntries, entryId: string, secrets: readonly string[]): Promise<void> {
  for (const dir of [cacheDir(host).replace(/\/cache$/, ''), cacheDir(host)]) {
    // Not recursive on every fs; the write below reports a real failure.
    await host.fs.mkdir(dir).catch(() => {})
  }
  // Only a later blank may remove this one.
  clearTimeout(forgetting.get(entryId))
  forgetting.delete(entryId)
  await host.fs.writeFile(await noteOf(host, entryId), JSON.stringify({ secrets }), { encoding: 'utf-8' })
}

/** The secret names the entry may hold; undefined when it holds nothing. Rejects when that cannot be told. */
async function readNote(host: HostEntries, entryId: string): Promise<string[] | undefined> {
  let text: string
  try {
    text = await host.fs.readFile(await noteOf(host, entryId), { encoding: 'utf-8' })
  } catch (error) {
    if (isFsNotFoundError(error)) return undefined
    throw error
  }
  try {
    const { secrets } = JSON.parse(text) as { secrets?: unknown }
    return Array.isArray(secrets) ? secrets.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

/** Removes the note once the host has the blank entry on disk; the next use of the entry blanks it again itself. */
function forgetLater(host: HostEntries, entryId: string): void {
  clearTimeout(forgetting.get(entryId))
  forgetting.set(entryId, setTimeout(() => {
    forgetting.delete(entryId)
    if (inUse.has(entryId)) return
    inUse.add(entryId)
    void noteOf(host, entryId).then(path => host.fs.rm(path, { force: true })).catch(() => {}).finally(() => giveBack(entryId))
  }, NOTE_KEPT_MS))
}

/**
 * Blanks what the entry holds, `held` secrets included, else what its note names.
 * The note goes last, so a failure or a crash is made up for later.
 */
async function blank(host: HostEntries, entryId: string, held?: ReadonlySet<string>): Promise<void> {
  const names = held ? [...held] : await readNote(host, entryId)
  if (!names) return
  await publish(host, entryId, {
    apiKey: '',
    baseUrl: '',
    secrets: Object.fromEntries(names.map(name => [name, ''])),
  })
  forgetLater(host, entryId)
}

/** Blanks what a crash during a check left at the host. Never rejects. */
export async function blankLeftCandidates(host: HostEntries): Promise<void> {
  for (const entryId of ENTRY_IDS) {
    // One in use was blanked by its check, or will be.
    if (inUse.has(entryId)) continue
    inUse.add(entryId)
    try {
      await blank(host, entryId)
    } catch {
      traceLine('[providers] what a stopped check left at the host is not blanked yet', { level: 'warn' })
    } finally {
      giveBack(entryId)
    }
  }
}

/** Where the candidate's requests go: its own address, else what applies to a provider with none. */
function addressOf({ providerId, entry, stored }: CandidateToCheck): string | undefined {
  return (
    entry.baseUrl?.trim()
    || resolveProviderSpec(providerId)?.baseUrl
    // One only the host has; a stored one that is being cleared may still be there.
    || (stored?.baseUrl ? undefined : getBrokerProviderBaseUrl(providerId))
    || NEXUS_MODEL_CONFIG.providers.find(provider => provider.providerId === providerId)?.defaultBaseUrl
  )
}

/** Checks a connection that is not stored. Never rejects; settings and the provider's own host entry are untouched. */
export async function checkCandidate(host: CandidateHost, asked: CandidateToCheck): Promise<CandidateVerdict> {
  const { providerId, entry, options } = asked
  const entryId = await takeEntry()
  const secrets: Record<string, string> = {}
  let isOver = false
  let isStored = false
  const whenStored: Array<() => void> = [() => { isStored = true }]
  let changing: Promise<void> = Promise.resolve()
  let names: Set<string> | undefined
  try {
    await blank(host, entryId)
    const ready = hostProviderConfigs({ [providerId]: entry })[providerId] ?? entry
    const baseUrl = addressOf(asked)
    const held: NexusProviderConfig = {
      apiKey: ready.apiKey ?? '',
      baseUrl: baseUrl ?? '',
      secrets: { ...ready.secrets },
      userAgent: ready.userAgent,
      declaredHosts: ready.declaredHosts,
    }
    const heldNames = new Set(Object.keys(held.secrets!))
    await writeNote(host, entryId, [...heldNames])
    names = heldNames
    await publish(host, entryId, held)
    const candidate: ProviderCandidate = {
      providerId,
      entryId,
      hasKey: !!held.apiKey,
      ...(baseUrl ? { baseUrl } : {}),
      ...(options ? { options } : {}),
      holdSecrets: record => {
        const change = changing.then(async () => {
          const sealed = await host.sealSecrets(record)
          if (isOver) throw new Error(`the check of ${providerId} has ended`)
          for (const name of Object.keys(sealed)) heldNames.add(name)
          await writeNote(host, entryId, [...heldNames])
          held.secrets = { ...held.secrets, ...sealed }
          await publish(host, entryId, held)
          // Never told as set when the verdict is without it.
          if (isOver) throw new Error(`the check of ${providerId} has ended`)
          Object.assign(secrets, sealed)
        })
        changing = change.catch(() => {})
        return change
      },
      whenStored: apply => { whenStored.push(apply) },
      isOver: () => isOver,
      isStored: () => isStored,
    }
    const verdict = await verifyProvider(host.transport, providerId, { candidate })
    // Secrets set just before the verdict belong to it.
    await changing
    isOver = true
    return {
      ...verdict,
      ...(Object.keys(secrets).length > 0 ? { secrets: { ...secrets } } : {}),
      whenStored: [...whenStored],
    }
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).split(entryId).join(providerId)
    traceLine(`[providers] the connection of ${providerId} could not be checked: ${message}`, { level: 'warn' })
    return { ok: false, code: 'system_unexpected', message }
  } finally {
    isOver = true
    await changing
    await blank(host, entryId, names).catch(() => {
      traceLine(`[providers] what the check of ${providerId} used is not blanked yet`, { level: 'warn' })
    })
    giveBack(entryId)
  }
}
