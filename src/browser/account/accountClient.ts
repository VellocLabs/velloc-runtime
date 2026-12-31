/**
 * Contract: signed requests to the account service (F-48). The service's
 * answers that only ask for another try (an old access token, a clock that is
 * off, a nonce already used) are dealt with here; everything else rejects with
 * an `AccountError`. `unreachable`: nothing is known of what became of the
 * request.
 *
 * Security: the tokens are kept by the host, which puts them into a request to
 * the service and to nowhere else; they pass through here only when the service
 * hands them out. Nothing here is logged with a token, a code or a name.
 */
import type { DeviceKey, KeySlots } from '../deviceKey/deviceKey'
import { utf8 } from '../modelShare/bytes'
import {
  newNonce, proofHeader, proofMessage, readRefusal, readRenewal, sha256Text, type Tokens,
} from './accountProtocol'

/**
 * `code`: the service's own error code, or `unreachable`, `signed_out` (no
 * tokens are stored), `locked` (the system does not open them now), or
 * `no_key` (this computer has not the key of the sign-in any more), or
 * `superseded` (the tokens were replaced meanwhile, maybe by those of another
 * sign-in: whether to ask again is the caller's to say).
 */
export class AccountError extends Error {
  constructor(readonly code: string) {
    super(`account service: ${code || 'refused'}`)
    this.name = 'AccountError'
  }
}

export type HttpAnswer = { status: number; body: Uint8Array }

export type TokenName = 'access' | 'refresh'
/** `none` also stands for one that cannot be opened again. */
export type TokenState = { hash: string } | 'none' | 'locked'

export type TokenStore = {
  stateOf(name: TokenName): Promise<TokenState>
  /** With `replaces` false when another value than that one is stored by now. */
  set(name: TokenName, value: string, replaces?: string): Promise<boolean>
  /** Every one, or only that one. */
  clear(name?: TokenName): Promise<void>
}

export type AccountClientPorts = {
  origin: string
  slots: Pick<KeySlots, 'key'>
  tokens: TokenStore
  /** Rejects when there was no answer. `token`: sent as the bearer. */
  http(request: { method: string; path: string; headers: Record<string, string>; body?: Uint8Array; token?: TokenName }): Promise<HttpAnswer>
  /** Milliseconds. */
  now(): number
}

/** Which device of which account the requests come from, and its key. */
export type Signer = { account: { id: string }; deviceId: string; fingerprint: string }

export type AccountRequest = {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  json?: unknown
  bytes?: Uint8Array
  type?: string
}

const parsed = (body: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder().decode(body))
  } catch {
    return null
  }
}

export type AccountClient = {
  /** Before a sign-in: signed with `key`, and no token goes with it. */
  open(request: AccountRequest, key: DeviceKey): Promise<unknown>
  /**
   * As the signed-in person, or as `from`, whose sign-in the stored tokens are of.
   * `renews`: with tokens that were renewed for it, or while it waited.
   */
  ask(request: AccountRequest, from?: Signer, renews?: boolean): Promise<unknown>
  /** Stores the tokens of a new session. */
  keep(tokens: Tokens): Promise<void>
  /** Since when, by `now`, the answer to a renewal is missing: the service may have replaced the token already. */
  renewalOpenSince(): number | null
}

export function createAccountClient(
  ports: AccountClientPorts,
  signer: () => Signer | null,
  /** A renewal brought a new statement of the user id that the key of `from` has. */
  onStatement: (statement: string, from: Signer) => void = () => undefined,
): AccountClient {
  const { slots, tokens } = ports
  /** The service's clock minus this computer's, in seconds. */
  let offset = 0
  let renewing: Promise<void> | null = null
  let openSince: number | null = null

  const keyOf = async ({ account, fingerprint }: Signer): Promise<DeviceKey> => {
    const key = await slots.key(account.id)
    if (key?.fingerprint !== fingerprint) throw new AccountError('no_key')
    return key
  }

  const hashOf = async (name: TokenName): Promise<string | null> => {
    const state = await tokens.stateOf(name)
    if (state === 'locked') throw new AccountError('locked')
    return state === 'none' ? null : state.hash
  }

  /** One request with a proof of its own. */
  const once = async (request: AccountRequest, key: DeviceKey, deviceId: string | null, token: { name: TokenName; hash: string } | null): Promise<unknown> => {
    const { method, path, json, bytes, type } = request
    const body = bytes ?? (json === undefined ? new Uint8Array() : utf8(JSON.stringify(json)))
    const parts = {
      origin: ports.origin, method, path, body,
      time: Math.floor(ports.now() / 1000) + offset, nonce: newNonce(), tokenHash: token?.hash ?? null,
    }
    const signature = await key.sign('account-request-v1', await proofMessage(parts))
    const contentType = type ?? (json === undefined ? undefined : 'application/json')
    const answer = await ports.http({
      method, path,
      headers: {
        'Velloc-Proof': proofHeader(deviceId, parts, signature),
        ...(contentType ? { 'Content-Type': contentType } : {}),
      },
      ...(body.byteLength > 0 ? { body } : {}),
      ...(token ? { token: token.name } : {}),
    })
    const value = parsed(answer.body)
    if (answer.status === 200) return value
    const { code, time } = readRefusal(value)
    // No code: something between here and the service answered.
    if (code === '' || code === 'unavailable') throw new AccountError('unreachable')
    if (code === 'clock_skew' && time !== undefined) offset = time - Math.floor(ports.now() / 1000)
    throw new AccountError(code)
  }

  /** Again with a new proof, once per reason, when that is all that was wrong. */
  const signed = async (send: () => Promise<unknown>): Promise<unknown> => {
    const tried = new Set<string>()
    for (;;) {
      try {
        return await send()
      } catch (error) {
        const code = error instanceof AccountError ? error.code : ''
        if ((code !== 'clock_skew' && code !== 'replayed') || tried.has(code)) throw error
        tried.add(code)
      }
    }
  }

  const renew = async (from: Signer): Promise<void> => {
    const refresh = await hashOf('refresh')
    if (refresh === null) throw new AccountError('signed_out')
    const key = await keyOf(from)
    let answer: unknown
    const askedAt = ports.now()
    try {
      answer = await signed(() => once({ method: 'POST', path: '/v1/session/renew' }, key, from.deviceId, { name: 'refresh', hash: refresh }))
      openSince = null
    } catch (error) {
      openSince = error instanceof AccountError && error.code === 'unreachable' ? (openSince ?? askedAt) : null
      // Another profile of this computer was first: the refused token is not the one that counts.
      const now = await hashOf('refresh')
      if (now === refresh) throw error
      throw new AccountError(now === null ? 'signed_out' : 'superseded')
    }
    const next = readRenewal(answer)
    if (!next) throw new AccountError('unreachable')
    // Signed out, or renewed by another window of this person, meanwhile: what is stored now counts.
    if (!(await tokens.set('refresh', next.tokens.refreshToken, refresh))) return
    await tokens.set('access', next.tokens.accessToken)
    // Signed out or renewed elsewhere between the two: nothing else would delete this one.
    const kept = await tokens.stateOf('refresh')
    if (kept === 'locked' || (kept !== 'none' && kept.hash === (await sha256Text(utf8(next.tokens.refreshToken))))) {
      if (next.userStatement !== null) onStatement(next.userStatement, from)
      return
    }
    await tokens.clear('access')
    throw new AccountError(kept === 'none' ? 'signed_out' : 'superseded')
  }
  const renewed = (from: Signer): Promise<void> => {
    renewing ??= renew(from).finally(() => { renewing = null })
    return renewing
  }

  return {
    open: (request, key) => signed(() => once(request, key, null, null)),
    async ask(request, as, renews = false) {
      let isOld = renews && !renewing
      if (renewing) await renewing
      for (let round = 0; ; round += 1) {
        const from = as ?? signer()
        if (!from) throw new AccountError('signed_out')
        const key = await keyOf(from)
        const hash = await hashOf('access')
        try {
          if (hash === null || isOld) throw new AccountError('access_expired')
          return await signed(() => once(request, key, from.deviceId, { name: 'access', hash }))
        } catch (error) {
          const code = error instanceof AccountError ? error.code : ''
          if (round > 0) throw error
          isOld = false
          if (code === 'access_expired') await renewed(from)
          // The proof names a token that was replaced between reading its hash and sending it.
          else if (code === 'bad_proof' && (await hashOf('access')) !== hash) throw new AccountError('superseded')
          else throw error
        }
      }
    },
    renewalOpenSince: () => openSince,
    async keep({ accessToken, refreshToken }) {
      openSince = null
      await tokens.set('refresh', refreshToken)
      await tokens.set('access', accessToken)
    },
  }
}
