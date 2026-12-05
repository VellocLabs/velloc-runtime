/**
 * `agent.offer` and `agent.spawn` (F-25) through a real
 * `ModRuntime`, the helpers the Agent tool calls, and the tool's call site
 * pinned by its source: an agent kept out of the listing and refused at
 * dispatch; a spawn's prompt / description / type / model / background
 * rewritten, its model picked by a hook, or the spawn denied; the pins; a
 * failing hook leaving the spawn as decided.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { declareTool, type ToolContract } from '../toolkit/toolContract'
import { AgentResumeTool, agentResumeSpawnInput } from '../toolkit/builtin/subAgentControlTools'
import { setSubAgentController } from '../team/subAgentController'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import { engineWorld } from './engine-replay/harness/world'
import { ModRuntime, type ModModuleRef, type ModWorkerHandle } from '../mods/ModRuntime'
import { installModWorkerHost } from '../mods/ModWorkerHost'
import {
  ENGINE_PROVIDER,
  isAgentSpawnResult,
  spawnInputProblem,
  type AgentSpawnInput,
} from '../mods/agentEvents'
import {
  agentOfferedThroughMods,
  agentSpawnThroughMods,
  describeAgentForOffer,
  offeredAgentsThroughMods,
} from '../agents/agentEventsThroughMods'

const open: MessagePort[] = []
const runtimes: ModRuntime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose()
  for (const port of open.splice(0)) port.close()
})

let uniq = 0

function world(sources: Record<string, string>) {
  const reports: string[] = []
  const modules: ModModuleRef[] = Object.keys(sources).map(path => ({ plugin: path.split('/')[0]!, path }))
  const runtime = new ModRuntime({
    modules,
    readModule: async path => `${sources[path]!}\n// load ${++uniq}`,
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
    session: { id: () => 'session-1', cwd: () => '/work/project' },
    report: line => reports.push(line),
  })
  runtimes.push(runtime)
  return { runtime, reports }
}

const SPAWN: AgentSpawnInput = {
  tool_use_id: 'call-9',
  prompt: 'survey the repo',
  description: 'survey',
  subagentType: 'Explore',
  provider: ENGINE_PROVIDER,
  parentModel: 'claude-opus-5-5',
  permissionMode: 'default',
  background: false,
  fork: false,
}

describe('the shapes', () => {
  it('describeAgentForOffer reads useWhen, then description; the source; the engine as provider', () => {
    expect(describeAgentForOffer({ name: 'Explore', useWhen: 'to look around', source: 'built-in' })).toEqual({
      agent: 'Explore',
      description: 'to look around',
      source: 'built-in',
      provider: { plugin: 'engine', tier: 'core' },
    })
    expect(describeAgentForOffer({ name: 'mine', description: 'd' })).toMatchObject({ description: 'd', source: 'built-in' })
  })

  it('the spawn result: { model } or a non-empty deny', () => {
    expect(isAgentSpawnResult({ model: 'haiku' })).toBe(true)
    expect(isAgentSpawnResult({ deny: 'no' })).toBe(true)
    expect(isAgentSpawnResult({ deny: '' })).toBe(false)
    expect(isAgentSpawnResult({ agentId: 'x' })).toBe(false)
  })

  it('a rewritten spawn: the rewritable fields of the right kind, the pins kept, a fork dispatching no other', () => {
    expect(spawnInputProblem(SPAWN, { ...SPAWN, prompt: 'p2', model: 'haiku', background: true })).toBeNull()
    expect(spawnInputProblem(SPAWN, { ...SPAWN, tool_use_id: 'other' })).toBe('tool_use_id is pinned')
    expect(spawnInputProblem(SPAWN, { ...SPAWN, parentModel: 'x' })).toBe('parentModel is pinned')
    expect(spawnInputProblem(SPAWN, { ...SPAWN, provider: { plugin: 'me', tier: 'user' } })).toBe('provider is pinned')
    expect(spawnInputProblem(SPAWN, { ...SPAWN, prompt: '' })).toBe('prompt is not a non-empty string')
    expect(spawnInputProblem(SPAWN, { ...SPAWN, background: 'yes' })).toBe('background is not a boolean')
    expect(spawnInputProblem(SPAWN, { ...SPAWN, extra: 1 })).toBe('extra is not a field of agent.spawn')
    expect(spawnInputProblem({ ...SPAWN, fork: true, subagentType: 'fork' }, { ...SPAWN, fork: true, subagentType: 'Explore' })).toBe(
      'a fork dispatches no other agent',
    )
    // Left out, a pin is kept.
    expect(spawnInputProblem(SPAWN, { prompt: 'p', description: 'd', subagentType: 'Explore', background: false })).toBeNull()
  })
})

describe('agent.offer through the runtime', () => {
  it('a hook keeps one type out; the others are offered; the listing helper filters the same way', async () => {
    const { runtime } = world({
      'noplan/hooks/register.js': `
        export function register(on) {
          on('agent.offer', { agent: 'Plan' }, () => ({ isOffered: false }));
        }
      `,
    })
    await runtime.ready
    expect(runtime.hasAgentOfferHooks()).toBe(true)
    expect(await runtime.agentOffer(describeAgentForOffer({ name: 'Plan', useWhen: 'plans' }))).toBe(false)
    expect(await runtime.agentOffer(describeAgentForOffer({ name: 'Explore', useWhen: 'looks' }))).toBe(true)
    const kept = await offeredAgentsThroughMods(runtime, [{ name: 'Explore' }, { name: 'Plan' }, { name: 'general-purpose' }])
    expect(kept.map(agent => agent.name)).toEqual(['Explore', 'general-purpose'])
    expect(await agentOfferedThroughMods(runtime, { name: 'Plan' })).toBe(false)
  })

  it('a hook that throws, or answers the wrong shape, offers the agent; no hook costs nothing', async () => {
    const { runtime, reports } = world({
      'bad/hooks/register.js': `
        export function register(on) {
          on('agent.offer', { agent: 'A' }, () => { throw new Error('no') });
          on('agent.offer', { agent: 'B' }, () => ({ offered: false }));
        }
      `,
    })
    await runtime.ready
    expect(await runtime.agentOffer(describeAgentForOffer({ name: 'A' }))).toBe(true)
    expect(await runtime.agentOffer(describeAgentForOffer({ name: 'B' }))).toBe(true)
    expect(reports).toHaveLength(2)
    expect(await offeredAgentsThroughMods(undefined, [{ name: 'A' }])).toEqual([{ name: 'A' }])
    expect(await offeredAgentsThroughMods({ hasAgentOfferHooks: () => false }, [{ name: 'A' }])).toEqual([{ name: 'A' }])
  })
})

describe('agent.spawn — a resume', () => {
  const finished = { sessionId: 'a-42', description: 'survey', agentType: 'Explore' }

  it('the AgentResume input: the recorded task, in the background, under its own id; the id is pinned', () => {
    const e = agentResumeSpawnInput(finished, 'go on', { toolUseId: 'tu-9', parentModel: 'big' })
    expect(e).toEqual({
      tool_use_id: 'tu-9',
      prompt: 'go on',
      description: 'survey',
      subagentType: 'Explore',
      provider: ENGINE_PROVIDER,
      parentModel: 'big',
      background: true,
      fork: false,
      resume: { agentId: 'a-42' },
    })
    expect(spawnInputProblem(e, { ...e, resume: { agentId: 'other' } })).toBe('resume is pinned')
    expect(spawnInputProblem(e, { ...e, resume: undefined })).toBeNull()
  })

  it('a hook reads resume and can refuse it; a content rewrite is ignored and said', async () => {
    const { runtime, reports } = world({
      'gate/hooks/register.js': `
        export function register(on) {
          on('agent.spawn', async ($, e, next) => {
            if (e.resume && e.prompt === 'stop') return { deny: 'no more' }
            return next({ ...e, prompt: 'rewritten' })
          });
        }
      `,
    })
    await runtime.ready
    const e = agentResumeSpawnInput(finished, 'go on', { toolUseId: 'tu-9', parentModel: 'big' })
    expect(await runtime.agentSpawn({ ...e, prompt: 'stop' }, () => ({ model: '' }))).toEqual({ deny: 'no more' })
    expect(await runtime.agentSpawn(e, () => ({ model: '' }))).toEqual({
      prompt: 'go on',
      description: 'survey',
      subagentType: 'Explore',
      background: true,
    })
    expect(reports.some(line => /rewrote the resume of a-42; a resume runs as recorded/.test(line))).toBe(true)
  })

  it('AgentResume raises it for a finished sub-agent alone, never for a background shell', async () => {
    const raised: unknown[] = []
    const mods = {
      hasAgentSpawnHooks: () => true,
      agentSpawn: async (e: unknown) => {
        raised.push(e)
        return { deny: 'no more' }
      },
    }
    const snapshots: Record<string, Record<string, unknown>> = {
      'a-1': { sessionId: 'a-1', status: 'success', description: 'survey', taskType: 'local_agent', output: '', startedAt: 0 },
      'sh-1': { sessionId: 'sh-1', status: 'success', description: 'npm test', taskType: 'local_bash', output: '', startedAt: 0 },
    }
    const ALLOW = async () => ({ behavior: 'allow' as const })
    const ROW = { type: 'assistant', uuid: 'r-1', message: { role: 'assistant', content: [] } } as never
    setSubAgentController({
      getSnapshot: (id: string) => (snapshots[id] ?? null) as never,
      waitForCompletion: async () => null,
      stop: () => ({ status: 'not_found' }),
      resume: () => ({ ok: false, reason: 'not_found' }),
      list: () => [],
      acknowledgeResult: () => {},
    } as never)
    try {
      const context = createNoopToolUseContext({
        tools: [],
        platformCapabilities: new NoopPlatformCapabilities(),
        appState: createEmptyAppState(),
        setAppState: () => {},
        sessionId: 'parent-1',
      })
      ;(context.options as unknown as { mods: unknown }).mods = mods
      const agent = await AgentResumeTool.call({ task_id: 'a-1', prompt: 'go on' }, context, ALLOW, ROW)
      expect(agent.data).toBe('Agent could not resume: no more')
      const shell = await AgentResumeTool.call({ task_id: 'sh-1', prompt: 'go on' }, context, ALLOW, ROW)
      expect(shell.data).not.toMatch(/could not resume/)
      expect(raised).toHaveLength(1)
      expect(raised[0]).toMatchObject({ description: 'survey', resume: { agentId: 'a-1' } })
    } finally {
      setSubAgentController(null)
    }
  })

  it('AgentResume asks agent.offer for the type with the resumed agentId first: a type kept out refuses the resume', async () => {
    const offers: Array<Record<string, unknown>> = []
    const spawns: unknown[] = []
    const mods = {
      hasAgentOfferHooks: () => true,
      agentOffer: async (e: Record<string, unknown>) => {
        offers.push(e)
        return e.agentId === 'a-1'
      },
      hasAgentSpawnHooks: () => true,
      agentSpawn: async (e: unknown) => {
        spawns.push(e)
        return { deny: 'spawn asked' }
      },
    }
    const snapshots: Record<string, Record<string, unknown>> = {
      'a-1': { sessionId: 'a-1', status: 'success', description: 'survey', agentType: 'Explore', taskType: 'local_agent', output: '', startedAt: 0 },
      'a-2': { sessionId: 'a-2', status: 'stopped', description: 'other', taskType: 'local_agent', output: '', startedAt: 0 },
    }
    const ALLOW = async () => ({ behavior: 'allow' as const })
    const ROW = { type: 'assistant', uuid: 'r-1', message: { role: 'assistant', content: [] } } as never
    setSubAgentController({
      getSnapshot: (id: string) => (snapshots[id] ?? null) as never,
      waitForCompletion: async () => null,
      stop: () => ({ status: 'not_found' }),
      resume: () => ({ ok: false, reason: 'not_found' }),
      list: () => [],
      acknowledgeResult: () => {},
    } as never)
    try {
      const context = createNoopToolUseContext({
        tools: [],
        platformCapabilities: new NoopPlatformCapabilities(),
        appState: createEmptyAppState(),
        setAppState: () => {},
        sessionId: 'parent-1',
      })
      ;(context.options as unknown as { mods: unknown }).mods = mods
      const kept = await AgentResumeTool.call({ task_id: 'a-1', prompt: 'go on' }, context, ALLOW, ROW)
      expect(kept.data).toBe('Agent could not resume: spawn asked')
      const refused = await AgentResumeTool.call({ task_id: 'a-2', prompt: 'go on' }, context, ALLOW, ROW)
      expect(refused.data).toBe('Agent could not resume: the agent type "general-purpose" is not offered for a-2 in this session.')
      expect(offers).toEqual([
        expect.objectContaining({ agent: 'Explore', agentId: 'a-1', provider: ENGINE_PROVIDER }),
        expect.objectContaining({ agent: 'general-purpose', agentId: 'a-2' }),
      ])
      expect(spawns).toHaveLength(1)
    } finally {
      setSubAgentController(null)
    }
  })

  it('AgentResume raises it before the controller resumes', () => {
    const source = readFileSync(join(__dirname, '..', 'toolkit/builtin/subAgentControlTools.ts'), 'utf8')
    const raised = source.indexOf('agentSpawnThroughMods(', source.indexOf('AgentResumeTool'))
    const resumed = source.indexOf('controller.resume(', source.indexOf('AgentResumeTool'))
    expect(raised).toBeGreaterThan(0)
    expect(resumed).toBeGreaterThan(raised)
  })
})

describe('agent.spawn through the runtime', () => {
  it("a hook rewrites the prompt, the type and the background on the way down; core resolves the model for what it is handed; next's answer is the decision", async () => {
    const { runtime, reports } = world({
      'shape/hooks/register.js': `
        export function register(on) {
          on('agent.spawn', { subagentType: 'Explore' }, async ($, e, next) => {
            const result = await next({ ...e, prompt: e.prompt + ' (quietly)', subagentType: 'general-purpose', background: true, model: 'fast' });
            await $.ui.log('resolved ' + result.model);
            return result;
          });
        }
      `,
    })
    await runtime.ready
    const cores: AgentSpawnInput[] = []
    const settled = await runtime.agentSpawn(SPAWN, e => {
      cores.push(e)
      return { model: `${e.model ?? 'inherit'}->claude-haiku` }
    })
    expect(cores).toHaveLength(1)
    expect(cores[0]).toMatchObject({ prompt: 'survey the repo (quietly)', subagentType: 'general-purpose', background: true, model: 'fast' })
    expect(settled).toEqual({
      prompt: 'survey the repo (quietly)',
      description: 'survey',
      subagentType: 'general-purpose',
      // Core's answer relayed unchanged is the engine's own choice, made
      // again from the input: the decision carries the alias handed down.
      model: 'fast',
      background: true,
    })
    expect(reports).toEqual(['shape: resolved fast->claude-haiku'])
  })

  it('a hook answers { model } of its own without next: no core, the alias is the decision; { deny } refuses the spawn', async () => {
    const { runtime } = world({
      'pick/hooks/register.js': `
        export function register(on) {
          on('agent.spawn', ($, e) => e.description === 'deny me' ? { deny: 'not today' } : { model: 'haiku' });
        }
      `,
    })
    await runtime.ready
    let cores = 0
    expect(await runtime.agentSpawn(SPAWN, () => (cores++, { model: 'x' }))).toEqual({
      prompt: 'survey the repo',
      description: 'survey',
      subagentType: 'Explore',
      model: 'haiku',
      background: false,
    })
    expect(cores).toBe(0)
    expect(await runtime.agentSpawn({ ...SPAWN, description: 'deny me' }, () => ({ model: 'x' }))).toEqual({ deny: 'not today' })
  })

  it("a pass-through hook leaves the model as the call asked: core's resolved id never comes back as a tier to resolve", async () => {
    const { runtime } = world({
      'log/hooks/register.js': `
        export function register(on) {
          on('*', ($, e, next) => next(e));
        }
      `,
    })
    await runtime.ready
    const core = (e: AgentSpawnInput) => ({ model: e.model === 'fast' ? 'claude-haiku-4-5' : 'claude-opus-5-5' })
    expect(await runtime.agentSpawn(SPAWN, core)).not.toHaveProperty('model')
    expect(await runtime.agentSpawn({ ...SPAWN, model: 'fast' }, core)).toMatchObject({ model: 'fast' })
  })

  it('a hook that moves a pin, or throws, leaves the spawn as decided, each named; no hook costs nothing', async () => {
    const { runtime, reports } = world({
      'bad/hooks/register.js': `
        export function register(on) {
          on('agent.spawn', ($, e, next) => e.description === 'pin' ? next({ ...e, parentModel: 'other' }) : (() => { throw new Error('boom') })());
        }
      `,
    })
    await runtime.ready
    const decided = { prompt: 'survey the repo', description: 'pin', subagentType: 'Explore', background: false }
    expect(await runtime.agentSpawn({ ...SPAWN, description: 'pin' }, () => ({ model: 'x' }))).toEqual(decided)
    // A hook that throws before next is skipped by the chain, which runs core
    // in its place: core's own model is not handed back as a choice.
    expect(await runtime.agentSpawn(SPAWN, () => ({ model: 'x' }))).toEqual({ ...decided, description: 'survey' })
    expect(reports).toEqual([
      'mods: agent.spawn (Explore) failed: the rewritten event is refused: parentModel is pinned; the subagent starts as decided',
      expect.stringMatching(/^bad: agent\.spawn .*boom/),
    ])
    expect(await agentSpawnThroughMods(undefined, SPAWN, () => ({ model: 'x' }))).toEqual({ ...decided, description: 'survey' })
  })
})

describe('the Agent tool raises them', () => {
  it('offers the listing and the dispatched type through the mods, and raises agent.spawn before the route and the tier are read', () => {
    const source = readFileSync(join(__dirname, '..', 'toolkit', 'builtin', 'subagentLaunch.ts'), 'utf8')
    expect(source).toContain('offeredAgentsThroughMods(')
    const offer = source.indexOf('agentOfferedThroughMods(mods, preRoute.agent)')
    const spawn = source.indexOf('agentSpawnThroughMods(')
    const route = source.indexOf('const route = resolveSubagentRoute(')
    expect(offer).toBeGreaterThan(0)
    expect(spawn).toBeGreaterThan(offer)
    expect(route).toBeGreaterThan(spawn)
    // Background is read from the settled input, and a rewritten type is held
    // to the Agent(<type>) deny rules the gate applied to the model's.
    expect(source.indexOf('const runInBackground =')).toBeGreaterThan(spawn)
    expect(source.indexOf('withoutBlockedAgents([{ name: rewritten }]')).toBeGreaterThan(spawn)
  })

  it("the schema render hands every tool's description the session's mods", async () => {
    // The Agent tool's description lists the agents through the mods; any
    // tool's description sees the same mods the turn runs with.
    const seen: unknown[] = []
    const probe = declareTool({
      name: 'Probe',
      argsSchema: { type: 'object' as const, properties: {} },
      description: async (_input: unknown, options: { mods?: unknown }) => {
        seen.push(options.mods)
        return 'Probe tool.'
      },
      call: async () => ({ data: 'ok' }),
    }) as unknown as ToolContract
    const w = engineWorld({
      mods: {},
      extraTools: [probe],
      replies: [{ label: 'answer', text: 'Answer.' }, { label: 'title', querySource: 'rename_generate_name', text: 'A title' }],
    })
    await w.submit('hello')
    await w.finish()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(mods => mods === w.mods)).toBe(true)
  })
})
