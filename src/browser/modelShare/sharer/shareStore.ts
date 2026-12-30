/**
 * Contract: the sharer's state in memory and on disk (F-47). A change takes
 * effect in memory at once, so removing someone holds even when the disk
 * refuses; `change` rejects when it could not be saved, and the next change
 * saves everything again. Nothing is written until the first change after a
 * first start, except this sharer's new identity.
 *
 * What this sharer proves itself with is this computer's key, which the host
 * keeps; the file names it by its fingerprint. A file that cannot be read, or
 * that names another key, is left as it is, and `open` rejects with an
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

export const SHARE_FILE_VERSION = 2

export function randomBase64Url(byteLength: number): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(byteLength)))
}

export class ShareStore {
  private unsaved = false
  private writes: Promise<void> = Promise.resolve()
  /** Runs right after the state changed in memory, before it is saved. */
  onChange: (() => void) | null = null

  private constructor(
    private readonly files: ShareFiles,
    private current: ShareState,
    readonly key: DeviceKey,
  ) {}

  static async open(files: ShareFiles, keys: Pick<DeviceKeys, 'current' | 'obtain'>): Promise<ShareStore> {
    const bytes = await files.read()
    if (!bytes) return ShareStore.create(files, await keys.obtain())
    // First, since starting over with a key that cannot be opened costs more than with a file that cannot be read.
    const key = await keys.current()
    const state = readShareState(parse(bytes))
    if (!state) throw new UnusableStateError('state_unreadable')
    if (key?.fingerprint !== state.keyFingerprint) throw new UnusableStateError('other_key')
    return new ShareStore(files, state, key)
  }

  /**
   * Puts a new sharer in the place of a file that cannot be used; one that can
   * stays. A key that cannot be opened here any more is replaced first.
   */
  static async startOver(files: ShareFiles, keys: DeviceKeys): Promise<void> {
    const key = await keys.obtain().catch((error: unknown) => {
      if (error instanceof DeviceKeyError && error.code === 'key_unreadable') return keys.renew()
      throw error
    })
    const bytes = await files.read()
    if (bytes) {
      if (readShareState(parse(bytes))?.keyFingerprint === key.fingerprint) return
      await files.setAside(bytes)
    }
    await ShareStore.create(files, key)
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

  private save(): Promise<void> {
    const write = async (): Promise<void> => {
      if (!this.unsaved) return
      this.unsaved = false
      try {
        const text = JSON.stringify({ version: SHARE_FILE_VERSION, billsEnforced: BILLS_ENFORCED, ...this.current }, null, 2)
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
