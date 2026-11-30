// @vitest-environment happy-dom
/**
 * The bridge tracer installs only under the e2e trace switch AND the host's
 * e2e test surfaces, like the other test-only page globals.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { BrowserBridgeTransport } from '../browser/bridge/protocol/core'
import {
  resetE2eTestSurfacesForTest,
  setHostE2eTestSurfaces,
} from '../browser/bridge/e2eTestSurfaces'
import {
  installBridgeTracerIfEnabled,
  installRuntimeHostTracerIfEnabled,
  isBridgeTracerActive,
} from '../browser/bridge/tracer'

function transport(): BrowserBridgeTransport {
  return {
    request: (async (r: { id: string; route: unknown }) => ({ id: r.id, route: r.route, ok: true, result: {} })) as never,
  }
}

const req = { id: 'r1', route: { namespace: 'nexus', capability: 'ui', action: 'ping' }, payload: {} } as never

function reset(): void {
  resetE2eTestSurfacesForTest()
  window.history.replaceState({}, '', '/')
  globalThis.__NEXUS_E2E_TRACE__ = undefined
  globalThis.__NEXUS_BRIDGE_TRACE__ = undefined
}

describe('bridge tracer gate', () => {
  beforeEach(reset)
  afterEach(reset)

  it('a host that did not open the test surfaces gets no tracer, even under ?e2eTrace=1', async () => {
    window.history.replaceState({}, '', '/?e2eTrace=1')
    setHostE2eTestSurfaces(false)
    expect(isBridgeTracerActive()).toBe(false)
    const direct = transport()
    const runtime = transport()
    installBridgeTracerIfEnabled({ direct })
    installRuntimeHostTracerIfEnabled(runtime)
    await direct.request(req)
    await runtime.request(req)
    expect(globalThis.__NEXUS_BRIDGE_TRACE__).toBeUndefined()
  })

  it('a host that opened them traces under ?e2eTrace=1', async () => {
    window.history.replaceState({}, '', '/?e2eTrace=1')
    setHostE2eTestSurfaces(true)
    expect(isBridgeTracerActive()).toBe(true)
    const direct = transport()
    installBridgeTracerIfEnabled({ direct })
    await direct.request(req)
    expect((globalThis.__NEXUS_BRIDGE_TRACE__ ?? []).filter(e => e.dir === 'request')).toHaveLength(1)
  })

  it('the open surfaces alone, without the trace switch, install nothing', () => {
    setHostE2eTestSurfaces(true)
    expect(isBridgeTracerActive()).toBe(false)
    installBridgeTracerIfEnabled({ direct: transport() })
    expect(globalThis.__NEXUS_BRIDGE_TRACE__).toBeUndefined()
  })
})
