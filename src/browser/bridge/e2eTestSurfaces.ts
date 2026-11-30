/**
 * Security: whether this page may publish its test-only globals
 * (`__NEXUS_PICKER_E2E__`, `__NEXUS_SETTINGS_BRIDGE_E2E__`, `__NEXUS_E2E__`,
 * `__NEXUS_E2E_CLIENT__`, `__NEXUS_E2E_PRIMITIVES__`,
 * `__NEXUS_E2E_BRIDGE_REQUEST__`, the bridge tracer's `__NEXUS_BRIDGE_TRACE__`).
 * On a desktop page the host decides, through the boot manifest's optional
 * `e2eTestSurfaces` (absent means off). A release host sets it only when
 * launched with `--velloc-release-e2e`, never from a pref, a settings file or
 * a page; whoever sets launch arguments already controls the machine. The
 * worker reads the same field from the session's host manifest (the e2e-only
 * bundled skills). A page with no host bootstrap (a remote client in a plain
 * browser) keeps the e2e trace switch as its gate.
 */

declare global {
  // eslint-disable-next-line no-var
  var __NEXUS_E2E_TRACE__: boolean | undefined
}

/** The e2e trace switch alone: `?e2eTrace=1` or `__NEXUS_E2E_TRACE__`. */
export function isE2eTraceSwitchOn(): boolean {
  if (typeof globalThis !== 'undefined' && globalThis.__NEXUS_E2E_TRACE__) {
    return true
  }
  try {
    const search = globalThis.location?.search ?? ''
    return new URLSearchParams(search).get('e2eTrace') === '1'
  } catch {
    return false
  }
}

let hostDecision: boolean | undefined

/** Records the host's boot decision; called once per page boot. */
export function setHostE2eTestSurfaces(enabled: boolean): void {
  hostDecision = enabled
}

export function areE2eTestSurfacesEnabled(): boolean {
  if (hostDecision !== undefined) return hostDecision
  return isE2eTraceSwitchOn()
}

/** Test-only: forget the host decision. */
export function resetE2eTestSurfacesForTest(): void {
  hostDecision = undefined
}
