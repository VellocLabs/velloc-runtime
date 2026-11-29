// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  areE2eTestSurfacesEnabled,
  resetE2eTestSurfacesForTest,
  setHostE2eTestSurfaces,
} from '../browser/bridge/e2eTestSurfaces'
import { normalizeBrowserHostManifest } from '../browser/bridge/protocol/manifest'

describe('e2e test surfaces gate', () => {
  beforeEach(() => {
    resetE2eTestSurfacesForTest()
    window.history.replaceState({}, '', '/')
    globalThis.__NEXUS_E2E_TRACE__ = undefined
  })
  afterEach(() => {
    resetE2eTestSurfacesForTest()
    globalThis.__NEXUS_E2E_TRACE__ = undefined
  })

  it('reads the optional manifest field; absent means off', () => {
    expect(normalizeBrowserHostManifest({ capabilities: [] })?.e2eTestSurfaces).toBeUndefined()
    expect(normalizeBrowserHostManifest({ capabilities: [], e2eTestSurfaces: 'yes' })?.e2eTestSurfaces).toBeUndefined()
    expect(normalizeBrowserHostManifest({ capabilities: [], e2eTestSurfaces: true })?.e2eTestSurfaces).toBe(true)
  })

  it('a host that did not open them keeps them closed even under the trace switch', () => {
    window.history.replaceState({}, '', '/?e2eTrace=1')
    globalThis.__NEXUS_E2E_TRACE__ = true
    setHostE2eTestSurfaces(false)
    expect(areE2eTestSurfacesEnabled()).toBe(false)
  })

  it('a host that opened them opens them', () => {
    setHostE2eTestSurfaces(true)
    expect(areE2eTestSurfacesEnabled()).toBe(true)
  })

  it('a page with no host bootstrap follows the trace switch', () => {
    expect(areE2eTestSurfacesEnabled()).toBe(false)
    window.history.replaceState({}, '', '/?e2eTrace=1')
    expect(areE2eTestSurfacesEnabled()).toBe(true)
  })
})
