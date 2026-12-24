/**
 * A further connection to the runtime SharedWorker, for asking it one thing. The runtime forgets
 * the port when the page goes, also when the page ends before the caller sent `port.disconnect`.
 * (P-2)
 */
import { installPortDisconnectOnUnload } from '../runtimeClient/sharedWorkerConnection'
import { createBrowserRuntimeSharedWorker } from '../webview/createBrowserRuntimeSharedWorker'

export function openRuntimeProbePort(): MessagePort {
  const { port } = createBrowserRuntimeSharedWorker()
  installPortDisconnectOnUnload(port)
  return port
}
