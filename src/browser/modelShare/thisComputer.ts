/**
 * Contract: the system this computer runs, as a person who takes an invite
 * tells the sharer (F-47): the OS with its version, the processor type the app
 * runs as, and the app's version. Null when the host did not say which OS it is.
 * `distribution` is what `linuxDistribution` found; it stands in for the name of
 * the Linux kernel. The runtime alone asks this: a page shows what the runtime
 * is going to send.
 */
import { hardwareOf } from '../../mods/sessionFacts'
import { getProductName } from '../../branding/productName'
import { hostFacts } from '../bridge/hostFacts'
import { readShareSystem, type ShareSystem } from './wire'

export function thisComputer(distribution: string | null): ShareSystem | null {
  const arch = hardwareOf(globalThis.navigator?.userAgent)
  const { osVersion, appVersion } = hostFacts()
  return readShareSystem({ os: osVersion && (distribution ?? osVersion.trim()), ...(arch ? { arch } : {}), version: appVersion })
}

/** Windows names its kernel and not its edition: 11 starts at build 22000. */
const productName = (os: string): string =>
  os.replace(/^Windows NT (?=10\.0\.(\d+))/, (_, build: string) => `Windows ${Number(build) >= 22_000 ? 11 : 10} `)

/** `Windows 11 10.0.26200 · x64`, without the app's version. */
export const osText = ({ os, arch }: ShareSystem): string =>
  [productName(os), ...(arch ? [arch === 'x86_64' ? 'x64' : arch] : [])].join(' · ')

/** `Windows 11 · x64`: Windows without its build number. */
export const shortOsText = (system: ShareSystem): string => osText(system).replace(/^(Windows\b.*?) \d+\.\d+\.\d+(?:\.\d+)?(?= ·|$)/, '$1')

/** One line: `Windows 11 10.0.26200 · x64 · Velloc Code 1.155.3.80`. */
export const systemText = (system: ShareSystem): string =>
  [osText(system), ...(system.version ? [`${getProductName()} ${system.version}`] : [])].join(' · ')

/** The same without the build number and the app's name: `Windows 11 · x64 · 1.155.3.80`. */
export const shortSystemText = (system: ShareSystem): string =>
  [shortOsText(system), ...(system.version ? [system.version] : [])].join(' · ')
