import { beforeEach, describe, expect, it } from 'vitest'
import { shellGuardEnabledAtBuild } from '../../shellGuard/shellGuardCall'
import { wipeSettingsMemos } from '../../settings/settingsStore'
import type { RuntimeFs } from '../../utils/fs/runtimeFs'

const HOME = 'C:/Users/guard'

function fsWith(settings: object | undefined, fails = false): RuntimeFs {
  return {
    async readFile(path: string) {
      if (fails) throw new Error('EACCES')
      if (settings && path.replace(/\\/g, '/') === `${HOME}/.velloc/settings.json`) {
        return JSON.stringify({ version: 1, ...settings })
      }
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    },
  } as unknown as RuntimeFs
}

beforeEach(() => wipeSettingsMemos())

describe('the write guard switch as the shell tools are built', () => {
  it('is off only when the user settings say so', async () => {
    expect(await shellGuardEnabledAtBuild(HOME, fsWith({ shellGuard: { enabled: false } }))).toBe(false)
    wipeSettingsMemos()
    expect(await shellGuardEnabledAtBuild(HOME, fsWith({ shellGuard: { enabled: true } }))).toBe(true)
    wipeSettingsMemos()
    expect(await shellGuardEnabledAtBuild(HOME, fsWith(undefined))).toBe(true)
  })

  it('is on without a home or with a file that cannot be read', async () => {
    expect(await shellGuardEnabledAtBuild(undefined, fsWith({ shellGuard: { enabled: false } }))).toBe(true)
    expect(await shellGuardEnabledAtBuild(HOME, fsWith(undefined, true))).toBe(true)
  })
})
