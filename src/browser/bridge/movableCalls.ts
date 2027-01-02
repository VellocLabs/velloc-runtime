import type { BrowserBridgeRequest } from './browserBridgeProtocol'

type Call = Pick<BrowserBridgeRequest, 'route' | 'payload'>

const FS_READS: ReadonlySet<string> = new Set([
  'cwd', 'userHome', 'paths', 'systemInfo', 'stat', 'statBatch', 'exists', 'realpath', 'readlink',
  'readdir', 'readdirTree', 'readFile', 'readFileBytes', 'readRange', 'readBatch',
])
const FS_CHANGES: ReadonlySet<string> = new Set([
  'writeFile', 'appendFile', 'mkdir', 'rm', 'unlink', 'rename', 'copyFile', 'symlink', 'chmod',
])

/**
 * Whether a call that was never sent means the same on any port of the host: a file call, a database
 * call by path, the list of kept shells. Every other call may name a handle, a stream or a session
 * the host keeps for one port only.
 */
export function isPortIndependent(call: Call): boolean {
  const { capability, action } = call.route
  if (capability === 'fs') return FS_READS.has(action) || FS_CHANGES.has(action)
  if (capability === 'shell') return action === 'persistentList'
  if (capability !== 'sqlite' || !['query', 'execute', 'batch'].includes(action)) return false
  const { path, handle } = call.payload as { path?: unknown; handle?: unknown }
  return typeof path === 'string' && handle === undefined
}

/** Whether a call may run twice: it is port-independent and changes nothing. A call it refuses may have run. */
export function isRepeatableRead(call: Call): boolean {
  if (!isPortIndependent(call)) return false
  const { capability, action } = call.route
  if (capability === 'fs') return FS_READS.has(action)
  if (capability === 'shell') return true
  const { mode } = call.payload as { mode?: unknown }
  return action === 'query' && (mode === undefined || mode === 'ro')
}
