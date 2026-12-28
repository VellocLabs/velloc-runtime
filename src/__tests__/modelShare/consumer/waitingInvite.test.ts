import { afterEach, describe, expect, it } from 'vitest'

import type { BrowserBridgeTransport } from '../../../browser/bridge/browserBridgeProtocol'
import { followShareInvites, waitingInvite } from '../../../browser/modelShare/waitingInvite'

const LISTED = { capabilities: [], primitives: ['appInfo.takeShareInvite'] }
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

/** A host port that holds one code at a time, as the client does. */
function port() {
  let held: { code: string; fromClipboard?: boolean } | undefined
  let handler: ((event: unknown) => void) | undefined
  const asked: string[] = []
  const transport = {
    async request(request: { id: string; route: { action: string } }) {
      asked.push(request.route.action)
      const result = held ?? {}
      held = undefined
      return { id: request.id, route: request.route, ok: true, result }
    },
    subscribeEvents(next: (event: unknown) => void) {
      handler = next
      return () => { handler = undefined }
    },
  } as unknown as BrowserBridgeTransport
  return {
    transport,
    asked,
    followed: () => handler !== undefined,
    hold: (code: string, fromClipboard?: boolean) => { held = { code, ...(fromClipboard ? { fromClipboard } : {}) } },
    async open(code: string, fromClipboard?: boolean) {
      held = { code, ...(fromClipboard ? { fromClipboard } : {}) }
      handler?.({ route: { namespace: 'nexus', capability: 'appInfo', action: 'onShareInviteArrived' }, payload: {} })
      await settled()
    },
  }
}
const follow = (transport: BrowserBridgeTransport | null, manifest: typeof LISTED | null = LISTED) =>
  followShareInvites({ transport: () => transport, manifest: () => manifest, createRequestId: () => 'r' })

afterEach(() => {
  follow(null)
  if (waitingInvite.id !== null) waitingInvite.take(waitingInvite.id)
})

describe('an invite link opened on this computer', () => {
  it('waits when it is what started the client', async () => {
    const host = port()
    host.hold('vshare1.first0')
    follow(host.transport)
    await settled()
    expect(waitingInvite.take(waitingInvite.id!)).toEqual({ code: 'vshare1.first0', fromClipboard: false })
    expect(waitingInvite.id).toBeNull()
  })

  it('says that it was only on the clipboard', async () => {
    const host = port()
    host.hold('vshare1.copied0', true)
    follow(host.transport)
    await settled()
    expect(waitingInvite.take(waitingInvite.id!)).toEqual({ code: 'vshare1.copied0', fromClipboard: true })
  })

  it('is not replaced by one from the clipboard', async () => {
    const host = port()
    follow(host.transport)
    await host.open('vshare1.opened0')
    await host.open('vshare1.copied0', true)
    expect(waitingInvite.take(waitingInvite.id!)).toEqual({ code: 'vshare1.opened0', fromClipboard: false })
  })

  it('takes the place of one that still waits', async () => {
    const host = port()
    follow(host.transport)
    await host.open('vshare1.first0')
    const first = waitingInvite.id!
    await host.open('vshare1.second0')
    expect(waitingInvite.take(first)).toBeNull()
    expect(waitingInvite.take(waitingInvite.id!)).toEqual({ code: 'vshare1.second0', fromClipboard: false })
  })

  it.each(['', 'hello', 'vshare1.', 'vshare1.a b', 'vshare1.a#b', `vshare1.${'a'.repeat(4097)}`])('is dropped when it is %j', async code => {
    const host = port()
    follow(host.transport)
    await host.open(code)
    expect(waitingInvite.id).toBeNull()
  })

  it('is asked of a host that lists it only, on its newest port only', async () => {
    const [older, first, second] = [port(), port(), port()]
    follow(older.transport, { capabilities: [], primitives: [] })
    follow(older.transport, null)
    expect(older.asked).toEqual([])
    follow(first.transport)
    follow(first.transport)
    expect(first.asked).toEqual(['takeShareInvite'])
    follow(second.transport)
    expect([first.followed(), second.followed()]).toEqual([false, true])
    await settled()
  })
})
