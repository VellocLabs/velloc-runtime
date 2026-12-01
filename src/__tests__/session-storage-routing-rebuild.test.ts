/**
 * SessionStorageCoordinator: a new host port rebuilds the grouped router, and the
 * rebuilt router routes through the same map as the one it replaced. A live worker keeps writing where
 * it was routed, so a read made through the manager (a fork's copy of its source)
 * must find the transcript there, not in the default folder (F-17).
 */
import { describe, it, expect } from 'vitest'
import { SessionStorageCoordinator } from '../browser/worker/SessionStorageCoordinator'

type Req = { id: string; route: { capability: string; action: string }; payload: unknown }

function hostTransport(home: string) {
  return {
    async request(req: Req): Promise<unknown> {
      if (req.route.action === 'userHome') return { id: req.id, route: req.route, ok: true, result: home }
      return { id: req.id, route: req.route, ok: false, error: { code: 'not_found', message: 'nope' } }
    },
    subscribeEvents() {
      return () => {}
    },
    dispose() {},
  }
}

function coordinatorOver(current: () => unknown) {
  return new SessionStorageCoordinator({
    getDirectBridgeTransport: () => current() as never,
    onStorageReady: () => {},
  })
}

const ROUTED = '/home/me/.velloc/projects/shared-workspace-agent'

describe('SessionStorageCoordinator: routing across a host port replacement', () => {
  it('the router rebuilt for a new port keeps the routes the old one held', async () => {
    let current: unknown = hostTransport('/home/me')
    const coordinator = coordinatorOver(() => current)
    await coordinator.ensureStorage('/profile/.nexus')
    const first = coordinator.getGroupedStorage()
    expect(first).not.toBeNull()
    first!.setSessionProjectDir('s1', ROUTED)

    current = hostTransport('/home/me')
    await coordinator.handleDirectTransportAttached()

    const rebuilt = coordinator.getGroupedStorage()
    expect(rebuilt).not.toBeNull()
    expect(rebuilt).not.toBe(first)
    expect(rebuilt!.projectRouteOf('s1')).toBe(ROUTED)
  })

  it('a route committed through the replaced router reaches the rebuilt one', async () => {
    let current: unknown = hostTransport('/home/me')
    const coordinator = coordinatorOver(() => current)
    await coordinator.ensureStorage('/profile/.nexus')
    const first = coordinator.getGroupedStorage()!

    current = hostTransport('/home/me')
    await coordinator.handleDirectTransportAttached()
    first.setSessionProjectDir('s1', ROUTED)

    expect(coordinator.getGroupedStorage()!.projectRouteOf('s1')).toBe(ROUTED)
  })

  it('a route dropped while no router is attached stays dropped', async () => {
    let current: unknown = hostTransport('/home/me')
    const coordinator = coordinatorOver(() => current)
    await coordinator.ensureStorage('/profile/.nexus')
    coordinator.getGroupedStorage()!.setSessionProjectDir('s1', ROUTED)

    coordinator.handleDirectTransportDetached()
    coordinator.dropSessionRouting('s1')
    current = hostTransport('/home/me')
    await coordinator.ensureStorage('/profile/.nexus')

    expect(coordinator.getGroupedStorage()!.projectRouteOf('s1')).toBeUndefined()
  })

  it('routes are not carried to a router under another home', async () => {
    let current: unknown = hostTransport('/home/me')
    const coordinator = coordinatorOver(() => current)
    await coordinator.ensureStorage('/profile/.nexus')
    coordinator.getGroupedStorage()!.setSessionProjectDir('s1', ROUTED)

    current = hostTransport('/home/other')
    await coordinator.handleDirectTransportAttached()
    expect(coordinator.getGroupedStorage()!.projectRouteOf('s1')).toBeUndefined()
  })
})
