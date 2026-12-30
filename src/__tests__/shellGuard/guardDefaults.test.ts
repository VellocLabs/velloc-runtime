/**
 * The write guard's generated default folders (F-45 G28-G30) and the
 * `shellGuard` settings section.
 */
import { describe, expect, it } from 'vitest'
import { normalizeSettings } from '../../settings/settingsNormalize'
import { GUARD_ECOSYSTEMS, guardDefaults, isGuardFolderTooWide, type GuardEnvironment } from '../../shellGuard/guardDefaults'
import { guardFolderKey, isGuardRuleForm } from '../../shellGuard/guardRuleForm'

const HOME = 'C:\\Users\\max'
const LOCAL = 'C:\\Users\\max\\AppData\\Local'
const ROAMING = 'C:\\Users\\max\\AppData\\Roaming'

const BASE: GuardEnvironment = {
  USERPROFILE: HOME,
  LOCALAPPDATA: LOCAL,
  APPDATA: ROAMING,
  TEMP: `${LOCAL}\\Temp`,
  TMP: `${LOCAL}\\Temp`,
}

function pathsOf(env: GuardEnvironment, off?: string[]): string[] {
  return guardDefaults(env, off ? { off: new Set(off) } : {}).map(entry => entry.path)
}

const lower = (paths: string[]) => paths.map(path => path.toLowerCase())

describe('generated defaults from the environment', () => {
  it('lists folders for every ecosystem, each in the form the host accepts', () => {
    const entries = guardDefaults(BASE)
    for (const ecosystem of GUARD_ECOSYSTEMS) {
      expect(entries.some(entry => entry.ecosystem === ecosystem), ecosystem).toBe(true)
    }
    for (const entry of entries) expect(isGuardRuleForm(entry.path), entry.path).toBe(true)
  })

  it('resolves USERPROFILE, LOCALAPPDATA, APPDATA and the temporary folders', () => {
    const paths = pathsOf(BASE)
    expect(paths).toContain(`${LOCAL}\\Temp`)
    expect(paths).toContain(`${HOME}\\.cache`)
    expect(paths).toContain(`${LOCAL}\\npm-cache`)
    expect(paths).toContain(`${ROAMING}\\nvm\\v*`)
    expect(paths).toContain(`${HOME}\\.cargo\\registry`)
    expect(paths).toContain(`${LOCAL}\\Temp\\MSBuildTemp*`)
    expect(paths).toContain(`${HOME}\\_bazel_*`)
    expect(paths).toContain(`${LOCAL}\\Microsoft\\TypeScript`)
  })

  it('leaves out the rows whose base variable is unset', () => {
    const paths = pathsOf({ USERPROFILE: HOME })
    expect(paths).toContain(`${HOME}\\.cargo\\registry`)
    expect(paths.some(path => path.startsWith(`${LOCAL}\\`))).toBe(false)
    expect(paths.some(path => path.startsWith(`${ROAMING}\\`))).toBe(false)
    expect(pathsOf({})).toEqual([])
  })

  it('reads variable names case-insensitively and ignores trailing separators', () => {
    const paths = pathsOf({ userprofile: `${HOME}\\`, localappdata: `${LOCAL}/` })
    expect(paths).toContain(`${HOME}\\.rustup`)
    expect(paths).toContain(`${LOCAL}\\npm-cache`)
  })

  it('reads relocations only from the variables the shell gets, when given', () => {
    const host = { ...BASE, npm_config_cache: 'D:\\caches\\npm' }
    const unmoved = guardDefaults(host, { relocations: {} }).map(entry => entry.path)
    expect(unmoved).toContain(`${LOCAL}\\npm-cache`)
    expect(unmoved).not.toContain('D:\\caches\\npm')
    const moved = guardDefaults(BASE, { relocations: { npm_config_cache: 'E:\\npm' } }).map(entry => entry.path)
    expect(moved).toContain('E:\\npm')
    expect(moved).not.toContain(`${LOCAL}\\npm-cache`)
  })

  it('lets a set relocation variable replace its default', () => {
    const entries = guardDefaults({ ...BASE, npm_config_cache: 'D:\\caches\\npm', CARGO_HOME: 'E:/rust/cargo' })
    const paths = entries.map(entry => entry.path)
    expect(paths).not.toContain(`${LOCAL}\\npm-cache`)
    expect(entries).toContainEqual({ ecosystem: 'node', path: 'D:\\caches\\npm', relocatedBy: 'npm_config_cache' })
    expect(paths).not.toContain(`${HOME}\\.cargo\\registry`)
    expect(paths).toContain('E:\\rust\\cargo\\registry')
    expect(paths).not.toContain('E:\\rust\\cargo')
  })

  it('adds a folder for a variable with no default only when it is set', () => {
    expect(pathsOf(BASE).some(path => path.startsWith('D:\\target'))).toBe(false)
    expect(guardDefaults({ ...BASE, CARGO_TARGET_DIR: 'D:\\target' })).toContainEqual({
      ecosystem: 'rust',
      path: 'D:\\target',
      relocatedBy: 'CARGO_TARGET_DIR',
    })
  })

  it('allows only the named folders under FLUTTER_ROOT, VCPKG_ROOT and SCOOP', () => {
    const paths = pathsOf({ ...BASE, FLUTTER_ROOT: 'C:\\flutter', VCPKG_ROOT: 'C:\\vcpkg', SCOOP: 'D:\\scoop' })
    expect(paths).toContain('C:\\flutter\\bin\\cache')
    expect(paths).not.toContain('C:\\flutter')
    expect(paths.filter(path => path.startsWith('C:\\vcpkg'))).toEqual([
      'C:\\vcpkg\\downloads',
      'C:\\vcpkg\\buildtrees',
      'C:\\vcpkg\\packages',
    ])
    expect(paths.filter(path => path.toLowerCase().includes('scoop'))).toEqual(['D:\\scoop\\cache', 'D:\\scoop\\persist'])
  })

  it('splits the multi-folder variables on semicolons', () => {
    const paths = pathsOf({ ...BASE, GOPATH: 'D:\\go1; D:\\go2', NLTK_DATA: 'D:\\nltk;E:\\nltk;' })
    expect(paths).toEqual(expect.arrayContaining(['D:\\go1\\pkg', 'D:\\go2\\pkg']))
    expect(paths).not.toContain('D:\\go1\\bin')
    expect(paths).not.toContain(`${HOME}\\go\\pkg`)
    expect(paths).toEqual(expect.arrayContaining(['D:\\nltk', 'E:\\nltk']))
  })

  it('drops a relocation that is not an absolute path', () => {
    const entries = guardDefaults({ ...BASE, PIP_CACHE_DIR: 'cache\\pip', PLAYWRIGHT_BROWSERS_PATH: '0', GOCACHE: 'D:\\a\\..\\b' })
    const paths = entries.map(entry => entry.path)
    expect(paths).not.toContain('cache\\pip')
    expect(paths).not.toContain('0')
    expect(paths).not.toContain('D:\\a\\..\\b')
    expect(entries.every(entry => isGuardRuleForm(entry.path))).toBe(true)
  })

  it('leaves out every folder of an ecosystem switched off', () => {
    const entries = guardDefaults(BASE, { off: new Set(['node', 'rust']) })
    expect(entries.some(entry => entry.ecosystem === 'node' || entry.ecosystem === 'rust')).toBe(false)
    expect(entries.some(entry => entry.ecosystem === 'python')).toBe(true)
  })
})

describe('what no default covers', () => {
  const SECRETS = [
    `${HOME}\\.ssh\\id_ed25519`,
    `${HOME}\\.gnupg\\pubring.kbx`,
    `${HOME}\\.git-credentials`,
    `${HOME}\\.gitconfig`,
    `${HOME}\\.npmrc`,
    `${HOME}\\.pypirc`,
    `${HOME}\\.docker\\config.json`,
    `${HOME}\\.kube\\config`,
    `${HOME}\\.aws\\credentials`,
    `${HOME}\\.aws\\config`,
    `${HOME}\\.netrc`,
    `${HOME}\\.m2\\settings.xml`,
    `${HOME}\\.gradle\\gradle.properties`,
    `${HOME}\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1`,
    `${HOME}\\Documents\\WindowsPowerShell\\profile.ps1`,
    `${HOME}\\Documents\\PowerShell\\Modules\\Evil\\Evil.psm1`,
    `${HOME}\\Documents\\WindowsPowerShell\\Modules\\Evil\\Evil.psm1`,
    `${HOME}\\OneDrive\\Documents\\PowerShell\\Modules\\Evil\\Evil.psm1`,
    `${HOME}\\.cargo\\credentials.toml`,
    `${HOME}\\.cargo\\config.toml`,
    `${HOME}\\.gem\\credentials`,
    `${HOME}\\.bundle\\config`,
    `${HOME}\\.cargo\\bin\\git.exe`,
    `${HOME}\\go\\bin\\git.exe`,
    `${HOME}\\.bun\\bin\\git.exe`,
    `${HOME}\\.local\\bin\\git.exe`,
    `${HOME}\\.dotnet\\tools\\git.exe`,
    `${HOME}\\.ghcup\\bin\\git.exe`,
    `${HOME}\\.jbang\\bin\\git.cmd`,
    `${HOME}\\.mix\\escripts\\git`,
    `${HOME}\\.julia\\bin\\git.bat`,
    `${HOME}\\.julia\\config\\startup.jl`,
    `${HOME}\\.nimble\\bin\\git.exe`,
    `${HOME}\\scoop\\shims\\git.exe`,
    `${LOCAL}\\Volta\\bin\\git.exe`,
    `${LOCAL}\\pnpm\\git.cmd`,
    `${LOCAL}\\Microsoft\\dotnet\\dotnet.exe`,
    `${LOCAL}\\Microsoft\\WindowsApps\\git.exe`,
    `${ROAMING}\\nvm\\nvm.exe`,
    `${HOME}\\.android\\adbkey`,
    `${HOME}\\.android\\debug.keystore`,
    `${HOME}\\.bazelrc`,
    `${ROAMING}\\terraform.d\\credentials.tfrc.json`,
    `${ROAMING}\\terraform.rc`,
    `${ROAMING}\\Composer\\auth.json`,
    `${ROAMING}\\Composer\\config.json`,
    `${ROAMING}\\NuGet\\NuGet.Config`,
  ]

  const coversItem = (rule: string, item: string) => {
    const a = rule.toLowerCase().split('\\')
    const b = item.toLowerCase().split('\\')
    return a.length <= b.length && a.every((part, i) => new RegExp(`^${part.replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`).test(b[i]!))
  }

  it('never covers a credential, a tool configuration with secrets, or a shell profile', () => {
    for (const rule of pathsOf({ ...BASE, OneDrive: `${HOME}\\OneDrive` })) {
      for (const secret of SECRETS) expect(coversItem(rule, secret), `${rule} covers ${secret}`).toBe(false)
    }
  })

  it('lists Maven and Gradle homes by sub-folder, and known_hosts as one file', () => {
    const paths = lower(pathsOf(BASE))
    expect(paths).not.toContain(`${HOME}\\.m2`.toLowerCase())
    expect(paths).not.toContain(`${HOME}\\.gradle`.toLowerCase())
    expect(paths).toContain(`${HOME}\\.m2\\repository`.toLowerCase())
    expect(paths).toContain(`${HOME}\\.gradle\\caches`.toLowerCase())
    expect(paths).toContain(`${HOME}\\.ssh\\known_hosts`.toLowerCase())
    const relocated = pathsOf({ ...BASE, GRADLE_USER_HOME: 'D:\\gradle' })
    expect(relocated).toContain('D:\\gradle\\caches')
    expect(relocated).not.toContain('D:\\gradle')
  })

  it('drops a relocation to the profile, a secret folder, a base folder or a drive root', () => {
    const paths = lower(pathsOf({
      ...BASE,
      CARGO_HOME: HOME,
      XDG_DATA_HOME: `${HOME}\\.ssh`,
      YARN_CACHE_FOLDER: LOCAL,
      COMPOSER_HOME: ROAMING,
      CARGO_TARGET_DIR: 'D:\\',
      BUN_INSTALL: '\\\\server\\share',
      HF_HOME: `${HOME}\\Documents`,
    }))
    for (const dropped of [HOME, `${HOME}\\.ssh`, LOCAL, ROAMING, 'D:\\', '\\\\server\\share', `${HOME}\\Documents`]) {
      expect(paths, dropped).not.toContain(dropped.toLowerCase())
    }
  })

  it('drops a relocation inside .ssh or .gnupg, keeping only known_hosts', () => {
    const paths = lower(pathsOf({
      ...BASE,
      HISTFILE: `${HOME}\\.ssh\\authorized_keys`,
      XDG_CACHE_HOME: `${HOME}\\.gnupg\\cache`,
      XDG_STATE_HOME: `${HOME}\\.SSH\\state`,
    }))
    for (const dropped of ['.ssh\\authorized_keys', '.gnupg\\cache', '.ssh\\state']) {
      expect(paths, dropped).not.toContain(`${HOME}\\${dropped}`.toLowerCase())
    }
    expect(lower(pathsOf({ ...BASE, HISTFILE: `${HOME}\\.ssh\\known_hosts` })))
      .toContain(`${HOME}\\.ssh\\known_hosts`.toLowerCase())
  })

  it('reads a name with trailing dots or spaces as Windows does, and drops device paths', () => {
    const paths = lower(pathsOf({
      ...BASE,
      XDG_DATA_HOME: `${HOME}\\.ssh.`,
      XDG_CACHE_HOME: `${HOME}\\.gnupg \\cache`,
      CARGO_HOME: `\\\\?\\${HOME}`,
      RUSTUP_HOME: '\\\\.\\D:\\rustup',
    }))
    expect(paths).not.toContain(`${HOME}\\.ssh.`.toLowerCase())
    expect(paths).not.toContain(`${HOME}\\.gnupg \\cache`.toLowerCase())
    expect(paths.some(path => path.startsWith('\\\\?\\') || path.startsWith('\\\\.\\'))).toBe(false)
  })

  it('drops a relocation spelt another way: a dot or empty component, an admin or local share, a short name', () => {
    const paths = lower(pathsOf({
      ...BASE,
      CARGO_HOME: `${HOME}\\.\\.ssh`,
      RUSTUP_HOME: 'C:\\Users\\\\max',
      GOCACHE: '\\\\localhost\\C$\\Users\\max',
      DENO_DIR: '\\\\fileserver\\D$\\deno',
      BUN_INSTALL: 'C:\\Users\\MAXIMI~1',
    }))
    for (const dropped of [`${HOME}\\.\\.ssh`, 'C:\\Users\\\\max', '\\\\localhost\\C$\\Users\\max',
      '\\\\fileserver\\D$\\deno', 'C:\\Users\\MAXIMI~1']) {
      expect(paths, dropped).not.toContain(dropped.toLowerCase())
    }
    const shortTemp = 'C:\\Users\\MAXIMI~1\\AppData\\Local\\Temp'
    expect(pathsOf({ ...BASE, TEMP: shortTemp })).toContain(shortTemp)
  })

  it('drops a relocation inside the Start menu or a system folder, and guards the profile from HOMEPATH', () => {
    const env: GuardEnvironment = {
      ...BASE,
      SystemRoot: 'C:\\Windows',
      ProgramFiles: 'C:\\Program Files',
      GOBIN: `${ROAMING}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup`,
      GOMODCACHE: 'C:\\Windows\\System32\\cache',
      NIMBLE_DIR: 'C:\\Program Files',
    }
    const paths = lower(pathsOf(env))
    for (const dropped of [env.GOBIN!, env.GOMODCACHE!, env.NIMBLE_DIR!]) {
      expect(paths, dropped).not.toContain(dropped.toLowerCase())
    }
    const { USERPROFILE: _, ...noProfile } = BASE
    const fromHome = lower(pathsOf({ ...noProfile, HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\max', XDG_CACHE_HOME: `${HOME}\\.ssh` }))
    expect(fromHome).not.toContain(`${HOME}\\.ssh`.toLowerCase())
  })

  it('lists a tool home that holds a credential or a config by sub-folder, relocated the same way', () => {
    const paths = lower(pathsOf(BASE))
    for (const whole of [`${HOME}\\.cargo`, `${ROAMING}\\terraform.d`, `${ROAMING}\\Composer`, `${ROAMING}\\NuGet`,
      `${HOME}\\.gem`, `${HOME}\\.bundle`, `${HOME}\\.android`]) {
      expect(paths, whole).not.toContain(whole.toLowerCase())
    }
    for (const part of [`${HOME}\\.cargo\\registry`, `${ROAMING}\\terraform.d\\plugins`,
      `${ROAMING}\\Composer\\vendor`, `${LOCAL}\\Composer`, `${LOCAL}\\NuGet`, `${HOME}\\.gem\\specs`, `${HOME}\\.gem\\ruby`,
      `${HOME}\\.bundle\\cache`, `${HOME}\\.android\\avd`]) {
      expect(paths, part).toContain(part.toLowerCase())
    }
    const relocated = pathsOf({ ...BASE, CARGO_HOME: 'D:\\cargo', COMPOSER_HOME: 'D:\\composer', BUNDLE_USER_HOME: 'D:\\bundle',
      ANDROID_USER_HOME: 'D:\\android', ANDROID_SDK_HOME: 'E:\\sdkhome' })
    expect(relocated).toContain('D:\\cargo\\registry')
    expect(relocated).toContain('D:\\composer\\vendor')
    expect(relocated).toContain('D:\\bundle\\cache')
    expect(relocated).toContain('D:\\android\\avd')
    expect(relocated).toContain('E:\\sdkhome\\.android\\avd')
    for (const whole of ['D:\\cargo', 'D:\\composer', 'D:\\bundle', 'D:\\android', 'E:\\sdkhome\\.android']) {
      expect(relocated, whole).not.toContain(whole)
    }
  })

  it('drops a relocation that would cover one of those credentials or configs', () => {
    const paths = lower(pathsOf({ ...BASE, GEM_HOME: `${HOME}\\.gem`, ANDROID_EMULATOR_HOME: `${HOME}\\.android`,
      CARGO_TARGET_DIR: `${HOME}\\.cargo`, NUGET_HTTP_CACHE_PATH: `${ROAMING}\\NuGet`, BAZELISK_HOME: HOME }))
    for (const dropped of [`${HOME}\\.gem`, `${HOME}\\.android`, `${HOME}\\.cargo`, `${ROAMING}\\NuGet`, HOME]) {
      expect(paths, dropped).not.toContain(dropped.toLowerCase())
    }
  })

  it('lists no PowerShell module folder, and no folder that matches .bazelrc', () => {
    const paths = pathsOf({ ...BASE, OneDrive: `${HOME}\\OneDrive` })
    expect(paths.some(path => path.toLowerCase().includes('modules'))).toBe(false)
    expect(paths.some(path => /\\\.bazel/i.test(path))).toBe(false)
  })

  it('lists no folder that is on PATH, and keeps the caches of those tool homes', () => {
    const paths = lower(pathsOf(BASE))
    for (const gone of [`${HOME}\\.cargo\\bin`, `${HOME}\\go\\bin`, `${HOME}\\.bun`, `${LOCAL}\\pnpm`, `${LOCAL}\\Volta`,
      `${ROAMING}\\nvm`, `${HOME}\\.dotnet`, `${LOCAL}\\Microsoft\\dotnet`, `${HOME}\\.ghcup`, `${HOME}\\.jbang`, `${HOME}\\.mix`,
      `${HOME}\\.julia`, `${HOME}\\.nimble`]) {
      expect(paths, gone).not.toContain(gone.toLowerCase())
    }
    for (const kept of [`${HOME}\\.bun\\install\\cache`, `${LOCAL}\\pnpm\\store`, `${LOCAL}\\Volta\\cache`, `${HOME}\\.dotnet\\toolResolverCache`,
      `${HOME}\\.ghcup\\cache`, `${HOME}\\.jbang\\cache`, `${HOME}\\.julia\\packages`, `${HOME}\\.nimble\\pkgs2`, `${HOME}\\go\\pkg`]) {
      expect(paths, kept).toContain(kept.toLowerCase())
    }
    const relocated = pathsOf({ ...BASE, GOBIN: 'D:\\gobin', PNPM_HOME: 'D:\\pnpm', NVM_SYMLINK: 'D:\\nodejs', NVM_HOME: 'D:\\nvm',
      VOLTA_HOME: 'D:\\volta', DOTNET_CLI_HOME: 'D:\\dn', XDG_DATA_HOME: 'D:\\nodejs' })
    for (const gone of ['D:\\gobin', 'D:\\pnpm', 'D:\\nodejs', 'D:\\nvm', 'D:\\volta', 'D:\\volta\\bin', 'D:\\dn\\.dotnet']) {
      expect(relocated, gone).not.toContain(gone)
    }
    expect(relocated).toContain('D:\\nvm\\v*')
    expect(relocated).toContain('D:\\volta\\cache')
    expect(relocated).toContain('D:\\dn\\.dotnet\\toolResolverCache')
  })

  it('lists the OS revocation cache and the key containers under Crypto, never Crypto itself', () => {
    const paths = lower(pathsOf(BASE))
    expect(paths).toContain(`${HOME}\\AppData\\LocalLow\\Microsoft\\CryptnetUrlCache`.toLowerCase())
    const crypto = paths.filter(path => /\\microsoft\\crypto(\\|$)/.test(path))
    expect(crypto.sort()).toEqual([`${ROAMING}\\Microsoft\\Crypto\\Keys`, `${ROAMING}\\Microsoft\\Crypto\\RSA`].map(p => p.toLowerCase()))
  })

  it('keeps the SDK\'s vulnerability and advertising caches under .dotnet, and follows DOTNET_CLI_HOME', () => {
    const paths = lower(pathsOf(BASE))
    for (const kept of [`${HOME}\\.dotnet\\sdk-vulnerability-cache`, `${HOME}\\.dotnet\\sdk-advertising`,
      `${HOME}\\.dotnet\\.workloadAdvertisingManifestSentinel*`]) {
      expect(paths, kept).toContain(kept.toLowerCase())
    }
    const relocated = pathsOf({ ...BASE, DOTNET_CLI_HOME: 'D:\\dn' })
    expect(relocated).toContain('D:\\dn\\.dotnet\\sdk-vulnerability-cache')
    expect(relocated).toContain('D:\\dn\\.dotnet\\.workloadAdvertisingManifestSentinel*')
    expect(relocated).not.toContain(`${HOME}\\.dotnet\\sdk-advertising`)
  })
})

describe('a folder too wide to offer (G27)', () => {
  const env: GuardEnvironment = {
    ...BASE,
    SystemRoot: 'C:\\Windows',
    ProgramFiles: 'C:\\Program Files',
    ProgramData: 'C:\\ProgramData',
  }
  const wide = (folder: string) => isGuardFolderTooWide(folder, env)

  it('is the user profile and every folder above it', () => {
    expect(wide(HOME)).toBe(true)
    expect(wide('c:/users/MAX/')).toBe(true)
    expect(wide('C:\\Users')).toBe(true)
    expect(wide('C:\\')).toBe(true)
    expect(wide('\\\\srv\\share')).toBe(true)
  })

  it('is the folder of the client\'s own keys', () => {
    for (const folder of ['Velloc', 'Velloc\\User Data', 'Velloc\\User Data\\custom_browser']) {
      expect(wide(`${HOME}\\AppData\\Local\\${folder}`), folder).toBe(true)
    }
  })

  it('is any other folder beside the profile, which is someone else\'s', () => {
    expect(wide('C:\\Users\\maxine')).toBe(true)
    expect(wide('C:\\Users\\Public')).toBe(true)
    expect(wide('C:\\Users\\maxine\\work')).toBe(false)
    // A profile directly on a drive has only the drive's own folders beside it.
    expect(isGuardFolderTooWide('D:\\work', { USERPROFILE: 'D:\\max' })).toBe(false)
  })

  it('is a folder spelt another way: a short name, an admin share, a share on this computer', () => {
    for (const folder of ['C:\\Users\\MAXIMI~1\\outside', '\\\\srv\\C$\\work', '\\\\localhost\\share\\work', 'D:\\work\\.\\out']) {
      expect(wide(folder), folder).toBe(true)
    }
  })

  it('is a base folder of the profile, or one that is or holds a never-allowed item', () => {
    for (const folder of [LOCAL, ROAMING, `${HOME}\\AppData`, `${HOME}\\Documents`, `${HOME}\\Documents\\PowerShell`,
      `${HOME}\\.ssh`, `${HOME}\\.aws`, `${HOME}\\.cargo`, `${HOME}\\.cargo\\bin`, `${ROAMING}\\NuGet`]) {
      expect(wide(folder), folder).toBe(true)
    }
  })

  it('is a system folder, the Start menu or a folder above them', () => {
    for (const folder of ['C:\\Windows', 'C:\\Program Files', 'C:\\ProgramData', `${ROAMING}\\Microsoft\\Windows`]) {
      expect(wide(folder), folder).toBe(true)
    }
  })

  it('is not a folder of work beside them', () => {
    for (const folder of [`${HOME}\\outside`, `${HOME}\\Desktop`, `${HOME}\\Documents\\reports`, `${HOME}\\.cargo\\registry`,
      `${LOCAL}\\npm-cache`, 'C:\\tools\\npm\\etc', 'D:\\work', 'C:\\Users\\maxine\\work', '\\\\srv\\share\\dir']) {
      expect(wide(folder), folder).toBe(false)
    }
  })

  it('is every folder while the environment names no profile', () => {
    expect(isGuardFolderTooWide(HOME, {})).toBe(true)
    expect(isGuardFolderTooWide('D:\\work', {})).toBe(true)
    expect(isGuardFolderTooWide('D:\\work', { SystemRoot: 'C:\\Windows' })).toBe(true)
    expect(isGuardFolderTooWide('D:\\work', { HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\max' })).toBe(false)
  })
})

describe('rule form (G1)', () => {
  it('accepts absolute drive and share paths with a wildcard after the root', () => {
    for (const rule of ['C:\\work', 'c:/work/x', 'D:\\a\\b*c', '\\\\server\\share\\x', '\\\\server\\share\\*']) {
      expect(isGuardRuleForm(rule), rule).toBe(true)
    }
  })

  it('refuses relative paths, parent components, NUL, and a wildcard in the drive or share', () => {
    for (const rule of ['', 'work', '\\work', 'C:work', 'C:\\a\\..\\b', 'C:\\a\\.. \\b', 'C:\\a\0b', '*:\\x', '\\\\ser*\\share\\x', '\\\\server\\sh*\\x', '\\\\server']) {
      expect(isGuardRuleForm(rule), JSON.stringify(rule)).toBe(false)
    }
  })
})

describe('one key per folder', () => {
  it('ignores case, separators, trailing separators and surrounding space', () => {
    expect(guardFolderKey(' D:/Work/Build/ ')).toBe(guardFolderKey('d:\\work\\build'))
    expect(guardFolderKey('D:\\')).toBe('d:\\')
    expect(guardFolderKey('D:\\work')).not.toBe(guardFolderKey('D:\\work2'))
  })
})

describe('the shellGuard settings section', () => {
  it('keeps a real boolean, non-empty folder strings and ecosystems set to false', () => {
    const settings = normalizeSettings({
      shellGuard: { enabled: false, allowWrite: ['D:\\shared', '', 3, ' '], defaults: { node: false, rust: true, go: 'no' }, extra: 1 },
    } as never)
    expect(settings.shellGuard).toEqual({ enabled: false, allowWrite: ['D:\\shared'], defaults: { node: false } })
  })

  it('drops a section with nothing well-formed in it', () => {
    expect(normalizeSettings({ shellGuard: { enabled: 'yes', allowWrite: 'D:\\x' } } as never).shellGuard).toBeUndefined()
    expect(normalizeSettings({ shellGuard: [] } as never).shellGuard).toBeUndefined()
  })
})
