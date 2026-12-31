import { base64ToBytes } from '../../browser/bridge/nativePrimitives'
import { base64UrlDecode } from '../../browser/modelShare/base64url'
import { source, utf8 } from '../../browser/modelShare/bytes'
import { signedMessage } from '../../browser/deviceKey/deviceKey'
import { AccountError, type HttpAnswer, type TokenName, type TokenState, type TokenStore } from '../../browser/account/accountClient'
import { proofMessage, sha256Text } from '../../browser/account/accountProtocol'
import type { AccountPorts } from '../../browser/account/accountService'
import { startAccountService, type AccountService, type Opener } from '../../browser/account/accountService'
import { onSharingUsed, sharingUsedAt } from '../../browser/modelShare/sharingUse'
import { onStatementRenewal } from '../../browser/modelShare/statementRenewal'
import type { StateFiles } from '../../browser/modelShare/stateFiles'
import type { AccountProvider, AccountState } from '../../browser/account/accountState'
import type { ProfileNames } from '../../browser/account/profileNames'
import { memoryKeySlots, type MemoryKeySlots } from '../deviceKey/memoryKeys'

export const ORIGIN = 'http://127.0.0.1:4000'
export const PNG = base64ToBytes('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')

type Device = { id: string; account: string; name: string; os: string; publicText: string; fingerprint: string; signedIn: boolean; revoked: boolean }
type Identity = { provider: AccountProvider; email: string; login: string | null }

type ServiceRequest = { method: string; path: string; headers: Record<string, string>; body?: Uint8Array; bearer?: string }

const json = (status: number, value: unknown): HttpAnswer => ({ status, body: utf8(JSON.stringify(value)) })
const no = (error: string, status = 400, more: object = {}): HttpAnswer => json(status, { error, ...more })

type StoredAccount = { id: string; name: string; picture: { id: string; sha256: string } | null; identities: Identity[] }

/** The service with its accounts, which checks each proof as the real one does. */
export function fakeService() {
  const accounts = new Map<string, StoredAccount>()
  const closed = new Set<string>()
  let person = 'acc1'
  const service = {
    down: false,
    /** Seconds the service's clock is ahead. */
    ahead: 0,
    now: Date.now(),
    /** The account of the person who signs in on the page; setting another one is another person. */
    get account(): StoredAccount { return accounts.get(person)! },
    set account(next: StoredAccount) {
      person = next.id
      accounts.set(next.id, next)
    },
    get deleted(): boolean { return closed.size > 0 },
    devices: [] as Device[],
    outcome: 'signed_in' as 'signed_in' | 'created' | 'joined',
    /** Answers the next request on this path with this error. */
    refuseNext: {} as Record<string, string>,
    /** The answer to the next request on this path waits for this, and says what was so before. */
    holdNext: {} as Record<string, Promise<void>>,
    /** The sign-in is too long ago for what needs a fresh one. */
    stale: false,
    /** `challenge` to the code its page gave. */
    codes: new Map<string, string>(),
    /** What the browser is told at the next sign-in instead of a success; its code then only says so. */
    failNext: null as string | null,
    /** The codes that only say why it failed. */
    failed: new Map<string, string>(),
    pictures: new Map<string, Uint8Array>(),
    seen: [] as string[],
    nonces: new Set<string>(),
    issued: 0,
    /** What the service signs of the user id, in the answers that start or renew a session; null: a service that does not. */
    statement: null as string | null,
    access: new Map<string, string>(),
    refresh: new Map<string, string>(),
    /** The person signs in on the page that was opened, and gets this code: in a link, or to type. */
    async signInOn(url: string, typed = true): Promise<string> {
      const code = typed ? 'WXYZ2345' : 'c'.repeat(43)
      const challenge = new URL(url).searchParams.get('challenge')!
      service.codes.set(challenge, code)
      if (service.failNext) service.failed.set(challenge, service.failNext)
      service.failNext = null
      return code
    },
    async http(request: ServiceRequest): Promise<HttpAnswer> {
      const held = service.holdNext[request.path]
      delete service.holdNext[request.path]
      const answer = await service.answer(request)
      await held
      return answer
    },
    async answer(request: ServiceRequest): Promise<HttpAnswer> {
      const { method, path, headers, body = new Uint8Array(), bearer } = request
      service.seen.push(`${method} ${path}`)
      if (service.down) throw new Error('offline')
      const refused = service.refuseNext[path]
      if (refused) {
        delete service.refuseNext[path]
        return no(refused)
      }
      const [, publicId] = /^\/v1\/pictures\/(.+)$/.exec(path) ?? []
      if (publicId) {
        const bytes = service.pictures.get(publicId)
        return bytes ? { status: 200, body: bytes } : no('not_found', 404)
      }
      const [, fingerprint] = /^\/v1\/keys\/(.+)$/.exec(path) ?? []
      if (fingerprint) {
        const known = service.devices.find(one => one.fingerprint === fingerprint)
        return known ? json(200, { registeredAt: 1, revokedAt: known.revoked || closed.has(known.account) ? 2 : null }) : no('not_found', 404)
      }

      const [version, deviceId, time, nonce, signature] = headers['Velloc-Proof'].split('.')
      const at = Math.floor(service.now / 1000) + service.ahead
      const sent = body.byteLength > 0 && headers['Content-Type'] === 'application/json' ? JSON.parse(new TextDecoder().decode(body)) : {}
      const device = service.devices.find(({ id }) => id === deviceId)
      const publicText = deviceId === '-' ? sent.device?.publicKey ?? sent.publicKey : device?.publicText
      const key = await crypto.subtle.importKey('raw', source(base64UrlDecode(publicText)!), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
      const message = await proofMessage({ origin: ORIGIN, method, path, body, time: Number(time), nonce, tokenHash: bearer ? await sha256Text(utf8(bearer)) : null })
      const good = version === 'v1' && await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' }, key, source(base64UrlDecode(signature)!), source(signedMessage('account-request-v1', message)),
      )
      if (!good) return no('bad_proof', 401)
      if (Math.abs(Number(time) - at) > 300) return no('clock_skew', 401, { time: at })
      if (service.nonces.has(nonce)) return no('replayed', 401)
      service.nonces.add(nonce)

      const issue = (id: string) => {
        const count = service.issued += 1
        const tokens = { accessToken: `access-token-${count}`, refreshToken: `refresh-token-${count}` }
        service.access.clear()
        service.access.set(tokens.accessToken, id)
        service.refresh.set(tokens.refreshToken, id)
        return tokens
      }
      const settled = async (): Promise<boolean> => service.codes.get(await sha256Text(utf8(sent.verifier))) === sent.code
      const failure = async (): Promise<string | undefined> => service.failed.get(await sha256Text(utf8(sent.verifier)))

      if (path === '/v1/session/account') {
        return (await settled()) ? json(200, { account: person, isNew: service.outcome === 'created' }) : no('bad_code')
      }
      if (path === '/v1/session') {
        if (!(await settled())) return no('bad_code')
        const why = await failure()
        if (why) return no(why, 409)
        const fp = await sha256Text(base64UrlDecode(publicText)!)
        let mine = service.devices.find(one => one.fingerprint === fp)
        if (sent.account !== person) return no('other_account', 409)
        if (mine && (mine.revoked || closed.has(mine.account))) return no('key_revoked', 409)
        if (mine && mine.account !== person) return no('key_in_use', 409)
        if (!mine) service.devices.push(mine = { id: `dev${service.devices.length + 1}`, account: person, name: sent.device.name, os: sent.device.os, publicText, fingerprint: fp, signedIn: true, revoked: false })
        mine.signedIn = true
        service.stale = false
        service.codes.clear()
        const { outcome } = service
        service.outcome = 'signed_in'
        return json(200, { ...issue(mine.id), account: service.account, deviceId: mine.id, outcome, ...(service.statement ? { userStatement: service.statement } : {}) })
      }
      if (device && closed.has(device.account)) return no('account_closed', 401)
      if (device?.revoked) return no('device_revoked', 401)
      if (!device?.signedIn) return no('session_ended', 401)
      if (path === '/v1/session/renew') {
        return service.refresh.has(bearer!) ? json(200, { ...issue(deviceId), account: accounts.get(device.account), ...(service.statement ? { userStatement: service.statement } : {}) }) : no('session_ended', 401)
      }
      if (!service.access.has(bearer!)) return no('access_expired', 401)
      const fresh = path === '/v1/links' || method === 'DELETE' && (path === '/v1/account' || path.startsWith('/v1/links/'))
      if (fresh && service.stale) return no('sign_in_first', 403)
      const mine = accounts.get(device.account)!
      const changed = (patch: Partial<StoredAccount>): HttpAnswer => {
        const next = { ...mine, ...patch }
        accounts.set(next.id, next)
        return json(200, next)
      }
      switch (`${method} ${path}`) {
        case 'GET /v1/account': return json(200, mine)
        case 'PUT /v1/account/name': return changed({ name: sent.name })
        case 'PUT /v1/account/picture': {
          const id = `pic${service.pictures.size + 1}`
          service.pictures.set(id, body)
          return changed({ picture: { id, sha256: await sha256Text(body) } })
        }
        case 'POST /v1/account/picture/provider':
          return changed({ picture: { id: `of-${sent.provider}`, sha256: await sha256Text(PNG) } })
        case 'DELETE /v1/account/picture': return changed({ picture: null })
        case 'DELETE /v1/account': closed.add(mine.id); return json(200, {})
        case 'POST /v1/sign-out': device.signedIn = false; return json(200, {})
        case 'GET /v1/devices':
          return json(200, { devices: service.devices.filter(({ revoked, account }) => !revoked && account === mine.id).map(({ id, name, os, fingerprint: fp, signedIn }) => ({ id, name, os, fingerprint: fp, signedIn, lastUsedAt: at, current: id === deviceId })) })
        case 'POST /v1/links': return json(200, { url: `${ORIGIN}/link?challenge=${sent.challenge}` })
        case 'POST /v1/confirmations': return json(200, { url: `${ORIGIN}/confirm?challenge=${sent.challenge}&provider=${sent.provider}` })
        case 'POST /v1/links/complete':
          if (!(await settled())) return no('bad_code')
          if (await failure()) return no((await failure())!, 409)
          return changed({ identities: [...mine.identities, { provider: 'google', email: 'mira@example.com', login: null }] })
        case 'DELETE /v1/links/google':
          return changed({ identities: mine.identities.filter(({ provider }) => provider !== 'google') })
      }
      const [, revoked] = /^\/v1\/devices\/(\w+)\/revoke$/.exec(path) ?? []
      const target = service.devices.find(({ id }) => id === revoked)
      if (!target) return no('not_found', 404)
      target.revoked = true
      target.signedIn = false
      return json(200, {})
    },
  }
  service.account = { id: 'acc1', name: 'Mira', picture: null, identities: [{ provider: 'github', email: 'mira@example.com', login: 'mira' }] }
  return service
}
export type FakeService = ReturnType<typeof fakeService>

/** The files, tokens and keys of one computer, which outlive a restart of the runtime; `beside` is another profile there. */
export function computer(service: FakeService, names: ProfileNames = { fullName: '', callName: '' }, beside?: Computer) {
  const files: Map<string, Uint8Array> = beside?.files ?? new Map()
  const file = (name: string) => ({
    read: async () => files.get(name) ?? null,
    write: async (bytes: Uint8Array) => { files.set(name, bytes) },
  }) as unknown as StateFiles
  const stored: Map<TokenName, string> = beside?.stored ?? new Map()
  let onLink: () => void = () => {}
  const pc: Computer = {
    files,
    stored,
    names: beside?.names ?? { ...names },
    slots: beside?.slots ?? memoryKeySlots(),
    sharing: false,
    later: 0,
    fileOf: name => files.get(`${pc.slots.held.get(pc.slots.now)?.fingerprint}/${name}`),
    locked: false,
    browserOpens: true,
    whileOpening: null,
    settingsBusy: false,
    opened: [] as string[],
    link: null as string | null,
    picks: null as Uint8Array | null,
    whilePicking: null,
    logs: [] as string[],
    service: null as AccountService | null,
    /** The browser opened a link of ours. */
    openLink(code: string) {
      pc.link = code
      onLink()
    },
    rename(next) {
      Object.assign(pc.names, next)
      pc.service!.profileChanged({ ...next })
    },
    state: (): AccountState => pc.service!.state(),
    act: (action: string, payload: object = {}, opener?: Opener) => pc.service!.act(action, payload, opener),
    async start(): Promise<void> {
      const tokens: TokenStore = {
        async stateOf(name): Promise<TokenState> {
          const value = stored.get(name)
          if (value === undefined) return 'none'
          return pc.locked ? 'locked' : { hash: await sha256Text(utf8(value)) }
        },
        async set(name, value, replaces) {
          const now = stored.get(name)
          if (replaces !== undefined && (now === undefined || (await sha256Text(utf8(now))) !== replaces)) return false
          stored.set(name, value)
          return true
        },
        async clear(name) {
          if (name) stored.delete(name)
          else stored.clear()
        },
      }
      const ports: AccountPorts = {
        origin: ORIGIN, slots: pc.slots, tokens,
        http: ({ token, ...request }) => service.http({ ...request, ...(token ? { bearer: stored.get(token) } : {}) })
          .catch(() => { throw new AccountError('unreachable') }),
        fetchPublic: path => service.http({ method: 'GET', path, headers: {} }),
        openBrowser: async url => {
          if (pc.browserOpens) pc.opened.push(url)
          await pc.whileOpening?.(url)
          return pc.browserOpens
        },
        takeLink: async () => {
          const code = pc.link
          pc.link = null
          return code
        },
        onLink: listener => {
          onLink = listener
          return () => { onLink = () => {} }
        },
        files: keyId => ({ account: file(`${keyId}/account.json`), picture: file(`${keyId}/account-picture`) }),
        dropFiles: async keyId => {
          for (const name of [...files.keys()]) if (name.startsWith(`${keyId}/`)) files.delete(name)
        },
        hasShares: async () => pc.sharing,
        sharingUsedAt,
        onSharingUsed,
        onStatementRenewal,
        pickPicture: async () => {
          await pc.whilePicking?.()
          return pc.picks && { size: pc.picks.byteLength, read: async () => pc.picks! }
        },
        profile: { read: async () => ({ ...pc.names }), write: async patch => {
          if (pc.settingsBusy) throw new Error('busy')
          Object.assign(pc.names, patch)
        } },
        device: () => ({ name: 'DESK-1', os: 'Windows 11' }),
        now: () => Date.now() + pc.later,
        log: message => { pc.logs.push(message) },
      }
      pc.service = await startAccountService(ports, () => {})
    },
    /** Through the browser to the end. */
    async signIn(provider: AccountProvider = 'github'): Promise<void> {
      await pc.act('signIn', { provider })
      const answer = await pc.act('enterCode', { code: await service.signInOn(pc.opened.at(-1)!) })
      if (!answer.ok) throw new Error(answer.reason)
    },
  }
  return pc
}
export type Computer = {
  files: Map<string, Uint8Array>
  stored: Map<TokenName, string>
  names: ProfileNames
  slots: MemoryKeySlots
  /** Something is shared, or shared with this person. */
  sharing: boolean
  /** How far this computer's clock is ahead, milliseconds. */
  later: number
  /** A file of the key in use. */
  fileOf(name: string): Uint8Array | undefined
  locked: boolean
  browserOpens: boolean
  /** What happens before the host has said that the browser is open. */
  whileOpening: ((url: string) => Promise<void>) | null
  /** The settings file cannot be written now. */
  settingsBusy: boolean
  opened: string[]
  link: string | null
  /** The file the person chooses in the dialog. */
  picks: Uint8Array | null
  /** What happens while the dialog is open. */
  whilePicking: (() => Promise<void>) | null
  logs: string[]
  service: AccountService | null
  openLink(code: string): void
  /** The person changes their names in a window. */
  rename(names: ProfileNames): void
  state(): AccountState
  act(action: string, payload?: object, opener?: Opener): ReturnType<AccountService['act']>
  start(): Promise<void>
  signIn(provider?: AccountProvider): Promise<void>
}
