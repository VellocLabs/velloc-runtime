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

/** One line: `Windows 11 Pro 10.0.26200 · x86_64`. */
export const systemText = ({ os, arch }: ShareSystem): string => (arch ? `${os} · ${arch}` : os)
