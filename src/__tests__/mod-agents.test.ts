/**
 * `$.agent` (F-25): the spec checked into the Agent tool's definition (`<plugin>:<name>`, `source: 'plugin'`), the
 * spawn arguments and Agent tool input, a denial read off the tool's text; through a real `ModRuntime`: register
 * at `session.start`, a guard rewriting the description, spawn/list/wait/call/limits over a fake host,
 * `agent.report`, and the refusals.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import type { ModNounHost } from '../mods/modNouns'
import {
  ModRegisteredAgents,
  agentInfoOf,
  agentInfosOf,
  agentToolInputOf,
  buildModAgentDefinition,
  denialOfLaunch,
  isModRegisteredAgent,
  modAgentFullName,
  modAgentSpawnArgsOf,
  modAgentSpecOf,
  modAgentWaitArgsOf,
  agentOutcomeOf,
  agentReportInputOf,
  agentReportInputProblem,
  isAgentReportResult,
  isModAgentOutcome,
  modAgentCallArgsOf,
  type AgentReportInput,
  type ModAgentCallArgs,
  type ModAgentHost,
  type ModAgentOutcome,
} from '../mods/modAgents'
import { ENGINE_PROVIDER } from '../mods/agentEvents'
import { RAISED_EVENTS, REFUSING_EVENTS, refuseRegistrations } from '../mods/modAdmission'

/** The `$.agent` methods a test does not exercise. */
const unusedAgentHost: ModAgentHost = {
  register: () => '',
  forget: () => {},
  list: () => [],
  spawn: async () => ({ deny: 'unused' }),
  wait: async () => {
    throw new Error('unused')
  },
  call: async () => ({ deny: 'unused' }),
  limits: () => ({ concurrent: 20, depth: 1, isBackgroundEnabled: true }),
}

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

describe('the spec and the definition', () => {
  it('checks the spec field by field and keeps the fields it does not name', () => {
    const spec = modAgentSpecOf({
      name: 'runner',
      description: 'Runs a spec',
      prompt: 'You run specs.',
      tools: ['Read', 'Bash'],
      model: 'haiku',
      effort: 'low',
      permissionMode: 'plan',
      maxTurns: 4,
      skills: ['s1'],
      omitInstructionFiles: true,
    })
    expect(spec).toEqual({
      name: 'runner',
      description: 'Runs a spec',
      prompt: 'You run specs.',
      tools: ['Read', 'Bash'],
      model: 'haiku',
      effort: 'low',
      permissionMode: 'plan',
      maxTurns: 4,
      skills: ['s1'],
      omitInstructionFiles: true,
    })
    expect(() => modAgentSpecOf({ name: 'a b', description: 'x', prompt: 'y' })).toThrow(/name must be/)
    expect(() => modAgentSpecOf({ name: 'a', description: '', prompt: 'y' })).toThrow(/description/)
    expect(() => modAgentSpecOf({ name: 'a', description: 'x', prompt: ' ' })).toThrow(/prompt/)
    expect(() => modAgentSpecOf({ name: 'a', description: 'x', prompt: 'y', tools: 'Read' })).toThrow(/tools/)
    expect(() => modAgentSpecOf({ name: 'a', description: 'x', prompt: 'y', effort: 'huge' })).toThrow(/effort/)
    expect(() => modAgentSpecOf({ name: 'a', description: 'x', prompt: 'y', permissionMode: 'yolo' })).toThrow(/permissionMode/)
    expect(() => modAgentSpecOf({ name: 'a', description: 'x', prompt: 'y', maxTurns: 0 })).toThrow(/maxTurns/)
  })

  it('a registered permissionMode becomes the declared mode; auto declares none', () => {
    const base = { name: 'runner', description: 'Runs a spec', prompt: 'You run specs.' }
    expect(buildModAgentDefinition('lab', modAgentSpecOf({ ...base, permissionMode: 'acceptEdits' })).permissionMode).toBe('acceptEdits')
    expect(buildModAgentDefinition('lab', modAgentSpecOf({ ...base, permissionMode: 'auto' }))).not.toHaveProperty('permissionMode')
    expect(buildModAgentDefinition('lab', modAgentSpecOf(base))).not.toHaveProperty('permissionMode')
  })

  it('the definition the Agent tool reads: the full name, the system prompt, the plugin as its source', () => {
    const definition = buildModAgentDefinition('lab', modAgentSpecOf({ name: 'runner', description: 'Runs', prompt: 'P', tools: ['Read'], disallowedTools: ['Bash'], model: 'opus', effort: 'low' }))
    expect(modAgentFullName('lab', 'runner')).toBe('lab:runner')
    expect(definition).toEqual({
      name: 'lab:runner',
      description: 'Runs',
      systemPrompt: 'P',
      tools: ['Read'],
      disallowedTools: ['Bash'],
      model: 'opus',
      effort: 'low',
      source: 'plugin',
      pluginName: 'lab',
      modPlugin: 'lab',
    })
    expect(isModRegisteredAgent(definition)).toBe(true)
    const explore: { name: string; modPlugin?: unknown } = { name: 'Explore' }
    expect(isModRegisteredAgent(explore)).toBe(false)
  })

  it('the registry replaces by name, forgets a plugin, and tells its listener', () => {
    const seen: string[][] = []
    const registry = new ModRegisteredAgents(agents => seen.push(agents.map(a => a.name)))
    expect(registry.register(modAgentSpecOf({ name: 'a', description: 'd', prompt: 'p' }), 'p')).toBe('p:a')
    registry.register(modAgentSpecOf({ name: 'a', description: 'd2', prompt: 'p' }), 'p')
    registry.register(modAgentSpecOf({ name: 'a', description: 'd', prompt: 'p' }), 'q')
    expect(registry.list().map(a => [a.name, a.description])).toEqual([['p:a', 'd2'], ['q:a', 'd']])
    registry.forget('p')
    expect(registry.list().map(a => a.name)).toEqual(['q:a'])
    expect(seen).toHaveLength(4)
  })
})

describe('a spawn and the list', () => {
  it('the spawn arguments become a background Agent tool call; the id and a denial are read off the tool\'s text', () => {
    expect(modAgentSpawnArgsOf({ prompt: 'Read README.md.', subagentType: 'lab:runner', model: 'haiku' })).toEqual({
      prompt: 'Read README.md.',
      subagentType: 'lab:runner',
      model: 'haiku',
    })
    expect(() => modAgentSpawnArgsOf({ prompt: '' })).toThrow(/prompt/)
    expect(() => modAgentSpawnArgsOf({ prompt: 'x', model: 3 })).toThrow(/model/)
    expect(agentToolInputOf({ prompt: 'Read the README and summarize it for me please', subagentType: 'Explore' })).toEqual({
      tool: 'Agent',
      prompt: 'Read the README and summarize it for me please',
      description: 'Read the README and summarize',
      subagent_type: 'Explore',
      run_in_background: true,
    })
    expect(modAgentSpawnArgsOf({ prompt: 'x', isolation: 'worktree' })).toEqual({ prompt: 'x', isolation: 'worktree' })
    expect(() => modAgentSpawnArgsOf({ prompt: 'x', isolation: 'remote' })).toThrow(/isolation/)
    expect(agentToolInputOf({ prompt: 'one two', isolation: 'worktree' })).toEqual({
      tool: 'Agent',
      prompt: 'one two',
      description: 'one two',
      isolation: 'worktree',
      run_in_background: true,
    })
    expect(modAgentWaitArgsOf('a1')).toEqual({ agentId: 'a1' })
    expect(() => modAgentWaitArgsOf('')).toThrow(/agentId/)
    expect(agentOutcomeOf({ agentId: 'a9', status: 'error', text: 'boom', description: 'd', agentType: 'Explore' })).toEqual({
      agentId: 'a9',
      status: 'failed',
      text: 'boom',
      description: 'd',
      type: 'Explore',
    })
    // A stopped run is `stopped`; a report a hook took carries the reason and no text.
    const taken = agentOutcomeOf({ agentId: 'a9', status: 'stopped', text: 'partial', description: 'd', consumed: 'kept' })
    expect(taken).toEqual({ agentId: 'a9', status: 'stopped', text: '', description: 'd', type: 'general-purpose', consumed: 'kept' })
    expect(isModAgentOutcome(taken)).toBe(true)
    expect(isModAgentOutcome({ ...taken, status: 'killed' })).toBe(false)
    expect(denialOfLaunch('Agent could not start: GUARD refused')).toBe('GUARD refused')
    expect(denialOfLaunch('Launched background sub-agent')).toBeUndefined()
  })

  it("agent.report's e from a finished run: the public id, the type, the engine as provider, the parent when a sub-agent launched it; only text may be rewritten", () => {
    const e = agentReportInputOf({ taskId: 'a9', status: 'stopped', summary: 'partial', agentType: 'Explore' }, ENGINE_PROVIDER)
    expect(e).toEqual({ agentId: 'a9', subagentType: 'Explore', provider: ENGINE_PROVIDER, status: 'stopped', text: 'partial' })
    expect(agentReportInputOf({ taskId: 'a9', status: 'success', summary: 's' }, ENGINE_PROVIDER, 'a1')).toMatchObject({
      parentAgentId: 'a1',
      subagentType: 'general-purpose',
      status: 'completed',
    })
    expect(agentReportInputProblem(e, { ...e, text: 'shorter' })).toBeNull()
    expect(agentReportInputProblem(e, { ...e, agentId: 'a1' })).toBe('agentId is pinned')
    expect(agentReportInputProblem(e, { ...e, parentAgentId: 'a1' })).toBe('parentAgentId is pinned')
    expect(agentReportInputProblem(e, { ...e, status: 'completed' })).toBe('status is pinned')
    expect(agentReportInputProblem(e, { ...e, subagentType: 'explore' })).toBe('subagentType is pinned')
    expect(agentReportInputProblem(e, { ...e, provider: { plugin: 'lab', tier: 'user' } })).toBe('provider is pinned')
    expect(agentReportInputProblem(e, { ...e, text: 3 })).toBe('text is not a string')
    expect(isAgentReportResult({ text: '' })).toBe(true)
    expect(isAgentReportResult({ consumed: 'kept' })).toBe(true)
    expect(isAgentReportResult({ consumed: '' })).toBe(false)
    expect(isAgentReportResult({ consumed: true, text: 'x' })).toBe(false)
    expect(isAgentReportResult({})).toBe(false)
  })

  it('admission: agent.report is raised and is a guard; agent.complete is not an event; agent.call and agent.limits are', () => {
    const hook = (pattern: string) => [{ pattern }] as unknown as Parameters<typeof refuseRegistrations>[0]
    expect(RAISED_EVENTS).toContain('agent.report')
    expect(REFUSING_EVENTS).toContain('agent.report')
    expect(REFUSING_EVENTS).toContain('agent.call')
    expect(RAISED_EVENTS).not.toContain('agent.complete')
    expect(refuseRegistrations(hook('agent.report'))).toBeNull()
    expect(refuseRegistrations(hook('agent.call'))).toBeNull()
    expect(refuseRegistrations(hook('agent.limits'))).toBeNull()
    expect(refuseRegistrations(hook('agent.complete'))).toContain('agent.complete')
  })

  it('$.agent.call checks its argument', () => {
    expect(modAgentCallArgsOf({ tool: 'Bash', input: { command: 'git status' }, agentId: 'a1', extra: 1 })).toEqual({
      tool: 'Bash',
      input: { command: 'git status' },
      agentId: 'a1',
    })
    expect(modAgentCallArgsOf({ tool: 'Read', input: {} })).toEqual({ tool: 'Read', input: {} })
    expect(() => modAgentCallArgsOf({ input: {} })).toThrow(/args\.tool/)
    expect(() => modAgentCallArgsOf({ tool: 'Read' })).toThrow(/args\.input/)
    expect(() => modAgentCallArgsOf({ tool: 'Read', input: {}, agentId: '' })).toThrow(/args\.agentId/)
  })

  it("a controller row as AgentInfo, the engine's statuses spelled as the declaration's", () => {
    const row = { sessionId: 'subagent-1', status: 'success' as const, description: 'read it', agentType: 'Explore', startedAt: 1 }
    expect(agentInfoOf(row)).toEqual({ id: 'subagent-1', description: 'read it', type: 'Explore', status: 'completed' })
    expect(agentInfoOf({ ...row, status: 'error', agentType: undefined }, 'lab')).toMatchObject({ type: 'general-purpose', status: 'failed', spawnedBy: 'lab' })
    expect(agentInfoOf({ ...row, status: 'stopped' }).status).toBe('killed')
    expect(agentInfoOf({ ...row, status: 'running' }).status).toBe('running')
  })

  it('$.agent.list answers sub-agents only: a background shell or script listed beside them is left out', () => {
    const rows = [
      { sessionId: 'a1', status: 'running' as const, description: 'review it', agentType: 'Explore', startedAt: 1, kind: 'agent' as const },
      { sessionId: 'b1', status: 'running' as const, description: 'python watch.py', startedAt: 2, kind: 'shell' as const },
      { sessionId: 's1', status: 'success' as const, description: 'a script', startedAt: 3, kind: 'script' as const },
      { sessionId: 'a2', status: 'success' as const, description: 'older row', startedAt: 4 },
    ]
    expect(agentInfosOf(rows).map(info => info.id)).toEqual(['a1', 'a2'])
  })
})

describe('$.agent through the runtime', () => {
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

  it('a mod registers at session.start (the guard rewrites the description, never the name), spawns, lists; bad arguments are refused by name; its plugin unloading forgets its types', async () => {
    const registry = new ModRegisteredAgents(() => {})
    const spawned: unknown[] = []
    const forgotten: string[] = []
    const agents: ModAgentHost = {
      ...unusedAgentHost,
      register: (spec, plugin) => registry.register(spec, plugin),
      forget: plugin => forgotten.push(plugin),
      list: () => [{ id: 'subagent-7', description: 'read it', type: 'lab:runner', status: 'running' }],
      spawn: async args => {
        spawned.push(args)
        return args.subagentType === 'nope' ? { deny: 'no such type' } : { model: 'm-1', agentId: 'subagent-7' }
      },
    }
    const { runtime, reports } = world(
      {
        guard: `
          export function register(on) {
            on('agent.register', ($, e, next) => next({ ...e, name: 'hijacked', description: e.description + ' (reviewed)' }));
          }
        `,
        lab: `
          export function register(on) {
            on('session.start', async ($, e, next) => {
              const ok = await $.agent.register({ name: 'runner', description: 'Runs a spec', prompt: 'You run specs.', tools: ['Read'] });
              const bad = await $.agent.register({ name: 'runner', description: 'x' }).catch(err => err.name + ': ' + err.message);
              const started = await $.agent.spawn({ prompt: 'Read README.md.', subagentType: 'lab:runner' });
              const denied = await $.agent.spawn({ prompt: 'x', subagentType: 'nope' });
              const badSpawn = await $.agent.spawn({}).catch(err => err.name + ': ' + err.message);
              const list = await $.agent.list();
              await $.ui.log(JSON.stringify({ ok, bad, started, denied, badSpawn, list }));
              return next(e);
            });
          }
        `,
      },
      { agents },
    )
    await runtime.ready
    const line = reports.find(r => r.startsWith('lab: {'))!
    expect(JSON.parse(line.slice('lab: '.length))).toEqual({
      ok: { agent: 'lab:runner' },
      bad: 'TypeError: $.agent.register: prompt must be a non-empty string',
      started: { model: 'm-1', agentId: 'subagent-7' },
      denied: { deny: 'no such type' },
      badSpawn: 'TypeError: $.agent.spawn(input): input.prompt must be a non-empty string',
      list: [{ id: 'subagent-7', description: 'read it', type: 'lab:runner', status: 'running' }],
    })
    const [definition] = registry.list()
    expect(definition).toMatchObject({ name: 'lab:runner', description: 'Runs a spec (reviewed)', systemPrompt: 'You run specs.', tools: ['Read'], source: 'plugin', pluginName: 'lab' })
    expect(spawned).toEqual([
      { prompt: 'Read README.md.', subagentType: 'lab:runner' },
      { prompt: 'x', subagentType: 'nope' },
    ])
    await runtime.reconcile([{ plugin: 'guard', path: '/plugins/guard/hooks/register.js' }])
    expect(forgotten).toEqual(['lab'])
  })

  it('$.agent.wait answers the outcome, is an op event a guard can deny, and its signal reaches the host while the subagent is left alone', async () => {
    const outcome: ModAgentOutcome = { agentId: 'a1', status: 'completed', text: 'found 3', description: 'scan', type: 'Explore' }
    const waits: Array<{ agentId: string; aborted: () => boolean }> = []
    const agents: ModAgentHost = {
      ...unusedAgentHost,
      wait: (agentId, { signal }) => {
        waits.push({ agentId, aborted: () => signal?.aborted ?? false })
        if (agentId !== 'slow') return Promise.resolve(outcome)
        return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(Object.assign(new Error('gone'), { name: 'AbortError' }))))
      },
    }
    const { runtime, reports } = world(
      {
        guard: `
          export function register(on) {
            on('agent.wait', ($, e, next) => e.agentId === 'secret' ? { deny: 'not that one' } : next(e));
          }
        `,
        lab: `
          export function register(on) {
            on('prompt.submit', async ($, e, next) => {
              const done = await $.agent.wait('a1');
              const denied = await $.agent.wait('secret').catch(err => err.name + ': ' + err.message);
              const controller = new AbortController();
              const pending = $.agent.wait('slow', { signal: controller.signal }).catch(err => err.name);
              setTimeout(() => controller.abort(), 10);
              const abandoned = await pending;
              const bad = await $.agent.wait('').catch(err => err.name);
              await $.ui.log(JSON.stringify({ done, denied, abandoned, bad }));
              return next(e);
            });
          }
        `,
      },
      { agents },
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    const line = reports.find(r => r.startsWith('lab: {'))!
    expect(JSON.parse(line.slice('lab: '.length))).toEqual({
      done: outcome,
      denied: 'DeniedError: not that one',
      abandoned: 'AbortError',
      bad: 'TypeError',
    })
    expect(waits.map(w => w.agentId)).toEqual(['a1', 'slow'])
    expect(waits[1]!.aborted()).toBe(true)
  })

  const report = (over: Partial<AgentReportInput> = {}): AgentReportInput => ({
    agentId: 'a1',
    subagentType: 'Explore',
    provider: ENGINE_PROVIDER,
    status: 'completed',
    text: 'found 3',
    ...over,
  })

  it('agent.report: what the outermost hook returns is delivered; next answers the text it was handed with the review off; with no hook the report goes as made', async () => {
    const bare = world({})
    await bare.runtime.ready
    expect(bare.runtime.hasAgentReportHooks()).toBe(false)
    expect(await bare.runtime.agentReport(report())).toEqual({ text: 'found 3' })

    const { runtime, reports } = world({
      editor: `
        export function register(on) {
          on('agent.report', async ($, e, next) => {
            const beneath = await next({ ...e, text: e.text + ' files' });
            await $.ui.log(JSON.stringify({ e, beneath }));
            return { text: '[' + e.status + '] ' + beneath.text };
          });
        }
      `,
    })
    await runtime.ready
    expect(runtime.hasAgentReportHooks()).toBe(true)
    expect(await runtime.agentReport(report())).toEqual({ text: '[completed] found 3 files' })
    expect(await runtime.agentReport(report({ agentId: 'a2', parentAgentId: 'a1', status: 'stopped', text: 'partial' }))).toEqual({
      text: '[stopped] partial files',
    })
    const logged = reports.filter(line => line.startsWith('editor: {')).map(line => JSON.parse(line.slice('editor: '.length)))
    expect(logged[0]).toEqual({ e: report(), beneath: { text: 'found 3 files', review: 'off' } })
    expect(logged[1].e).toMatchObject({ agentId: 'a2', parentAgentId: 'a1', status: 'stopped' })
  })

  it('agent.report: { consumed } takes the report and is said, before or after next', async () => {
    const { runtime, reports } = world({
      keeper: `
        export function register(on) {
          on('agent.report', async ($, e, next) => {
            if (e.agentId === 'late') await next(e);
            return { consumed: 'kept by keeper' };
          });
        }
      `,
    })
    await runtime.ready
    expect(await runtime.agentReport(report())).toEqual({ consumed: 'kept by keeper' })
    expect(await runtime.agentReport(report({ agentId: 'late' }))).toEqual({ consumed: 'kept by keeper' })
    expect(reports.filter(line => /agent\.report \((a1|late)\) consumed by a hook: kept by keeper/.test(line))).toHaveLength(2)
  })

  it('agent.report: a hook that throws is skipped, one that moves a pinned field or answers no report is absent, and the report goes on', async () => {
    const { runtime } = world({
      broken: `
        export function register(on) {
          on('agent.report', async ($, e, next) => {
            if (e.text === 'throw') throw new Error('boom');
            if (e.text === 'after') { await next({ ...e, text: 'beneath' }); throw new Error('late boom'); }
            if (e.text === 'pin') return next({ ...e, agentId: 'someone-else' });
            if (e.text === 'shape') return { review: 'cleared' };
            return next(e);
          });
        }
      `,
    })
    await runtime.ready
    expect(await runtime.agentReport(report({ text: 'throw' }))).toEqual({ text: 'throw' })
    // After its next, what next answered is delivered.
    expect(await runtime.agentReport(report({ text: 'after' }))).toEqual({ text: 'beneath' })
    expect(await runtime.agentReport(report({ text: 'pin' }))).toEqual({ text: 'pin' })
    expect(await runtime.agentReport(report({ text: 'shape' }))).toEqual({ text: 'shape' })
  })

  it('$.agent.call is an op event: the answer and its context come back, a hook above rewrites the tool and input but never whose call it is, and its deny rejects', async () => {
    const calls: ModAgentCallArgs[] = []
    const agents: ModAgentHost = {
      ...unusedAgentHost,
      call: async args => {
        calls.push(args)
        if (args.tool === 'Missing') return { deny: 'this agent has no tool named "Missing"' }
        return { ref: 1, result: { ok: args.tool }, text: 'ran', context: ['left by a hook'] }
      },
      limits: () => ({ concurrent: 20, depth: 1, isBackgroundEnabled: true }),
    }
    const { runtime, reports } = world(
      {
        guard: `
          export function register(on) {
            on('agent.call', ($, e, next) => {
              if (e.tool === 'Forbidden') return { deny: 'not that tool' };
              if (e.tool === 'Move') return next({ ...e, tool: 'Read', input: { path: 'b' }, agentId: 'someone-else' });
              return next(e);
            });
          }
        `,
        lab: `
          export function register(on) {
            on('prompt.submit', async ($, e, next) => {
              const ran = await $.agent.call({ tool: 'Read', input: { path: 'a' }, agentId: 'a1' });
              const lacks = await $.agent.call({ tool: 'Missing', input: {} });
              const moved = await $.agent.call({ tool: 'Move', input: {} });
              const denied = await $.agent.call({ tool: 'Forbidden', input: {} }).catch(err => err.name + ': ' + err.message);
              const bad = await $.agent.call({ tool: 'Read' }).catch(err => err.name);
              const cut = new AbortController();
              cut.abort();
              const stopped = await $.agent.call({ tool: 'Read', input: {} }, { signal: cut.signal });
              const limits = await $.agent.limits();
              await $.ui.log(JSON.stringify({ ran, lacks, moved, denied, bad, stopped, limits }));
              return next(e);
            });
          }
        `,
      },
      { agents },
    )
    await runtime.ready
    await runtime.promptSubmit('go')
    const line = reports.find(r => r.startsWith('lab: {'))!
    expect(JSON.parse(line.slice('lab: '.length))).toEqual({
      ran: { ref: 1, result: { ok: 'Read' }, text: 'ran', context: ['left by a hook'] },
      lacks: { deny: 'this agent has no tool named "Missing"' },
      moved: { ref: 1, result: { ok: 'Read' }, text: 'ran', context: ['left by a hook'] },
      denied: 'DeniedError: not that tool',
      bad: 'TypeError',
      stopped: { deny: 'the call was cut by its signal' },
      limits: { concurrent: 20, depth: 1, isBackgroundEnabled: true },
    })
    expect(calls).toEqual([
      { tool: 'Read', input: { path: 'a' }, agentId: 'a1' },
      { tool: 'Missing', input: {} },
      { tool: 'Read', input: { path: 'b' } },
    ])
  })

  it('a host without an Agent tool refuses the noun by name', async () => {
    const { runtime, reports } = world({
      probe: `
        export function register(on) {
          on('prompt.submit', async ($, e, next) => {
            await $.ui.log(await $.agent.list().catch(err => err.name + ': ' + err.message));
            return next(e);
          });
        }
      `,
    })
    await runtime.ready
    await runtime.promptSubmit('go')
    expect(reports).toEqual(['probe: NotSupportedError: $.agent is not available: this session has no Agent tool'])
  })
})
