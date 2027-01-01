/**
 * Contract: the name of the Linux distribution this computer runs, such as
 * `Ubuntu 24.04` (F-47), from its os-release file. The file is read once for
 * the life of the runtime and the first answer stays, so what a person is
 * shown is what is sent later. Null on another system and when the file gives
 * no name in time; never rejects.
 *
 * Security: the file is text of unknown origin; only a short name that can be
 * shown comes out of it.
 */
import { hostFacts } from '../bridge/hostFacts'
import { callHostFs, hostOf } from '../runtimeHub/hostFs'
import type { HostBridge, RuntimeContext } from '../runtimeHub/types'
import { isDisplayText } from './invite/inviteBody'
import { SHARE_SYSTEM_TEXT_MAX } from './wire'

const MAX_BYTES = 16 * 1024
const WAIT_MS = 2_000

/** The value of an assignment as a shell reads it, or null when it is not a whole one. */
function valueOf(written: string): string | null {
  const double = /^"((?:[^"\\]|\\.)*)"$/.exec(written)
  if (double) return double[1]!.replace(/\\(["$`\\])/g, '$1').trim()
  const single = /^'([^']*)'$/.exec(written)
  if (single) return single[1]!.trim()
  return /^[^\s"'\\$`]*$/.test(written) ? written : null
}

/** `NAME` with `VERSION_ID`, where there is one; null when either is damaged or there is no name. */
export function distributionIn(text: string): string | null {
  const found: Record<string, string | null> = {}
  for (const line of text.split(/\r?\n/)) {
    const [, key, written] = /^\s*(NAME|VERSION_ID)=(.*?)\s*$/.exec(line) ?? []
    if (key !== undefined && written !== undefined) found[key] = valueOf(written)
  }
  const { NAME: name, VERSION_ID: version = '' } = found
  if (!name || version === null) return null
  const whole = version ? `${name} ${version}` : name
  return isDisplayText(whole, SHARE_SYSTEM_TEXT_MAX) ? whole : null
}

async function readDistribution(host: HostBridge): Promise<string | null> {
  const read = (path: string) => callHostFs<{ data: Uint8Array }>(host, 'readRange', { path, offset: 0, length: MAX_BYTES + 1 })
  // The second is for a system without the first, and no better where the first is damaged.
  const { data } = await read('/etc/os-release').catch(() => read('/usr/lib/os-release'))
  return data.byteLength > MAX_BYTES ? null : distributionIn(new TextDecoder('utf-8', { fatal: true }).decode(data))
}

let answer: Promise<string | null> | undefined

export function linuxDistribution(context: () => RuntimeContext): Promise<string | null> {
  if (!/^Linux\b/.test(hostFacts().osVersion?.trim() ?? '')) return Promise.resolve(null)
  if (answer) return answer
  let host: HostBridge
  try {
    host = hostOf(context())
  } catch {
    return Promise.resolve(null)
  }
  let late: ReturnType<typeof setTimeout> | undefined
  const isWaitOver = new Promise<null>(resolve => (late = setTimeout(() => resolve(null), WAIT_MS)))
  answer = Promise.race([readDistribution(host).catch(() => null), isWaitOver]).finally(() => clearTimeout(late))
  return answer
}

/** Test seam: as in a fresh runtime. */
export function forgetLinuxDistributionForTesting(): void {
  answer = undefined
}
