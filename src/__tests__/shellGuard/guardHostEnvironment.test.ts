import { describe, expect, it } from 'vitest'
import { GUARD_ENVIRONMENT_NAMES } from '../../shellGuard/guardDefaults'
import { readGuardHostVariables } from '../../shellGuard/guardHostEnvironment'

describe('readGuardHostVariables', () => {
  it('asks the host for every variable the defaults read and keeps the set ones', async () => {
    const asked: string[] = []
    let largest = 0
    const values = await readGuardHostVariables({
      env: async names => {
        asked.push(...names)
        largest = Math.max(largest, names.length)
        return { USERPROFILE: 'C:\\Users\\a', TEMP: 'C:\\T', GOPATH: null, TMP: '  ' }
      },
    })
    expect(values).toEqual({ USERPROFILE: 'C:\\Users\\a', TEMP: 'C:\\T' })
    for (const name of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'GRADLE_USER_HOME', 'SystemRoot', 'PNPM_HOME']) {
      expect(asked).toContain(name)
    }
    expect(largest).toBeLessThanOrEqual(64)
    expect(asked).toEqual([...GUARD_ENVIRONMENT_NAMES])
    expect(new Set(GUARD_ENVIRONMENT_NAMES).size).toBe(GUARD_ENVIRONMENT_NAMES.length)
  })

  it('answers empty when the host refuses', async () => {
    expect(await readGuardHostVariables({ env: async () => { throw new Error('no') } })).toEqual({})
  })
})
