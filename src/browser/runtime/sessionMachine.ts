/**
 * `$.session.machine()` on the desktop host (F-25): the system and kernel
 * from the host's facts, the hardware from the runtime's user agent, and the
 * package managers and runtimes on the host's `PATH` by directory listings.
 * Nothing is run.
 */

import { hostFacts } from '../bridge/hostFacts'
import type { BrowserHostBridge } from '../bridge/BrowserHostBridge'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'
import {
  PACKAGE_MANAGERS,
  RUNTIMES,
  hardwareOf,
  releaseOf,
  sysnameOf,
  toolsOnPath,
  type SessionMachine,
} from '../../mods/sessionFacts'

function unavailable(what: string): Error {
  const error = new Error(`$.session.machine is not available: the host did not report ${what}`)
  error.name = 'NotSupportedError'
  return error
}

/** Rejects, naming the fact, when the host reported no platform, OS version
 *  or `PATH`, or the user agent names no hardware. */
export async function readSessionMachine(
  bridge: Pick<BrowserHostBridge, 'readHostEnv'>,
  fs: Pick<RuntimeFs, 'readdir'>,
): Promise<SessionMachine> {
  const facts = hostFacts()
  const sysname = sysnameOf(facts.platform)
  if (!sysname) throw unavailable('its platform')
  const release = releaseOf(facts.osVersion)
  if (!release) throw unavailable('its OS version')
  const machine = hardwareOf(globalThis.navigator?.userAgent)
  if (!machine) throw unavailable('its hardware')
  let path: string | null | undefined
  try {
    path = (await bridge.readHostEnv(['PATH'])).PATH
  } catch {
    path = undefined
  }
  if (typeof path !== 'string') throw unavailable('its PATH')
  const env = { path, windows: facts.platform === 'win32' }
  const list = async (dir: string): Promise<readonly string[] | null> => {
    try {
      return (await fs.readdir(dir)).map(entry => entry.name)
    } catch {
      return null
    }
  }
  const found = await toolsOnPath([...PACKAGE_MANAGERS, ...RUNTIMES], env, list)
  return {
    sysname,
    release,
    machine,
    packageManagers: PACKAGE_MANAGERS.filter(name => found.includes(name)),
    runtimes: RUNTIMES.filter(name => found.includes(name)),
  }
}
