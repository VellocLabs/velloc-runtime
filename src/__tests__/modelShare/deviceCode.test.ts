import { afterEach, expect, it } from 'vitest'

import { canMakeDeviceCode, makeDeviceCode } from '../../browser/modelShare/deviceCode'
import { followShareInvites } from '../../browser/modelShare/waitingInvite'
import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'

const noHost = () => followShareInvites({ transport: () => null, manifest: () => null, createRequestId: () => 'r0' })
afterEach(noHost)

const FINGERPRINT = 'B'.repeat(42) + 'E'
const CODE = { code: 'A'.repeat(43), source: 'uefi' }

const host = (primitives: string[], result: unknown) => {
  const asked: unknown[] = []
  const transport = {
    request: async (request: { requestId: string; payload: unknown }) => {
      asked.push(request.payload)
      if (result instanceof Error) throw result
      return { requestId: request.requestId, ok: true, result }
    },
  } as unknown as BrowserBridgeTransport
  followShareInvites({ transport: () => transport, manifest: () => ({ capabilities: [], primitives }), createRequestId: () => 'r1' })
  return asked
}

it('is asked of a host that lists the action, for one sharer', async () => {
  expect(canMakeDeviceCode()).toBe(false)
  const asked = host(['appInfo.getDeviceCode'], CODE)
  expect(canMakeDeviceCode()).toBe(true)
  expect(await makeDeviceCode(FINGERPRINT)).toEqual(CODE)
  expect(asked).toEqual([{ audience: FINGERPRINT }])
})

it('is none on an older host, which is not asked', async () => {
  const asked = host([], CODE)
  expect(canMakeDeviceCode()).toBe(false)
  expect(await makeDeviceCode(FINGERPRINT)).toBeNull()
  expect(asked).toEqual([])
})

it.each([[{}], [{ code: 'short', source: 'tpm' }], [new Error('gone')]])('is none when the host gives none: %s', async result => {
  host(['appInfo.getDeviceCode'], result)
  expect(await makeDeviceCode(FINGERPRINT)).toBeNull()
})
