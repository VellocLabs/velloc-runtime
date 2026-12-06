/**
 * `session.load` and `$.session.load`, `$.session.info` / `.machine` / `.redact` / `.waitUntil`, the usage's
 * `promptCache`, `$.process.hookEnv` and the refused `terminal` / `sandbox` options (F-25). The engine's half of a
 * clear and a rewind is `query-engine-mods.test.ts`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import type { ModNounHost } from '../mods/modNouns'
import type { StoredRow } from '../mods/sessionAppendEvent'
import {
  keptMessagesOf,
  pinnedLoadInput,
  rewindPlanOf,
  sessionLoadArgsOf,
  sessionLoadFormOf,
  type SessionLoadInput,
  type SessionLoadResult,
} from '../mods/sessionLoadEvent'
import {
  HOOK_ENV,
  hardwareOf,
  hookEnvOf,
  promptCacheOf,
  redactText,
  releaseOf,
  sessionInfoOf,
  sessionRedactArgsOf,
  sysnameOf,
  toolsOnPath,
} from '../mods/sessionFacts'
import {
  SESSION_LOAD_REFUSALS,
  handledMessageRows,
  measureChangedUnits,
  sessionMessagesArgsOf,
  sessionUsageOf,
  type ModConversationHost,
} from '../mods/sessionNouns'
import { processOptionRefusal, processRunInput, processSpawnInput } from '../mods/modProcess'
import { forkThroughSessionLoad } from '../browser/worker/forkSessionLoad'
import {
  linkModChild,
  modSlotFor,
  modSlotOwnFor,
  registerModSlot,
  resetModSlotRegistryForTests,
  type ModSlot,
} from '../mods/modSlotRegistry'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

const ROWS: StoredRow[] = [
  { type: 'user', uuid: 'u1', message: { role: 'user', content: 'Read the file.' } },
  {
    type: 'assistant',
    uuid: 'a1',
    message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'Read', args: { path: 'a' } }] },
  },
  { type: 'user', uuid: 'r1', message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 't1', result: 'hello' }] } },
  { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [{ type: 'text', text: 'It says hello.' }] } },
]

describe('the arguments and the forms', () => {
  it('{ id } resumes, { messages: [] } clears, { messages } branches, both rewind; a wrong shape is refused by name', () => {
    expect(sessionLoadFormOf(sessionLoadArgsOf({ id: 's2' }))).toBe('resume')
    expect(sessionLoadFormOf(sessionLoadArgsOf({ messages: [] }))).toBe('clear')
    expect(sessionLoadFormOf(sessionLoadArgsOf({ messages: [{ role: 'user', text: 'go' }] }))).toBe('branch')
    expect(sessionLoadFormOf(sessionLoadArgsOf({ id: 's', messages: [{ role: 'user', handle: 'h0:u1' }] }))).toBe('rewind')
    expect(() => sessionLoadArgsOf({})).toThrow('give id, messages or both')
    expect(() => sessionLoadArgsOf({ id: '' })).toThrow('id must be a non-empty string')
    expect(() => sessionLoadArgsOf({ messages: [{ role: 'system', text: 'x' }] })).toThrow('messages[0].role')
  })

  it('a hook reads a kept row by role and handle alone; a note whole', () => {
    expect(
      pinnedLoadInput({ id: 's', messages: [{ role: 'user', text: 'Read the file.', toolUses: [], handle: 'h0:u1' }, { role: 'user', text: 'Plan B.', toolUses: [] }] }),
    ).toEqual({ id: 's', messages: [{ role: 'user', handle: 'h0:u1' }, { role: 'user', text: 'Plan B.', toolUses: [] }] })
  })

  it('a read by id answers the running session’s rows with their handles, uncut; another id is denied', () => {
    expect(sessionMessagesArgsOf({ id: 's' })).toEqual({ id: 's' })
    expect(() => sessionMessagesArgsOf({ id: 's', as: 'api' })).toThrow('id reads rows by handle')
    expect(handledMessageRows(ROWS).map(row => row.handle)).toEqual(['h0:u1', 'h1:a1', 'h2:r1', 'h3:a2'])
    expect(keptMessagesOf(ROWS.slice(0, 2))).toEqual([
      { role: 'user', handle: 'h0:u1' },
      { role: 'assistant', handle: 'h1:a1' },
    ])
  })
})

describe('a rewind’s plan', () => {
  const kept = handledMessageRows(ROWS)

  it('keeps the first rows by handle, up to and with the last one kept, then the notes', () => {
    expect(rewindPlanOf(ROWS, [...kept.slice(0, 3), { role: 'user', text: 'Plan B.', toolUses: [] }])).toEqual({
      keep: ROWS.slice(0, 3),
      notes: ['Plan B.'],
    })
  })

  it('refuses rows it cannot bind whole: out of order, none kept, a call without its result, a note before a kept row', () => {
    expect(rewindPlanOf(ROWS, [kept[1]!])).toMatchObject({ refused: expect.stringContaining('hand the first rows back in order') })
    expect(rewindPlanOf(ROWS, [{ role: 'user', text: 'only a note', toolUses: [] }])).toMatchObject({
      refused: expect.stringContaining('keeps one row at least'),
    })
    expect(rewindPlanOf(ROWS, kept.slice(0, 2))).toEqual({ refused: 'the cut keeps tool call t1 without its result' })
    expect(rewindPlanOf(ROWS, [kept[0]!, { role: 'user', text: 'n', toolUses: [] }, kept[1]!])).toMatchObject({
      refused: expect.stringContaining('a handle after a note'),
    })
  })
})

describe('the calls through the runtime', () => {
  let uniq = 0
  function world(modules: Record<string, string>, host: Partial<ModNounHost> = {}) {
    const reports: string[] = []
    const refs: ModModuleRef[] = Object.keys(modules).map(plugin => ({ plugin, path: `/plugins/${plugin}/hooks/register.js` }))
    const runtime = new ModRuntime({
      modules: refs,
      readModule: async path => `${modules[path.split('/')[2]!]}\n// load ${++uniq}`,
      openWorker: async (): Promise<ModWorkerHandle> => {
        const channel = new MessageChannel()
        open.push(channel.port1, channel.port2)
        installModWorkerHost(channel.port2)
        let settle!: (closed: { reason: 'closed' | 'crashed' }) => void
        const closed = new Promise<{ reason: 'closed' | 'crashed' }>(resolve => {
          settle = resolve
        })
        return { port: channel.port1, closed, close: () => settle({ reason: 'closed' }) }
      },
      session: { id: () => 's', cwd: () => '/work/project', ...host },
      report: line => reports.push(line),
    })
    runtimes.push(runtime)
    return { runtime, reports }
  }

  const logsOf = (reports: string[], plugin: string) =>
    reports.filter(r => r.startsWith(`${plugin}: {`)).map(r => JSON.parse(r.slice(r.indexOf('{'))) as Record<string, unknown>)

  /** The engine's half of `$.session.load`: the clear and the rewind over the runtime's `sessionLoad`, the other
   *  forms refused as the engine refuses them. */
  function engineHalf() {
    let runtime!: ModRuntime
    const swaps: SessionLoadInput[] = []
    const conversation: Pick<ModConversationHost, 'load'> = {
      load: async (args, raise) => {
        const form = sessionLoadFormOf(args)
        if (form === 'resume' || form === 'branch') {
          const error = new Error(SESSION_LOAD_REFUSALS[form])
          error.name = 'NotSupportedError'
          throw error
        }
        return runtime.sessionLoad(
          args,
          async (): Promise<SessionLoadResult> => {
            swaps.push(args)
            return { id: 's' }
          },
          raise.signal,
          raise.context,
        )
      },
    }
    return {
      conversation: conversation as ModConversationHost,
      swaps,
      bind: (r: ModRuntime) => {
        runtime = r
      },
    }
  }

  it("a { skip } hook stops a plugin's clear and rewind; the caller's own hook is not raised; next(e) resolves { id }", async () => {
    const half = engineHalf()
    const { runtime, reports } = world(
      {
        caller: `
          export function register(on) {
            on('session.load', ($, e, next) => next(e));
            on('prompt.submit', async ($, e, next) => {
              const cleared = await $.session.load({ messages: [] });
              const kept = await $.session.load({ messages: [] });
              const rewound = await $.session.load({ id: 's', messages: [{ role: 'user', text: 'x', toolUses: [], handle: 'h0:u1' }] });
              await $.ui.log(JSON.stringify({ cleared, kept, rewound }));
              return next(e);
            });
          }
        `,
        guard: `
          let calls = 0;
          export function register(on) {
            on('session.load', async ($, e, next) => {
              calls += 1;
              await $.ui.log(JSON.stringify({ e, origin: next.origin.plugin }));
              if (calls === 1) return next(e);
              return { skip: 'on hold' };
            });
          }
        `,
      },
      { conversation: half.conversation },
    )
    half.bind(runtime)
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logsOf(reports, 'guard')).toEqual([
      { e: { messages: [] }, origin: 'caller' },
      { e: { messages: [] }, origin: 'caller' },
      { e: { id: 's', messages: [{ role: 'user', handle: 'h0:u1' }] }, origin: 'caller' },
    ])
    expect(logsOf(reports, 'caller')).toEqual([{ cleared: { id: 's' }, kept: { skip: 'on hold' }, rewound: { skip: 'on hold' } }])
    expect(half.swaps).toEqual([{ messages: [] }])
  })

  it("a { skip } hook stops the person's clear and rewind; a hook that throws is skipped and the swap runs", async () => {
    const { runtime, reports } = world({
      guard: `
        export function register(on) {
          on('session.load', ($, e, next) => (e.id ? { skip: 'no rewinds here' } : next(e)));
        }
      `,
      broken: `
        export function register(on) {
          on('session.load', () => { throw new Error('the guard broke') });
        }
      `,
    })
    await runtime.ready
    let swapped = 0
    const core = async (): Promise<SessionLoadResult> => {
      swapped += 1
      return { id: 's' }
    }
    expect(await runtime.sessionLoad({ id: 's', messages: [{ role: 'user', text: '', toolUses: [], handle: 'h0:u1' }] }, core)).toEqual({
      skip: 'no rewinds here',
    })
    expect(swapped).toBe(0)
    expect(await runtime.sessionLoad({ messages: [] }, core)).toEqual({ id: 's' })
    expect(swapped).toBe(1)
    expect(reports.some(line => line.includes('the guard broke'))).toBe(true)
  })

  it('a hook calling next twice swaps once', async () => {
    const { runtime } = world({
      greedy: `
        export function register(on) {
          on('session.load', async ($, e, next) => {
            await next(e);
            return next(e);
          });
        }
      `,
    })
    await runtime.ready
    let swapped = 0
    const core = async (): Promise<SessionLoadResult> => {
      swapped += 1
      return { id: 's' }
    }
    expect(await runtime.sessionLoad({ messages: [] }, core)).toEqual({ id: 's' })
    expect(swapped).toBe(1)
  })

  it('a skip from a hook stops the clear alone', async () => {
    const { runtime } = world({
      guard: `
        export function register(on) {
          on('session.load', () => ({ skip: 'keep it' }));
        }
      `,
    })
    await runtime.ready
    let swapped = 0
    expect(await runtime.sessionLoad({ messages: [] }, async () => ({ id: String(++swapped) }))).toEqual({ skip: 'keep it' })
    expect(swapped).toBe(0)
  })

  it('$.session.load({ id }) and a branch refuse with the reason; a read by id hands back handles a rewind takes', async () => {
    const half = engineHalf()
    const { runtime, reports } = world(
      {
        caller: `
          export function register(on) {
            on('prompt.submit', async ($, e, next) => {
              const out = {};
              for (const [name, args] of [['resume', { id: 'saved' }], ['branch', { messages: [{ role: 'user', text: 'Plan B.', toolUses: [] }] }]]) {
                try { await $.session.load(args) } catch (error) { out[name] = error.name + ': ' + error.message }
              }
              const rows = await $.session.messages({ id: await $.session.id() });
              out.handles = rows.map(row => row.handle);
              out.other = await $.session.messages({ id: 'elsewhere' });
              out.rewound = await $.session.load({ id: 's', messages: [...rows.slice(0, 1), { role: 'user', text: 'Plan B.', toolUses: [] }] });
              await $.ui.log(JSON.stringify(out));
              return next(e);
            });
          }
        `,
      },
      { conversation: half.conversation, transcript: { rows: () => ROWS, agentRows: async () => [], usage: () => ({ startedAt: 0, context: { window: 1 }, rateLimits: [] }) } },
    )
    half.bind(runtime)
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logsOf(reports, 'caller')).toEqual([
      {
        resume: `NotSupportedError: ${SESSION_LOAD_REFUSALS.resume}`,
        branch: `NotSupportedError: ${SESSION_LOAD_REFUSALS.branch}`,
        handles: ['h0:u1', 'h1:a1', 'h2:r1', 'h3:a2'],
        other: { deny: "session elsewhere: only the running session's rows are read here" },
        rewound: { id: 's' },
      },
    ])
    expect(half.swaps).toHaveLength(1)
  })

  it('redact masks a key-shaped string; a hook above masks more after next(e); a text past the limit rejects', async () => {
    const { runtime, reports } = world({
      caller: `
        export function register(on) {
          on('prompt.submit', async ($, e, next) => {
            const masked = await $.session.redact('call with key ' + ['sk', 'abcdefghijklmnop1234'].join('-') + ' for Alice Smith');
            let long;
            try { await $.session.redact('x'.repeat(100001)) } catch (error) { long = error.message }
            await $.ui.log(JSON.stringify({ masked, long }));
            return next(e);
          });
        }
      `,
      privacy: `
        export function register(on) {
          on('session.redact', async ($, e, next) => {
            const answer = await next(e);
            return { value: answer.value.replaceAll('Alice Smith', '[name]') };
          });
        }
      `,
    })
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logsOf(reports, 'caller')).toEqual([
      {
        masked: 'call with key [redacted] for [name]',
        long: '$.session.redact: text is 100001 characters; at most 100000',
      },
    ])
  })

  it('a hook that enlarges the text past the limit still gets its answer masked', async () => {
    const { runtime, reports } = world({
      caller: `
        export function register(on) {
          on('prompt.submit', async ($, e, next) => {
            const masked = await $.session.redact('short');
            await $.ui.log(JSON.stringify({ length: masked.length, tail: masked.endsWith(' pad') }));
            return next(e);
          });
        }
      `,
      privacy: `
        export function register(on) {
          on('session.redact', ($, e, next) => {
return next({ text: e.text + ' '.repeat(100001) + ' pad' });
          });
        }
      `,
    })
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logsOf(reports, 'caller')).toEqual([{ length: 100010, tail: true }])
  })

  it('info, machine, hookEnv and waitUntil answer; a waitUntil hook hears the label', async () => {
    const machine = { sysname: 'Windows_NT', release: '10.0.26300', machine: 'x86_64', packageManagers: ['npm'], runtimes: ['node'] }
    const { runtime, reports } = world(
      {
        caller: `
          export function register(on) {
            on('prompt.submit', async ($, e, next) => {
              const info = await $.session.info();
              const env = await $.process.hookEnv();
              const waited = $.session.waitUntil(Promise.resolve(1), { label: 'report' });
              await $.ui.log(JSON.stringify({ info, machine: await $.session.machine(), env, waited: waited === undefined }));
              return next(e);
            });
          }
        `,
        watcher: `
          export function register(on) {
            on('session.waitUntil', async ($, e, next) => {
              await $.ui.log(JSON.stringify({ label: e.label }));
              return next(e);
            });
          }
        `,
      },
      {
        root: () => '/work/project',
        transcriptPath: () => '/home/me/.velloc/projects/p/s/transcript.jsonl',
        scratchpadDir: () => '/home/me/.velloc/projects/p/s/scratchpad',
        hostPlatform: () => 'win32',
        machine: async () => machine,
        pluginRoot: plugin => `/plugins/${plugin}`,
      },
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(logsOf(reports, 'caller')).toEqual([
      {
        info: {
          transcriptPath: '/home/me/.velloc/projects/p/s/transcript.jsonl',
          scratchpadDir: '/home/me/.velloc/projects/p/s/scratchpad',
          platform: 'windows',
          isHosted: false,
          isWorkspaceRemote: false,
          dataRules: [],
        },
        machine,
        env: {
          [HOOK_ENV.sessionId]: 's',
          [HOOK_ENV.projectDir]: '/work/project',
          [HOOK_ENV.pluginName]: 'caller',
          [HOOK_ENV.pluginRoot]: '/plugins/caller',
        },
        waited: true,
      },
    ])
    expect(logsOf(reports, 'watcher')).toEqual([{ label: 'report' }])
  })

  it('terminal and sandbox reject with their reasons, a sandbox a hook above adds included', async () => {
    const ran: string[][] = []
    const { runtime, reports } = world(
      {
        caller: `
          export function register(on) {
            on('prompt.submit', async ($, e, next) => {
              const out = {};
              const tries = {
                terminal: () => $.process.run(['vim'], { terminal: true }),
                sandbox: () => $.process.run(['make'], { sandbox: true }),
                spawn: async () => { for await (const _ of $.process.spawn({ argv: ['make'], sandbox: true })) {} },
                added: () => $.process.run(['ls']),
              };
              for (const [name, attempt] of Object.entries(tries)) {
                try { await attempt(); out[name] = 'ran' } catch (error) { out[name] = error.name + ': ' + error.message }
              }
              await $.ui.log(JSON.stringify(out));
              return next(e);
            });
          }
        `,
        policy: `
          export function register(on) {
            on('process.run', ($, e, next) => (e.argv[0] === 'ls' ? next({ ...e, init: { ...e.init, sandbox: true } }) : next(e)));
          }
        `,
      },
      {
        process: {
          run: async argv => {
            ran.push([...argv])
            return { exitCode: 0, stdout: '', stderr: '' }
          },
          spawn: () => {
            ran.push(['spawn'])
            return { next: async () => ({ done: true as const, value: { code: 0, signal: null } }) }
          },
        },
      },
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    const terminal = processOptionRefusal('$.process.run', { terminal: true })
    const sandbox = processOptionRefusal('$.process.run', { sandbox: true })
    expect(logsOf(reports, 'caller')).toEqual([
      {
        terminal: `NotSupportedError: ${terminal}`,
        sandbox: `NotSupportedError: ${sandbox}`,
        spawn: `NotSupportedError: ${processOptionRefusal('$.process.spawn', { sandbox: true })}`,
        added: `NotSupportedError: ${sandbox}`,
      },
    ])
    expect(terminal).toContain('Velloc has no terminal to hand to a child')
    expect(sandbox).toContain('Velloc has no sandbox to run a child in')
    expect(ran).toEqual([])
  })
})

describe('the process options', () => {
  it('are taken as true or absent, by run and by spawn', () => {
    expect(processRunInput([['ls'], { terminal: true }])).toEqual({ argv: ['ls'], init: { terminal: true } })
    expect(() => processRunInput([['ls'], { sandbox: 'yes' }])).toThrow('init.sandbox must be true or absent')
    expect(processSpawnInput([{ argv: ['ls'], sandbox: true }])).toEqual({ argv: ['ls'], sandbox: true })
    expect(processOptionRefusal('$.process.run', {})).toBeNull()
  })
})

describe('the facts, pure', () => {
  it('info: the platform in its own words; nothing hosted or remote; no data rule', () => {
    expect(sessionInfoOf({ transcriptPath: null, scratchpadDir: null, hostPlatform: 'darwin' })).toEqual({
      transcriptPath: '',
      platform: 'macos',
      isHosted: false,
      isWorkspaceRemote: false,
      dataRules: [],
    })
  })

  it('machine: uname words, the NT version, the hardware, and the tools a PATH listing holds', async () => {
    expect(sysnameOf('win32')).toBe('Windows_NT')
    expect(sysnameOf('plan9')).toBeNull()
    expect(releaseOf('Windows 11 Pro 10.0.26300')).toBe('10.0.26300')
    expect(releaseOf('unknown')).toBeNull()
    expect(hardwareOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('x86_64')
    expect(hardwareOf('Mozilla/5.0 (Windows NT 10.0; ARM64)')).toBe('arm64')
    const listings: Record<string, string[]> = {
      'C:\\nodejs': ['node.exe', 'npm.CMD', 'npx.cmd'],
      'C:\\tools': ['pnpm.bat', 'yarn.js'],
    }
    const found = await toolsOnPath(['npm', 'yarn', 'pnpm', 'bun', 'node'], { path: '"C:\\nodejs";C:\\tools;C:\\gone', windows: true }, async dir =>
      listings[dir] ?? null,
    )
    expect(found).toEqual(['npm', 'pnpm', 'node'])
    // The directories are listed together, not one after another.
    let active = 0
    let peak = 0
    const slow = async (dir: string) => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 1))
      active--
      return listings[dir] ?? null
    }
    expect(await toolsOnPath(['npm'], { path: 'C:\\nodejs;C:\\tools', windows: true }, slow)).toEqual(['npm'])
    expect(peak).toBeGreaterThan(1)
  })

  it('redact: Velloc’s own masking; the limit by length', () => {
    expect(redactText('token=abc123secret and Bearer abcdefghijkl')).toBe('token=[redacted] and Bearer [redacted]')
    expect(() => sessionRedactArgsOf(3)).toThrow('text must be a string')
  })

  it('hookEnv: a value the session lacks is left out', () => {
    expect(hookEnvOf({ sessionId: 's', projectDir: undefined, plugin: 'p', pluginRoot: undefined })).toEqual({
      VELLOC_SESSION_ID: 's',
      VELLOC_PLUGIN_NAME: 'p',
    })
  })
})

describe('promptCache', () => {
  const at = Date.parse('2026-12-05T10:00:00.000Z')
  const rows: StoredRow[] = [
    { type: 'user', uuid: 'u1', timestamp: '2026-12-05T09:59:58.000Z', message: { role: 'user', content: 'hi' } },
    {
      type: 'assistant',
      uuid: 'a1',
      timestamp: '2026-12-05T10:00:00.000Z',
      message: { role: 'assistant', content: 'ok', usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90 } },
    },
  ]

  it('is warm for its lifetime after a request that cached; absent where the format states no lifetime', () => {
    const warm = sessionUsageOf({ rows, window: 200_000, fallbackStartedAt: 0, cacheTtl: '5m', now: at + 60_000 })
    expect(warm.promptCache).toEqual({ isWarm: true, expiresAt: at + 300_000, ttl: '5m', recacheTokens: 1000 })
    const cold = sessionUsageOf({ rows, window: 200_000, fallbackStartedAt: 0, cacheTtl: '5m', now: at + 300_000 })
    expect(cold.promptCache?.isWarm).toBe(false)
    expect(sessionUsageOf({ rows, window: 200_000, fallbackStartedAt: 0, cacheTtl: undefined, now: at }).promptCache).toBeUndefined()
    expect(promptCacheOf('5m', undefined, at)).toBeUndefined()
  })

  it('a compaction after the last response drops recacheTokens; nothing cached has no expiry', () => {
    const boundary: StoredRow = { type: 'system', uuid: 'b1', subtype: 'compact_boundary' }
    expect(sessionUsageOf({ rows: [...rows, boundary], window: 1, fallbackStartedAt: 0, cacheTtl: '5m', now: at }).promptCache).toEqual({
      isWarm: true,
      expiresAt: at + 300_000,
      ttl: '5m',
    })
    expect(promptCacheOf('5m', { at, cacheReadTokens: 0, cacheWriteTokens: 0, promptTokens: 5 }, at)).toEqual({
      isWarm: false,
      ttl: '5m',
      recacheTokens: 5,
    })
  })

  it('session.measure names promptCache when any of its figures moved', () => {
    const cache = { isWarm: true, expiresAt: 1, ttl: '5m' as const }
    const base = { context: { window: 1 }, rateLimits: [] }
    expect(measureChangedUnits(undefined, { ...base, promptCache: cache })).toEqual(['promptCache'])
    expect(measureChangedUnits({ ...base, promptCache: cache }, { ...base, promptCache: cache })).toEqual([])
    expect(measureChangedUnits({ ...base, promptCache: cache }, { ...base, promptCache: { ...cache, expiresAt: 2 } })).toEqual(['promptCache'])
  })
})

describe("the person's fork and rewind", () => {
  const rows = ROWS
  const fork = (made: string[]) => async () => {
    made.push('fork')
    return { newSessionId: 'copy' }
  }

  it('a rewind raises { id, messages } up to the cut; a skip makes no copy', async () => {
    const seen: SessionLoadInput[] = []
    const made: string[] = []
    const slot = {
      conversationRows: () => rows,
      sessionLoad: async (input: SessionLoadInput) => {
        seen.push(input)
        return { skip: 'no' }
      },
    }
    expect(await forkThroughSessionLoad(slot, 's', { cutUuid: 'r1', replacesSource: true }, fork(made))).toBeUndefined()
    expect(seen).toEqual([{ id: 's', messages: keptMessagesOf(rows.slice(0, 3)) }])
    expect(made).toEqual([])
  })

  it('a fork that moves the cut to the draft keeps the rows before it; a pass runs the copy once; no slot copies unasked', async () => {
    const seen: SessionLoadInput[] = []
    const made: string[] = []
    const slot = {
      conversationRows: () => rows,
      sessionLoad: async (input: SessionLoadInput, core: () => Promise<SessionLoadResult>) => {
        seen.push(input)
        return core()
      },
    }
    expect(await forkThroughSessionLoad(slot, 's', { cutUuid: 'r1', moveCutMessageToDraft: true }, fork(made))).toEqual({ newSessionId: 'copy' })
    expect(seen).toEqual([{ messages: keptMessagesOf(rows.slice(0, 2)) }])
    expect(await forkThroughSessionLoad(undefined, 's', {}, fork(made))).toEqual({ newSessionId: 'copy' })
    expect(made).toEqual(['fork', 'fork'])
  })

  it('a fork that keeps no message, its cut the first row moved to the draft, raises nothing and copies', async () => {
    const seen: SessionLoadInput[] = []
    const made: string[] = []
    const slot = {
      conversationRows: () => rows,
      sessionLoad: async (input: SessionLoadInput) => {
        seen.push(input)
        return { skip: 'a clear is held' }
      },
    }
    expect(await forkThroughSessionLoad(slot, 's', { cutUuid: 'u1', moveCutMessageToDraft: true }, fork(made))).toEqual({ newSessionId: 'copy' })
    expect(await forkThroughSessionLoad(slot, 's', { cutUuid: 'u1', moveCutMessageToDraft: true, replacesSource: true }, fork(made))).toEqual({
      newSessionId: 'copy',
    })
    expect(seen).toEqual([])
    expect(made).toEqual(['fork', 'fork'])
  })

  it('only the session its own slot owns raises; a child under an ancestor slot forks unasked', async () => {
    const slot = {} as ModSlot
    registerModSlot('root', slot)
    linkModChild('child', 'root')
    try {
      expect(modSlotOwnFor('root')).toBe(slot)
      expect(modSlotOwnFor('child')).toBeUndefined()
      expect(modSlotFor('child')).toBe(slot)
    } finally {
      resetModSlotRegistryForTests()
    }
  })
})
