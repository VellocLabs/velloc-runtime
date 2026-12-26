/**
 * What the Ubuntu package leaves on disk and what its apt index offers (F-30).
 *
 * Security: the index is read without its signature, which only apt checks. So
 * nothing but a version of four dotted integers is ever taken from it.
 */
import type { UpdateChannel } from '../branding/updateChannels'
import { compareVersions, parseVersion } from './updateManifest'

/** One line, `<channel> <version>`; an update of the package replaces it. */
export const INSTALLED_PACKAGE_FILE = '/opt/velloc/apt/channel'

/** The package's apt source, once installed; the person may disable or delete it. */
export const APT_SOURCE_FILE = '/etc/apt/sources.list.d/velloc.sources'

/** Whether apt reads the source with this text. */
export function sourceEnabled(text: string | null): boolean {
  return text !== null && /^URIs:/im.test(text) && !/^Enabled:\s*(no|false|without|off|disable|0)\s*$/im.test(text)
}

/** The index the package's apt source reads. */
export const APT_INDEX_URLS: Record<UpdateChannel, string> = {
  stable: 'https://velloc.app/apt/stable/Packages',
  beta: 'https://velloc.app/apt/beta/Packages',
}

export type InstalledPackage = { channel: UpdateChannel; version: string }

/** The line of INSTALLED_PACKAGE_FILE, or null when it is not one. */
export function parseInstalledPackage(text: string): InstalledPackage | null {
  const found = /^(stable|beta) (\S+)\s*$/.exec(text)
  if (!found || !parseVersion(found[2])) return null
  return { channel: found[1] as UpdateChannel, version: found[2] }
}

/** The highest version an index offers, or null when it names none. */
export function newestInIndex(text: string): string | null {
  let newest: string | null = null
  for (const [, version] of text.matchAll(/^Version: ([\d.]+)(?:~beta)?$/gm)) {
    if (!parseVersion(version)) continue
    if (newest === null || isNewer(version, newest)) newest = version
  }
  return newest
}

/** Whether version `a` is above `b`; false when either is not a version. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parseVersion(a), parseVersion(b)]
  return x !== null && y !== null && compareVersions(x, y) > 0
}
