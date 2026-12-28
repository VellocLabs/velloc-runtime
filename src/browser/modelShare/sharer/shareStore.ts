/**
 * Contract: the sharer's state in memory and on disk (F-47). A change takes
 * effect in memory at once, so removing someone holds even when the disk
 * refuses; `change` rejects when it could not be saved, and the next change
 * saves everything again. Nothing is written until the first change after a
 * first start, except this sharer's new identity.
 *
 * Security: the file holds this sharer's signing key, relay token and open
 * redeem codes. None of it is logged or leaves this module except as `state`.
 */
import { base64UrlEncode } from '../base64url'
import type { StateFiles } from '../stateFiles'
import { emptyShareState, readShareState, type ShareIdentity, type ShareKeyJwk, type ShareState } from './shareState'

export type ShareFiles = StateFiles

export const SHARE_FILE_VERSION = 1

export function randomBase64Url(byteLength: number): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(byteLength)))
}

export async function createShareIdentity(): Promise<ShareIdentity> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const { x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return {
    hostToken: randomBase64Url(32),
    longTermKey: { kty: 'EC', crv: 'P-256', x: x!, y: y!, d: d! },
  }
}

/** Rejects when the three numbers are not a P-256 key. The private half cannot be exported again. */
export async function importShareKey(jwk: ShareKeyJwk): Promise<CryptoKeyPair> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' }
  const { kty, crv, x, y } = jwk
  return {
    privateKey: await crypto.subtle.importKey('jwk', { ...jwk }, algorithm, false, ['sign']),
    publicKey: await crypto.subtle.importKey('jwk', { kty, crv, x, y }, algorithm, true, ['verify']),
  }
}

export class ShareStore {
  private unsaved = false
  private writes: Promise<void> = Promise.resolve()
  /** Runs right after the state changed in memory, before it is saved. */
  onChange: (() => void) | null = null

  private constructor(
    private readonly files: ShareFiles,
    private current: ShareState,
    readonly longTermKey: CryptoKeyPair,
  ) {}

  static async open(files: ShareFiles): Promise<ShareStore> {
    const bytes = await files.read()
    if (bytes) {
      const state = readShareState(parse(bytes))
      const key = state ? await importShareKey(state.longTermKey).catch(() => null) : null
      if (state && key) return new ShareStore(files, state, key)
      await files.setAside(bytes)
    }
    const identity = await createShareIdentity()
    const store = new ShareStore(files, emptyShareState(identity), await importShareKey(identity.longTermKey))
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
        const text = JSON.stringify({ version: SHARE_FILE_VERSION, ...this.current }, null, 2)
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
