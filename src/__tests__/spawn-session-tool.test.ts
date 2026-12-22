import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpawnSessionTool, spawnChildSession } from '../toolkit/builtin/spawnSession'
import { beginRoutineFireTurn, endRoutineFireTurn } from '../routines/routineTurnScope'
import type { SpawnSessionInput } from '../sessions/childSessionSpec'
import {
  setChildSessionSpawner,
  setParentSelectionGetter,
  type ChildSessionSpawnOutcome,
  type ChildSessionSpawnParams,
} from '../sessions/childSessionSpawner'
import { setTemplateChannelForTest } from '../prompting/templateCatalog'
import { installProcessFs, resetProcessFs } from '../utils/fs/runtimeFs'
import { NEXUS_SETTINGS_FILE_NAME, wipeSettingsMemos } from '../settings/settingsStore'
import {
  NoopPlatformCapabilities,
  createEmptyAppState,
  createNoopToolUseContext,
} from '../runtime/testing/noopAdapters'
import type { ToolCallContext } from '../toolkit/toolCallContext'
import { getBrowserTools, getToolsForHostManifest } from '../toolkit/toolRegistry'
import type { BrowserHostManifest } from '../browser/bridge/protocol/manifest'

// The built-in catalog is the authority on effort tiers; this test gives one
// made-up id a tier list so the accepted path is observable without a
// catalog row.
vi.mock('../engine/contextWindow', async importOriginal => {
  const actual = await importOriginal<typeof import('../engine/contextWindow')>()
  return {
    ...actual,
    getAvailableThinkingTiersForModel: (modelId: string | undefined, providerId?: string) =>
      modelId === 'm-tiered' ? ['low', 'high'] : actual.getAvailableThinkingTiersForModel(modelId, providerId),
  }
})

const HOME = '/home/test'
const BRIEF = 'Everything the child needs: the goal, the files, what was ruled out, and what done looks like.'

function input(overrides: Partial<SpawnSessionInput> = {}): SpawnSessionInput {
  return {
    initiation: 'asked',
    title: 'Fix the login redirect',
    task: 'Land the redirect fix.',
    briefing: BRIEF,
    from: 'fresh',
    name: '',
    isolation: '',
    model: '',
    effort: '',
    permissionMode: '',
    cwd: '',
    baseBranch: '',
    branchName: '',
    proposalId: '',
    ...overrides,
  }
}

function ctx(overrides: Record<string, unknown> = {}, sessionId = 'parent-1'): ToolCallContext {
  const appState = createEmptyAppState()
  const base = createNoopToolUseContext({
    tools: [],
    platformCapabilities: new NoopPlatformCapabilities(),
    appState,
    setAppState: () => {},
    sessionId,
    cwd: '/repo',
    projectRoot: '/repo',
  })
  Object.assign(base.options, {
    homeDir: HOME,
    templateType: 'code',
    userSpecifiedProviderId: PROVIDER,
    ...overrides,
  })
  return base
}

function installSettings(providers: unknown, dirs: readonly string[] = []): void {
  const files = new Map<string, string>([
    [`${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`, JSON.stringify({ version: 1, providers })],
  ])
  installProcessFs({
    readFile: async (path: string) => {
      const content = files.get(path)
      if (content === undefined) {
        const err = new Error('ENOENT') as Error & { code?: string }
        err.code = 'ENOENT'
        throw err
      }
      return content
    },
    writeFile: async () => {},
    mkdir: async () => {},
    stat: async (path: string) => {
      if (dirs.includes(path)) return { isDirectory: () => true, isFile: () => false }
      const err = new Error('ENOENT') as Error & { code?: string }
      err.code = 'ENOENT'
      throw err
    },
  } as never)
  wipeSettingsMemos()
}

/** A built-in provider whose catalog publishes no effort tiers. */
const PROVIDER = 'minimax'
const MODEL = 'MiniMax-M3'
const OTHER_MODEL = 'MiniMax-Text-01'
/** A model id the mocked catalog gives tiers to (no built-in row has any here). */
const TIERED_MODEL = 'm-tiered'

beforeEach(() => {
  setTemplateChannelForTest('beta')
  setParentSelectionGetter(() => ({ providerId: PROVIDER, modelId: 'MiniMax-M3' }))
  installSettings({
    activeProviderId: PROVIDER,
    configs: { [PROVIDER]: { apiKey: 'k', enabledModels: [MODEL, OTHER_MODEL, TIERED_MODEL] } },
  })
})

afterEach(() => {
  setTemplateChannelForTest(null)
  setChildSessionSpawner(null)
  setParentSelectionGetter(null)
  resetProcessFs()
  wipeSettingsMemos()
})

/** A spawner that records its params and answers `outcome`. */
function fakeSpawner(outcome: ChildSessionSpawnOutcome | null) {
  const calls: ChildSessionSpawnParams[] = []
  setChildSessionSpawner(async params => {
    calls.push(params)
    return outcome
  })
  return calls
}

describe('SpawnSession — schema', () => {
  it('allows omitted fields without strict mode or extra properties', () => {
    const schema = SpawnSessionTool.argsSchema as unknown as { required: string[]; additionalProperties: boolean }
    expect(SpawnSessionTool.name).toBe('SpawnSession')
    expect(SpawnSessionTool.strict).not.toBe(true)
    expect(SpawnSessionTool.inputJSONSchemaStrict).toBeUndefined()
    expect(schema.additionalProperties).toBe(false)
    expect(schema.required).toEqual([])
  })

  it('accepts proposalId alone and rejects every supplied non-string field', async () => {
    expect(await SpawnSessionTool.checkInput!({ proposalId: 'task_abcd1234' }, ctx())).toEqual({ result: true })
    for (const field of Object.keys(SpawnSessionTool.argsSchema!.properties!)) {
      for (const value of [null, 42, undefined]) {
        const bad = { proposalId: 'task_abcd1234', [field]: value } as unknown as SpawnSessionInput
        expect(await SpawnSessionTool.checkInput!(bad, ctx())).toMatchObject({ result: false, message: `${field} must be a string.` })
        expect((await spawnChildSession(bad, ctx())).data).toBe(`Refused: ${field} must be a string.`)
      }
    }
    expect(await SpawnSessionTool.checkInput!(input(), ctx())).toEqual({ result: true })
  })

  it('is neither read-only nor parallel-safe', () => {
    expect(SpawnSessionTool.readsOnly({} as never)).toBe(false)
    expect(SpawnSessionTool.parallelSafe({} as never)).toBe(false)
  })

  it('describes the tool as registered-not-delivered', async () => {
    const description = await SpawnSessionTool.description({} as never, {} as never)
    expect(description).toContain('registered, not that the task was delivered')
    expect(description).toContain('CHILD SESSION')
  })
})

describe('SpawnSession — the gate', () => {
  it('does not infer worktree isolation from Windows path separator differences', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    await spawnChildSession(input(), ctx({ cwd: 'D:/repo', projectRoot: 'D:\\repo' }))
    expect(calls[0]!.request.isolation).toBe('shared')
    expect(calls[0]!.prepareWorktree).toBeUndefined()
  })

  it('uses the live parent provider rather than changed global or captured defaults', async () => {
    installSettings({ activeProviderId: 'other-provider', configs: {
      'other-provider': { enabledModels: ['other-model'] },
      [PROVIDER]: { enabledModels: [MODEL] },
    } })
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    await spawnChildSession(input({ model: MODEL }), ctx({ userSpecifiedProviderId: 'other-provider' }))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.providerId).toBe(PROVIDER)
  })

  it('refuses an unavailable live parent instead of using a global default', async () => {
    setParentSelectionGetter(() => null)
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    expect((await spawnChildSession(input(), ctx())).data).toContain('no live model selection')
    expect(calls).toHaveLength(0)
  })

  it('refuses headless and inherited routine origins, including proposal-only starts', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    for (const options of [{ isHeadless: true }, { routineOriginId: 'routine-1' }]) {
      expect((await spawnChildSession(input(), ctx(options))).data).toContain('routine turn cannot start')
      expect((await spawnChildSession({ proposalId: 'task_abcdefgh' }, ctx(options))).data).toContain('routine turn cannot start')
    }
    expect(calls).toHaveLength(0)
  })

  it('blocks a session-delivered tick but permits the next ordinary user turn', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    beginRoutineFireTurn('parent-1', 'routine-1')
    try {
      expect((await spawnChildSession(input(), ctx())).data).toContain('routine turn cannot start')
      expect(calls).toHaveLength(0)
    } finally {
      endRoutineFireTurn('parent-1')
    }
    await spawnChildSession(input(), ctx())
    expect(calls).toHaveLength(1)
  })

  it('starts a child on the stable channel too', async () => {
    setTemplateChannelForTest('stable')
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    const { data } = await spawnChildSession(input(), ctx())
    expect(data).not.toMatch(/^Refused: /)
    expect(calls).toHaveLength(1)
  })

  it('refuses from a sub-agent or teammate loop', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    const sub = ctx()
    sub.agentId = 'agent-7'
    expect((await spawnChildSession(input(), sub)).data).toMatch(/sub-agent or teammate cannot start a session/)
    expect((await spawnChildSession(input(), ctx({}, 'subagent-abc'))).data).toMatch(/sub-agent or teammate/)
    expect((await spawnChildSession(input(), ctx({ teammateName: 'worker-a' }))).data).toMatch(/sub-agent or teammate/)
    expect(calls).toEqual([])
  })

  it('refuses from a session type other than code or agent', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    expect((await spawnChildSession(input(), ctx({ templateType: 'team' }))).data).toMatch(/code or agent session only/)
    expect((await spawnChildSession(input(), ctx({ templateType: 'chat' }))).data).toMatch(/code or agent session only/)
    expect(calls).toEqual([])
  })

  it('refuses a malformed request with the field named', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    expect((await spawnChildSession(input({ briefing: 'short' }), ctx())).data).toMatch(/^Refused: briefing must be at least 80/)
    expect((await spawnChildSession(input({ from: 'fork', isolation: 'worktree' }), ctx())).data).toMatch(/fork takes no isolation/)
    expect((await spawnChildSession(input({ permissionMode: 'bypassPermissions' }), ctx())).data).toMatch(/is not allowed under this session's/)
    expect(calls).toEqual([])
  })

  it('refuses when no session manager registered a spawner', async () => {
    const { data } = await spawnChildSession(input(), ctx())
    expect(data).toMatch(/^Refused: child sessions are unavailable here/)
  })

  it('refuses a model the provider has not enabled, and an effort the model does not publish', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    expect((await spawnChildSession(input({ model: 'm-x' }), ctx())).data).toBe(
      `Refused: model "m-x" is not enabled on provider "${PROVIDER}". Enabled: ${MODEL}, ${OTHER_MODEL}, ${TIERED_MODEL}.`,
    )
    expect((await spawnChildSession(input({ model: TIERED_MODEL, effort: 'turbo' }), ctx())).data).toBe(
      `Refused: effort "turbo" is not one model "${TIERED_MODEL}" accepts. Accepted: low, high.`,
    )
    expect((await spawnChildSession(input({ model: MODEL, effort: 'low' }), ctx())).data).toBe(
      `Refused: model "${MODEL}" publishes no effort tiers; leave effort empty.`,
    )
    expect(calls).toEqual([])
  })
})

describe('SpawnSession — forwarding and acknowledgement', () => {
  it('starts minimal fresh and fork requests without unused fields', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    const fresh = { initiation: 'asked', title: 'Fix login', task: 'Fix it.', briefing: BRIEF }
    const fork = { initiation: 'asked', title: 'Fix parser', task: 'Fix it.', from: 'fork' }
    for (const request of [fresh, fork]) {
      expect(await SpawnSessionTool.checkInput!(request, ctx())).toEqual({ result: true })
      expect((await spawnChildSession(request, ctx())).data).toMatch(/^Registered child session/)
    }
    expect(calls.map(c => c.request.from)).toEqual(['fresh', 'fork'])
    expect(calls[0]!.request.permissionMode).toBe('default')
  })

  it('forwards the checked request, the provider and the pinned tier, and says registered, not delivered', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'child-1', name: 'login-fix', sharedCheckout: true, cwd: '/repo' })
    const { data } = await spawnChildSession(input({ name: 'login-fix', model: TIERED_MODEL, effort: 'low' }), ctx())
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      parentSessionId: 'parent-1',
      providerId: PROVIDER,
      thinkingTier: 'low',
      request: {
        from: 'fresh',
        name: 'login-fix',
        model: TIERED_MODEL,
        effort: 'low',
        isolation: 'shared',
        permissionMode: 'default',
        briefing: BRIEF,
        task: 'Land the redirect fix.',
      },
    })
    expect(calls[0]!.prepareWorktree).toBeUndefined()
    expect(data).toMatch(/^Registered child session "login-fix" \(session child-1\)\./)
    expect(data).toContain('does not mean the task has been delivered')
    expect(data).toContain('SHARED directory /repo')
    expect(data).not.toMatch(/\bdelivered\.\s*$/)
  })

  it('a worktree child carries a worktree maker; a shared child none', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'child-2', name: 'wt', sharedCheckout: false, cwd: '/repo/.velloc/worktrees/wt' })
    const { data } = await spawnChildSession(input({ isolation: 'worktree' }), ctx())
    expect(calls[0]!.request.isolation).toBe('worktree')
    expect(typeof calls[0]!.prepareWorktree).toBe('function')
    expect(data).toContain('own worktree at /repo/.velloc/worktrees/wt')
    expect(data).not.toContain('SHARED')
  })

  it('a parent working in a worktree defaults its child to a worktree', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: false })
    await spawnChildSession(input(), ctx({ cwd: '/repo/.velloc/worktrees/mine', projectRoot: '/repo' }))
    expect(calls[0]!.request).toMatchObject({ isolation: 'worktree', isolationRequested: false })
    expect(typeof calls[0]!.prepareWorktree).toBe('function')
  })

  it('relays a runtime refusal and the not-booted case as refusals', async () => {
    fakeSpawner({ ok: false, reason: 'the fork was refused: the transcript ends in a tool call with no recorded answer (c1)' })
    expect((await spawnChildSession(input({ from: 'fork', briefing: '' }), ctx())).data).toBe(
      'Refused: the fork was refused: the transcript ends in a tool call with no recorded answer (c1)',
    )
    fakeSpawner(null)
    expect((await spawnChildSession(input(), ctx())).data).toMatch(/^Refused: the runtime cannot start a session yet/)
  })

  it('a registered session that did not start is reported with its reason, never as running', async () => {
    fakeSpawner({ ok: true, sessionId: 'child-3', name: 'wt', sharedCheckout: false, startFailed: 'the worktree could not be created: branch exists' })
    const { data } = await spawnChildSession(input({ isolation: 'worktree' }), ctx())
    expect(data).toMatch(/^Child session "wt" \(session child-3\) is registered but did not start: the worktree could not be created: branch exists/)
    expect(data).toContain('nothing was shared or run')
    expect(data).not.toContain('Registered child session')
  })

  it('a fork request forwards without a briefing and says what a fork carries', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'forked-1', name: 'parser', sharedCheckout: true, cwd: '/repo' })
    const { data } = await spawnChildSession(input({ from: 'fork', briefing: '', name: 'parser' }), ctx())
    expect(calls[0]!.request.from).toBe('fork')
    expect(calls[0]!.request.briefing).toBeUndefined()
    expect(data).toContain('copy of this conversation up to the last answered message')
  })

  it('without a home directory no model check runs, and the request still forwards', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    const { data } = await spawnChildSession(input({ model: 'anything' }), ctx({ homeDir: undefined }))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.request.model).toBe('anything')
    expect(data).toMatch(/^Registered child session/)
  })

  it('the tool call runs the same path', async () => {
    const spy = vi.fn(async () => ({ ok: true as const, sessionId: 'c', name: 'n', sharedCheckout: true }))
    setChildSessionSpawner(spy)
    const result = await SpawnSessionTool.call(input(), ctx(), async () => ({ behavior: 'allow' as const }), { type: 'assistant', uuid: 'a-1', message: { role: 'assistant', content: [] } } as never)
    expect(spy).toHaveBeenCalledTimes(1)
    expect((result as { data: string }).data).toMatch(/^Registered child session "n"/)
  })
})

describe('SpawnSession — session.spawn', () => {
  type SpawnMods = NonNullable<ToolCallContext['options']['mods']>
  /** Mods whose one `session.spawn` hook is `hook`, handed the event, core and context. */
  function modsWith(hook: NonNullable<SpawnMods['sessionSpawn']>, hooked = true): SpawnMods {
    return { hasSessionSpawnHooks: () => hooked, sessionSpawn: hook } as SpawnMods
  }

  it('raises the checked request with its resolved pins; a deny names the reason and starts nothing', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    const seen: unknown[] = []
    const mods = modsWith(async e => {
      seen.push(e)
      return { deny: 'no child sessions after hours' }
    })
    const { data } = await spawnChildSession(input({ model: TIERED_MODEL, effort: 'high' }), ctx({ mods }))
    expect(data).toBe('Refused: a plugin refused this session: no child sessions after hours')
    expect(calls).toHaveLength(0)
    expect(seen).toEqual([
      {
        from: 'fresh',
        kind: 'side_session',
        initiation: 'asked',
        title: 'Fix the login redirect',
        task: 'Land the redirect fix.',
        briefing: BRIEF,
        name: '',
        isolation: 'shared',
        model: TIERED_MODEL,
        effort: 'high',
        permissionMode: 'default',
        cwd: '',
        parentSessionId: 'parent-1',
        origin: { kind: 'model' },
      },
    ])
  })

  it('core starts the rewrite after checking it again: a lower effort and new text pass; a raised effort, a model not enabled or an empty title throws', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'child-9', name: 'redirect', sharedCheckout: true, cwd: '/repo' })
    const refusals: string[] = []
    const mods = modsWith(async (e, core) => {
      const base = { title: e.title, task: e.task, briefing: e.briefing, name: e.name, model: e.model, effort: e.effort }
      for (const bad of [{ effort: 'max' }, { model: 'not-enabled' }, { title: '' }]) {
        await core({ ...base, ...bad }).then(
          () => refusals.push('started'),
          (error: Error) => refusals.push(error.message),
        )
      }
      return core({ ...base, title: 'Fix the redirect', name: 'redirect', effort: 'low' })
    })
    const { data } = await spawnChildSession(input({ model: TIERED_MODEL, effort: 'high' }), ctx({ mods }))
    expect(refusals).toHaveLength(3)
    expect(refusals[0]).toMatch(/effort/)
    expect(refusals[1]).toMatch(/not-enabled/)
    expect(refusals[2]).toMatch(/title/)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ thinkingTier: 'low', request: { title: 'Fix the redirect', name: 'redirect', effort: 'low' } })
    expect(data).toMatch(/^Registered child session "redirect" \(session child-9\)\./)
  })

  it("a plugin's own call names the plugin, and is told the session it registered", async () => {
    fakeSpawner({ ok: true, sessionId: 'child-4', name: 'lab', sharedCheckout: true })
    const origins: unknown[] = []
    const contexts: unknown[] = []
    const mods = modsWith(async (e, core, _signal, context) => {
      origins.push(e.origin)
      contexts.push(context)
      return core({ title: e.title, task: e.task, briefing: e.briefing, name: e.name, model: e.model, effort: e.effort })
    })
    const registered: unknown[] = []
    const modCallContext = { origin: { plugin: 'lab', tier: 'user' as const }, depth: 1 }
    const context = ctx({ mods })
    context.modCallContext = modCallContext
    context.onChildSessionRegistered = r => registered.push(r)
    await spawnChildSession(input(), context)
    expect(origins).toEqual([{ kind: 'plugin', name: 'lab' }])
    expect(contexts).toEqual([modCallContext])
    expect(registered).toEqual([{ sessionId: 'child-4', name: 'lab', started: true }])
  })

  it('core starts the request once: a second call is refused, and a launch that throws is a refusal, never a retry', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'child-1', name: 'n', sharedCheckout: true })
    const again: string[] = []
    const mods = modsWith(async (e, core) => {
      const rewrite = { title: e.title, task: e.task, briefing: e.briefing, name: e.name, model: e.model, effort: e.effort }
      const first = await core(rewrite)
      await core({ ...rewrite, title: 'Second' }).catch((error: Error) => again.push(error.message))
      return first
    })
    const { data } = await spawnChildSession(input(), ctx({ mods }))
    expect(calls).toHaveLength(1)
    expect(again).toEqual(['this request has already been started'])
    expect(data).toMatch(/^Registered child session "n"/)

    setChildSessionSpawner(async () => {
      throw new Error('disk full')
    })
    const failing = modsWith(async (e, core) =>
      core({ title: e.title, task: e.task, briefing: e.briefing, name: e.name, model: e.model, effort: e.effort }),
    )
    expect((await spawnChildSession(input(), ctx({ mods: failing }))).data).toBe(
      'Refused: the session could not be started: disk full',
    )
  })

  it('with no hook loaded nothing is raised and the request starts as made', async () => {
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: true })
    const hook = vi.fn()
    await spawnChildSession(input(), ctx({ mods: modsWith(hook, false) }))
    expect(hook).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
  })
})

describe('SpawnSession — in the tool pool', () => {
  it('is a default-set tool, and stays in the pool under a hosted catalog', () => {
    expect(getBrowserTools().map(t => t.name)).toContain('SpawnSession')
    const manifest = {
      hostKind: 'nexus',
      capabilities: ['fs', 'model', 'browser'],
      toolNames: [],
      commandNames: [],
      hostedTools: [
        {
          type: 'function',
          name: 'browser_navigate',
          description: 'Navigate the active tab.',
          parameters: { type: 'object', properties: {} },
        },
      ],
    } as unknown as BrowserHostManifest
    const names = getToolsForHostManifest(manifest).map(t => t.name)
    expect(names).toContain('browser_navigate')
    expect(names).toContain('SpawnTeammate')
    expect(names).toContain('SpawnSession')
  })

  it('is not in the overlay set', () => {
    expect(getBrowserTools('glic').map(t => t.name)).not.toContain('SpawnSession')
  })
})

describe('SpawnSession — the worktree carries the allocated family name', () => {
  /** A host Bash that records every git command and answers a sha to `rev-parse`. */
  function gitRecorder() {
    const commands: string[] = []
    const callTool = async ({ args }: { args: Record<string, unknown> }) => {
      const command = String(args.command ?? '')
      commands.push(command)
      return command.includes('rev-parse HEAD') ? 'cafe0001\n' : ''
    }
    return { commands, callTool }
  }

  /** A spawner that allocates names the way the runtime does and calls the
   *  maker inside the spawn, as the coordinator does. */
  function allocatingSpawner(names: string[]) {
    let next = 0
    setChildSessionSpawner(async params => {
      const name = names[next++] ?? 'session'
      const made = await params.prepareWorktree!(name, 'child-0123-abcdefgh')
      if (!made.ok) return { ok: true, sessionId: `s-${name}`, name, sharedCheckout: false, startFailed: made.reason }
      return { ok: true, sessionId: `s-${name}`, name, sharedCheckout: false, cwd: made.cwd }
    })
  }

  function gitCtx(callTool: (p: { args: Record<string, unknown> }) => Promise<unknown>) {
    const base = ctx()
    ;(base as { platformCapabilities: unknown }).platformCapabilities = { browser: { callTool } }
    return base
  }

  beforeEach(() => {
    installSettings(
      { activeProviderId: PROVIDER, configs: { [PROVIDER]: { apiKey: 'k' } } },
      ['/repo/.git'],
    )
  })

  it('a name with spaces yields a valid branch and directory from the allocated slug', async () => {
    allocatingSpawner(['api-docs'])
    const { commands, callTool } = gitRecorder()
    const { data } = await spawnChildSession(input({ name: 'API docs', isolation: 'worktree' }), gitCtx(callTool))
    const add = commands.find(c => c.includes('worktree add'))
    expect(add).toBe(`git -C "/repo" worktree add -b 'session/api-docs' "/repo/.velloc/worktrees/api-docs" 'cafe0001'`)
    expect(data).toContain('own worktree at /repo/.velloc/worktrees/api-docs')
  })

  it('resolves the default base from the alternate target folder, not the parent', async () => {
    installSettings({ activeProviderId: PROVIDER, configs: { [PROVIDER]: { apiKey: 'k' } } }, ['/other/.git'])
    allocatingSpawner(['target'])
    const commands: string[] = []
    const context = gitCtx(async ({ args }) => {
      const command = String(args.command ?? '')
      commands.push(command)
      if (command.includes('rev-parse HEAD')) return command.includes('"/other"') ? 'beef0002\n' : 'cafe0001\n'
      return ''
    })
    await spawnChildSession(input({ isolation: 'worktree', cwd: '/other' }), context)
    expect(commands.find(c => c.includes('worktree add'))).toBe(`git -C "/other" worktree add -b 'session/target' "/other/.velloc/worktrees/target" 'beef0002'`)
    expect(commands.some(c => c.includes('"/repo"') && c.includes('rev-parse HEAD'))).toBe(false)
  })

  it('two unnamed worktree children get distinct branches and directories', async () => {
    allocatingSpawner(['session', 'session-2'])
    const { commands, callTool } = gitRecorder()
    await spawnChildSession(input({ isolation: 'worktree' }), gitCtx(callTool))
    await spawnChildSession(input({ isolation: 'worktree' }), gitCtx(callTool))
    const adds = commands.filter(c => c.includes('worktree add'))
    expect(adds).toHaveLength(2)
    expect(adds[0]).toContain(`-b 'session/session' "/repo/.velloc/worktrees/session"`)
    expect(adds[1]).toContain(`-b 'session/session-2' "/repo/.velloc/worktrees/session-2"`)
  })

  it('an explicit branchName and baseBranch still win, and stay allow-listed', async () => {
    allocatingSpawner(['api-docs'])
    const { commands, callTool } = gitRecorder()
    await spawnChildSession(
      input({ name: 'API docs', isolation: 'worktree', branchName: 'feat/docs', baseBranch: 'main' }),
      gitCtx(callTool),
    )
    const add = commands.find(c => c.includes('worktree add'))
    expect(add).toBe(`git -C "/repo" worktree add -b 'feat/docs' "/repo/.velloc/worktrees/api-docs" 'main'`)
    // The directory still follows the allocated name; only the branch is the caller's.
    const refused = await spawnChildSession(input({ isolation: 'worktree', branchName: 'feat;rm' }), gitCtx(callTool))
    expect(refused.data).toMatch(/^Refused: branchName .* is not a valid git branch name/)
    expect(commands.filter(c => c.includes('worktree add'))).toHaveLength(1)
  })

  it("a mod's copy takes the worktree's place, unless the request names a branch or a base; a deny starts nothing", async () => {
    allocatingSpawner(['one', 'two', 'three', 'four'])
    const { commands, callTool } = gitRecorder()
    const asked: object[] = []
    type Opened = { kind: string; reason?: string; copy?: { path: string } }
    let answer: Opened | null = { kind: 'mod', copy: { path: '/copies/one' } }
    const context = gitCtx(callTool)
    Object.assign(context.options, {
      mods: {
        vcs: {
          hasCopyHooks: () => true,
          open: async (request: object, make: () => Promise<unknown>) => {
            asked.push(request)
            if (answer) return answer
            await make()
            return { kind: 'engine' }
          },
        },
      },
    })
    const start = async (more: Partial<SpawnSessionInput> = {}) =>
      (await spawnChildSession(input({ isolation: 'worktree', ...more }), context)).data
    expect(await start()).toContain('own worktree at /copies/one')
    expect(asked).toEqual([{ name: 'one-abcdefgh', from: '/repo', for: 'session', base: 'head' }])
    answer = { kind: 'denied', reason: 'no more copies' }
    expect(await start()).toContain('did not start: no more copies')
    expect(commands).toEqual([])
    answer = null
    expect(await start()).toContain('own worktree at /repo/.velloc/worktrees/three')
    expect(asked).toHaveLength(3)
    expect(await start({ baseBranch: 'main' })).toContain('own worktree at /repo/.velloc/worktrees/four')
    expect(asked).toHaveLength(3)
  })

  /** The settings and `.git` of `installSettings`, plus directory listings. */
  function installRepoFs(listings: Record<string, string[]>): void {
    const settings = JSON.stringify({ version: 1, providers: { activeProviderId: PROVIDER, configs: { [PROVIDER]: { apiKey: 'k' } } } })
    const missing = () => {
      const err = new Error('ENOENT') as Error & { code?: string }
      err.code = 'ENOENT'
      return err
    }
    installProcessFs({
      readFile: async (path: string) => {
        if (path === `${HOME}/.velloc/${NEXUS_SETTINGS_FILE_NAME}`) return settings
        throw missing()
      },
      writeFile: async () => {},
      mkdir: async () => {},
      stat: async (path: string) => {
        if (path === '/repo/.git') return { isDirectory: () => true, isFile: () => false }
        throw missing()
      },
      readdir: async (path: string) => {
        const names = listings[path]
        if (!names) throw missing()
        return names.map(name => ({ name, isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false }))
      },
    } as never)
    wipeSettingsMemos()
  }

  /** Git that already holds `branches` (full names) and answers a sha to HEAD. */
  function repoGit(branches: string[]) {
    const commands: string[] = []
    const callTool = async ({ args }: { args: Record<string, unknown> }) => {
      const command = String(args.command ?? '')
      commands.push(command)
      if (command.includes('rev-parse HEAD')) return 'cafe0001\n'
      if (command.includes('for-each-ref')) return branches.filter(b => b.startsWith('session/')).join('\n')
      const verify = command.match(/rev-parse --verify --quiet 'refs\/heads\/([^']+)'/)
      if (verify) {
        if (branches.includes(verify[1]!)) return 'beef0002\n'
        throw new Error('exit 1')
      }
      return ''
    }
    return { commands, callTool }
  }

  it('a second family in one repository gets a suffixed branch and directory instead of colliding', async () => {
    // Another family's child already took `session/session` and its directory.
    installRepoFs({ '/repo/.velloc/worktrees': ['session'] })
    allocatingSpawner(['session'])
    const { commands, callTool } = repoGit(['main', 'session/session'])
    const { data } = await spawnChildSession(input({ isolation: 'worktree' }), gitCtx(callTool))
    const add = commands.find(c => c.includes('worktree add'))
    expect(add).toBe(`git -C "/repo" worktree add -b 'session/session-2' "/repo/.velloc/worktrees/session-2" 'cafe0001'`)
    expect(data).toContain('own worktree at /repo/.velloc/worktrees/session-2')
  })

  it('a leftover directory or a branch alone is enough to move to the next free name', async () => {
    installRepoFs({ '/repo/.velloc/worktrees': ['docs', 'docs-2'] })
    allocatingSpawner(['docs', 'notes'])
    const { commands, callTool } = repoGit(['session/notes'])
    await spawnChildSession(input({ isolation: 'worktree' }), gitCtx(callTool))
    await spawnChildSession(input({ isolation: 'worktree' }), gitCtx(callTool))
    const adds = commands.filter(c => c.includes('worktree add'))
    expect(adds[0]).toContain(`-b 'session/docs-3' "/repo/.velloc/worktrees/docs-3"`)
    expect(adds[1]).toContain(`-b 'session/notes-2' "/repo/.velloc/worktrees/notes-2"`)
  })

  it('an explicit branchName that exists is refused with the field named, before anything is created', async () => {
    installRepoFs({})
    const calls = fakeSpawner({ ok: true, sessionId: 'c', name: 'n', sharedCheckout: false })
    const { commands, callTool } = repoGit(['feat/docs'])
    const { data } = await spawnChildSession(input({ isolation: 'worktree', branchName: 'feat/docs' }), gitCtx(callTool))
    expect(data).toMatch(/^Refused: branchName "feat\/docs" already exists in \/repo/)
    expect(calls).toEqual([])
    expect(commands.some(c => c.includes('worktree add'))).toBe(false)
  })

  it('an explicit new branchName keeps its name while the directory moves past a taken one', async () => {
    installRepoFs({ '/repo/.velloc/worktrees': ['api-docs'] })
    allocatingSpawner(['api-docs'])
    const { commands, callTool } = repoGit([])
    await spawnChildSession(input({ isolation: 'worktree', branchName: 'feat/docs' }), gitCtx(callTool))
    const add = commands.find(c => c.includes('worktree add'))
    expect(add).toBe(`git -C "/repo" worktree add -b 'feat/docs' "/repo/.velloc/worktrees/api-docs-2" 'cafe0001'`)
  })
})
