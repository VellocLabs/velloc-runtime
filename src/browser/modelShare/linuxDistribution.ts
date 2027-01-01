/**
 * Contract: the name of the Linux distribution this computer runs, such as
 * `Ubuntu 24.04` (F-47), from its os-release file. What was read stays for the
 * life of the runtime; a read that failed is made again for the next who asks.
 * Null on another system and when there is no name in time; never rejects.
 * Who shows the name before sending it asks once and keeps the answer.
 *
 * Security: the file is text of unknown origin; only a short name that can be
 * shown comes out of it.
 */
import { hostFacts } from '../bridge/hostFacts'
import { callHostFs, hostOf } from '../runtimeHub/hostFs'
import type { RuntimeContext } from '../runtimeHub/types'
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

/** Rejects when neither file could be read. */
async function readDistribution(context: () => RuntimeContext): Promise<string | null> {
  const host = hostOf(context())
  const read = (path: string) => callHostFs<{ data: Uint8Array }>(host, 'readRange', { path, offset: 0, length: MAX_BYTES + 1 })
  // The second is for a system without the first, and no better where the first is damaged.
  const { data } = await read('/etc/os-release').catch(() => read('/usr/lib/os-release'))
  if (data.byteLength > MAX_BYTES) return null
  try {
    return distributionIn(new TextDecoder('utf-8', { fatal: true }).decode(data))
  } catch {
    return null
  }
}

let reading: Promise<string | null> | undefined

export function linuxDistribution(context: () => RuntimeContext): Promise<string | null> {
  if (!/^Linux\b/.test(hostFacts().osVersion?.trim() ?? '')) return Promise.resolve(null)
  reading ??= readDistribution(context).catch(() => {
    reading = undefined
    return null
  })
  let late: ReturnType<typeof setTimeout> | undefined
  const isWaitOver = new Promise<null>(resolve => (late = setTimeout(() => resolve(null), WAIT_MS)))
  return Promise.race([reading, isWaitOver]).finally(() => clearTimeout(late))
}

/** Test seam: as in a fresh runtime. */
export function forgetLinuxDistributionForTesting(): void {
  reading = undefined
}
