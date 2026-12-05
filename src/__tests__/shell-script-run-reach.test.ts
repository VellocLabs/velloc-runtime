import {describe, expect, it} from 'vitest'

import {readShellLine} from '../permissions/shellPathReach'

const base = {cwd: 'C:\\proj', hostCwd: 'C:\\proj', homeDir: 'C:\\Users\\u'}
const scratch = 'C:\\temp\\velloc\\s\\123456789012\\scratchpad'

const reachOf = (command: string) => readShellLine(command, 'bash', base)

describe('running a script by name', () => {
  it('names no path the guard could judge (bash / node / direct exec)', () => {
    for (const command of [`bash "${scratch}\\x.sh"`, `node "${scratch}\\x.js"`, `"${scratch}\\x.sh"`, `./x.sh`]) {
      const reading = reachOf(command)
      expect(reading.reach, command).toEqual([])
      expect(reading.nested, command).toEqual([])
    }
  })

  it('bash -c is a nested line, so its redirects are read', () => {
    const reading = reachOf(`bash -c "echo hi > '${scratch}/a.txt'"`)
    expect(reading.nested.length).toBeGreaterThan(0)
  })
})
