/**
 * The write guard's rules on a POSIX host (F-45): rule form, default folders,
 * what is too wide to offer, and the note for a refusal that was not recorded.
 * Each part also pins that a Windows host keeps its own reading.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { isAbsoluteFolder } from '../../input/debugSandboxCommand'
import { guardRulesForCall } from '../../shellGuard/guardCallRules'
import { GUARD_ECOSYSTEMS, GUARD_ENVIRONMENT_NAMES, guardDefaults, isGuardFolderTooWide } from '../../shellGuard/guardDefaults'
import { POSIX_GUARD_ENVIRONMENT_NAMES } from '../../shellGuard/guardDefaultsPosix'
import { configureGuardEnvironment } from '../../shellGuard/guardEnvironmentHolder'
import { guardFolderOf, withGuardFolders } from '../../shellGuard/guardEscalation'
import { readGuardHostVariables } from '../../shellGuard/guardHostEnvironment'
import { guardRefusalNote, suspectedRefusalNote, withSuspectedRefusalNote } from '../../shellGuard/guardRefusals'
import { guardFolderKey, isGuardRuleForm, isPosixGuardEnvironment } from '../../shellGuard/guardRuleForm'
import { noteUnguardedCall, resetUnguardedCallsForTest, unguardedState } from '../../shellGuard/guardUnguarded'

const LINUX = { HOME: '/home/max' }
const WINDOWS = { USERPROFILE: 'C:\\Users\\max', HOME: '/c/Users/max', TEMP: 'C:\\T' }

const onHost = (environment: Record<string, string>) => configureGuardEnvironment(() => environment)
afterEach(() => configureGuardEnvironment(null))

const pathsOf = (environment: Record<string, string>) => guardDefaults(environment).map(entry => entry.path)

describe('which host it is', () => {
  it('takes a host for POSIX only by a HOME from / and no Windows variable', () => {
    expect(isPosixGuardEnvironment(LINUX)).toBe(true)
    expect(isPosixGuardEnvironment(WINDOWS)).toBe(false)
    expect(isPosixGuardEnvironment({ HOME: '/c/Users/max', SystemRoot: 'C:\\Windows' })).toBe(false)
    expect(isPosixGuardEnvironment({ HOME: 'C:\\Users\\max' })).toBe(false)
    expect(isPosixGuardEnvironment({ HOME: '/home/max', USERPROFILE: '/mnt/c/Users/max' })).toBe(true)
    expect(isPosixGuardEnvironment({ HOME: '/home/max', USERPROFILE: 'C:\\Users\\max' })).toBe(false)
    expect(isPosixGuardEnvironment({})).toBe(false)
  })

  it('asks a Windows host for the Windows variables alone, and a POSIX host for its own', async () => {
    const asked: string[] = []
    const host = (values: Record<string, string>) => ({
      env: async (names: string[]) => {
        asked.push(...names)
        return Object.fromEntries(names.map(name => [name, values[name] ?? null]))
      },
    })
    expect(await readGuardHostVariables(host(WINDOWS))).toEqual({ USERPROFILE: 'C:\\Users\\max', TEMP: 'C:\\T' })
    expect(asked).toEqual([...GUARD_ENVIRONMENT_NAMES])
    asked.length = 0
    expect(await readGuardHostVariables(host({ ...LINUX, TMPDIR: '/scratch/t' }))).toEqual({ ...LINUX, TMPDIR: '/scratch/t' })
    expect(asked).toEqual([...GUARD_ENVIRONMENT_NAMES, ...POSIX_GUARD_ENVIRONMENT_NAMES])
  })
})

describe('rule form', () => {
  it('reads / paths on a POSIX host only', () => {
    onHost(LINUX)
    for (const rule of ['/home/max/p', '/srv/a b/', '/home/max/v*']) expect(isGuardRuleForm(rule), rule).toBe(true)
    for (const rule of ['/', '//', '/.', '/./', '//.//', '', 'p', '~/p', '/a/../b', '/a\0b', 'C:\\p']) expect(isGuardRuleForm(rule), rule).toBe(false)
    onHost(WINDOWS)
    expect(isGuardRuleForm('/home/max/p')).toBe(false)
    expect(isGuardRuleForm('C:\\p')).toBe(true)
  })

  it('tells folders apart by case there, and not on Windows', () => {
    onHost(LINUX)
    expect(guardFolderKey('/srv/A/')).toBe('/srv/A')
    expect(guardFolderKey('/srv/A')).not.toBe(guardFolderKey('/srv/a'))
    onHost(WINDOWS)
    expect(guardFolderKey('C:/P/')).toBe('c:\\p')
  })

  it('builds a call\'s rules from its own environment', () => {
    const rules = guardRulesForCall({
      projectRoot: '/home/max/p', additionalDirectories: ['/srv/data', 'C:\\x'], environment: LINUX, shellEnvironment: {},
    })
    expect(rules.allow.slice(0, 3)).toEqual(['/home/max/p', '/srv/data', '/tmp'])
    expect(rules.omitted).toEqual([{ path: 'C:\\x', source: 'additionalDirectory', reason: 'form' }])
    expect(guardRulesForCall({ projectRoot: '/home/max/p', environment: WINDOWS }).allow).toEqual([])
    expect(guardRulesForCall({ projectRoot: '/', environment: LINUX }).allow).toEqual([])
  })
})

describe('default folders', () => {
  it('lists every group, each folder in rule form and none too wide', () => {
    const entries = guardDefaults({
      ...LINUX, TMPDIR: '/scratch/t', NVM_DIR: '/home/max/.nvm',
    })
    for (const ecosystem of GUARD_ECOSYSTEMS) expect(entries.some(entry => entry.ecosystem === ecosystem), ecosystem).toBe(true)
    for (const { path } of entries) {
      expect(isGuardRuleForm(path, true), path).toBe(true)
      if (!path.includes('known_hosts')) expect(isGuardFolderTooWide(path, LINUX), path).toBe(false)
    }
    const paths = entries.map(entry => entry.path)
    for (const path of ['/tmp', '/scratch/t', '/home/max/.cache', '/home/max/.npm', '/home/max/.cargo/registry', '/home/max/.ssh/known_hosts']) {
      expect(paths).toContain(path)
    }
  })

  it('opens no credential, start-up file or folder on PATH', () => {
    const paths = pathsOf(LINUX)
    const opened = (item: string) => paths.some(path => item === path || item.startsWith(`${path}/`))
    for (const item of ['.ssh/id_ed25519', '.bashrc', '.config/autostart/x.desktop', '.config/systemd/user/x.service', '.local/bin/ls',
      '.local/share/applications/x.desktop', '.local/share/keyrings/login.keyring', '.cargo/bin/cargo', '.cargo/config.toml',
      '.sdkman/bin/sdkman-init.sh', '.nvm/nvm.sh', '.npmrc', '.m2/settings.xml', '.docker/config.json', 'miniconda3/bin/python']) {
      expect(opened(`/home/max/${item}`), item).toBe(false)
    }
  })

  it('moves a folder with its variable, but not onto what stays out', () => {
    const relocated = (shell: Record<string, string>) =>
      guardDefaults(LINUX, { relocations: shell }).filter(entry => entry.relocatedBy).map(entry => entry.path)
    expect(relocated({ CARGO_HOME: '/data/cargo/' })).toEqual(
      ['registry', 'git', '.package-cache', '.package-cache-mutate', '.global-cache'].map(folder => `/data/cargo/${folder}`))
    expect(relocated({ GOPATH: '/data/go:/data/go2' })).toEqual(['/data/go/pkg', '/data/go2/pkg'])
    for (const value of ['/', '/home', '/home/max', '/home/other', '/etc/x', '/usr/local', '/mnt/c', '/home/max/.ssh', '/home/max/./.ssh', 'rel']) {
      expect(relocated({ PIP_CACHE_DIR: value }), value).toEqual([])
    }
  })

  it('follows the temporary folder the shell inherits from the host, and no other variable of the host', () => {
    const environment = { ...LINUX, TMPDIR: '/scratch/t', TEMP: '/scratch/e', TMP: '/scratch/m', CARGO_HOME: '/data/cargo' }
    const allowed = (shell: Record<string, string>) =>
      guardRulesForCall({ projectRoot: '/home/max/p', environment, shellEnvironment: shell }).allow
    for (const folder of ['/tmp', '/scratch/t', '/scratch/e', '/scratch/m']) expect(allowed({}), folder).toContain(folder)
    expect(allowed({}).some(path => path.startsWith('/data/cargo'))).toBe(false)
    expect(allowed({ TMPDIR: '/scratch/own' })).toContain('/scratch/own')
    expect(allowed({ TMPDIR: '/scratch/own' })).not.toContain('/scratch/t')
    expect(guardRulesForCall({ projectRoot: '/home/max/p', environment: { ...LINUX, TMPDIR: '/home/max/.ssh' }, shellEnvironment: {} }).allow)
      .not.toContain('/home/max/.ssh')
  })

  it('gives nothing without a home folder', () => {
    expect(pathsOf({ TMPDIR: '/tmp' })).toEqual([])
  })
})

describe('the folder an ask offers', () => {
  it('is the one holding the path, never the root', () => {
    onHost(LINUX)
    expect(guardFolderOf('/srv/app/conf/a')).toBe('/srv/app/conf')
    expect(guardFolderOf('/srv/app/conf/')).toBe('/srv/app')
    expect(guardFolderOf('/boot.ini')).toBeUndefined()
    expect(withGuardFolders(['/srv/a'], ['/srv/a/', '/srv/b', '/'])).toEqual(['/srv/a', '/srv/b'])
    onHost(WINDOWS)
    expect(withGuardFolders(['C:\\a', 'C:\\b', 'C:\\c'], ['c:/B/', 'C:\\C', '/srv/a', 'C:\\d'])).toEqual(['C:\\a', 'C:\\b', 'C:\\c', 'C:\\d'])
  })

  it('is left out when it is too wide', () => {
    for (const folder of ['/home/max', '/home', '/srv', '/mnt/d', '/media/max/usb', '/usr/share/x', '/etc', '/home/other', '/home/max/.config',
      '/home/max/.local/share', '/home/max/.ssh', '/home/max/.local/bin', '/home/max//.ssh', '/home/max/.config/velloc', '/home/max/.config/velloc/custom_browser', '/srv/./a', 'rel']) {
      expect(isGuardFolderTooWide(folder, LINUX), folder).toBe(true)
    }
    for (const folder of ['/srv/app', '/home/max/work', '/mnt/d/work', '/home/max/.config/myapp', '/opt/app']) {
      expect(isGuardFolderTooWide(folder, LINUX), folder).toBe(false)
    }
  })
})

describe("the administrator's own home", () => {
  it('has its tool folders and can be allowed below, and stays closed to anyone else', () => {
    const root = { HOME: '/root' }
    const paths = guardDefaults(root).map(entry => entry.path)
    for (const path of ['/root/.cache', '/root/.npm', '/root/.cargo/registry']) expect(paths).toContain(path)
    expect(isGuardFolderTooWide('/root/work', root)).toBe(false)
    for (const folder of ['/root', '/root/.ssh', '/etc/x']) expect(isGuardFolderTooWide(folder, root), folder).toBe(true)
    expect(isGuardFolderTooWide('/root/work', LINUX)).toBe(true)
  })
})

describe('a refusal that was not recorded', () => {
  const quiet = { applied: true, reason: '', refused: [], refusedCount: 0 }

  it('is said as a possibility after a failed call, on a POSIX host only', () => {
    onHost(LINUX)
    const failed = { output: 'open /srv/x: permission denied', exit_code: 1 }
    const noted = withSuspectedRefusalNote(failed, quiet) as { output: string }
    expect(noted.output).toMatch(/^open \/srv\/x: permission denied\n\n\[write guard\] .*the path was not recorded.*`unconfined`/s)
    expect(withSuspectedRefusalNote({ ...failed, exit_code: 0 }, quiet)).toEqual({ ...failed, exit_code: 0 })
    expect(suspectedRefusalNote('no such file', quiet)).toBeNull()
    expect(suspectedRefusalNote(failed.output, { ...quiet, applied: false })).toBeNull()
    expect(suspectedRefusalNote(failed.output, { ...quiet, refusedCount: 1 })).toBeNull()
    expect(suspectedRefusalNote(failed.output, null)).toBeNull()
    onHost(WINDOWS)
    expect(withSuspectedRefusalNote(failed, quiet)).toBe(failed)
  })

  it('names the guard when a program could not raise its rights', () => {
    onHost(LINUX)
    for (const line of [
      'sudo: The "no new privileges" flag is set, which prevents sudo from running as root.',
      'pkexec must be setuid root',
      'snap-confine is packaged without necessary permissions and cannot continue',
    ]) {
      expect(suspectedRefusalNote(line, quiet), line).toMatch(/no program can raise its rights.*`unconfined`/s)
      expect(suspectedRefusalNote(line, quiet, false), line).toMatch(/no program can raise its rights.*tell the user/s)
    }
    onHost(WINDOWS)
    expect(suspectedRefusalNote('pkexec must be setuid root', quiet)).toBeNull()
  })

  it('says that no path is known when only the count is', () => {
    onHost(LINUX)
    expect(guardRefusalNote({ count: 2, paths: [] })).toContain('refused 2 writes')
    expect(guardRefusalNote({ count: 2, paths: [] })).toContain('(which paths was not recorded)')
    onHost(WINDOWS)
    expect(guardRefusalNote({ count: 2, paths: [] })).not.toContain('not recorded')
  })
})

it('warns once per session of a call that ran unguarded, the same on both hosts, and blames no refusal on the guard', () => {
  const failedStart = { applied: false, reason: 'setup-failed', refused: [], refusedCount: 0 }
  const result = { output: 'open /srv/x: permission denied', exit_code: 1 }
  for (const environment of [LINUX, WINDOWS]) {
    resetUnguardedCallsForTest()
    onHost(environment)
    noteUnguardedCall('s1', failedStart)
    noteUnguardedCall('s1', failedStart)
    expect(unguardedState()).toEqual({ sessions: { s1: ['setup-failed'] } })
    expect(withSuspectedRefusalNote(result, failedStart)).toBe(result)
  }
  resetUnguardedCallsForTest()
})

it('/debug sandbox takes a / folder on a POSIX host only', () => {
  onHost(LINUX)
  expect(isAbsoluteFolder('/home/max/p')).toBe(true)
  expect(isAbsoluteFolder('p')).toBe(false)
  onHost(WINDOWS)
  expect(isAbsoluteFolder('/home/max/p')).toBe(false)
  expect(isAbsoluteFolder('C:\\p')).toBe(true)
})
