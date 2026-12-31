/** Sharing follows this computer's key in use from the host's port to both gates (F-47). */
import { afterEach, expect, it, vi } from 'vitest'

import type { DirectPortBridgeTransport } from '../browser/bridge/DirectPortBridgeTransport'
import type { BrowserHostManifest } from '../browser/bridge/protocol/manifest'
import { followKeyInUse, onKeyInUse } from '../browser/deviceKey/keyInUse'
import { SET_SERVING_PRIMITIVE, followServingHost, sayServing } from '../browser/modelShare/servingToHost'
import { SET_USERS_PRIMITIVE, followUsersHost } from '../browser/modelShare/usersToHost'
import { RuntimeHub, type RuntimeHubHost } from '../browser/runtimeHub/RuntimeHub'
import { ManagerBootServices, type ManagerBootServicesHost } from '../browser/worker/ManagerBootServices'
import { fakePtyHost, ok, settle } from './_helpers/fakePtyHost'

vi.mock('../mods/provider/providerModBoot', () => ({ bootProviderMods: async () => {} }))

const MANIFEST = { capabilities: ['fs', 'deviceKey'], primitives: ['deviceKey.get'] } as unknown as BrowserHostManifest
/** A port whose key in use is `keyId`. */
const portOf = (keyId: string): DirectPortBridgeTransport => fakePtyHost({
  answer: ({ route }) => (route.capability === 'deviceKey' ? ok({ slot: 'default', inUse: true, state: 'ready', keyId }) : undefined),
}).transport as unknown as DirectPortBridgeTransport

const NO_HOST = { transport: () => null, manifest: () => null, createRequestId: () => 'r' }
afterEach(() => {
  followKeyInUse(NO_HOST)
  followUsersHost(NO_HOST)
  followServingHost(NO_HOST)
  sayServing(() => null)
})

it('the boot services tell the key of the port that is attached', async () => {
  let transport: DirectPortBridgeTransport | null = null
  const services = new ManagerBootServices({
    getDirectBridgeTransport: () => transport, getHostManifest: () => MANIFEST, createBridgeRequestId: () => 'r', getHomeDir: () => null,
    getSessionCwd: () => undefined, storageRoot: () => null, isAnySessionBusy: () => false, trace: () => {}, scheduleSummary: () => {},
  } as unknown as ManagerBootServicesHost)
  const told = vi.fn()
  const stop = onKeyInUse(told)
  transport = portOf('a')
  services.onDirectTransportAttached(transport)
  await settle()
  expect(told.mock.calls).toEqual([['a']])
  stop()
})

it('the boot services tell the port that is attached who uses the models, and that they are shared', async () => {
  sayServing(() => true)
  const asked: string[] = []
  const transport = fakePtyHost({
    answer: ({ route }) => {
      asked.push(`${route.capability}.${route.action}`)
      return route.capability === 'appInfo' ? ok({ ok: true }) : undefined
    },
  }).transport as unknown as DirectPortBridgeTransport
  const services = new ManagerBootServices({
    getDirectBridgeTransport: () => transport, getHostManifest: () => ({ capabilities: ['fs'], primitives: [SET_USERS_PRIMITIVE, SET_SERVING_PRIMITIVE] }),
    createBridgeRequestId: () => 'r', getHomeDir: () => null, getSessionCwd: () => undefined, storageRoot: () => null,
    isAnySessionBusy: () => false, trace: () => {}, scheduleSummary: () => {},
  } as unknown as ManagerBootServicesHost)
  services.onDirectTransportAttached(transport)
  await settle()
  expect(asked).toContain('appInfo.setSharedModelUsers')
  expect(asked).toContain('appInfo.setServingSharedModels')
})

it('the hub hands it to what this person shares and to what is shared with them, until it ends', async () => {
  const hub = new RuntimeHub({
    getDirectBridgeTransport: () => null, createBridgeRequestId: () => 'r', applyAgentSettingsToAllSessions: () => {},
    reloadPluginsOnAllSessions: () => {}, runtimeVersion: 'test',
  } as unknown as RuntimeHubHost)
  const [shares, shared] = [vi.spyOn(hub.modelShare, 'keyInUse'), vi.spyOn(hub.sharedProviders, 'keyInUse')]
  const follow = (keyId: string) => followKeyInUse({ transport: () => portOf(keyId), manifest: () => MANIFEST, createRequestId: () => 'r' })
  follow('a')
  await settle()
  hub.dispose()
  follow('b')
  await settle()
  expect([shares.mock.calls, shared.mock.calls]).toEqual([[['a']], [['a']]])
})
