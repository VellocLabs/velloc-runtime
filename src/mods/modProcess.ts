/**
 * `$.process.run` and `$.process.spawn` (F-25): a plugin's command by argv, run
 * through the hosted shell (fixed command line, words in the environment); stdout
 * carries both streams. Timeout 30 s by default, ten minutes at most; 4194304 bytes
 * per stream. Security: no permission prompt; the engine's bounds hold.
 */

import { isAbsoluteRuntimePath } from '../utils/runtimePaths'
import { isShellUnavailableError } from '../lifecycleHooks/hookCommandRunner'
import { toBase64 } from './modBytes'

export const PROCESS_DEFAULT_TIMEOUT_MS = 30_000
export const PROCESS_MAX_TIMEOUT_MS = 10 * 60_000
export const PROCESS_OUTPUT_LIMIT = 4_194_304

export type ModProcessRunInit = {
  cwd?: string
  env?: Record<string, string>
  stdin?: string
  timeoutMs?: number
  /** Taken so a hook above can drop it; core refuses it (`processOptionRefusal`). */
  terminal?: true
  /** Taken so a hook above can add it; core refuses it (`processOptionRefusal`). */
  sandbox?: true
}

/**
 * Why core refuses the call's `terminal` or `sandbox` option, or null. Velloc
 * has no terminal to hand a child and no sandbox to run one in, so either is
 * refused whoever set it, a hook above included (F-25).
 */
export function processOptionRefusal(call: string, init: { terminal?: true; sandbox?: true }): string | null {
  if (init.terminal === true) {
    return `${call}: { terminal: true } is not available: Velloc has no terminal to hand to a child; run it without terminal`
  }
  if (init.sandbox === true) {
    return `${call}: { sandbox: true } is not available: Velloc has no sandbox to run a child in; run it without sandbox`
  }
  return null
}

export type ModProcessRunResult = {
  exitCode: number
  stdout: string
  stderr: string
  isStdoutTruncated?: true
  isStderrTruncated?: true
}

/** What `$.process` needs of the session. */
export type ModProcessHost = {
  /** `signal` abandons the call: it rejects with an AbortError and the
   *  command is killed when the host can kill it. */
  run(argv: readonly string[], init: ModProcessRunInit, signal?: AbortSignal): Promise<ModProcessRunResult>
  /** `run` with the child's stderr in `stderr`. Absent: the host has no
   *  streaming child, and `run` holds both streams in `stdout`. */
  runApart?(argv: readonly string[], init: ModProcessRunInit, signal?: AbortSignal): Promise<ModProcessRunResult>
  /** The child as its pieces, started at the first pull. Absent: the host
   *  has no streaming child (a mock host). */
  spawn?(request: ModProcessSpawnRequest): AsyncIterator<ModProcessSpawnChunk, ModProcessSpawnResult>
  /** A child whose input stays open (`modChildren.ts`); absent as `spawn` is. */
  hold?(request: ModProcessSpawnRequest): HeldHostChild
}

/** The host's one way to run a command: the hosted `Bash` tool with its hook
 *  fields, as `createBashHookCommandRunner` calls it. */
export type HostCommandRunner = (args: {
  command: string
  shell: string
  stdin: string
  env: Record<string, string>
  timeoutMs: number
  /** The absolute folder the shell starts in. */
  cwd?: string
}) => Promise<{ output: string; exitCode: number }>

/** The environment variable that carries `argv[i]` to the shell. */
export const ARGV_ENV_PREFIX = 'VELLOC_MOD_ARG_'
/** The environment variable that carries the child's `cwd`. */
export const CWD_ENV = 'VELLOC_MOD_CWD'

/**
 * How `shell` runs `argv` in `cwd`: a fixed command line with the words in the
 * environment, so no plugin word is on the command line (MSYS bash would halve its
 * backslashes). The exit code is the child's own.
 */
export function shellInvocationOf(
  argv: readonly string[],
  cwd: string | undefined,
  shell: 'bash' | 'powershell',
): { command: string; env: Record<string, string> } {
  const env: Record<string, string> = {}
  const names = argv.map((arg, index) => {
    const name = `${ARGV_ENV_PREFIX}${index}`
    env[name] = arg
    return name
  })
  if (cwd !== undefined) env[CWD_ENV] = cwd
  const all = cwd !== undefined ? [...names, CWD_ENV] : names
  if (shell === 'powershell') {
    // As `cd … &&` and `exec` do: a folder it cannot enter runs nothing, and
    // a command that is not a program (not found, a cmdlet that failed) exits
    // non-zero, where `$LASTEXITCODE` alone would read 0.
    const enter =
      cwd !== undefined
        ? `try { Set-Location -LiteralPath $env:${CWD_ENV} -ErrorAction Stop } ` +
          'catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }; '
        : ''
    const words = names.map(name => `$env:${name}`).join(', ')
    const clear = all.map(name => `Env:${name}`).join(', ')
    return {
      command:
        `${enter}$velloc_argv = @(${words}); Remove-Item ${clear}; ` +
        '$velloc_rest = @($velloc_argv | Select-Object -Skip 1); $global:LASTEXITCODE = $null; ' +
        '& $velloc_argv[0] @velloc_rest; $velloc_ok = $?; ' +
        'if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; if ($velloc_ok) { exit 0 }; exit 1',
      env,
    }
  }
  const enter = cwd !== undefined ? `cd "$${CWD_ENV}" && ` : ''
  const words = names.map(name => `"$${name}"`).join(' ')
  // `exec` so the exit code is the command's own, no shell in between.
  return { command: `${enter}set -- ${words} && unset ${all.join(' ')} && exec "$@"`, env }
}

/** `call` names the call in a refusal: `$.process.run(argv, init)` or
 *  `$.process.spawn(request)`, and `field` where the field sits. */
function checkArgv(argv: unknown, call = '$.process.run(argv, init)'): readonly string[] {
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every(arg => typeof arg === 'string')) {
    throw new TypeError(`${call}: argv must be a non-empty list of strings`)
  }
  if (argv[0] === '') throw new TypeError(`${call}: argv[0] is the executable`)
  return argv
}

function checkInit(init: unknown, field = '$.process.run: init'): ModProcessRunInit {
  if (init === undefined) return {}
  if (typeof init !== 'object' || init === null || Array.isArray(init)) {
    throw new TypeError('$.process.run(argv, init): init must be an object')
  }
  const i = init as Record<string, unknown>
  if (i.cwd !== undefined && (typeof i.cwd !== 'string' || i.cwd === '')) throw new TypeError(`${field}.cwd must be a path`)
  if (i.stdin !== undefined && typeof i.stdin !== 'string') throw new TypeError(`${field}.stdin must be a string`)
  if (i.timeoutMs !== undefined && (typeof i.timeoutMs !== 'number' || !(i.timeoutMs > 0))) {
    throw new TypeError(`${field}.timeoutMs must be a positive number`)
  }
  for (const flag of ['terminal', 'sandbox'] as const) {
    if (i[flag] !== undefined && i[flag] !== true) throw new TypeError(`${field}.${flag} must be true or absent`)
  }
  if (i.env !== undefined) {
    if (typeof i.env !== 'object' || i.env === null || Array.isArray(i.env)) throw new TypeError(`${field}.env must be an object`)
    for (const [name, value] of Object.entries(i.env)) {
      if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new TypeError(`${field}.env.${name} must be a string under a variable name`)
      }
    }
  }
  return {
    ...(i.cwd !== undefined ? { cwd: i.cwd as string } : {}),
    ...(i.env !== undefined ? { env: { ...(i.env as Record<string, string>) } } : {}),
    ...(i.stdin !== undefined ? { stdin: i.stdin as string } : {}),
    ...(i.timeoutMs !== undefined ? { timeoutMs: i.timeoutMs as number } : {}),
    ...(i.terminal === true ? { terminal: true as const } : {}),
    ...(i.sandbox === true ? { sandbox: true as const } : {}),
  }
}

/** The event's `e` from `$.process.run(argv, init)`'s arguments, checked. */
export function processRunInput(args: readonly unknown[]): { argv: readonly string[]; init?: ModProcessRunInit } {
  const argv = checkArgv(args[0])
  const init = checkInit(args[1])
  return { argv: [...argv], ...(args[1] !== undefined ? { init } : {}) }
}

function cut(text: string): { text: string; truncated: boolean } {
  if (text.length <= PROCESS_OUTPUT_LIMIT) return { text, truncated: false }
  return { text: text.slice(0, PROCESS_OUTPUT_LIMIT), truncated: true }
}

/** The folder the host shell starts in: the session's, else the absolute
 *  `cwd` the call names. Neither is refused here, before the host is asked. */
function startFolderOf(sessionCwd: string, requested: string | undefined, call: string): string {
  if (isAbsoluteRuntimePath(sessionCwd)) return sessionCwd
  if (requested !== undefined && isAbsoluteRuntimePath(requested)) return requested
  throw new Error(`${call}: this session has no working folder; pass an absolute cwd`)
}

/** `pending`, or an AbortError the moment `signal` aborts: this route's
 *  command cannot be killed, and runs on to its own timeout. */
function stopWaitingOn<T>(pending: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return pending
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(runAbandoned())
    signal.addEventListener('abort', onAbort, { once: true })
    pending.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function runAbandoned(): Error {
  const error = new Error('$.process.run: the call was abandoned; the command was stopped')
  error.name = 'AbortError'
  return error
}

/**
 * `run`'s answer read off a streaming child: its output in arrival order,
 * merged as the host's runner merges it, cut at the limit. The child is
 * killed when `signal` aborts (AbortError) or `timeoutMs` passes.
 */
async function runToEnd(
  pieces: AsyncIterator<ModProcessSpawnChunk, ModProcessSpawnResult>,
  timeoutMs: number,
  signal: AbortSignal,
  isStderrApart = false,
): Promise<ModProcessRunResult> {
  let stopped: Error | undefined
  const stop = (why: Error): void => {
    stopped ??= why
    void pieces.return?.()
  }
  const onAbort = (): void => stop(runAbandoned())
  const timer = setTimeout(
    () => stop(new Error(`$.process.run: the command did not finish within ${timeoutMs}ms; it was stopped`)),
    timeoutMs,
  )
  signal.addEventListener('abort', onAbort, { once: true })
  let output = ''
  let errors = ''
  let truncated = false
  try {
    for (;;) {
      const step = await pieces.next()
      if (stopped) throw stopped
      if (step.done) {
        return {
          exitCode: step.value.code ?? 1,
          stdout: output,
          stderr: errors,
          ...(truncated ? { isStdoutTruncated: true as const } : {}),
        }
      }
      if (isStderrApart && step.value.stream === 'stderr') {
        errors += step.value.text.slice(0, Math.max(0, PROCESS_OUTPUT_LIMIT - errors.length))
        continue
      }
      const room = PROCESS_OUTPUT_LIMIT - output.length
      if (step.value.text.length > room) truncated = true
      if (room > 0) output += step.value.text.slice(0, room)
    }
  } catch (error) {
    throw stopped ?? error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

/** `$.process` over the host's command runner, and its streaming spawn
 *  when it has one. */
export function hostModProcess(
  runCommand: HostCommandRunner,
  options: { cwd: string; spawnStream?: HostStreamSpawner },
): ModProcessHost {
  const { spawnStream } = options
  const runWith = (isStderrApart: boolean): ModProcessHost['run'] =>
    async (argv, init, signal) => {
      const checked = checkArgv(argv)
      const settings = checkInit(init)
      const timeoutMs = Math.min(settings.timeoutMs ?? PROCESS_DEFAULT_TIMEOUT_MS, PROCESS_MAX_TIMEOUT_MS)
      const cwd = settings.cwd ?? options.cwd
      const startFolder = startFolderOf(options.cwd, settings.cwd, '$.process.run')
      if (signal?.aborted) throw runAbandoned()
      // A call that can be abandoned runs as a child the host can kill.
      if ((signal || isStderrApart) && spawnStream) {
        const request: ModProcessSpawnRequest = {
          argv: [...checked],
          ...(settings.cwd !== undefined ? { cwd: settings.cwd } : {}),
          ...(settings.env !== undefined ? { env: settings.env } : {}),
          ...(settings.stdin !== undefined ? { input: settings.stdin } : {}),
        }
        return runToEnd(hostSpawnPieces(spawnStream, request, options), timeoutMs, signal ?? new AbortController().signal, isStderrApart)
      }
      let lastError: unknown
      for (const shell of ['bash', 'powershell'] as const) {
        try {
          const invocation = shellInvocationOf(checked, cwd, shell)
          const raw = await stopWaitingOn(
            runCommand({
              command: invocation.command,
              shell,
              stdin: settings.stdin ?? '',
              env: { ...settings.env, ...invocation.env },
              timeoutMs,
              cwd: startFolder,
            }),
            signal,
          )
          const stdout = cut(raw.output)
          return {
            exitCode: raw.exitCode,
            stdout: stdout.text,
            // The host merges the streams: everything is in `stdout`.
            stderr: '',
            ...(stdout.truncated ? { isStdoutTruncated: true as const } : {}),
          }
        } catch (error) {
          lastError = error
          if (shell === 'bash' && isShellUnavailableError(error)) continue
          throw error
        }
      }
      throw lastError ?? new Error('$.process.run: no shell is available on the host')
    }
  return {
    ...(spawnStream
      ? {
          spawn: (request: ModProcessSpawnRequest) => hostSpawnPieces(spawnStream, request, options),
          hold: (request: ModProcessSpawnRequest) => holdHostChild(spawnStream, request, options),
          runApart: runWith(true),
        }
      : {}),
    run: runWith(false),
  }
}

// `$.process.spawn`: the host's streaming shell form runs the argv as for `run`;
// output is decoded with one streaming `TextDecoder` per pipe.

/** Unread characters past which the child is killed: the host has no
 *  way to pause a child, so the declaration's "blocks on its next write" is
 *  a bound instead. */
export const PROCESS_SPAWN_UNREAD_LIMIT = 16 * 1_048_576

export type ModProcessSpawnRequest = {
  argv: readonly string[]
  cwd?: string
  env?: Record<string, string>
  input?: string
  /** Taken so a hook above can add it; core refuses it (`processOptionRefusal`). */
  sandbox?: true
}

/** `base64`: a held child's bytes that their text does not spell. */
export type ModProcessSpawnChunk = { stream: 'stdout' | 'stderr'; text: string; base64?: string }

export type ModProcessSpawnResult = { code: number | null; signal: string | null }

/** How the host's streaming child ended. */
export type HostStreamExit = { exitCode: number; signal?: number }

/** A live streaming child of the host's. */
export type HostStreamChild = {
  kill(): Promise<boolean>
  /** Whether the child was still there to take them. Absent on a host that only reads. */
  write?(data: Uint8Array): Promise<boolean>
  closeStdin?(): Promise<boolean>
  /** Stop delivering to the handlers. */
  detach(): void
}

export type HostStreamHandlers = {
  onOutput: (stream: 'stdout' | 'stderr', data: Uint8Array) => void
  onExit: (exit: HostStreamExit) => void
}

/** The host's streaming spawn: `shell.spawn`'s shell form, its output and
 *  exit delivered to the handlers. Rejects when the child cannot start. */
export type HostStreamSpawner = (
  spec: {
    shell: 'bash' | 'powershell'
    command: string
    cwd?: string
    env?: Record<string, string>
    stdinText?: string
    closeStdin: boolean
  },
  handlers: HostStreamHandlers,
) => Promise<HostStreamChild>

/** The event's `e` from `$.process.spawn(request)`'s argument, checked. */
export function processSpawnInput(args: readonly unknown[], call = '$.process.spawn'): ModProcessSpawnRequest {
  const request = args[0]
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new TypeError(`${call}(request): request must be an object { argv, cwd, env, input, sandbox }`)
  }
  const r = request as Record<string, unknown>
  for (const key of Object.keys(r)) {
    if (!['argv', 'cwd', 'env', 'input', 'sandbox'].includes(key)) {
      throw new TypeError(`${call}(request): request takes no field named "${key}"`)
    }
  }
  const argv = [...checkArgv(r.argv, `${call}(request)`)]
  if (r.input !== undefined && typeof r.input !== 'string') throw new TypeError(`${call}: request.input must be a string`)
  const init = checkInit(
    {
      ...(r.cwd !== undefined ? { cwd: r.cwd } : {}),
      ...(r.env !== undefined ? { env: r.env } : {}),
      ...(r.sandbox !== undefined ? { sandbox: r.sandbox } : {}),
    },
    `${call}: request`,
  )
  return {
    argv,
    ...(init.cwd !== undefined ? { cwd: init.cwd } : {}),
    ...(init.env !== undefined ? { env: init.env } : {}),
    ...(r.input !== undefined ? { input: r.input as string } : {}),
    ...(init.sandbox === true ? { sandbox: true as const } : {}),
  }
}

const SIGNAL_NAMES: Record<number, string> = {
  1: 'SIGHUP',
  2: 'SIGINT',
  3: 'SIGQUIT',
  6: 'SIGABRT',
  9: 'SIGKILL',
  13: 'SIGPIPE',
  15: 'SIGTERM',
}

/** `{ code, signal }` from the host's exit: "On Windows a killed child reads
 *  as an exit code, this null." */
export function spawnResultOf(exit: HostStreamExit): ModProcessSpawnResult {
  if (exit.signal !== undefined && exit.signal > 0) {
    return { code: null, signal: SIGNAL_NAMES[exit.signal] ?? `SIG${exit.signal}` }
  }
  return { code: exit.exitCode, signal: null }
}

/** The bytes as base64 when `text`, encoded, is not them. */
function unspelledBytes(text: string, parts: readonly Uint8Array[]): string | undefined {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  const spelled = new TextEncoder().encode(text)
  const isSame = spelled.length === bytes.length && spelled.every((byte, i) => byte === bytes[i])
  return isSame ? undefined : toBase64(bytes)
}

/**
 * The child as an iterator of its pieces returning how it ended. Started at
 * the first `next()` — "rejects its first pull if it cannot start" — and
 * killed by `return()`, which answers at once, a pull in flight included.
 * Pieces of one pipe that wait unread together are read as one.
 */
export function spawnPieces(
  start: (handlers: HostStreamHandlers) => Promise<HostStreamChild>,
  unreadLimit: number = PROCESS_SPAWN_UNREAD_LIMIT,
  /** Keep the bytes a piece's text does not spell, as its `base64`. */
  keepsBytes = false,
): AsyncIterator<ModProcessSpawnChunk, ModProcessSpawnResult> {
  type Step = IteratorResult<ModProcessSpawnChunk, ModProcessSpawnResult>
  type Waiter = { resolve: (step: Step) => void; reject: (error: unknown) => void }
  let state: 'idle' | 'running' | 'ended' | 'closed' = 'idle'
  const queue: Array<{ stream: 'stdout' | 'stderr'; text: string; bytes?: Uint8Array[] }> = []
  let unread = 0
  let exit: ModProcessSpawnResult | undefined
  let failure: Error | undefined
  let waiter: Waiter | undefined
  let child: HostStreamChild | undefined
  const decoders = { stdout: new TextDecoder('utf-8'), stderr: new TextDecoder('utf-8') }
  // What a closed stream answers: done, with no result.
  const closedStep = (): Step => ({ done: true, value: undefined as unknown as ModProcessSpawnResult })

  const push = (stream: 'stdout' | 'stderr', text: string, data?: Uint8Array): void => {
    const bytes = keepsBytes && data && data.length > 0 ? data : undefined
    if ((text === '' && !bytes) || failure) return
    queue.push({ stream, text, ...(bytes ? { bytes: [bytes] } : {}) })
    unread += text.length
    if (unread > unreadLimit) {
      failure = new Error(
        `$.process.spawn: the child wrote more than ${unreadLimit} characters the loop had not read; it was killed`,
      )
      void child?.kill().catch(() => undefined)
    }
  }
  /** The next step, an error to throw, or undefined: wait. */
  const take = (): Step | Error | undefined => {
    if (queue.length > 0) {
      const first = queue.shift()!
      let text = first.text
      const bytes = first.bytes ?? []
      while (queue.length > 0 && queue[0]!.stream === first.stream) {
        const more = queue.shift()!
        text += more.text
        bytes.push(...(more.bytes ?? []))
      }
      unread -= text.length
      const base64 = keepsBytes ? unspelledBytes(text, bytes) : undefined
      return { done: false, value: { stream: first.stream, text, ...(base64 !== undefined ? { base64 } : {}) } }
    }
    if (failure) {
      state = 'ended'
      return failure
    }
    if (exit) {
      state = 'ended'
      return { done: true, value: exit }
    }
    return undefined
  }
  /** Answer the pull in flight, when what it waits for is here. */
  const settle = (): void => {
    if (!waiter) return
    const step = take()
    if (step === undefined) return
    const { resolve, reject } = waiter
    waiter = undefined
    if (step instanceof Error) reject(step)
    else resolve(step)
  }
  const handlers: HostStreamHandlers = {
    onOutput: (stream, data) => {
      if (state === 'closed') return
      push(stream, decoders[stream].decode(data, { stream: true }), data)
      settle()
    },
    onExit: raw => {
      if (state === 'closed') return
      push('stdout', decoders.stdout.decode())
      push('stderr', decoders.stderr.decode())
      exit = spawnResultOf(raw)
      settle()
    },
  }
  const pull = (): Promise<Step> => {
    if (state === 'closed') return Promise.resolve(closedStep())
    if (waiter) return Promise.reject(new Error('$.process.spawn: one pull at a time'))
    const step = take()
    if (step instanceof Error) return Promise.reject(step)
    if (step !== undefined) return Promise.resolve(step)
    if (state === 'ended') return Promise.resolve({ done: true, value: exit! })
    return new Promise<Step>((resolve, reject) => {
      waiter = { resolve, reject }
    })
  }
  const iterator: AsyncIterator<ModProcessSpawnChunk, ModProcessSpawnResult> = {
    next: () => {
      if (state !== 'idle') return pull()
      state = 'running'
      return start(handlers).then(started => {
        if ((state as string) === 'closed') {
          // Closed while it started: it never runs on.
          started.detach()
          void started.kill().catch(() => undefined)
          return closedStep()
        }
        child = started
        if (failure) void started.kill().catch(() => undefined)
        return pull()
      })
    },
    return: async () => {
      if (state === 'closed') return closedStep()
      const running = state === 'running'
      state = 'closed'
      queue.length = 0
      const pending = waiter
      waiter = undefined
      pending?.resolve(closedStep())
      if (child) {
        child.detach()
        if (running && !exit) void child.kill().catch(() => undefined)
      }
      return closedStep()
    },
  }
  return iterator
}

/** Start the request's child on the host: bash, or PowerShell when the host
 *  has no bash, as `run`. `call` names the noun in a refusal. */
async function startHostChild(
  spawnStream: HostStreamSpawner,
  request: ModProcessSpawnRequest,
  options: { cwd: string },
  handlers: HostStreamHandlers,
  call: '$.process.spawn' | '$.process.open',
): Promise<HostStreamChild> {
  const startFolder = startFolderOf(options.cwd, request.cwd, call)
  let lastError: unknown
  for (const shell of ['bash', 'powershell'] as const) {
    const invocation = shellInvocationOf(request.argv, request.cwd, shell)
    const env = { ...request.env, ...invocation.env }
    // The host expands a `{{secret:NAME}}` in a `shell.spawn` env value
    // (the secrets stored for MCP servers): a plugin's word never does.
    const placeholder = Object.keys(env).find(name => env[name]!.includes('{{secret:'))
    if (placeholder !== undefined) {
      const where = placeholder in invocation.env ? 'an argument' : `env.${placeholder}`
      throw new TypeError(`${call}: ${where} holds "{{secret:", which a mod cannot pass`)
    }
    try {
      return await spawnStream(
        {
          shell,
          command: invocation.command,
          // The shell starts in the session's directory: a relative `cwd`
          // is the session's.
          cwd: startFolder,
          env,
          ...(request.input !== undefined ? { stdinText: request.input } : {}),
          closeStdin: call === '$.process.spawn',
        },
        handlers,
      )
    } catch (error) {
      lastError = error
      if (shell === 'bash' && isShellUnavailableError(error)) continue
      throw error
    }
  }
  throw lastError ?? new Error(`${call}: no shell is available on the host`)
}

/** `$.process.spawn`'s core over the host's streaming spawn. */
export function hostSpawnPieces(
  spawnStream: HostStreamSpawner,
  request: ModProcessSpawnRequest,
  options: { cwd: string },
): AsyncIterator<ModProcessSpawnChunk, ModProcessSpawnResult> {
  return spawnPieces(handlers => startHostChild(spawnStream, request, options, handlers, '$.process.spawn'))
}

/** A child of the host's with its input left open. */
export type HeldHostChild = {
  /** Its output; the first pull starts it, `return()` kills it. */
  readonly pieces: AsyncIterator<ModProcessSpawnChunk, ModProcessSpawnResult>
  /** Resolves once it runs; never, where it could not start. */
  readonly started: Promise<void>
  /** Each answers false once the child is gone. */
  write(data: Uint8Array): Promise<boolean>
  closeStdin(): Promise<boolean>
  kill(): Promise<boolean>
  /** Whether `base64` came up with that `text`, neither changed since. */
  isPieceOf(text: string, base64: string): boolean
}

/** `$.process.open`'s child over the host's streaming spawn. */
export function holdHostChild(
  spawnStream: HostStreamSpawner,
  request: ModProcessSpawnRequest,
  options: { cwd: string },
): HeldHostChild {
  let child: HostStreamChild | undefined
  let hasExited = false
  let isUp!: () => void
  const started = new Promise<void>(resolve => {
    isUp = resolve
  })
  /** The piece last handed up with bytes its text does not spell. */
  let handed: { text: string; base64: string } | undefined
  const pieces = spawnPieces(
    async handlers => {
      const running = await startHostChild(
        spawnStream,
        request,
        options,
        {
          onOutput: handlers.onOutput,
          onExit: exit => {
            hasExited = true
            handlers.onExit(exit)
          },
        },
        '$.process.open',
      )
      if (!running.write || !running.closeStdin) {
        running.detach()
        void running.kill().catch(() => undefined)
        throw Object.assign(new Error("$.process.open is not available: this host cannot write to a child's input"), { name: 'NotSupportedError' })
      }
      child = running
      isUp()
      return running
    },
    PROCESS_SPAWN_UNREAD_LIMIT,
    true,
  )
  const whileUp = async (act: (child: HostStreamChild) => Promise<boolean>): Promise<boolean> => child !== undefined && !hasExited && act(child)
  return {
    pieces: {
      next: async () => {
        const step = await pieces.next()
        if (!step.done && step.value.base64 !== undefined) handed = { text: step.value.text, base64: step.value.base64 }
        return step
      },
      return: () => pieces.return!(),
    },
    started,
    write: data => whileUp(running => running.write!(data)),
    closeStdin: () => whileUp(running => running.closeStdin!()),
    kill: () => whileUp(running => running.kill()),
    isPieceOf: (text, base64) => handed !== undefined && handed.text === text && handed.base64 === base64,
  }
}
