/**
 * Contract: what this runtime remembers of each sharer it uses models from
 * (F-47): how to reach them, which place it holds, and what the last check
 * found. One record per shared provider, in a file of its own; the settings
 * entry of the same id says that the provider exists and what it is called.
 * Every record is validated when read back, and one that is not whole is
 * dropped. A change is in effect in memory at once; `put` and `remove` reject
 * when it could not be saved, and the next change saves everything again.
 *
 * Security: a record holds the knock value and, until the invite is redeemed,
 * the redeem code. This computer's private key is not in it.
 */
import { isSharedProviderId } from '../../../config/sharedProviderId'
import { isDisplayText, readAsks, type ShareAsk } from '../invite/inviteBody'
import type { StateFiles } from '../stateFiles'
import { SHARE_NAME_MAX, isDeviceKeyText, isFixedBytes, type ModelShareOffer } from '../wire'
import { BILLS_ENFORCED } from '../bill/bill'
import { readModelPrice, type ModelPrice } from '../bill/price'
import { NEW_BOOK, readBook, type BillBook } from './billBook'
import { readOffer } from './offerReader'
import { KEY_FAILURES } from './sharedProvidersState'

export const SHARED_PROVIDERS_FILE = 'shared-providers.json'
/** What the name of a kept file that could not be read begins with. */
export const SHARED_PROVIDERS_UNREADABLE_FILE = 'shared-providers.unreadable'
const FILE_VERSION = 2

/** What the last check found. `waiting`: the invite is not redeemed, because the sharer was not reached yet. */
export const SHARED_PROVIDER_STATUSES = [
  'waiting',
  'online',
  'allowance_used_up',
  'paused',
  'offline',
  'relay_unreachable',
  'version_mismatch',
  'stopped',
  'ended',
  'invite_used',
  'invite_invalid',
  'invite_lapsed',
  ...KEY_FAILURES,
] as const
export type SharedProviderStatus = (typeof SHARED_PROVIDER_STATUSES)[number]

/** An invite that is still to be redeemed. */
export type WaitingInvite = {
  redeemCode: string
  /** Unix seconds. */
  useBy: number
  /** The invite was made for several people. */
  several: boolean
  /** What the person calls themselves. */
  name?: string
}

export type SharedProviderRecord = {
  id: string
  /** The relay room, the sharer's key fingerprint and the value the relay lets this device in by; base64url. */
  room: string
  sharerFingerprint: string
  knock: string
  /** The invite this place is of. */
  inviteId: string
  /** Random, for this sharer alone: names this runtime in the protocol and proves nothing. */
  clientId: string
  /** The public key the place was taken with, base64url; null until it is. */
  deviceKey: string | null
  /** Exactly one of the two is set. */
  credentialId: string | null
  /** The space the place is in, as the sharer named it last; null until they did. */
  space: string | null
  waiting: WaitingInvite | null
  /** What the sharer calls themselves. */
  sharerName: string
  offer: ModelShareOffer | null
  status: SharedProviderStatus
  /** Epoch ms of the last check, and of the last one that reached the sharer; null: none yet. */
  checkedAt: number | null
  onlineAt: number | null
  /** Epoch ms, to about an hour: when a model of theirs was last used, or the provider added. */
  usedAt: number | null
  /** The person agreed to run tools without being asked on this sharer's replies. */
  autoRunAccepted: boolean
  /** The person lets their computer and the sharer's connect directly, where each sees the other's address. */
  direct: boolean
  /** What the person agreed to tell this sharer: sent when the invite is redeemed, and there since. Never the values. */
  told: readonly ShareAsk[]
  /** They agreed to its being kept up to date. False: to its being sent once. */
  renewsInfo: boolean
  /** They want it deleted and the sharer has not been told yet. */
  tellToForget: boolean
  /** The running bill with this sharer. */
  bills: BillBook
  /** By row: the price a model was first offered at, which every reply of it is checked by; null: a router's, not known beforehand. */
  prices: AgreedPrices
}
export type AgreedPrices = Readonly<Record<string, ModelPrice | null>>
/** Far more than a sharer has reason to offer; a model beyond it has no agreed price. */
const PRICES_MAX = 2_000

/** `prices` with those of the models that `offer` has for the first time. A model that went and came back keeps its first. */
export function agreedPrices(prices: AgreedPrices, offer: ModelShareOffer | null): AgreedPrices {
  const added = (offer?.models ?? []).filter(({ row }) => !Object.hasOwn(prices, row)).slice(0, Math.max(0, PRICES_MAX - Object.keys(prices).length))
  return added.length === 0 ? prices : { ...prices, ...Object.fromEntries(added.map(({ row, billed }) => [row, billed])) }
}

function readPrices(raw: unknown): AgreedPrices {
  if (!isDict(raw)) return {}
  return Object.fromEntries(Object.entries(raw).flatMap(([row, value]) => {
    const price = value === null ? null : readModelPrice(value)
    return isFixedBytes(row, 16) && (price || value === null) ? [[row, price]] : []
  }))
}

type Dict = Record<string, unknown>
const TIME_MAX = 2 ** 40

const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value)
const isTime = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= TIME_MAX * 1000

function readWaiting(raw: unknown): WaitingInvite | null {
  if (!isDict(raw) || !isFixedBytes(raw.redeemCode, 16)) return null
  const { redeemCode, useBy, name } = raw
  if (!isTime(useBy) || useBy > TIME_MAX) return null
  if (name !== undefined && !isDisplayText(name, SHARE_NAME_MAX)) return null
  // A file written before `several` was kept holds a name for such an invite only.
  const several = typeof raw.several === 'boolean' ? raw.several : name !== undefined
  return { redeemCode, useBy, several, ...(name !== undefined ? { name } : {}) }
}

/** `isBillKept`: false for a file written while bills counted for something else; the bill then begins anew. */
export function readSharedProvider(raw: unknown, isBillKept = true): SharedProviderRecord | null {
  if (!isDict(raw)) return null
  const { id, room, sharerFingerprint, knock, inviteId, clientId, deviceKey, credentialId, sharerName } = raw
  if (typeof id !== 'string' || !isSharedProviderId(id) || id.length > 100) return null
  if (!isFixedBytes(room, 32) || !isFixedBytes(sharerFingerprint, 32)) return null
  if (!isFixedBytes(knock, 16) || !isFixedBytes(inviteId, 16) || !isFixedBytes(clientId, 16)) return null
  if (!isDisplayText(sharerName, SHARE_NAME_MAX)) return null
  if (credentialId === null ? deviceKey !== null : !isDeviceKeyText(deviceKey)) return null
  const waiting = readWaiting(raw.waiting)
  if (credentialId === null ? !waiting : !(isFixedBytes(credentialId, 16) && raw.waiting === null)) return null
  const status = SHARED_PROVIDER_STATUSES.find(known => known === raw.status)
  if (!status) return null
  const offer = readOffer(raw.offer)
  return {
    id,
    room,
    sharerFingerprint,
    knock,
    inviteId,
    clientId,
    deviceKey: deviceKey as string | null,
    credentialId: credentialId as string | null,
    space: isFixedBytes(raw.space, 16) ? raw.space : null,
    waiting,
    sharerName,
    offer,
    status,
    checkedAt: isTime(raw.checkedAt) ? raw.checkedAt : null,
    onlineAt: isTime(raw.onlineAt) ? raw.onlineAt : null,
    usedAt: isTime(raw.usedAt) ? raw.usedAt : null,
    autoRunAccepted: raw.autoRunAccepted === true,
    direct: raw.direct !== false,
    told: readAsks(raw.told) ?? [],
    renewsInfo: raw.renewsInfo === true,
    tellToForget: raw.tellToForget === true,
    bills: isBillKept ? readBook(raw.bills) : NEW_BOOK,
    // One written before they were kept was offered what it has now.
    prices: raw.prices === undefined ? agreedPrices({}, offer) : readPrices(raw.prices),
  }
}

function parse(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

export class SharedProviderStore {
  private readonly rows = new Map<string, SharedProviderRecord>()
  private unsaved = false
  private writes: Promise<void> = Promise.resolve()
  private closed = false
  /** Runs right after a record changed in memory. */
  onChange: (() => void) | null = null

  private constructor(private readonly files: StateFiles) {}

  static async open(files: StateFiles): Promise<SharedProviderStore> {
    const store = new SharedProviderStore(files)
    const bytes = await files.read()
    if (!bytes) return store
    const stored = parse(bytes)
    const providers = isDict(stored) ? stored.providers : null
    if (!Array.isArray(providers)) {
      await files.setAside(bytes)
      // One copy of it is enough: the next start finds an empty list.
      await store.changed()
      return store
    }
    const isBillKept = ((stored as Dict).billsEnforced === true) === BILLS_ENFORCED
    for (const raw of providers as unknown[]) {
      const row = readSharedProvider(raw, isBillKept)
      if (row) store.rows.set(row.id, row)
    }
    return store
  }

  all(): SharedProviderRecord[] {
    return [...this.rows.values()]
  }

  get(id: string): SharedProviderRecord | undefined {
    return this.rows.get(id)
  }

  put(record: SharedProviderRecord): Promise<void> {
    this.rows.set(record.id, record)
    return this.changed()
  }

  /** Changes a record that is still there; one removed meanwhile does not come back. */
  async update(id: string, patch: Partial<Omit<SharedProviderRecord, 'id'>>): Promise<void> {
    const row = this.rows.get(id)
    if (row) await this.put({ ...row, ...patch })
  }

  async remove(id: string): Promise<void> {
    if (this.rows.delete(id)) await this.changed()
  }

  /** Saves what is not saved yet; after it nothing is written any more, since another store may have the file. */
  close(): Promise<void> {
    const saved = this.save()
    this.closed = true
    return saved
  }

  private changed(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('the list of shared providers is closed'))
    this.unsaved = true
    this.onChange?.()
    return this.save()
  }

  private save(): Promise<void> {
    const write = async (): Promise<void> => {
      if (!this.unsaved) return
      this.unsaved = false
      try {
        const text = JSON.stringify({ version: FILE_VERSION, billsEnforced: BILLS_ENFORCED, providers: this.all() }, null, 2)
        await this.files.write(new TextEncoder().encode(`${text}\n`))
      } catch (error) {
        this.unsaved = true
        throw error
      }
    }
    const next = this.writes.then(write)
    this.writes = next.catch(() => undefined)
    return next
  }
}
