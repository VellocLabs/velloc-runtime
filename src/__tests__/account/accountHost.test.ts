import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'
import { accountPorts, hostHttp, hostTokens, pickPictureFile, type AccountRuntime } from '../../browser/account/accountHost'
import { forgetHostFactsForTesting, rememberHostFacts } from '../../browser/bridge/hostFacts'
import { followAccountLinks, onAccountLink, takeAccountLink } from '../../browser/account/accountLinks'
import { followShareInvites } from '../../browser/modelShare/waitingInvite'

const LISTED = { capabilities: ['secrets', 'network', 'appInfo'], primitives: ['secrets.account', 'appInfo.takeAccountLink', 'network.httpRequest'] }
const CODE = 'a'.repeat(43)

type Request = { id: string; route: { capability: string; action: string }; payload: Record<string, unknown> }
/** A host that answers by `capability.action`; an Error is a refusal with its message as the code. */
function port(answers: Record<string, unknown>, manifest: typeof LISTED = LISTED) {
  const asked: Array<[string, Record<string, unknown>]> = []
  let handler: ((event: unknown) => void) | undefined
  const transport = {
    async request(request: Request) {
      const name = `${request.route.capability}.${request.route.action}`
      asked.push([name, request.payload])
      const result = answers[name]
      return result instanceof Error
        ? { id: request.id, route: request.route, ok: false, error: { code: result.message, message: 'refused' } }
        : { id: request.id, route: request.route, ok: true, result }
    },
    subscribeEvents(next: (event: unknown) => void) {
      handler = next
      return () => { handler = undefined }
    },
  } as unknown as BrowserBridgeTransport
  const at = { transport: () => transport, manifest: () => manifest, createRequestId: () => 'r' } as never
  followShareInvites(at)
  followAccountLinks(at)
  return { asked, arrive: () => handler?.({ route: { namespace: 'nexus', capability: 'appInfo', action: 'onAccountLinkArrived' }, payload: {} }) }
}
afterEach(() => {
  const gone = { transport: () => null, manifest: () => null, createRequestId: () => 'r' } as never
  followShareInvites(gone)
  followAccountLinks(gone)
})
const ORIGIN = 'https://account.velloc.app'

it('binds a token to the service, and tells a changed, a locked and a lost one apart', async () => {
  const answers: Record<string, unknown> = { 'secrets.set': {}, 'secrets.has': { exists: true, sha256: 'hash' } }
  const { asked } = port(answers)
  const tokens = hostTokens(ORIGIN)
  expect(await tokens.set('refresh', 'new', 'old-hash')).toBe(true)
  expect(asked[0]).toEqual(['secrets.set', { name: 'account:refresh', value: 'new', origin: ORIGIN, replaces: 'old-hash' }])
  expect(await tokens.stateOf('access')).toEqual({ hash: 'hash' })
  answers['secrets.set'] = new Error('SECRET_CHANGED')
  expect(await tokens.set('refresh', 'new', 'old-hash')).toBe(false)
  answers['secrets.set'] = new Error('SECRET_STORE_UNAVAILABLE')
  await expect(tokens.set('refresh', 'new')).rejects.toMatchObject({ code: 'locked' })
  answers['secrets.has'] = { exists: true, problem: 'keystore_not_ready' }
  expect(await tokens.stateOf('access')).toBe('locked')
  answers['secrets.has'] = { exists: true, problem: 'unreadable' }
  expect(await tokens.stateOf('access')).toBe('none')
  asked.length = 0
  answers['secrets.delete'] = { deleted: true }
  await tokens.clear('access')
  await tokens.clear()
  expect(asked.map(([, { name }]) => name)).toEqual(['account:access', 'account:access', 'account:refresh'])
})

it('tells the service the distribution of a Linux computer, and the kernel where that is not known', () => {
  onTestFinished(forgetHostFactsForTesting)
  rememberHostFacts({ osVersion: 'Linux 7.0.0-56-generic', hostName: 'desk' })
  const device = (distribution: string | null) => accountPorts({ origin: ORIGIN, distribution } as AccountRuntime).device()
  expect(device('Ubuntu 24.04')).toEqual({ name: 'desk', os: expect.stringMatching(/^Ubuntu 24\.04\b/) })
  expect(device(null).os).toMatch(/^Linux 7\.0\.0-56-generic\b/)
})

it('names the token in the request and never holds it', async () => {
  const answers: Record<string, unknown> = { 'network.httpRequest': { status: 200, headers: {}, body: new Uint8Array() } }
  const { asked } = port(answers)
  const http = hostHttp(ORIGIN, hostTokens(ORIGIN))
  await http({ method: 'GET', path: '/v1/account', headers: { 'Velloc-Proof': 'p' }, token: 'access' })
  expect(asked[0][1]).toMatchObject({
    url: `${ORIGIN}/v1/account`, method: 'GET', followRedirects: false, accountSecrets: true,
    headers: { 'Velloc-Proof': 'p', Authorization: 'Bearer {{secret:account:access}}' },
  })
  expect(asked[0][1]).not.toHaveProperty('allowPrivateNetwork')
  answers['network.httpRequest'] = new Error('SECRET_UNAVAILABLE')
  answers['secrets.has'] = { exists: false }
  await expect(http({ method: 'GET', path: '/', headers: {}, token: 'access' })).rejects.toMatchObject({ code: 'access_expired' })
  await expect(http({ method: 'GET', path: '/', headers: {}, token: 'refresh' })).rejects.toMatchObject({ code: 'signed_out' })
  await expect(http({ method: 'GET', path: '/', headers: {} })).rejects.toMatchObject({ code: 'unreachable' })
})

it('lets the person choose a picture in the dialog of the host, and reads it only when asked', async () => {
  const answers: Record<string, unknown> = {
    'ui.pickAttachmentFiles': { ok: true, result: { paths: ['C:\\me.png', 'C:\\two.png'], canceled: false } },
    'fs.stat': { ok: true, result: { size: 3 } },
    'fs.readFile': { ok: true, result: new Uint8Array([1, 2, 3]) },
  }
  const asked: Array<[string, unknown]> = []
  const context = () => ({ host: { request: async (route: Request['route'], payload: unknown) => {
    const name = `${route.capability}.${route.action}`
    asked.push([name, payload])
    return answers[name]
  } } }) as never
  const file = await pickPictureFile(context)
  expect(file?.size).toBe(3)
  expect(asked).toEqual([['ui.pickAttachmentFiles', { extensions: ['jpg', 'jpeg', 'png'] }], ['fs.stat', { path: 'C:\\me.png' }]])
  expect(await file?.read()).toEqual(new Uint8Array([1, 2, 3]))
  answers['ui.pickAttachmentFiles'] = { ok: true, result: { paths: [], canceled: true } }
  expect(await pickPictureFile(context)).toBeNull()
  answers['ui.pickAttachmentFiles'] = { ok: false, error: { code: 'UI_ERROR', message: 'a file dialog is already open' } }
  await expect(pickPictureFile(context)).rejects.toThrow('already open')
})

it('says that the client is too old for it', async () => {
  const { asked } = port({}, { capabilities: LISTED.capabilities, primitives: [] })
  await expect(hostTokens(ORIGIN).stateOf('access')).rejects.toMatchObject({ code: 'client_outdated' })
  expect(asked).toEqual([])
  expect(await takeAccountLink()).toBeNull()
})

it('tells that a link arrived, and takes its code once it is wanted', async () => {
  const answers: Record<string, unknown> = { 'appInfo.takeAccountLink': { code: CODE } }
  const { asked, arrive } = port(answers)
  const arrived = vi.fn()
  const stop = onAccountLink(arrived)
  arrive()
  expect(arrived).toHaveBeenCalledTimes(1)
  expect(asked).toEqual([])
  expect(await takeAccountLink()).toBe(CODE)
  answers['appInfo.takeAccountLink'] = { code: 'not a code' }
  expect(await takeAccountLink()).toBeNull()
  stop()
  arrive()
  expect(arrived).toHaveBeenCalledTimes(1)
})
