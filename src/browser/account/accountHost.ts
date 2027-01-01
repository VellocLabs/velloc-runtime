/**
 * Contract: what the account needs of the host and of this runtime (F-48). The
 * host in use is asked at each call.
 */
import { getProductName } from '../../branding/productName'
import { hostFacts } from '../bridge/hostFacts'
import { NativePrimitiveError, createNativePrimitives, isNativePrimitiveUnsupported, type NativePrimitives } from '../bridge/nativePrimitives'
import { createBridgeRoute } from '../bridge/browserBridgeProtocol'
import type { BridgeSecretName } from '../bridge/protocol/secrets'
import type { PickAttachmentFilesResult } from '../bridge/protocol/ui'
import { DeviceKeyError } from '../deviceKey/deviceKey'
import { isDisplayText } from '../modelShare/invite/inviteBody'
import { dropKeyData, keyHasShares } from '../modelShare/keyData'
import { stateFilesOver } from '../modelShare/stateFiles'
import { shortOsText, thisComputer } from '../modelShare/thisComputer'
import { thisComputersKeySlots } from '../modelShare/thisComputersKeys'
import { onSharingUsed, sharingUsedAt } from '../modelShare/sharingUse'
import { onStatementRenewal } from '../modelShare/statementRenewal'
import { readyShareHost } from '../modelShare/waitingInvite'
import { callHostFs, hostOf } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'
import { AccountError, type AccountClientPorts, type TokenName, type TokenStore } from './accountClient'
import { onAccountLink, takeAccountLink } from './accountLinks'
import { isLocalOrigin } from './accountOrigin'
import type { AccountPorts } from './accountService'
import type { ProfileNamesPort } from './profileNames'
import { ACCOUNT_FILE, ACCOUNT_PICTURE_FILE, ACCOUNT_UNREADABLE_FILE } from './savedAccount'

/** The service can be started before the host has said what it can do. */
const HOST_WAIT_MS = 10_000
const REQUEST_MS = 20_000
const ANSWER_MAX_BYTES = 4 * 1024 * 1024
const FACT_MAX = 64

const secretName = (name: TokenName): BridgeSecretName => `account:${name}`

async function host(): Promise<NativePrimitives> {
  const at = await readyShareHost(HOST_WAIT_MS)
  const transport = at?.transport()
  const manifest = at?.manifest()
  if (!at || !transport || !manifest) throw new AccountError('unreachable')
  return createNativePrimitives({ transport, createRequestId: at.createRequestId, manifest })
}

/** One host call: a client without it says `client_outdated`. */
async function call<T>(step: (host: NativePrimitives) => Promise<T>): Promise<T> {
  try {
    return await step(await host())
  } catch (error) {
    throw isNativePrimitiveUnsupported(error) ? new DeviceKeyError('client_outdated') : error
  }
}

const codeOf = (error: unknown): string => (error instanceof NativePrimitiveError ? error.code : '')

export function hostTokens(origin: string): TokenStore {
  return {
    async stateOf(name) {
      const { exists, sha256, problem } = await call(({ secrets }) => secrets.has(secretName(name)))
      if (!exists || problem === 'unreadable') return 'none'
      return sha256 ? { hash: sha256 } : 'locked'
    },
    async set(name, value, replaces) {
      try {
        await call(({ secrets }) => secrets.set(secretName(name), value, origin, replaces === undefined ? {} : { replaces }))
        return true
      } catch (error) {
        const code = codeOf(error)
        if (code === 'SECRET_CHANGED') return false
        throw code === 'SECRET_STORE_UNAVAILABLE' ? new AccountError('locked') : error
      }
    },
    async clear(name) {
      for (const one of name ? [name] : (['access', 'refresh'] as const)) await call(({ secrets }) => secrets.delete(secretName(one)))
    },
  }
}

export function hostHttp(origin: string, tokens: TokenStore): AccountClientPorts['http'] {
  return async ({ method, path, headers, body, token }) => {
    try {
      const { status, body: answer } = await call(({ network }) => network.accountRequest({
        url: `${origin}${path}`,
        method,
        headers: { ...headers, ...(token ? { Authorization: `Bearer {{secret:${secretName(token)}}}` } : {}) },
        ...(body ? { body } : {}),
        timeoutMs: REQUEST_MS,
        maxResponseBytes: ANSWER_MAX_BYTES,
        followRedirects: false,
        ...(isLocalOrigin(origin) ? { allowPrivateNetwork: true } : {}),
      }))
      return { status, body: answer }
    } catch (error) {
      if (error instanceof DeviceKeyError) throw error
      if (token && codeOf(error) === 'SECRET_UNAVAILABLE') {
        if ((await tokens.stateOf(token)) === 'locked') throw new AccountError('locked')
        throw new AccountError(token === 'access' ? 'access_expired' : 'signed_out')
      }
      throw new AccountError('unreachable')
    }
  }
}

const PICTURE_EXTENSIONS = ['jpg', 'jpeg', 'png']

/**
 * The host's file dialog: a page inside the client cannot open one itself. It lets the person choose several files, of
 * which the first is taken, and any type.
 */
export async function pickPictureFile(context: () => RuntimeContext): ReturnType<AccountPorts['pickPicture']> {
  const answer = await hostOf(context()).request(createBridgeRoute('ui', 'pickAttachmentFiles'), { extensions: PICTURE_EXTENSIONS })
  if (!answer.ok) throw new Error(`the file dialog did not open: ${answer.error.message}`)
  const path = (answer.result as PickAttachmentFilesResult).paths[0]
  if (path === undefined) return null
  const { size } = await callHostFs<{ size: number }>(hostOf(context()), 'stat', { path })
  return { size, read: () => callHostFs<Uint8Array>(hostOf(context()), 'readFile', { path }) }
}

const fact = (text: string | undefined): string | null => {
  const cut = Array.from(text?.trim() ?? '').slice(0, FACT_MAX).join('')
  return isDisplayText(cut, FACT_MAX) ? cut : null
}

export type AccountRuntime = {
  origin: string
  context(): RuntimeContext
  profile: ProfileNamesPort
  openBrowser(url: string): Promise<boolean>
  /** What `linuxDistribution` found. */
  distribution: string | null
  /** What sharing says while it runs: whether it is on, and whether anything is shared by this person or with them. */
  sharing(): { isOn: boolean; hasShares: boolean }
  log(message: string): void
}

export function accountPorts({ origin, context, profile, openBrowser, distribution, sharing, log }: AccountRuntime): AccountPorts {
  const tokens = hostTokens(origin)
  const http = hostHttp(origin, tokens)
  const system = (): string | null => {
    const about = thisComputer(distribution)
    return about && fact(shortOsText(about))
  }
  return {
    origin, tokens, http, openBrowser, log,
    slots: thisComputersKeySlots,
    fetchPublic: path => http({ method: 'GET', path, headers: {} }),
    takeLink: takeAccountLink,
    onLink: onAccountLink,
    files: keyId => ({
      account: stateFilesOver(context, keyId, ACCOUNT_FILE, ACCOUNT_UNREADABLE_FILE),
      picture: stateFilesOver(context, keyId, ACCOUNT_PICTURE_FILE, 'account-picture-unreadable'),
    }),
    async hasShares() {
      const { isOn, hasShares } = sharing()
      if (hasShares) return true
      const { keyId } = await thisComputersKeySlots.inUse()
      return keyId !== null && keyHasShares(context, keyId, isOn).catch(error => {
        log(`[account] reading what is shared failed: ${String(error)}`)
        // Asked once too often is better than not at all.
        return true
      })
    },
    sharingUsedAt,
    onSharingUsed,
    onStatementRenewal,
    pickPicture: () => pickPictureFile(context),
    dropFiles: keyId => dropKeyData(context, keyId),
    profile,
    device: () => ({ name: fact(hostFacts().hostName) ?? system() ?? getProductName(), os: system() ?? getProductName() }),
    now: () => Date.now(),
  }
}
