/**
 * Contract: the write guard's generated default folders on a POSIX host (F-45
 * G28-G30): the counterpart of the Windows table in `guardDefaults`, which
 * picks one of the two by `isPosixGuardEnvironment`. Pure: no filesystem or
 * host call.
 * Security: a rule opens everything below its folder, with no exception
 * inside it. So a folder that also holds a credential, a file a shell or the
 * desktop runs at sign-in, or a program on PATH is listed by sub-folder.
 */
import type { GuardDefault, GuardDefaultsOptions, GuardEcosystem, GuardEnvironment } from './guardDefaults'
import { isGuardRuleForm } from './guardRuleForm'

type Row = {
  /** The default: `~/...` below HOME, or an absolute path. Absent: listed only when `by` is set. */
  at?: string
  /** The variable whose folder replaces the default when it is set. */
  by?: string
  /** With `by`: only these folders under its value are allowed; absent = the value itself. */
  under?: readonly string[]
}

/** Variables that hold several folders separated by `:`. */
const MULTI_PATH = new Set(['GOPATH', 'CONDA_PKGS_DIRS', 'CONDA_ENVS_PATH', 'JULIA_DEPOT_PATH', 'R_LIBS_USER', 'NLTK_DATA'])

/** Each folder of a tool home that also holds what must stay out. */
function homeRows(home: string, folders: readonly string[], by?: string): Row[] {
  return folders.map((folder): Row => (by ? { at: `${home}/${folder}`, by, under: [folder] } : { at: `${home}/${folder}` }))
}

const gradleRows = homeRows('~/.gradle',
  ['caches', 'wrapper', 'daemon', 'native', 'jdks', 'notifications', '.tmp', 'kotlin-profile'], 'GRADLE_USER_HOME')
const ANDROID_FOLDERS = ['avd', 'cache', 'build-cache', 'breakpad']
const CONDA_FOLDERS = ['pkgs', 'envs']

/**
 * The relocation variables the host hands every shell from its own
 * environment, set by the call or not.
 */
const INHERITED = ['TMPDIR', 'TEMP', 'TMP'] as const

const TABLE: Readonly<Record<GuardEcosystem, readonly Row[]>> = {
  temp: [{ at: '/tmp' }, { at: '/var/tmp' }, ...INHERITED.map(by => ({ by }))],
  generic: [
    { at: '~/.cache', by: 'XDG_CACHE_HOME' },
    { at: '~/.local/state', by: 'XDG_STATE_HOME' },
  ],
  node: [
    { at: '~/.npm', by: 'npm_config_cache' },
    { at: '~/.node-gyp' },
    { at: '~/.yarn/berry' },
    { by: 'YARN_CACHE_FOLDER' },
    { at: '~/.pnpm-store' },
    { at: '~/.local/share/pnpm/store', by: 'PNPM_STORE_PATH' },
    ...homeRows('~/.bun', ['install/cache'], 'BUN_INSTALL'),
    { by: 'DENO_DIR' },
    { by: 'ELECTRON_CACHE' },
    { by: 'PLAYWRIGHT_BROWSERS_PATH' },
    { by: 'CYPRESS_CACHE_FOLDER' },
    { by: 'PUPPETEER_CACHE_DIR' },
    ...homeRows('~/.nvm', ['.cache'], 'NVM_DIR'),
    ...homeRows('~/.volta', ['cache', 'tmp', 'log', 'tools'], 'VOLTA_HOME'),
    { by: 'COREPACK_HOME' },
    { at: '~/.node_repl_history' },
  ],
  python: [
    { by: 'PIP_CACHE_DIR' },
    { by: 'UV_CACHE_DIR' },
    { at: '~/.local/share/uv' },
    { by: 'UV_TOOL_DIR' },
    { by: 'UV_PYTHON_INSTALL_DIR' },
    { by: 'POETRY_CACHE_DIR' },
    { at: '~/.local/share/pypoetry' },
    { at: '~/.local/share/pdm' },
    { at: '~/.local/share/hatch' },
    { at: '~/.local/share/virtualenv' },
    { at: '~/.local/share/virtualenvs' },
    { at: '~/.local/share/pipx', by: 'PIPX_HOME' },
    { at: '~/.conda' },
    { by: 'CONDA_PKGS_DIRS' },
    { at: '~/.ipython' },
    { at: '~/.jupyter' },
    { at: '~/.local/share/jupyter', by: 'JUPYTER_DATA_DIR' },
    { by: 'HF_HOME' },
    { by: 'TORCH_HOME' },
    { at: '~/.keras' },
    { by: 'MPLCONFIGDIR' },
    { by: 'RUFF_CACHE_DIR' },
    ...homeRows('~/miniconda3', CONDA_FOLDERS),
    ...homeRows('~/anaconda3', CONDA_FOLDERS),
    ...homeRows('~/miniforge3', CONDA_FOLDERS),
    { by: 'MAMBA_ROOT_PREFIX', under: CONDA_FOLDERS },
    { by: 'CONDA_ENVS_PATH' },
    { at: '~/.virtualenvs', by: 'WORKON_HOME' },
    ...homeRows('~/.pyenv', ['versions', 'cache'], 'PYENV_ROOT'),
    { by: 'MODELSCOPE_CACHE' },
    { at: '~/nltk_data', by: 'NLTK_DATA' },
    { at: '~/.python_history' },
  ],
  jvm: [
    ...homeRows('~/.m2', ['repository', 'wrapper'], 'MAVEN_USER_HOME'),
    ...gradleRows,
    { at: '~/.ivy2' },
    { at: '~/.sbt' },
    { by: 'COURSIER_CACHE' },
    { at: '~/.kotlin' },
    { at: '~/.konan', by: 'KONAN_DATA_DIR' },
    { at: '~/.java/.userPrefs' },
    { at: '~/.groovy' },
    ...homeRows('~/.jbang', ['cache'], 'JBANG_DIR'),
    ...homeRows('~/.sdkman', ['archives', 'tmp', 'var'], 'SDKMAN_DIR'),
  ],
  android: [
    ...homeRows('~/.android', ANDROID_FOLDERS, 'ANDROID_USER_HOME'),
    { by: 'ANDROID_SDK_HOME', under: ANDROID_FOLDERS.map(folder => `.android/${folder}`) },
    ...gradleRows,
    { at: '~/Android/Sdk', by: 'ANDROID_HOME' },
    { by: 'ANDROID_SDK_ROOT' },
    { by: 'ANDROID_AVD_HOME' },
    { by: 'ANDROID_EMULATOR_HOME' },
    { at: '~/.emulator_console_auth_token' },
    { at: '~/.skiko' },
  ],
  flutter: [
    ...homeRows('~/.pub-cache', ['hosted', 'hosted-hashes', 'git', 'global_packages', '_temp', 'log', 'active_roots'], 'PUB_CACHE'),
    { at: '~/.dart-tool' },
    { at: '~/.dart' },
    { at: '~/.dartServer' },
    { at: '~/.flutter-devtools' },
    { at: '~/.flutter' },
    { by: 'FLUTTER_ROOT', under: ['bin/cache'] },
  ],
  dotnet: [
    { at: '~/.nuget/packages', by: 'NUGET_PACKAGES' },
    { at: '~/.local/share/NuGet' },
    { by: 'NUGET_HTTP_CACHE_PATH' },
    ...['TelemetryStorageService', 'toolResolverCache', 'sdk-vulnerability-cache', 'sdk-advertising',
      '*.dotnetFirstUseSentinel', '*.aspNetCertificateSentinel', '*.toolpath.sentinel', '.workloadAdvertisingManifestSentinel*',
    ].map((folder): Row => ({ at: `~/.dotnet/${folder}`, by: 'DOTNET_CLI_HOME', under: [`.dotnet/${folder}`] })),
    { at: '~/.templateengine' },
  ],
  rust: [
    ...homeRows('~/.cargo', ['registry', 'git', '.package-cache', '.package-cache-mutate', '.global-cache'], 'CARGO_HOME'),
    { at: '~/.rustup', by: 'RUSTUP_HOME' },
    { by: 'CARGO_TARGET_DIR' },
  ],
  go: [
    { at: '~/go/pkg', by: 'GOPATH', under: ['pkg'] },
    { by: 'GOMODCACHE' },
    { by: 'GOCACHE' },
    { at: '~/.config/go', by: 'GOENV' },
  ],
  ruby: [
    { at: '~/.gem/specs' },
    { by: 'GEM_HOME' },
    { at: '~/.gem/ruby' },
    { at: '~/.local/share/gem/ruby' },
    ...homeRows('~/.bundle', ['cache'], 'BUNDLE_USER_HOME'),
    { by: 'BUNDLE_PATH' },
    ...homeRows('~/.rbenv', ['versions', 'cache'], 'RBENV_ROOT'),
  ],
  php: [
    { by: 'COMPOSER_CACHE_DIR' },
    ...homeRows('~/.config/composer', ['vendor'], 'COMPOSER_HOME'),
  ],
  functional: [
    ...homeRows('~/.cabal', ['packages', 'store', 'logs'], 'CABAL_DIR'),
    { at: '~/.local/share/cabal' },
    ...homeRows('~/.stack', ['pantry', 'snapshots', 'programs', 'setup-exe-cache', 'setup-exe-src', 'global-project'], 'STACK_ROOT'),
    ...['cache', 'tmp', 'logs', 'db', 'ghc'].map((folder): Row => (
      { at: `~/.ghcup/${folder}`, by: 'GHCUP_INSTALL_BASE_PREFIX', under: [`.ghcup/${folder}`] })),
    ...homeRows('~/.opam', ['download-cache', 'repo', 'log'], 'OPAMROOT'),
    ...homeRows('~/.mix', ['archives', 'elixir'], 'MIX_HOME'),
    ...homeRows('~/.hex', ['packages', 'cache.ets'], 'HEX_HOME'),
    { at: '~/.swiftpm/cache' },
  ],
  cpp: [
    { by: 'VCPKG_DEFAULT_BINARY_CACHE' },
    { by: 'VCPKG_ROOT', under: ['downloads', 'buildtrees', 'packages'] },
    ...homeRows('~/.conan2', ['p', 'profiles', 'version.txt', '.conan.db'], 'CONAN_HOME'),
    { at: '~/.ccache', by: 'CCACHE_DIR' },
    { by: 'SCCACHE_DIR' },
    ...homeRows('~/.platformio', ['packages', 'platforms', 'lib', '.cache', 'appstate.json'], 'PLATFORMIO_CORE_DIR'),
  ],
  buildSystems: [
    { by: 'BAZELISK_HOME' },
    { at: '~/.buckd' },
    { at: '~/.nx' },
    { by: 'NX_CACHE_DIRECTORY' },
    { at: '~/.turbo' },
    { by: 'TURBO_CACHE_DIR' },
  ],
  otherLanguages: [
    { by: 'ZIG_GLOBAL_CACHE_DIR' },
    ...homeRows('~/.julia',
      ['packages', 'artifacts', 'compiled', 'registries', 'scratchspaces', 'logs', 'clones', 'environments'], 'JULIA_DEPOT_PATH'),
    { at: '~/R', by: 'R_LIBS_USER' },
    ...homeRows('~/.nimble', ['pkgs2', 'pkgs', 'packages_official.json'], 'NIMBLE_DIR'),
  ],
  toolManagers: [
    ...homeRows('~/.local/share/mise', ['downloads', 'installs'], 'MISE_DATA_DIR'),
    ...homeRows('~/.asdf', ['downloads', 'installs', 'tmp'], 'ASDF_DATA_DIR'),
  ],
  localAi: [
    { at: '~/.ollama' },
    { by: 'OLLAMA_MODELS' },
    { at: '~/.lmstudio/models' },
  ],
  shellsVcs: [
    { at: '~/.bash_history', by: 'HISTFILE' },
    { at: '~/.zsh_history' },
    { at: '~/.lesshst' },
    { at: '~/.viminfo' },
    { at: '~/.git-lfs' },
    { at: '~/.ssh/known_hosts' },
  ],
  cloud: [
    ...homeRows('~/.docker', ['buildx', 'contexts', 'scan']),
    { at: '~/.kube/cache', by: 'KUBECACHEDIR' },
    { at: '~/.terraform.d/plugin-cache', by: 'TF_PLUGIN_CACHE_DIR' },
    ...homeRows('~/.terraform.d', ['plugins', 'checkpoint_cache', 'checkpoint_signature']),
    { at: '~/.local/share/helm' },
    { by: 'HELM_CACHE_HOME' },
    { at: '~/.aws/cli/cache' },
    { at: '~/.aws/sso/cache' },
    { at: '~/.azure/logs' },
    { at: '~/.azure/commands' },
    { at: '~/.config/gcloud/logs' },
  ],
  // Its cache is below `~/.cache`; the row keeps the group's switch in use.
  typescript: [{ at: '~/.cache/typescript' }],
}

/** Items below HOME no default may be, lie above or hold (G30). */
const NEVER_BELOW_HOME = [
  // Credentials and tool configuration with secrets.
  '.ssh', '.gnupg', '.git-credentials', '.gitconfig', '.config/git', '.npmrc', '.pypirc', '.netrc', '.docker/config.json',
  '.kube/config', '.aws/credentials', '.aws/config', '.azure/accessTokens.json', '.azure/msal_token_cache.json',
  '.azure/service_principal_entries.json', '.m2/settings.xml', '.gradle/gradle.properties', '.gradle/init.d',
  '.cargo/credentials.toml', '.cargo/credentials', '.cargo/config.toml', '.cargo/config', '.gem/credentials', '.bundle/config',
  '.android/adbkey', '.android/adbkey.pub', '.android/debug.keystore', '.terraformrc', '.terraform.d/credentials.tfrc.json',
  '.config/composer/auth.json', '.config/composer/config.json', '.config/gcloud/credentials.db', '.config/gh', '.bazelrc',
  '.local/share/keyrings', '.pki', '.mozilla', '.config/chromium', '.config/google-chrome', '.velloc/settings.json',
  '.config/velloc/custom_browser/device_key.json', '.config/velloc/Local State',
  // Read by a shell when it starts.
  '.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.bash_aliases', '.profile', '.zshrc', '.zshenv', '.zprofile',
  '.zlogin', '.config/fish', '.config/environment.d', '.pam_environment', '.xprofile', '.xsessionrc', '.nvm/nvm.sh',
  '.sdkman/bin', '.cargo/env', '.opam/opam-init', '.asdf/asdf.sh',
  // Run by the desktop or the service manager.
  '.config/autostart', '.config/systemd', '.local/share/systemd', '.local/share/applications', '.local/share/dbus-1',
  '.local/share/gnome-shell',
  // Folders on PATH: a program left there runs later by name.
  'bin', '.local/bin', '.cargo/bin', 'go/bin', '.bun/bin', '.deno/bin', '.dotnet/tools', '.ghcup/bin', '.jbang/bin',
  '.mix/escripts', '.julia/bin', '.julia/config', '.nimble/bin', '.pub-cache/bin', '.volta/bin', '.pyenv/shims', '.pyenv/bin',
  '.rbenv/shims', '.rbenv/bin', '.asdf/shims', '.local/share/mise/shims', '.local/share/pnpm/pnpm', '.opam/default/bin',
  '.platformio/penv', '.nvm/versions', 'miniconda3/bin', 'anaconda3/bin', 'miniforge3/bin',
]

/** Folders below HOME no default may lie inside, apart from `KNOWN_HOSTS`. */
const NEVER_INSIDE_HOME = ['.ssh', '.gnupg', '.config/autostart', '.config/systemd', '.config/fish', '.local/share/keyrings', '.local/bin']
const KNOWN_HOSTS = '.ssh/known_hosts'

/** Folders of the system no default may lie inside. */
const SYSTEM_FOLDERS = [
  'bin', 'boot', 'dev', 'etc', 'lib', 'lib32', 'lib64', 'libx32', 'proc', 'root', 'run', 'sbin', 'snap', 'sys', 'usr',
  'var/lib', 'var/run', 'var/spool', 'var/cache', 'var/log',
]

/** The variables that name a folder on PATH, kept out like the ones above. */
const PATH_FOLDER_VARIABLES = ['GOBIN', 'PNPM_HOME']

type Reader = (name: string) => string | undefined

function readerOf(environment: GuardEnvironment): Reader {
  return name => environment[name]?.trim() || undefined
}

/** Every variable `posixGuardDefaults` reads. */
export const POSIX_GUARD_ENVIRONMENT_NAMES: readonly string[] = [...new Set([
  'HOME', ...PATH_FOLDER_VARIABLES,
  ...Object.values(TABLE).flatMap(rows => rows.flatMap(row => (row.by ? [row.by] : []))),
])]

const componentsOf = (path: string) => path.split('/').filter(component => component !== '')

function componentMatches(pattern: string, component: string): boolean {
  if (!pattern.includes('*')) return pattern === component
  const source = pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${source}$`).test(component)
}

/** True when the rule `folder` would allow writing `item` or reaching above it. */
function covers(folder: string, item: string): boolean {
  const rule = componentsOf(folder)
  const target = componentsOf(item)
  return rule.length <= target.length && rule.every((pattern, i) => componentMatches(pattern, target[i]!))
}

/** No `.` or empty component: another spelling would pass the comparisons here unseen. */
function isPlainSpelling(path: string): boolean {
  return path.replace(/^\//, '').replace(/\/$/, '').split('/').every(component => component !== '' && component !== '.')
}

/**
 * A folder that stands for a whole tree of someone's: a folder of the root
 * other than the temporary one, a mounted drive, or a home folder.
 */
function isTreeRoot(path: string): boolean {
  const [first, ...rest] = componentsOf(path)
  if (first === undefined) return true
  if (rest.length === 0) return first !== 'tmp'
  if (first === 'home' || first === 'mnt') return rest.length === 1
  return first === 'media' && rest.length <= 2
}

/** True when a rule for `path` opens or lies in what no rule may reach here. */
function reachesKept(path: string, home: string, env: Reader): boolean {
  if (NEVER_BELOW_HOME.some(item => covers(path, `${home}/${item}`))) return true
  if (PATH_FOLDER_VARIABLES.some(name => { const value = env(name); return value !== undefined && covers(path, value) })) return true
  // The administrator's home is a system folder to everyone else.
  const systemFolders = SYSTEM_FOLDERS.map(folder => `/${folder}`).filter(folder => folder !== home)
  if (systemFolders.some(folder => covers(folder, path) || covers(path, folder))) return true
  const inside = NEVER_INSIDE_HOME.some(folder => covers(`${home}/${folder}`, path))
  return inside && componentsOf(path).join('/') !== componentsOf(`${home}/${KNOWN_HOSTS}`).join('/')
}

function homeOf(env: Reader): string | undefined {
  const home = env('HOME')
  return home?.startsWith('/') ? home.replace(/\/+$/, '') || undefined : undefined
}

/** The counterpart of `isGuardFolderTooWide` (G27). */
export function isPosixGuardFolderTooWide(folder: string, environment: GuardEnvironment): boolean {
  const env = readerOf(environment)
  const home = homeOf(env)
  if (!home || !folder.startsWith('/') || !isPlainSpelling(folder)) return true
  return isTreeRoot(folder) || reachesKept(folder, home, env)
}

/** The counterpart of `guardDefaults`; no HOME gives no folders. */
export function posixGuardDefaults(environment: GuardEnvironment, options: GuardDefaultsOptions = {}): GuardDefault[] {
  const env = readerOf(environment)
  const shell = options.relocations ? readerOf(options.relocations) : env
  const relocationOf: Reader = name => shell(name) ?? (INHERITED.some(item => item === name) ? env(name) : undefined)
  const home = homeOf(env)
  if (!home) return []
  const out: GuardDefault[] = []
  const add = (ecosystem: GuardEcosystem, path: string, relocatedBy?: string) => {
    if (!isGuardRuleForm(path, true) || !isPlainSpelling(path) || isTreeRoot(path) || reachesKept(path, home, env)) return
    out.push(relocatedBy ? { ecosystem, path, relocatedBy } : { ecosystem, path })
  }
  for (const [ecosystem, rows] of Object.entries(TABLE) as Array<[GuardEcosystem, readonly Row[]]>) {
    if (options.off?.has(ecosystem)) continue
    for (const { at, by, under } of rows) {
      const relocated = by ? relocationOf(by) : undefined
      if (by && relocated !== undefined) {
        for (const value of MULTI_PATH.has(by) ? relocated.split(':') : [relocated]) {
          const base = value.trim().replace(/\/+$/, '')
          if (base === '') continue
          for (const sub of under ?? ['']) add(ecosystem, sub ? `${base}/${sub}` : base, by)
        }
      } else if (at) {
        add(ecosystem, at.replace(/^~/, home))
      }
    }
  }
  return out
}
