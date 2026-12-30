/**
 * Contract: the write guard's generated default folders (F-45 G28-G30). Pure:
 * an environment map in, `{ ecosystem, path, relocatedBy? }` entries out, in
 * table order. A folder is listed whether or not it exists yet (the guard
 * allows it once made). No filesystem or host call.
 * Security: caches, package stores, tool homes, logs and the user's key
 * containers only. A resolved folder that is a drive or share root, a base
 * folder of the user profile, or that would cover one of the never-allowed
 * items (credentials, shell profiles, tool configuration with secrets) is
 * dropped, so a relocation variable cannot widen the guard to them (G30).
 * `isGuardFolderTooWide` applies the same lists to a folder the escalation ask
 * would offer (G27).
 */
import { isPosixGuardFolderTooWide, posixGuardDefaults } from './guardDefaultsPosix'
import { isGuardRuleForm, isPosixGuardEnvironment } from './guardRuleForm'

/** The ecosystems, in display order; each id is a `shellGuard.defaults.<id>` key (G31). */
export const GUARD_ECOSYSTEMS = [
  'temp',
  'generic',
  'node',
  'python',
  'jvm',
  'android',
  'flutter',
  'dotnet',
  'rust',
  'go',
  'ruby',
  'php',
  'functional',
  'cpp',
  'buildSystems',
  'otherLanguages',
  'toolManagers',
  'localAi',
  'shellsVcs',
  'cloud',
  'typescript',
] as const

export type GuardEcosystem = (typeof GUARD_ECOSYSTEMS)[number]

export function isGuardEcosystem(value: unknown): value is GuardEcosystem {
  return typeof value === 'string' && (GUARD_ECOSYSTEMS as readonly string[]).includes(value)
}

/** One generated default folder. `relocatedBy` names the variable it came from, when one did. */
export type GuardDefault = {
  ecosystem: GuardEcosystem
  path: string
  relocatedBy?: string
}

/** The environment as the host publishes it; names are matched case-insensitively. */
export type GuardEnvironment = Readonly<Record<string, string | undefined>>

type Base = 'USERPROFILE' | 'LOCALAPPDATA' | 'APPDATA' | 'TEMP' | 'TMP'

type Row = {
  /** The default: a base variable and the path under it (`''` = the base itself). Absent: listed only when `by` is set. */
  at?: readonly [Base, string]
  /** The variable whose folder replaces the default when it is set. */
  by?: string
  /** With `by`: only these folders under its value are allowed; absent = the value itself. */
  under?: readonly string[]
}

const U = 'USERPROFILE'
const L = 'LOCALAPPDATA'
const R = 'APPDATA'

/** Variables that hold several folders separated by `;` (G29). */
const MULTI_PATH = new Set(['GOPATH', 'CONDA_PKGS_DIRS', 'CONDA_ENVS_PATH', 'JULIA_DEPOT_PATH', 'R_LIBS_USER', 'NLTK_DATA'])

/** Folders under Gradle's home that hold no settings (gradle.properties stays out, G30). */
const GRADLE_FOLDERS = ['caches', 'wrapper', 'daemon', 'native', 'jdks', 'notifications', '.tmp', 'kotlin-profile']
/** Folders under Maven's home that hold no settings (settings.xml stays out, G30). */
const MAVEN_FOLDERS = ['repository', 'wrapper']

const gradleRows: Row[] = GRADLE_FOLDERS.map((folder): Row => ({ at: [U, `.gradle\\${folder}`], by: 'GRADLE_USER_HOME', under: [folder] }))

/**
 * A tool home that also holds a credential or a config the tool runs,
 * listed by sub-folder (G30): each listed folder under `home` at `base`,
 * relocated by `by` to the same folders under its value.
 */
function homeRows(base: Base, home: string, folders: readonly string[], by?: string): Row[] {
  return folders.map((folder): Row => (by ? { at: [base, `${home}\\${folder}`], by, under: [folder] } : { at: [base, `${home}\\${folder}`] }))
}

/** Cargo's home without credentials.toml, config.toml or bin: its caches. */
const CARGO_FOLDERS = ['registry', 'git', '.package-cache', '.package-cache-mutate', '.global-cache']
/**
 * The folders under a tool home that hold no program on PATH: a folder on
 * PATH would let a guarded call leave a program that runs later by name.
 */
const DOTNET_FOLDERS = ['TelemetryStorageService', 'toolResolverCache', 'sdk-vulnerability-cache', 'sdk-advertising',
  '*.dotnetFirstUseSentinel', '*.aspNetCertificateSentinel', '*.toolpath.sentinel', '.workloadAdvertisingManifestSentinel*']
const GHCUP_FOLDERS = ['cache', 'tmp', 'logs', 'db', 'ghc']
const JULIA_FOLDERS = ['packages', 'artifacts', 'compiled', 'registries', 'scratchspaces', 'logs', 'clones', 'environments']
/** The Android user home without adbkey or debug.keystore. */
const ANDROID_FOLDERS = ['avd', 'cache', 'build-cache', 'breakpad']

const TABLE: Readonly<Record<GuardEcosystem, readonly Row[]>> = {
  temp: [{ at: ['TEMP', ''] }, { at: ['TMP', ''] }],
  generic: [
    { at: [U, '.cache'], by: 'XDG_CACHE_HOME' },
    { at: [U, '.local\\share'], by: 'XDG_DATA_HOME' },
    { at: [U, '.local\\state'], by: 'XDG_STATE_HOME' },
    // The OS certificate-revocation cache an HTTPS download fills.
    { at: [U, 'AppData\\LocalLow\\Microsoft\\CryptnetUrlCache'] },
    // The user's key containers a code-signing or certificate tool opens
    // (CAPI and CNG); Crypto's other folders stay out. A missing container
    // folder itself is refused when created; it is allowed once it exists (G18).
    { at: [R, 'Microsoft\\Crypto\\RSA'] },
    { at: [R, 'Microsoft\\Crypto\\Keys'] },
  ],
  node: [
    { at: [L, 'npm-cache'], by: 'npm_config_cache' },
    { at: [L, 'node-gyp'] },
    { at: [L, 'Yarn'], by: 'YARN_CACHE_FOLDER' },
    { at: [U, '.yarn\\berry'] },
    { at: [L, 'pnpm-store'] },
    { at: [L, 'pnpm-cache'] },
    ...homeRows(U, '.bun', ['install\\cache'], 'BUN_INSTALL'),
    { at: [L, 'deno'], by: 'DENO_DIR' },
    { at: [L, 'electron\\Cache'], by: 'ELECTRON_CACHE' },
    { at: [L, 'electron-builder\\Cache'] },
    { at: [L, 'ms-playwright'], by: 'PLAYWRIGHT_BROWSERS_PATH' },
    { at: [L, 'Cypress'], by: 'CYPRESS_CACHE_FOLDER' },
    { at: [U, '.cache\\puppeteer'], by: 'PUPPETEER_CACHE_DIR' },
    { at: [U, '.node-gyp'] },
    { at: [U, '.npm'] },
    ...homeRows(R, 'nvm', ['v*'], 'NVM_HOME'),
    { at: [R, 'fnm'], by: 'FNM_DIR' },
    ...homeRows(L, 'Volta', ['cache', 'tmp', 'log', 'tools'], 'VOLTA_HOME'),
    { at: [L, 'node\\corepack'], by: 'COREPACK_HOME' },
    { at: [U, '.pnpm-store'] },
    { at: [L, 'pnpm\\store'], by: 'PNPM_STORE_PATH' },
  ],
  python: [
    { at: [L, 'pip\\Cache'], by: 'PIP_CACHE_DIR' },
    { at: [L, 'uv'], by: 'UV_CACHE_DIR' },
    { at: [R, 'uv'] },
    { by: 'UV_TOOL_DIR' },
    { by: 'UV_PYTHON_INSTALL_DIR' },
    { at: [L, 'pypoetry'], by: 'POETRY_CACHE_DIR' },
    { at: [R, 'pypoetry'] },
    { at: [L, 'pdm'] },
    { at: [L, 'hatch'] },
    { at: [L, 'pypa'] },
    { at: [U, '.local\\pipx'], by: 'PIPX_HOME' },
    { at: [U, '.conda'] },
    { by: 'CONDA_PKGS_DIRS' },
    { at: [U, '.ipython'] },
    { at: [U, '.jupyter'] },
    { at: [R, 'jupyter'], by: 'JUPYTER_DATA_DIR' },
    { at: [U, '.cache\\huggingface'], by: 'HF_HOME' },
    { at: [U, '.cache\\torch'], by: 'TORCH_HOME' },
    { at: [U, '.keras'] },
    { at: [U, '.matplotlib'], by: 'MPLCONFIGDIR' },
    { at: [L, 'ruff'], by: 'RUFF_CACHE_DIR' },
    { at: [L, 'mypy'] },
    { at: [U, 'miniconda3'] },
    { at: [U, 'anaconda3'] },
    { at: [U, 'miniforge3'] },
    { at: [L, 'mamba'], by: 'MAMBA_ROOT_PREFIX' },
    { by: 'CONDA_ENVS_PATH' },
    { at: [U, '.virtualenvs'], by: 'WORKON_HOME' },
    { at: [U, '.cache\\modelscope'], by: 'MODELSCOPE_CACHE' },
    { at: [U, '.cache\\whisper'] },
    { at: [R, 'nltk_data'], by: 'NLTK_DATA' },
  ],
  jvm: [
    ...MAVEN_FOLDERS.map((folder): Row => ({ at: [U, `.m2\\${folder}`], by: 'MAVEN_USER_HOME', under: [folder] })),
    ...gradleRows,
    { at: [U, '.ivy2'] },
    { at: [U, '.sbt'] },
    { at: [U, '.cache\\coursier'] },
    { at: [L, 'Coursier\\cache'], by: 'COURSIER_CACHE' },
    { at: [U, '.kotlin'] },
    { at: [U, '.konan'], by: 'KONAN_DATA_DIR' },
    { at: [U, '.java\\.userPrefs'] },
    { at: [U, '.groovy'] },
    ...homeRows(U, '.jbang', ['cache'], 'JBANG_DIR'),
    { at: [U, '.sdkman'] },
  ],
  android: [
    ...homeRows(U, '.android', ANDROID_FOLDERS, 'ANDROID_USER_HOME'),
    { by: 'ANDROID_SDK_HOME', under: ANDROID_FOLDERS.map(folder => `.android\\${folder}`) },
    ...gradleRows,
    { at: [L, 'Android\\Sdk'], by: 'ANDROID_HOME' },
    { by: 'ANDROID_SDK_ROOT' },
    { by: 'ANDROID_AVD_HOME' },
    { by: 'ANDROID_EMULATOR_HOME' },
    { at: [U, '.emulator_console_auth_token'] },
    { at: [U, '.skiko'] },
  ],
  flutter: [
    { at: [L, 'Pub\\Cache'], by: 'PUB_CACHE' },
    { at: [U, '.pub-cache'] },
    { at: [R, '.dart-tool'] },
    { at: [R, '.dart'] },
    { at: [U, '.dartServer'] },
    { at: [R, '.flutter-devtools'] },
    { at: [U, '.flutter'] },
    { by: 'FLUTTER_ROOT', under: ['bin\\cache'] },
  ],
  dotnet: [
    { at: [U, '.nuget\\packages'], by: 'NUGET_PACKAGES' },
    { at: [L, 'NuGet'] },
    { by: 'NUGET_HTTP_CACHE_PATH' },
    ...DOTNET_FOLDERS.map((folder): Row => ({ at: [U, `.dotnet\\${folder}`], by: 'DOTNET_CLI_HOME', under: [`.dotnet\\${folder}`] })),
    { at: [U, '.templateengine'] },
    { at: [L, 'Temp\\MSBuildTemp*'] },
  ],
  rust: [
    ...homeRows(U, '.cargo', CARGO_FOLDERS, 'CARGO_HOME'),
    { at: [U, '.rustup'], by: 'RUSTUP_HOME' },
    { by: 'CARGO_TARGET_DIR' },
  ],
  go: [
    { at: [U, 'go\\pkg'], by: 'GOPATH', under: ['pkg'] },
    { by: 'GOMODCACHE' },
    { at: [L, 'go-build'], by: 'GOCACHE' },
    { at: [R, 'go'], by: 'GOENV' },
  ],
  ruby: [
    { at: [U, '.gem\\specs'] },
    { at: [U, '.gem\\ruby'], by: 'GEM_HOME' },
    ...homeRows(U, '.bundle', ['cache'], 'BUNDLE_USER_HOME'),
    { at: [L, 'gem'] },
    { by: 'BUNDLE_PATH' },
  ],
  php: [
    { at: [L, 'Composer'], by: 'COMPOSER_CACHE_DIR' },
    ...homeRows(R, 'Composer', ['vendor'], 'COMPOSER_HOME'),
  ],
  functional: [
    { at: [R, 'cabal'], by: 'CABAL_DIR' },
    { at: [L, 'cabal'] },
    { at: [R, 'stack'], by: 'STACK_ROOT' },
    ...GHCUP_FOLDERS.map((folder): Row => ({ at: [U, `.ghcup\\${folder}`], by: 'GHCUP_INSTALL_BASE_PREFIX', under: [`.ghcup\\${folder}`] })),
    { at: [U, '.opam'], by: 'OPAMROOT' },
    ...homeRows(U, '.mix', ['archives', 'elixir'], 'MIX_HOME'),
    { at: [U, '.hex'], by: 'HEX_HOME' },
    { at: [U, '.cache\\rebar3'] },
    { at: [L, 'swiftpm'] },
  ],
  cpp: [
    { at: [L, 'vcpkg'] },
    { by: 'VCPKG_DEFAULT_BINARY_CACHE' },
    { by: 'VCPKG_ROOT', under: ['downloads', 'buildtrees', 'packages'] },
    { at: [U, '.conan2'], by: 'CONAN_HOME' },
    { at: [L, 'ccache'], by: 'CCACHE_DIR' },
    { at: [L, 'Mozilla\\sccache'], by: 'SCCACHE_DIR' },
    { at: [L, 'clangd'] },
    { at: [U, '.platformio'], by: 'PLATFORMIO_CORE_DIR' },
    { at: [L, 'CMakeTools'] },
  ],
  buildSystems: [
    { at: [U, '_bazel_*'] },
    { at: [L, 'bazelisk'], by: 'BAZELISK_HOME' },
    { at: [U, '.buckd'] },
    { at: [L, 'Pants'] },
    { at: [U, '.nx'] },
    { by: 'NX_CACHE_DIRECTORY' },
    { at: [U, '.turbo'] },
    { at: [L, 'turborepo'] },
    { by: 'TURBO_CACHE_DIR' },
  ],
  otherLanguages: [
    { at: [L, 'zig'], by: 'ZIG_GLOBAL_CACHE_DIR' },
    ...homeRows(U, '.julia', JULIA_FOLDERS, 'JULIA_DEPOT_PATH'),
    { at: [L, 'R\\win-library'], by: 'R_LIBS_USER' },
    ...homeRows(U, '.nimble', ['pkgs2', 'pkgs', 'packages_official.json'], 'NIMBLE_DIR'),
  ],
  toolManagers: [
    { at: [U, 'scoop\\cache'], by: 'SCOOP', under: ['cache'] },
    { at: [U, 'scoop\\persist'], by: 'SCOOP', under: ['persist'] },
  ],
  localAi: [
    { at: [U, '.ollama'] },
    { by: 'OLLAMA_MODELS' },
    { at: [U, '.cache\\lm-studio'] },
    { at: [U, '.lmstudio'] },
  ],
  shellsVcs: [
    { at: [L, 'Microsoft\\PowerShell'] },
    { at: [L, 'Microsoft\\Windows\\PowerShell'] },
    { at: [R, 'Microsoft\\Windows\\PowerShell'] },
    { at: [U, '.bash_history'], by: 'HISTFILE' },
    { at: [U, '.lesshst'] },
    { at: [U, '.viminfo'] },
    { at: [L, 'GitCredentialManager'] },
    { at: [U, '.git-lfs'] },
    { at: [U, '.ssh\\known_hosts'] },
  ],
  cloud: [
    { at: [U, '.docker\\buildx'] },
    { at: [U, '.docker\\contexts'] },
    { at: [U, '.docker\\scan'] },
    { at: [U, '.kube\\cache'], by: 'KUBECACHEDIR' },
    { at: [U, '.terraform.d\\plugin-cache'], by: 'TF_PLUGIN_CACHE_DIR' },
    ...homeRows(R, 'terraform.d', ['plugins', 'checkpoint_cache', 'checkpoint_signature']),
    { at: [U, '.helm'] },
    { at: [R, 'helm'] },
    { at: [L, 'helm'] },
    { by: 'HELM_CACHE_HOME' },
    { at: [U, '.aws\\cli\\cache'] },
    { at: [U, '.aws\\sso\\cache'] },
    { at: [U, '.azure\\logs'] },
    { at: [U, '.azure\\commands'] },
    { at: [R, 'gcloud\\logs'] },
  ],
  typescript: [{ at: [L, 'Microsoft\\TypeScript'] }],
}

/**
 * PowerShell's profile scripts and its module folders, under a Documents
 * folder: modules there load into every session, as the profile does (G30).
 */
const POWERSHELL_ITEMS = [
  'PowerShell\\Microsoft.PowerShell_profile.ps1',
  'PowerShell\\profile.ps1',
  'PowerShell\\Modules',
  'WindowsPowerShell\\Microsoft.PowerShell_profile.ps1',
  'WindowsPowerShell\\profile.ps1',
  'WindowsPowerShell\\Modules',
]

/** Items under the user profile no default may cover (G30), as paths under USERPROFILE. */
const NEVER_UNDER_PROFILE = [
  '.ssh',
  '.gnupg',
  '.git-credentials',
  '.gitconfig',
  '.npmrc',
  '.pypirc',
  '.docker\\config.json',
  '.kube\\config',
  '.aws\\credentials',
  '.aws\\config',
  '.azure\\accessTokens.json',
  '.azure\\msal_token_cache.json',
  '.azure\\msal_token_cache.bin',
  '.azure\\service_principal_entries.json',
  '.netrc',
  '_netrc',
  '.m2\\settings.xml',
  '.gradle\\gradle.properties',
  '.cargo\\credentials.toml',
  '.cargo\\credentials',
  '.cargo\\config.toml',
  '.cargo\\config',
  '.gem\\credentials',
  '.bundle\\config',
  '.android\\adbkey',
  '.android\\adbkey.pub',
  '.android\\debug.keystore',
  '.bazelrc',
  // Folders on PATH: a program left there runs later by name.
  '.cargo\\bin',
  'go\\bin',
  '.bun\\bin',
  '.deno\\bin',
  '.local\\bin',
  '.dotnet\\tools',
  '.ghcup\\bin',
  '.jbang\\bin',
  '.mix\\escripts',
  '.julia\\bin',
  '.julia\\config',
  '.nimble\\bin',
  'scoop\\shims',
  ...POWERSHELL_ITEMS.map(item => `Documents\\${item}`),
]

/** Items under LOCALAPPDATA no default may cover (G30): folders on PATH, and the client's own keys. */
const NEVER_UNDER_LOCAL = [
  'Volta\\bin',
  'pnpm\\pnpm.exe',
  'Microsoft\\dotnet\\dotnet.exe',
  'Microsoft\\WindowsApps',
  'Velloc\\User Data\\custom_browser\\device_key.json',
  'Velloc\\User Data\\Local State',
]

/** Items under APPDATA no default may cover (G30). */
const NEVER_UNDER_ROAMING = [
  'terraform.rc',
  'terraform.d\\credentials.tfrc.json',
  'Composer\\auth.json',
  'Composer\\config.json',
  'NuGet\\NuGet.Config',
  'NuGet\\config',
  'nvm\\nvm.exe',
]

/** Joins a base folder and a relative path with one backslash; `/` becomes `\`. */
function joinPath(base: string, rest: string): string {
  const head = base.replace(/\//g, '\\').replace(/(?<=[^\\:])\\+$/, '')
  if (rest === '') return head
  return head.endsWith('\\') ? head + rest : `${head}\\${rest}`
}

/** Windows drops trailing dots and spaces from a name, so `.ssh.` is `.ssh`. */
function folded(path: string): string[] {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase().split('\\')
      .map(component => component.replace(/[. ]+$/, '') || component)
}

/** `*` within one component, case-insensitive (G18). */
function componentMatches(pattern: string, component: string): boolean {
  if (!pattern.includes('*')) return pattern === component
  const source = pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${source}$`).test(component)
}

/** True when the rule `folder` would allow writing `item` or reaching above it. */
function covers(folder: string, item: string): boolean {
  const rule = folded(folder)
  const target = folded(item)
  if (rule.length > target.length) return false
  return rule.every((pattern, i) => componentMatches(pattern, target[i]!))
}

/** Profile folders no default may lie inside, apart from `KNOWN_HOSTS` (G30). */
const NEVER_INSIDE_PROFILE = ['.ssh', '.gnupg']
const KNOWN_HOSTS = '.ssh\\known_hosts'

/** The folders no default may lie inside in this environment. */
function forbiddenInside(env: (name: string) => string | undefined): { folders: string[]; except: string[] } {
  const folders: string[] = []
  const except: string[] = []
  const profile = profileOf(env)
  if (profile) {
    folders.push(...NEVER_INSIDE_PROFILE.map(item => joinPath(profile, item)))
    except.push(joinPath(profile, KNOWN_HOSTS))
  }
  // What runs at logon, and the system's own folders.
  const roaming = env(R)
  if (roaming) folders.push(joinPath(roaming, 'Microsoft\\Windows\\Start Menu'))
  for (const name of SYSTEM_FOLDERS) {
    const value = env(name)
    if (value) folders.push(joinPath(value, ''))
  }
  return { folders, except }
}

/** Folders of the system no default may cover or lie inside. */
const SYSTEM_FOLDERS = ['SystemRoot', 'windir', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData']

/** USERPROFILE, or HOMEDRIVE and HOMEPATH when it is not published. */
function profileOf(env: (name: string) => string | undefined): string | undefined {
  const profile = env(U)
  if (profile) return profile
  const drive = env('HOMEDRIVE')
  const path = env('HOMEPATH')
  return drive && path ? `${drive}${path}` : undefined
}

/**
 * A folder named only the plain way: no `.` or empty component, no admin
 * share (`C$`) or share on this computer, and, for a relocation, no 8.3 short
 * name (`MAXIMI~1`; Windows itself often sets TEMP that way). Any other
 * spelling of a folder would pass the comparisons here unseen.
 */
function isPlainSpelling(path: string, relocated: boolean): boolean {
  const normalized = path.replace(/\//g, '\\')
  const share = /^\\\\([^\\]+)\\([^\\]+)/.exec(normalized)
  if (share) {
    const host = share[1]!.toLowerCase()
    if (host === 'localhost' || host === '::1' || host.startsWith('127.') || share[2]!.endsWith('$')) return false
  }
  const rest = (share ? normalized.slice(share[0].length) : normalized.slice(2)).replace(/^\\/, '').replace(/\\$/, '')
  if (rest === '') return true
  return rest.split('\\').every(component =>
    component !== '' && component !== '.' && !(relocated && /~\d/.test(component)))
}

/** True when `path` is the same folder as `other`. */
function sameFolder(path: string, other: string): boolean {
  const a = folded(path)
  const b = folded(other)
  return a.length === b.length && a.every((component, i) => component === b[i])
}

/** `\\?\` and `\\.\` name the same folders by another spelling, past the checks here. */
function isDevicePath(path: string): boolean {
  return /^[\\/]{2}[?.][\\/]/.test(path)
}

/** The folders no default may cover in this environment. */
function forbiddenItems(env: (name: string) => string | undefined): string[] {
  const out: string[] = []
  const profile = profileOf(env)
  if (profile) {
    for (const item of NEVER_UNDER_PROFILE) out.push(joinPath(profile, item))
    out.push(joinPath(profile, 'Documents'))
  }
  for (const base of [L, R]) {
    const value = env(base)
    if (value) out.push(joinPath(value, ''))
  }
  const local = env(L)
  if (local) for (const item of NEVER_UNDER_LOCAL) out.push(joinPath(local, item))
  const roaming = env(R)
  if (roaming) for (const item of NEVER_UNDER_ROAMING) out.push(joinPath(roaming, item))
  for (const name of ['NVM_HOME', 'NVM_SYMLINK', 'PNPM_HOME', 'GOBIN']) {
    const value = env(name)
    if (value) out.push(joinPath(value, ''))
  }
  const oneDrive = env('OneDrive')
  if (oneDrive) for (const item of POWERSHELL_ITEMS) out.push(joinPath(oneDrive, `Documents\\${item}`))
  return out
}

/** True for a drive or share root, which no default may be. */
function isRoot(path: string): boolean {
  return /^[A-Za-z]:\\?$/.test(path) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(path)
}

/**
 * Security: true when allowing `folder` would open more than a folder of
 * work: a drive or share root, or a folder that is, or holds, one of the
 * items no default may cover (G30), the Start Menu or a system folder. The
 * user profile and the folders above it hold such items, so they are wide
 * too, and so is any other folder beside the profile, which is someone
 * else's. A folder spelt another way, or any folder while the environment
 * names no profile, counts as wide: the comparisons here could not tell.
 * The escalation ask offers no such folder (G27).
 */
export function isGuardFolderTooWide(folder: string, environment: GuardEnvironment): boolean {
  if (isPosixGuardEnvironment(environment)) return isPosixGuardFolderTooWide(folder, environment)
  if (isRoot(folder) || isDevicePath(folder) || !isPlainSpelling(folder, true)) return true
  const env = readerOf(environment)
  const profile = profileOf(env)
  if (!profile) return true
  const profiles = folded(profile).slice(0, -1)
  const named = folded(folder)
  if (profiles.length > 1 && named.length === profiles.length + 1 && profiles.every((component, i) => component === named[i])) return true
  const kept = [...forbiddenItems(env), ...forbiddenInside(env).folders]
  return kept.some(item => covers(folder, item))
}

function readerOf(environment: GuardEnvironment): (name: string) => string | undefined {
  const byName = new Map<string, string>()
  for (const [name, value] of Object.entries(environment)) {
    if (typeof value === 'string' && value.trim() !== '') byName.set(name.toLowerCase(), value.trim())
  }
  return name => byName.get(name.toLowerCase())
}

function valuesOf(name: string, value: string): string[] {
  const parts = MULTI_PATH.has(name) ? value.split(';') : [value]
  return parts.map(part => part.trim()).filter(part => part !== '')
}

/** Every variable `guardDefaults` reads on Windows: the bases, the relocations and the folders it keeps out. */
export const GUARD_ENVIRONMENT_NAMES: readonly string[] = [...new Set([
  U, L, R, 'TEMP', 'TMP', 'HOMEDRIVE', 'HOMEPATH', 'OneDrive',
  'NVM_HOME', 'NVM_SYMLINK', 'PNPM_HOME', 'GOBIN',
  ...SYSTEM_FOLDERS,
  ...Object.values(TABLE).flatMap(rows => rows.flatMap(row => (row.by ? [row.by] : []))),
])]

export type GuardDefaultsOptions = {
  /** Ecosystems switched off (`shellGuard.defaults.<id>: false`); their folders are left out. */
  off?: ReadonlySet<string>
  /**
   * The variables the shell itself gets, where a relocation is read: a
   * variable of the host process that the shell does not inherit moves
   * nothing. Absent: `environment`.
   */
  relocations?: GuardEnvironment
}

/**
 * The generated default folders for `environment`, in table order, one entry
 * per folder (G28). Unset base variables leave their rows out; a set
 * relocation variable replaces its row's default.
 */
export function guardDefaults(environment: GuardEnvironment, options: GuardDefaultsOptions = {}): GuardDefault[] {
  if (isPosixGuardEnvironment(environment)) return posixGuardDefaults(environment, options)
  const env = readerOf(environment)
  const relocationOf = options.relocations ? readerOf(options.relocations) : env
  const forbidden = forbiddenItems(env)
  const inside = forbiddenInside(env)
  const out: GuardDefault[] = []
  const add = (ecosystem: GuardEcosystem, path: string, relocatedBy?: string) => {
    if (!isGuardRuleForm(path, false) || isRoot(path) || isDevicePath(path) || !isPlainSpelling(path, !!relocatedBy)) return
    if (forbidden.some(item => covers(path, item))) return
    const insideSecret = inside.folders.some(folder => covers(folder, path))
    if (insideSecret && !inside.except.some(item => sameFolder(path, item))) return
    out.push(relocatedBy ? { ecosystem, path, relocatedBy } : { ecosystem, path })
  }
  for (const ecosystem of GUARD_ECOSYSTEMS) {
    if (options.off?.has(ecosystem)) continue
    for (const row of TABLE[ecosystem]) {
      const relocated = row.by ? relocationOf(row.by) : undefined
      if (row.by && relocated !== undefined) {
        for (const value of valuesOf(row.by, relocated)) {
          for (const sub of row.under ?? ['']) add(ecosystem, joinPath(value, sub), row.by)
        }
        continue
      }
      if (!row.at) continue
      const base = env(row.at[0])
      if (base !== undefined) add(ecosystem, joinPath(base, row.at[1]))
    }
  }
  return out
}
