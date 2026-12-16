import { isFsNotFoundError, isFsTransportFailure } from '../utils/fsTransportFailure'
import { isAbortLikeError } from '../utils/providerConnectivity'

/**
 * Why a settings file that may exist gave no content.
 *
 * - `transient`: nothing is known about the file yet (no host port, the port
 *   was replaced, the request timed out, the file is locked). Reading again
 *   can succeed with no one touching the file.
 * - `permanent`: the file is there and will read the same way until someone
 *   changes it: access denied, an I/O error, malformed JSON, a version this
 *   build does not understand.
 */
export type SettingsReadFailure =
  | { kind: 'transient'; path: string; code: string }
  | {
      kind: 'permanent'
      path: string
      reason: 'access' | 'io' | 'malformed' | 'version'
      /** The host's code, or the parser's message, or the version found. */
      detail: string
    }

/**
 * A settings file whose content is unknown, as the person is told about it:
 * the permanent failure's reason, or `unavailable` for a file that had not
 * answered when its reader stopped waiting.
 */
export type UnreadSettingsFile = {
  path: string
  reason: 'access' | 'io' | 'malformed' | 'version' | 'unavailable'
  /** The file is the user settings file (F-45 G20). */
  user?: true
}

export function unreadSettingsFile(failure: SettingsReadFailure): UnreadSettingsFile {
  return {
    path: failure.path,
    reason: failure.kind === 'permanent' ? failure.reason : 'unavailable',
  }
}

/** The class of an error thrown by a settings file read. */
export type SettingsReadErrorClass =
  | { class: 'missing' }
  | { class: 'transient'; code: string }
  | { class: 'permanent'; reason: 'access' | 'io'; detail: string }

/**
 * Envelope codes that say the request did not reach an answer: the port was
 * replaced or is not attached, the answer (or its binary part) did not arrive,
 * the runtime connection timed out, lost its host or dropped the request, or
 * no filesystem is installed yet.
 */
const NO_ANSWER_BRIDGE_CODES = new Set([
  'transport_disposed',
  'bridge_timeout',
  'bridge_transport_error',
  'bridge_binary_error',
  'timeout',
  'host_unavailable',
  'cancelled',
  'fs_not_configured',
])

/** The envelope code of a failure the host's filesystem itself reported. */
const HOST_FS_BRIDGE_CODE = 'FS_ERROR'

/**
 * `code` of the transient failure of a read whose filesystem was shut with
 * its reader: reading again cannot succeed, and nobody is left to use it.
 */
export const SETTINGS_READER_GONE_CODE = 'reader_gone'

const MESSAGE_SAYS_MISSING = /ENOENT|not found|no such file/i

/**
 * Classifies a failed settings read by its structured code.
 *
 * Contract: `code` (the host's errno-style code, or an envelope code of that
 * shape) decides when present;
 * `bridgeCode` (the envelope code) decides for a request that got no answer.
 * The message text is consulted only for an error with no errno code that
 * the host's filesystem reported or that carries no envelope code at all,
 * which is what a host older than the structured code sends. Any other
 * envelope code is a permanent failure whatever its message says.
 *
 * Security: "missing" lets the caller use defaults. An error that carries a
 * code is missing only when that code says the path is absent (`ENOENT`, or
 * `ENOTDIR` for a file sitting where a directory was named); its message
 * cannot make it so.
 */
export function classifySettingsReadError(error: unknown): SettingsReadErrorClass {
  const carried = (error ?? {}) as { code?: unknown; bridgeCode?: unknown; message?: unknown }
  const bridgeCode = typeof carried.bridgeCode === 'string' ? carried.bridgeCode : undefined
  // An envelope whose own code is errno-style states the cause as surely as
  // an errno code on the error does.
  const code =
    typeof carried.code === 'string'
      ? carried.code
      : bridgeCode !== undefined && /^E[A-Z]+$/.test(bridgeCode)
        ? bridgeCode
        : undefined
  const message = typeof carried.message === 'string' ? carried.message : String(error)

  if (code === 'ENOENT' || code === 'ENOTDIR') return { class: 'missing' }
  if (code === 'EBUSY' || code === 'EUNKNOWN') return { class: 'transient', code }
  if (code === 'EACCES' || code === 'EPERM') return { class: 'permanent', reason: 'access', detail: code }
  if (code !== undefined) return { class: 'permanent', reason: 'io', detail: code }

  if (bridgeCode !== undefined && NO_ANSWER_BRIDGE_CODES.has(bridgeCode)) {
    return { class: 'transient', code: bridgeCode }
  }
  if (isAbortLikeError(error)) return { class: 'transient', code: SETTINGS_READER_GONE_CODE }
  if (isFsTransportFailure(error)) return { class: 'transient', code: 'transport' }
  if (bridgeCode !== undefined && bridgeCode !== HOST_FS_BRIDGE_CODE) {
    return { class: 'permanent', reason: 'io', detail: bridgeCode }
  }
  if (isFsNotFoundError(error) || MESSAGE_SAYS_MISSING.test(message)) return { class: 'missing' }
  return { class: 'permanent', reason: 'io', detail: bridgeCode ?? message }
}

/** First wait before a transient read is tried again; doubles up to the cap. */
export const SETTINGS_REREAD_FIRST_MS = 250
export const SETTINGS_REREAD_CAP_MS = 5_000

/**
 * Runs `read` until its result is not a transient failure, pacing the
 * attempts with a doubling wait. There is no deadline.
 *
 * Contract: resolves with the first result that is content, defaults for a
 * missing file, or a permanent failure. `onWaiting` is called once, before
 * the first wait. When `signal` aborts, or the read's filesystem was shut
 * with its reader (`SETTINGS_READER_GONE_CODE`), resolves with the latest
 * result, transient as it is. An attempt already in flight is not
 * interrupted: the abort is seen before the next wait, so a read on a silent
 * port resolves when its transport timeout does.
 */
export async function readUntilSettled<R extends { failure?: SettingsReadFailure }>(
  read: () => Promise<R>,
  options: { signal?: AbortSignal; onWaiting?: (failure: SettingsReadFailure) => void } = {},
): Promise<R> {
  let wait = SETTINGS_REREAD_FIRST_MS
  let told = false
  for (;;) {
    const result = await read()
    const failure = result.failure
    if (failure?.kind !== 'transient' || options.signal?.aborted) return result
    if (failure.code === SETTINGS_READER_GONE_CODE) return result
    if (!told) {
      told = true
      options.onWaiting?.(failure)
    }
    await paced(wait, options.signal)
    if (options.signal?.aborted) return result
    wait = Math.min(wait * 2, SETTINGS_REREAD_CAP_MS)
  }
}

function paced(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}
