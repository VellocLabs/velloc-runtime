import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { forgetHostFactsForTesting, rememberHostFacts } from '../../browser/bridge/hostFacts'
import { distributionIn, forgetLinuxDistributionForTesting, linuxDistribution } from '../../browser/modelShare/linuxDistribution'
import type { RuntimeContext } from '../../browser/runtimeHub/types'

const UBUNTU = [
  'PRETTY_NAME="Ubuntu 24.04.3 LTS"', 'NAME="Ubuntu"', 'VERSION_ID="24.04"', 'VERSION="24.04.3 LTS (Noble Numbat)"', 'ID=ubuntu', '',
].join('\n')

describe('the name in an os-release file', () => {
  it.each([
    ['Ubuntu', UBUNTU, 'Ubuntu 24.04'],
    ['Debian', 'NAME="Debian GNU/Linux"\nVERSION_ID="12"\n', 'Debian GNU/Linux 12'],
    ['Fedora, without quotes around the version', 'NAME="Fedora Linux"\r\nVERSION_ID=41\r\n', 'Fedora Linux 41'],
    ['Arch, which has no version', 'NAME="Arch Linux"\nBUILD_ID=rolling\n', 'Arch Linux'],
    ['an empty version', 'NAME=Void\nVERSION_ID=""', 'Void'],
    ['single quotes, a comment and an escape', '# NAME="No"\nNAME=\'My OS\'\nVERSION_ID="1\\$2"', 'My OS 1$2'],
    ['the last of two', 'NAME=Old\nNAME=New', 'New'],
  ])('%s', (_what, text, name) => {
    expect(distributionIn(text)).toBe(name)
  })

  it.each([
    ['nothing', ''],
    ['no name', 'VERSION_ID="24.04"'],
    ['an empty name', 'NAME=""\nVERSION_ID="24.04"'],
    ['a quote that never ends', 'NAME="Ubuntu\nVERSION_ID="24.04"'],
    ['a damaged version', 'NAME="Ubuntu"\nVERSION_ID="24'],
    ['a command', 'NAME=$(id)'],
    ['a control character', 'NAME="Ubu\u0007ntu"'],
    ['text that turns its direction', 'NAME="Ubuntu\u202E"'],
    ['more than is shown', `NAME="${'x'.repeat(81)}"`],
    ['a name and a version too long together', `NAME="${'x'.repeat(78)}"\nVERSION_ID="24.04"`],
  ])('is none with %s', (_what, text) => {
    expect(distributionIn(text)).toBeNull()
  })
})

describe('the distribution of this computer', () => {
  const ETC = '/etc/os-release'
  const LIB = '/usr/lib/os-release'
  const asked: string[] = []
  const contextWith = (files: Record<string, string | Uint8Array>): (() => RuntimeContext) => {
    const request = async (_route: unknown, { path, length }: { path: string; length: number }) => {
      asked.push(path)
      const file = files[path]
      if (file === undefined) return { ok: false, error: { code: 'ENOENT', message: 'Failed to open file' } }
      const data = (typeof file === 'string' ? new TextEncoder().encode(file) : file).slice(0, length)
      return { ok: true, result: { data, bytesRead: data.byteLength } }
    }
    return () => ({ host: { request } }) as unknown as RuntimeContext
  }

  beforeEach(() => {
    asked.length = 0
    forgetLinuxDistributionForTesting()
    rememberHostFacts({ osVersion: 'Linux 7.0.0-56-generic' })
  })
  afterEach(() => {
    vi.useRealTimers()
    forgetHostFactsForTesting()
  })

  it('is read once, however often it is asked for', async () => {
    const context = contextWith({ [ETC]: UBUNTU, [LIB]: 'NAME=Other' })
    expect(await Promise.all([linuxDistribution(context), linuxDistribution(context)])).toEqual(['Ubuntu 24.04', 'Ubuntu 24.04'])
    expect(await linuxDistribution(contextWith({}))).toBe('Ubuntu 24.04')
    expect(asked).toEqual([ETC])
  })

  it('comes from the second file where the first is missing', async () => {
    expect(await linuxDistribution(contextWith({ [LIB]: UBUNTU }))).toBe('Ubuntu 24.04')
    expect(asked).toEqual([ETC, LIB])
  })

  it.each<[string, Record<string, string | Uint8Array>]>([
    ['there is no file', {}],
    ['the file is too long', { [ETC]: `${UBUNTU}${'#'.repeat(16 * 1024)}` }],
    ['the file is no text', { [ETC]: new Uint8Array([...new TextEncoder().encode(UBUNTU), 0xff]) }],
  ])('is not known when %s', async (_why, files) => {
    expect(await linuxDistribution(contextWith(files))).toBeNull()
  })

  it('is not known when the host does not answer in time, and is once it has answered', async () => {
    vi.useFakeTimers()
    let answer!: (response: unknown) => void
    const request = () => new Promise(resolve => { answer = resolve })
    const found = linuxDistribution(() => ({ host: { request } }) as unknown as RuntimeContext)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await found).toBeNull()
    answer({ ok: true, result: { data: new TextEncoder().encode(UBUNTU) } })
    expect(await linuxDistribution(contextWith({}))).toBe('Ubuntu 24.04')
    expect(asked).toEqual([])
  })

  it('is asked for again when there was no host to ask, or the read failed', async () => {
    expect(await linuxDistribution(() => ({}) as RuntimeContext)).toBeNull()
    expect(await linuxDistribution(contextWith({}))).toBeNull()
    expect(await linuxDistribution(contextWith({ [ETC]: UBUNTU }))).toBe('Ubuntu 24.04')
  })

  it.each([['Windows NT 10.0.26200'], [undefined]])('is not looked for on %s', async osVersion => {
    forgetHostFactsForTesting()
    rememberHostFacts({ ...(osVersion ? { osVersion } : {}) })
    expect(await linuxDistribution(contextWith({ [ETC]: UBUNTU }))).toBeNull()
    expect(asked).toEqual([])
  })
})
