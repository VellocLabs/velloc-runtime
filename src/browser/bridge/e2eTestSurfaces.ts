/**
 * Whether this page may publish its test-only globals (`__NEXUS_PICKER_E2E__`,
 * `__NEXUS_SETTINGS_BRIDGE_E2E__`, `__NEXUS_E2E__`, `__NEXUS_E2E_CLIENT__`,
 * `__NEXUS_E2E_PRIMITIVES__`, `__NEXUS_E2E_BRIDGE_REQUEST__`).
 *
 * Security: on a desktop page the host decides, through the boot manifest's
 * optional `e2eTestSurfaces` (absent means off). A release host sets it only
 * when launched with `--velloc-release-e2e`, never from a pref, a settings
 * file or a page; whoever sets launch arguments already controls the machine.
 * A page with no host bootstrap (a remote client in a plain browser) keeps the
 * e2e trace switch as its gate.
 */
import { isBridgeTraceEnabled } from './tracer'

let hostDecision: boolean | undefined

/** Records the host's boot decision; called once per page boot. */
export function setHostE2eTestSurfaces(enabled: boolean): void {
  hostDecision = enabled
}

export function areE2eTestSurfacesEnabled(): boolean {
  if (hostDecision !== undefined) return hostDecision
  return isBridgeTraceEnabled()
}

/** Test-only: forget the host decision. */
export function resetE2eTestSurfacesForTest(): void {
  hostDecision = undefined
}
