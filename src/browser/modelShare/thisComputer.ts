/**
 * Contract: the system this computer runs, as a person who takes an invite
 * tells the sharer (F-47): the OS with its version, and the processor type the
 * app runs as. Null when the host did not say which OS it is. Works in the page
 * and in the worker, which are both handed the host's facts.
 */
import { hardwareOf } from '../../mods/sessionFacts'
import { hostFacts } from '../bridge/hostFacts'
import { readShareSystem, type ShareSystem } from './wire'

export function thisComputer(): ShareSystem | null {
  const arch = hardwareOf(globalThis.navigator?.userAgent)
  return readShareSystem({ os: hostFacts().osVersion?.trim(), ...(arch ? { arch } : {}) })
}

/** Windows names its kernel and not its edition: 11 starts at build 22000. */
const productName = (os: string): string =>
  os.replace(/^Windows NT (?=10\.0\.(\d+))/, (_, build: string) => `Windows ${Number(build) >= 22_000 ? 11 : 10} `)

/** One line: `Windows 11 10.0.26200 · x64`. */
export const systemText = ({ os, arch }: ShareSystem): string =>
  [productName(os), ...(arch ? [arch === 'x86_64' ? 'x64' : arch] : [])].join(' · ')
