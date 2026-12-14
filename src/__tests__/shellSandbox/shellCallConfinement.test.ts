/**
 * One shell call under the sandbox (F-44): the plan by admission, every
 * refusal, the facts and the note on a result, and the host call helpers.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { EXEC_CONFINEMENT_PRIMITIVE, SPAWN_CONFINEMENT_PRIMITIVE } from '../../browser/bridge/protocol/confinement'
import { WINDOWS_NATIVE_BACKEND, type ConfinementBackend } from '../../permissions/confinementBackend'
import type { ShellAdmission } from '../../permissions/confinementPolicy'
import {
  finishShellCall,
  forgetSandboxDenialsForTesting,
  hostSetupFailureCode,
  planShellCall,
  promptShellUnderSandbox,
  recalledSandboxDenial,
  recalledDenialInsideWorkspace,
  rememberSandboxDenial,
  sandboxInEffect,
  sandboxSetupFailedText,
  sessionWorkspaceRoot,
  withoutUnconfinedArgs,
  type SandboxView,
  type ShellCallPlan,
  type ShellCallQuery,
} from '../../shellSandbox/shellCallConfinement'
import type { WorkspaceStanding, WorkspaceWait } from '../../shellSandbox/ShellSandboxService'
import {
  hostRefusedStart,
  planHostShellCall,
  setupFailedResult,
  withConfinement,
  withConfinementResult,
} from '../../toolkit/builtin/host/shellSandboxCall'

const BACKEND = WINDOWS_NATIVE_BACKEND

function view(over: Partial<SandboxView> = {}, wait: WorkspaceWait = { ready: true }): SandboxView & { waited: string[] } {
  const waited: string[] = []
  return {
    enabled: true,
    backend: BACKEND,
    hostConfines: true,
    standing: () => 'ready',
    whenReady: async root => {
      waited.push(root)
      return wait
    },
    callShape: () => undefined,
    reprepare: async root => {
      waited.push(`reprepare ${root}`)
      return wait
    },
    waited,
    ...over,
  }
}

const query = (over: Partial<ShellCallQuery> = {}): ShellCallQuery => ({
  toolName: 'PowerShell',
  mode: 'acceptEdits',
  admission: 'acceptEditsWrite',
  sessionId: 'session-1',
  workspaceRoot: 'C:\\work\\project',
  hostTakesPolicy: true,
  ...over,
})

const CONFINED: ShellCallPlan = {
  kind: 'confined',
  policy: { level: 'workspace-write', workspace_root: 'C:\\work\\project', session_id: 'session-1' },
  facts: { level: 'workspace-write', denied: false, setupFailed: false },
}

describe('planShellCall', () => {
  it('confines a command acceptEdits ran without asking, after the workspace is ready', async () => {
    const on = view()
    expect(await planShellCall(on, query())).toEqual(CONFINED)
    expect(on.waited).toEqual(['C:\\work\\project'])
  })

  it.each<[ShellAdmission | undefined, string]>([
    ['personApproved', 'default'],
    ['allowRule', 'acceptEdits'],
    ['readOnly', 'plan'],
    ['other', 'acceptEdits'],
    [undefined, 'acceptEdits'],
    ['acceptEditsWrite', 'bypassPermissions'],
    ['acceptEditsWrite', 'dontAsk'],
  ])('runs a call admitted as %s in mode %s unconfined, with level none recorded', async (admission, mode) => {
    const on = view()
    expect(await planShellCall(on, query({ admission, mode }))).toEqual({
      kind: 'unconfined',
      facts: { level: 'none', denied: false, setupFailed: false },
    })
    expect(on.waited).toEqual([])
  })

  it('leaves a tool that is not a shell tool unconfined', async () => {
    expect((await planShellCall(view(), query({ toolName: 'Read' }))).kind).toBe('unconfined')
  })

  const notInEffect: Array<[string, SandboxView, Partial<ShellCallQuery>]> = [
    ['the setting off', view({ enabled: false }), {}],
    ['no backend', view({ backend: undefined }), {}],
    ['an unavailable backend', view({ backend: { ...BACKEND, available: false, unavailableReason: 'start-refused' } }), {}],
    ['a backend without the level', view({ backend: { ...BACKEND, levels: [] } }), {}],
    ['a host that takes no policy on any shell call', view({ hostConfines: false }), {}],
    ['a session without a project folder', view(), { workspaceRoot: undefined }],
    ['a project whose preparation failed', view({ standing: () => 'failed' }), {}],
    ['a project the person declined', view({ standing: () => 'declined' }), {}],
    ['a folder no session was built for', view({ standing: () => 'unknown' }), {}],
  ]

  it.each(notInEffect)('runs what acceptEdits runs on its own as with the setting off with %s', async (_name, sandbox, over) => {
    const waited = (sandbox as SandboxView & { waited: string[] }).waited
    waited.length = 0
    expect(await planShellCall(sandbox, query(over))).toEqual({ kind: 'unconfined' })
    expect(await planShellCall(sandbox, query({ ...over, admission: 'personApproved' }))).toEqual({ kind: 'unconfined' })
    expect(waited).toEqual([])
  })

  it.each(notInEffect)('refuses a call the auto-run admitted with %s', async (_name, sandbox, over) => {
    const plan = await planShellCall(sandbox, query({ ...over, admission: 'sandboxAutoRun' }))
    expect(plan.kind).toBe('refused')
    if (plan.kind !== 'refused') return
    expect(plan.facts).toEqual({ level: 'workspace-write', denied: false, setupFailed: true })
    expect(plan.text).toContain('[sandbox] The command was not run.')
  })

  it('runs a call through a shell the backend cannot confine as with the setting off, and refuses it from the auto-run', async () => {
    expect(await planShellCall(view(), query({ toolName: 'Bash' }))).toEqual({
      kind: 'unconfined',
      facts: { level: 'none', denied: false, setupFailed: false },
    })
    const plan = await planShellCall(view(), query({ toolName: 'Bash', admission: 'sandboxAutoRun' }))
    expect(plan.kind).toBe('refused')
    if (plan.kind === 'refused') expect(plan.text).toContain('cannot confine this shell')
  })

  it.each<[WorkspaceStanding]>([['ready'], ['preparing'], ['pending']])(
    'confines a call the auto-run admitted while the project is %s',
    async standing => {
      const on = view({ standing: () => standing })
      expect(await planShellCall(on, query({ admission: 'sandboxAutoRun' }))).toEqual(CONFINED)
      expect(on.waited).toEqual(['C:\\work\\project'])
    },
  )

  const refusals: Array<[string, SandboxView, Partial<ShellCallQuery>, string]> = [
    ['a host that takes no policy on this path', view(), { hostTakesPolicy: false }, 'cannot start a confined command'],
    ['a call without a session', view(), { sessionId: undefined }, 'belongs to no session'],
    ['a workspace that failed while the call waited', view({}, { ready: false, reason: 'too-wide' }), {}, '(too-wide)'],
    ['a workspace declined while the call waited', view({}, { ready: false, reason: 'declined' }), {}, 'no longer in use'],
    ['a stopped wait', view({}, { ready: false, reason: 'stopped' }), {}, 'was stopped'],
  ]

  it.each(refusals)('refuses a call admitted as confined instead of running it unconfined with %s', async (_name, sandbox, over, words) => {
    for (const admission of ['acceptEditsWrite', 'sandboxAutoRun'] as const) {
      const plan = await planShellCall(sandbox, query({ ...over, admission }))
      expect(plan.kind).toBe('refused')
      if (plan.kind !== 'refused') return
      expect(plan.facts).toEqual({ level: 'workspace-write', denied: false, setupFailed: true })
      expect(plan.text).toContain('[sandbox] The command was not run.')
      expect(plan.text).toContain(words)
      expect(plan.text).toContain('`unconfined` set to true')
    }
  })

  it('does not wait for a workspace when the host cannot take the policy', async () => {
    const on = view()
    await planShellCall(on, query({ hostTakesPolicy: false }))
    expect(on.waited).toEqual([])
  })

  it('hands the stop signal to the wait', async () => {
    const stop = new AbortController()
    let seen: AbortSignal | undefined
    const on = view({
      whenReady: async (_root, signal) => {
        seen = signal
        return { ready: true }
      },
    })
    await planShellCall(on, query({ signal: stop.signal }))
    expect(seen).toBe(stop.signal)
  })
})

describe('sandboxSetupFailedText', () => {
  it('is worded apart from a permission refusal and names the way to ask', () => {
    const text = sandboxSetupFailedText('WORKSPACE_NOT_PREPARED')
    expect(text).toContain('could not be set up')
    expect(text).toContain('(WORKSPACE_NOT_PREPARED)')
    expect(text).toContain('`unconfined_reason`')
    expect(text).not.toMatch(/denied/i)
  })
})

describe('withoutUnconfinedArgs', () => {
  it('returns the same input when neither argument is there', () => {
    const input = { command: 'ls' }
    expect(withoutUnconfinedArgs(input)).toBe(input)
  })

  it('drops both arguments and keeps the rest', () => {
    expect(
      withoutUnconfinedArgs({ command: 'ls', unconfined: true, unconfined_reason: 'needs the cache', timeout: 5 }),
    ).toEqual({ command: 'ls', timeout: 5 })
  })
})

describe('hostSetupFailureCode', () => {
  it('finds the host codes for a refused confined start and nothing else', () => {
    expect(hostSetupFailureCode('CONFINEMENT_SETUP_FAILED: no token')).toBe('CONFINEMENT_SETUP_FAILED')
    expect(hostSetupFailureCode('x CONFINEMENT_UNAVAILABLE')).toBe('CONFINEMENT_UNAVAILABLE')
    expect(hostSetupFailureCode('WORKSPACE_NOT_PREPARED')).toBe('WORKSPACE_NOT_PREPARED')
    expect(hostSetupFailureCode('INVALID_ARGS: bad')).toBeUndefined()
  })
})

describe('finishShellCall', () => {
  const confined = { kind: 'confined' as const, facts: { level: 'workspace-write' as const, denied: false, setupFailed: false } }

  it('marks a sandbox-denied run and writes its note', () => {
    const finished = finishShellCall(confined, BACKEND, {
      exitCode: 1,
      errorOutput: 'Set-Content : Access to the path C:\\other\\a.txt is denied.',
    })
    expect(finished.facts).toEqual({ level: 'workspace-write', denied: true, setupFailed: false })
    expect(finished.deniedLine).toContain('C:\\other\\a.txt')
    expect(finished.note).toContain('unconfined')
  })

  it('marks a denial under the workspace root the call was confined to', () => {
    const policy = { workspace_root: 'C:\\work\\proj' }
    const errorOutput = 'Set-Content : Access to the path C:\\work\\proj\\a.txt is denied.'
    const finished = finishShellCall({ ...confined, policy }, BACKEND, { exitCode: 1, errorOutput })
    expect(finished.insideWorkspace).toBe(true)
    expect(finished.note).toContain('moved into the workspace')
    expect(finishShellCall(confined, BACKEND, { exitCode: 1, errorOutput })).not.toHaveProperty('insideWorkspace')
  })

  it('leaves a clean run, a failure of another kind and an unconfined run unmarked', () => {
    expect(finishShellCall(confined, BACKEND, { exitCode: 0, errorOutput: 'Access is denied' })).toEqual({
      facts: confined.facts,
    })
    expect(finishShellCall(confined, BACKEND, { exitCode: 2, errorOutput: 'file not found' })).toEqual({
      facts: confined.facts,
    })
    const none = { kind: 'unconfined' as const, facts: { level: 'none' as const, denied: false, setupFailed: false } }
    expect(finishShellCall(none, BACKEND, { exitCode: 1, errorOutput: 'Access is denied' })).toEqual({
      facts: none.facts,
    })
  })

  it('keeps the facts when there is no finished run or no backend', () => {
    expect(finishShellCall(confined, BACKEND, undefined)).toEqual({ facts: confined.facts })
    expect(finishShellCall(confined, undefined, { exitCode: 1, errorOutput: 'Access is denied' })).toEqual({
      facts: confined.facts,
    })
  })
})

describe('remembered denials', () => {
  beforeEach(() => forgetSandboxDenialsForTesting())

  it('recalls the denied line by session and command', () => {
    rememberSandboxDenial('s1', 'npm ci', 'EPERM: operation not permitted')
    expect(recalledDenialInsideWorkspace('s1', 'npm ci')).toBe(false)
    rememberSandboxDenial('s1', 'npm ci', 'EPERM: operation not permitted', true)
    expect(recalledDenialInsideWorkspace('s1', 'npm ci')).toBe(true)
    expect(recalledDenialInsideWorkspace('s2', 'npm ci')).toBe(false)
    rememberSandboxDenial('s1', 'npm ci', 'EPERM: operation not permitted')
    expect(recalledDenialInsideWorkspace('s1', 'npm ci')).toBe(false)
    expect(recalledSandboxDenial('s1', 'npm ci')).toBe('EPERM: operation not permitted')
    expect(recalledSandboxDenial('s2', 'npm ci')).toBeUndefined()
    expect(recalledSandboxDenial('s1', 'npm test')).toBeUndefined()
    expect(recalledSandboxDenial(undefined, 'npm ci')).toBeUndefined()
  })

  it('keeps nothing without a session or a command', () => {
    rememberSandboxDenial(undefined, 'npm ci', 'x')
    rememberSandboxDenial('s1', '', 'x')
    expect(recalledSandboxDenial('s1', '')).toBeUndefined()
  })

  it('drops the oldest entry past its bound', () => {
    for (let i = 0; i <= 200; i++) rememberSandboxDenial('s1', `cmd ${i}`, `line ${i}`)
    expect(recalledSandboxDenial('s1', 'cmd 0')).toBeUndefined()
    expect(recalledSandboxDenial('s1', 'cmd 1')).toBe('line 1')
    expect(recalledSandboxDenial('s1', 'cmd 200')).toBe('line 200')
  })
})

describe('planHostShellCall', () => {
  const call = (viaSpawn: boolean, served: string[]) =>
    planHostShellCall({
      view: view(),
      toolName: 'PowerShell',
      mode: 'acceptEdits',
      admission: 'acceptEditsWrite',
      sessionId: 'session-1',
      workspaceRoot: 'C:\\work\\project',
      viaSpawn,
      hostServes: primitive => served.includes(primitive),
    })

  it('needs the advert of the path the call takes', async () => {
    expect((await call(true, [SPAWN_CONFINEMENT_PRIMITIVE])).kind).toBe('confined')
    expect((await call(false, [EXEC_CONFINEMENT_PRIMITIVE])).kind).toBe('confined')
    expect((await call(true, [EXEC_CONFINEMENT_PRIMITIVE])).kind).toBe('refused')
    expect((await call(false, [SPAWN_CONFINEMENT_PRIMITIVE])).kind).toBe('refused')
    expect((await call(false, [])).kind).toBe('refused')
  })
})

describe('withConfinement', () => {
  const policy = CONFINED.kind === 'confined' ? CONFINED.policy : undefined

  it('drops a policy the model wrote when the call has none, as with the setting off', () => {
    const args = { command: 'ls', confinement: { level: 'workspace-write' } }
    expect(withConfinement(args, undefined)).toEqual({ command: 'ls' })
  })

  it('returns the args themselves for an unconfined call that names no policy', () => {
    const args = { command: 'ls' }
    expect(withConfinement(args, undefined)).toBe(args)
  })

  it('sets the plan policy and drops one the model wrote', () => {
    expect(withConfinement({ command: 'ls', confinement: { level: 'none' } }, policy)).toEqual({
      command: 'ls',
      confinement: policy,
    })
    expect(withConfinement({ command: 'ls', confinement: { level: 'none' } }, undefined)).toEqual({
      command: 'ls',
    })
  })
})

describe('hostRefusedStart', () => {
  it('reads a refusal code off a thrown error', () => {
    const fromMessage = hostRefusedStart(CONFINED, new Error('WORKSPACE_NOT_PREPARED: root is not prepared'))
    expect(fromMessage).toMatchObject({
      exit_code: 1,
      confinement: { level: 'workspace-write', denied: false, setupFailed: true },
    })
    expect(String(fromMessage?.output)).toContain('(WORKSPACE_NOT_PREPARED)')
    const coded = Object.assign(new Error('could not start'), { code: 'CONFINEMENT_SETUP_FAILED' })
    expect(hostRefusedStart(CONFINED, coded)).toBeDefined()
  })

  it('reads a refusal code off the code fields of an answer', () => {
    expect(hostRefusedStart(CONFINED, { ok: false, error: { code: 'CONFINEMENT_UNAVAILABLE' } })).toBeDefined()
    expect(hostRefusedStart(CONFINED, { service_code: 'CONFINEMENT_SETUP_FAILED' })).toBeDefined()
    expect(hostRefusedStart(CONFINED, { params: { code: 'WORKSPACE_NOT_PREPARED' } })).toBeDefined()
    expect(
      hostRefusedStart(CONFINED, { error: { code: 'powershell_failed', params: { service_code: 'WORKSPACE_NOT_PREPARED' } } }),
    ).toBeDefined()
  })

  it('ignores a code that only the command printed, other errors, and calls that were not confined', () => {
    expect(hostRefusedStart(CONFINED, { stdout: 'CONFINEMENT_SETUP_FAILED', exit_code: 1 })).toBeUndefined()
    expect(hostRefusedStart(CONFINED, new Error('spawn failed: CONFINEMENT_SETUP_FAILED mentioned later'))).toBeUndefined()
    expect(hostRefusedStart(CONFINED, new Error('INVALID_ARGS: bad'))).toBeUndefined()
    expect(hostRefusedStart({ kind: 'unconfined' }, new Error('CONFINEMENT_SETUP_FAILED: x'))).toBeUndefined()
    expect(hostRefusedStart(null, new Error('CONFINEMENT_SETUP_FAILED: x'))).toBeUndefined()
  })
})

describe('withConfinementResult', () => {
  beforeEach(() => forgetSandboxDenialsForTesting())
  const record = { sessionId: 'session-1', command: 'Set-Content C:\\other\\a.txt hi' }
  const backend = { backend: BACKEND as ConfinementBackend | undefined }

  it('returns the result itself for a call planned with the setting off', () => {
    const data = { output: 'ok', exit_code: 0 }
    expect(withConfinementResult(data, undefined, null, backend, record)).toBe(data)
    expect(withConfinementResult(data, undefined, { kind: 'unconfined' }, backend, record)).toBe(data)
    expect(withConfinementResult('text', undefined, { kind: 'unconfined' }, backend, record)).toBe('text')
  })

  it('adds the facts to a structured result', () => {
    expect(withConfinementResult({ output: 'ok', exit_code: 0 }, undefined, CONFINED, backend, record)).toEqual({
      output: 'ok',
      exit_code: 0,
      confinement: { level: 'workspace-write', denied: false, setupFailed: false },
    })
    const none: ShellCallPlan = { kind: 'unconfined', facts: { level: 'none', denied: false, setupFailed: false } }
    expect(withConfinementResult({ output: 'Access is denied', exit_code: 1 }, undefined, none, backend, record)).toEqual({
      output: 'Access is denied',
      exit_code: 1,
      confinement: { level: 'none', denied: false, setupFailed: false },
    })
  })

  it('appends the note after the output of a sandbox-denied run and remembers the line', () => {
    const out = withConfinementResult(
      { output: 'Access to the path C:\\other\\a.txt is denied.', exit_code: 1 },
      undefined,
      CONFINED,
      backend,
      record,
    ) as { output: string; confinement: unknown }
    expect(out.output.startsWith('Access to the path C:\\other\\a.txt is denied.\n\n')).toBe(true)
    expect(out.output).toContain('unconfined')
    expect(out.confinement).toEqual({ level: 'workspace-write', denied: true, setupFailed: false })
    expect(recalledSandboxDenial('session-1', record.command)).toContain('C:\\other\\a.txt')
  })

  it('reads the streams of the host answer when the result is text', () => {
    const raw = { stdout: '', stderr: 'Access is denied.', exit_code: 1 }
    const out = withConfinementResult('Command exited with code 1.\nAccess is denied.', raw, CONFINED, backend, record)
    expect(String(out).startsWith('Command exited with code 1.\nAccess is denied.\n\n')).toBe(true)
    expect(withConfinementResult('fine', { stdout: 'fine', stderr: '', exit_code: 0 }, CONFINED, backend, record)).toBe(
      'fine',
    )
  })

  it('leaves a result that never finished in the foreground without a note', () => {
    const moved = { backgrounded: true, task_id: 't1' }
    expect(withConfinementResult(moved, undefined, CONFINED, backend, record)).toEqual({
      ...moved,
      confinement: { level: 'workspace-write', denied: false, setupFailed: false },
    })
  })
})

describe('setupFailedResult', () => {
  it('is a failed result carrying the facts', () => {
    const facts = { level: 'workspace-write' as const, denied: false, setupFailed: true }
    expect(setupFailedResult('text', facts)).toEqual({ output: 'text', exit_code: 1, confinement: facts })
  })
})

describe('promptShellUnderSandbox', () => {
  const plain = (name: string) => ({ name, argsSchema: { properties: { command: {} } } })
  const sandboxed = (name: string) => ({ name, argsSchema: { properties: { command: {}, unconfined: {} } } })

  it('withholds the host shell from a session whose shell tools are sandboxed and include no Bash', () => {
    expect(promptShellUnderSandbox('bash', [plain('Read'), sandboxed('PowerShell')])).toBeUndefined()
  })

  it('states it for a sandboxed session that has its Bash tool', () => {
    expect(promptShellUnderSandbox('bash', [sandboxed('Bash'), sandboxed('PowerShell')])).toBe('bash')
  })

  it('states it for a session the sandbox changed no tool of, with or without a Bash tool', () => {
    expect(promptShellUnderSandbox('bash', [plain('Bash'), plain('PowerShell')])).toBe('bash')
    expect(promptShellUnderSandbox('bash', [plain('PowerShell')])).toBe('bash')
    expect(promptShellUnderSandbox('bash', [plain('Read')])).toBe('bash')
    expect(promptShellUnderSandbox('bash', [{ name: 'Read' }])).toBe('bash')
    expect(promptShellUnderSandbox(undefined, [])).toBeUndefined()
  })

  it('takes a tool for sandboxed only when it is a shell tool', () => {
    expect(promptShellUnderSandbox('bash', [sandboxed('Read')])).toBe('bash')
  })
})

describe('sandboxInEffect', () => {
  const root = 'C:\\work\\project'

  it.each<[WorkspaceStanding, boolean]>([
    ['ready', true],
    ['preparing', true],
    ['pending', true],
    ['failed', false],
    ['declined', false],
    ['unknown', false],
  ])('for a project that is %s: %s', (standing, expected) => {
    expect(sandboxInEffect(view({ standing: () => standing }), root)).toBe(expected)
  })

  it('needs the setting, a backend with the level, a host that takes the policy and a project', () => {
    expect(sandboxInEffect(view(), root)).toBe(true)
    expect(sandboxInEffect(view({ enabled: false }), root)).toBe(false)
    expect(sandboxInEffect(view({ backend: undefined }), root)).toBe(false)
    expect(sandboxInEffect(view({ backend: { ...BACKEND, available: false } }), root)).toBe(false)
    expect(sandboxInEffect(view({ backend: { ...BACKEND, levels: [] } }), root)).toBe(false)
    expect(sandboxInEffect(view({ hostConfines: false }), root)).toBe(false)
    expect(sandboxInEffect(view(), undefined)).toBe(false)
  })

  it('asks the standing of the project it is given', () => {
    const asked: string[] = []
    sandboxInEffect(view({ standing: r => (asked.push(r), 'ready') }), root)
    expect(asked).toEqual([root])
  })
})

describe('sessionWorkspaceRoot', () => {
  it('is the project folder in the host form, and undefined without one', () => {
    expect(sessionWorkspaceRoot({ projectRoot: 'C:\\work\\project', cwd: 'C:\\work\\project' })).toBe('C:\\work\\project')
    expect(sessionWorkspaceRoot({ projectRoot: undefined, cwd: 'C:\\work' })).toBeUndefined()
    expect(sessionWorkspaceRoot({ projectRoot: '', cwd: 'C:\\work' })).toBeUndefined()
  })
})
