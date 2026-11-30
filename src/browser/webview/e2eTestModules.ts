/**
 * Contract: module handles the e2e suite drives from inside the page, reached
 * only through `__NEXUS_E2E__.loadTestModules()` (installed only under the
 * `e2eTrace` flag when `areE2eTestSurfacesEnabled()` holds). Security: it hands
 * out raw runtime connections at any scope, so it never exists without the
 * host's e2e test surfaces. Loaded with `import()`, so it shares the app's module
 * instances (one workspace store, one runtime client module) and stays off the
 * boot chunk. Product code never imports this file. (G-2)
 */

export {
  connectRuntime,
  connectRuntimeOverSharedWorker,
  createRuntimeFileAccess,
} from '../runtimeClient'
export { createWebSocketTransport } from '../runtimeTransport'
export { createBrowserRuntimeSharedWorker } from './createBrowserRuntimeSharedWorker'
export { getWorkspaceStore } from './workspaceStore'
export { warmColdUi } from './coldUi'
