/**
 * Contract: the sharer's state in memory and on disk (F-47). A change takes
 * effect in memory at once, so removing someone holds even when the disk
 * refuses; `change` rejects when it could not be saved, and the next change
 * saves everything again. Nothing is written until the first change after a
 * first start, except this sharer's new identity.
 *
 * What this sharer proves itself with is this computer's key in use, which the
 * host keeps; each key has a file of its own, which names it by its
 * fingerprint. A file that cannot be read is left as it is, and `open` rejects with an
 * `UnusableStateError`: with a new identity every invite and everyone who
 * joined would be lost. A key that cannot be used now makes it reject with a
 * `DeviceKeyError`. Only `startOver` makes a new identity, which a person has
 * to ask for; it keeps a copy of the old file.
 *
 * Security: the file holds this sharer's relay token and open redeem codes.
 * None of it is logged or leaves this module except as `state`.
 */
import { DeviceKeyError, type DeviceKey, type DeviceKeys } from '../../deviceKey/deviceKey'
import { base64UrlEncode } from '../base64url'
import { BILLS_ENFORCED } from '../bill/bill'
import { UnusableStateError, type StateFiles } from '../stateFiles'
import { emptyShareState, readShareState, type ShareState } from './shareState'

export type ShareFiles = StateFiles
/** The files of the key with this fingerprint. */
export type ShareFilesOf = (keyId: string) => ShareFiles

export const SHARE_FILE_VERSION = 2

export function randomBase64Url(byteLength: number): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(byteLength)))
}

export class ShareStore {
  private unsaved = false
  private closed = false
  private writes: Promise<void> = Promise.resolve()
  /** Runs right after the state changed in memory, before it is saved. */
  onChange: (() => void) | null = null

  private constructor(
    private readonly files: ShareFiles,
    private current: ShareState,
    readonly key: DeviceKey,
  ) {}

  static async open(filesOf: ShareFilesOf, keys: Pick<DeviceKeys, 'inUse' | 'current' | 'obtain'>): Promise<ShareStore> {
    const keyId = (await keys.inUse()) ?? (await keys.obtain()).fingerprint
    const files = filesOf(keyId)
    const bytes = await files.read()
    // Before the file is judged: starting over with a key that cannot be opened costs more than with a file that cannot be read.
    const key = await keys.current()
    // Another one was put in use meanwhile.
    if (key?.fingerprint !== keyId) throw new DeviceKeyError('key_unavailable')
    if (!bytes) return ShareStore.create(files, key)
    const state = readShareState(parse(bytes))
    if (state?.keyFingerprint !== keyId) throw new UnusableStateError()
    return new ShareStore(files, state, key)
  }

  /**
   * Puts a new sharer in the place of a file that cannot be used; one that can
   * stays. A key that cannot be opened here any more is replaced first.
   */
  static async startOver(filesOf: ShareFilesOf, keys: DeviceKeys): Promise<{ gaveUpKey: boolean }> {
    let gaveUpKey = false
    const key = await keys.obtain().catch((error: unknown) => {
      if (!(error instanceof DeviceKeyError && error.code === 'key_unreadable')) throw error
      gaveUpKey = true
      return keys.renew()
    })
    const files = filesOf(key.fingerprint)
    const bytes = await files.read()
    if (bytes) {
      if (readShareState(parse(bytes))?.keyFingerprint === key.fingerprint) return { gaveUpKey }
      await files.setAside(bytes)
    }
    await ShareStore.create(files, key)
    return { gaveUpKey }
  }

  private static async create(files: ShareFiles, key: DeviceKey): Promise<ShareStore> {
    const identity = { hostToken: randomBase64Url(32), keyFingerprint: key.fingerprint }
    const store = new ShareStore(files, emptyShareState(identity), key)
    store.unsaved = true
    await store.save()
    return store
  }

  get state(): ShareState {
    return this.current
  }

  async change<T>(step: (state: ShareState) => { state: ShareState; value: T }): Promise<T> {
    const { state, value } = step(this.current)
    if (state !== this.current) {
      this.current = state
      this.unsaved = true
      this.onChange?.()
    }
    await this.save()
    return value
  }

  /** Changes what nobody else is shown or told: `onChange` does not run. */
  keep(step: (state: ShareState) => ShareState): Promise<void> {
    const state = step(this.current)
    if (state !== this.current) {
      this.current = state
      this.unsaved = true
    }
    return this.save()
  }

  /** Resolves when everything changed so far is saved. */
  flush(): Promise<void> {
    return this.save()
  }

  /** Saves what is left and writes nothing any more: another store may have the file from then on. */
  async close(): Promise<void> {
    try {
      await this.save()
    } finally {
      this.closed = true
    }
  }

  private save(): Promise<void> {
    const write = async (): Promise<void> => {
      if (!this.unsaved || this.closed) return
      this.unsaved = false
      try {
        // Security: a version that does not know `awaiting` must not serve who waits, so they are paused there.
        const credentials = this.current.credentials.map(one => (one.awaiting ? { ...one, paused: true } : one))
        const text = JSON.stringify({ version: SHARE_FILE_VERSION, billsEnforced: BILLS_ENFORCED, ...this.current, credentials }, null, 2)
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

function parse(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}
