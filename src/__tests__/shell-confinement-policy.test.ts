/**
 * Shell confinement (F-44): the decision per call, whether a shell tool is
 * offered, recognising a sandbox denial from a backend description, the note
 * added to a denied result, and the unconfined-run arguments. Every check runs
 * against two descriptions so nothing rests on one platform.
 */
import { describe, expect, it } from 'vitest'
import {
  WINDOWS_NATIVE_BACKEND,
  type ConfinementBackend,
  type ConfinementLevel,
} from '../permissions/confinementBackend'
import {
  canConfineShell,
  decideConfinement,
  isShellToolOffered,
  type ConfinementQuery,
  type ShellAdmission,
} from '../permissions/confinementPolicy'
import { classifySandboxDenial, sandboxDenialNote, type SandboxDenial } from '../permissions/sandboxDenial'
import { readUnconfinedRequest, UNCONFINED_ARG, UNCONFINED_REASON_ARG } from '../permissions/unconfinedRequest'
import type { ShellKind } from '../utils/shellWords'

/** A made-up backend in another dialect: a read-only file system, both shells, both levels. */
const READ_ONLY_FS_BACKEND: ConfinementBackend = {
  id: 'test-read-only-fs',
  available: true,
  levels: ['read-only', 'workspace-write'],
  unsupportedShells: [],
  enforcement: 'full',
  gaps: [],
  confines: { writes: true, reads: false, network: true },
  preparation: 'instant',
  denialSignatures: ['Read-only file system', 'write refused … outside the box'],
  modelNotes: ['made-up-note'],
  denialHints: [
    { signature: 'fork blocked', note: 'piped-child-processes-fail' },
    { signature: 'box rule 7', note: 'made-up-note' },
  ],
  tempVariables: ['TMPDIR'],
}

const BACKENDS = [WINDOWS_NATIVE_BACKEND, READ_ONLY_FS_BACKEND] as const
const SHELLS: ShellKind[] = ['bash', 'powershell']
const ADMISSIONS: ShellAdmission[] = ['personApproved', 'allowRule', 'acceptEditsWrite', 'readOnly', 'other']
const MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk', 'auto', undefined]

const query = (over: Partial<ConfinementQuery>): ConfinementQuery => ({
  inEffect: true,
  mode: 'acceptEdits',
  admission: 'acceptEditsWrite',
  shell: 'powershell',
  backend: READ_ONLY_FS_BACKEND,
  ...over,
})
const runAt = (level: ConfinementLevel) => ({ kind: 'run', level })

describe.each(BACKENDS)('decideConfinement with $id', backend => {
  const shell = SHELLS.find(s => !backend.unsupportedShells.includes(s))!

  it('confines what acceptEdits runs on its own at workspace-write', () => {
    expect(decideConfinement(query({ backend, shell }))).toEqual(runAt('workspace-write'))
  })

  it('runs a call the person approved on an ask unconfined', () => {
    expect(decideConfinement(query({ backend, shell, admission: 'personApproved' }))).toEqual(runAt('none'))
  })

  it('runs a call an allow rule admitted unconfined', () => {
    expect(decideConfinement(query({ backend, shell, admission: 'allowRule' }))).toEqual(runAt('none'))
  })

  it('runs a call the read-only commands or plan mode admitted unconfined', () => {
    expect(decideConfinement(query({ backend, shell, admission: 'readOnly' }))).toEqual(runAt('none'))
    expect(decideConfinement(query({ backend, shell, admission: 'readOnly', mode: 'plan' }))).toEqual(runAt('none'))
    expect(decideConfinement(query({ backend, shell, admission: 'readOnly', mode: 'default' }))).toEqual(runAt('none'))
  })

  it('runs everything unconfined in bypassPermissions and dontAsk', () => {
    for (const admission of ADMISSIONS) {
      expect(decideConfinement(query({ backend, shell, admission, mode: 'bypassPermissions' }))).toEqual(runAt('none'))
      expect(decideConfinement(query({ backend, shell, admission, mode: 'dontAsk' }))).toEqual(runAt('none'))
    }
  })

  it('runs an admission the table does not name unconfined', () => {
    expect(decideConfinement(query({ backend, shell, admission: 'other' }))).toEqual(runAt('none'))
  })

  it('confines a write acceptEdits ran on its own whatever mode is passed, but for bypass and dontAsk', () => {
    for (const mode of ['default', 'plan', 'auto', undefined]) {
      expect(decideConfinement(query({ backend, shell, mode }))).toEqual(runAt('workspace-write'))
    }
  })

  it('confines nothing while the sandbox is not in effect', () => {
    for (const admission of ADMISSIONS) {
      for (const s of SHELLS) {
        expect(decideConfinement(query({ backend, shell: s, admission, inEffect: false }))).toEqual(runAt('none'))
      }
    }
  })

  it('runs what acceptEdits runs on its own unconfined when the backend is not available or absent', () => {
    for (const admission of ADMISSIONS) {
      expect(decideConfinement(query({ backend: { ...backend, available: false }, shell, admission }))).toEqual(
        runAt('none'),
      )
      expect(decideConfinement(query({ backend: undefined, shell, admission }))).toEqual(runAt('none'))
    }
  })

  it('runs it unconfined at a level the backend lacks', () => {
    expect(decideConfinement(query({ backend: { ...backend, levels: ['read-only'] }, shell }))).toEqual(runAt('none'))
  })

  it('confines a call the auto-run admitted, in every mode', () => {
    for (const mode of MODES) {
      expect(decideConfinement(query({ backend, shell, mode, admission: 'sandboxAutoRun' }))).toEqual(
        runAt('workspace-write'),
      )
    }
  })

  it('refuses, never runs unconfined, a call the auto-run admitted that cannot be confined', () => {
    const refuse = (reason: string) => ({ kind: 'refuse', reason })
    const auto = (over: Partial<ConfinementQuery>) =>
      decideConfinement(query({ backend, shell, admission: 'sandboxAutoRun', ...over }))
    expect(auto({ inEffect: false })).toEqual(refuse('not-in-effect'))
    expect(auto({ backend: undefined })).toEqual(refuse('backend-unavailable'))
    expect(auto({ backend: { ...backend, available: false } })).toEqual(refuse('backend-unavailable'))
    expect(auto({ backend: { ...backend, levels: ['read-only'] } })).toEqual(refuse('level-unsupported'))
    expect(auto({ backend: { ...backend, unsupportedShells: [shell] } })).toEqual(refuse('shell-not-confined'))
  })

  it('never returns the reserved read-only level', () => {
    for (const admission of ADMISSIONS) {
      for (const mode of MODES) {
        for (const s of SHELLS) {
          const decision = decideConfinement(query({ backend, shell: s, admission, mode }))
          expect(decision).not.toEqual(runAt('read-only'))
          expect(decideConfinement(query({ backend, shell: s, admission: 'sandboxAutoRun', mode }))).not.toEqual(
            runAt('read-only'),
          )
        }
      }
    }
  })
})

describe('decideConfinement and a shell the backend does not confine', () => {
  it('runs what acceptEdits runs on its own through such a shell unconfined, as with the setting off', () => {
    expect(WINDOWS_NATIVE_BACKEND.unsupportedShells).toContain('bash')
    expect(decideConfinement(query({ backend: WINDOWS_NATIVE_BACKEND, shell: 'bash' }))).toEqual(runAt('none'))
    const powershellOnly = { ...READ_ONLY_FS_BACKEND, unsupportedShells: ['bash'] as ShellKind[] }
    expect(decideConfinement(query({ backend: powershellOnly, shell: 'bash' }))).toEqual(runAt('none'))
    expect(decideConfinement(query({ backend: powershellOnly, shell: 'powershell' }))).toEqual(runAt('workspace-write'))
  })

  it('says whether a call through a shell can be confined', () => {
    expect(canConfineShell({ inEffect: true, backend: WINDOWS_NATIVE_BACKEND, shell: 'powershell' })).toBe(true)
    expect(canConfineShell({ inEffect: true, backend: WINDOWS_NATIVE_BACKEND, shell: 'bash' })).toBe(false)
    expect(canConfineShell({ inEffect: false, backend: WINDOWS_NATIVE_BACKEND, shell: 'powershell' })).toBe(false)
    expect(canConfineShell({ inEffect: true, backend: undefined, shell: 'powershell' })).toBe(false)
  })

  it('leaves its calls that would not be confined unconfined', () => {
    expect(
      decideConfinement(query({ backend: WINDOWS_NATIVE_BACKEND, shell: 'bash', admission: 'personApproved' })),
    ).toEqual(runAt('none'))
  })
})

describe('isShellToolOffered', () => {
  it('offers every shell tool while the sandbox is not in effect', () => {
    for (const backend of [...BACKENDS, undefined]) {
      for (const shell of SHELLS) expect(isShellToolOffered({ inEffect: false, backend, shell })).toBe(true)
    }
  })

  it('withdraws a shell the backend does not confine while the sandbox is in effect', () => {
    expect(isShellToolOffered({ inEffect: true, backend: WINDOWS_NATIVE_BACKEND, shell: 'bash' })).toBe(false)
    expect(isShellToolOffered({ inEffect: true, backend: WINDOWS_NATIVE_BACKEND, shell: 'powershell' })).toBe(true)
    for (const shell of SHELLS) {
      expect(isShellToolOffered({ inEffect: true, backend: READ_ONLY_FS_BACKEND, shell })).toBe(true)
    }
  })

  it('withdraws nothing when the backend is missing or not available', () => {
    for (const shell of SHELLS) {
      expect(isShellToolOffered({ inEffect: true, backend: undefined, shell })).toBe(true)
      expect(
        isShellToolOffered({ inEffect: true, backend: { ...WINDOWS_NATIVE_BACKEND, available: false }, shell }),
      ).toBe(true)
    }
  })
})

type Sample = { stderr: string; line: string; notes: string[] }

const WINDOWS_SAMPLES: Record<string, Sample> = {
  'command prompt': { stderr: 'Access is denied.\r\n', line: 'Access is denied.', notes: [] },
  'Windows PowerShell': {
    stderr: [
      "Set-Content : Access to the path 'C:\\Users\\dev\\notes.txt' is denied.",
      'At line:1 char:1',
      '    + CategoryInfo          : PermissionDenied: (C:\\Users\\dev\\notes.txt:String) [Set-Content], UnauthorizedAccessException',
      '',
    ].join('\r\n'),
    line: "Set-Content : Access to the path 'C:\\Users\\dev\\notes.txt' is denied.",
    notes: [],
  },
  'PowerShell 7': {
    stderr: "\u001b[31;1mSet-Content: \u001b[31;1mAccess to the path 'C:\\Users\\dev\\notes.txt' is denied.\u001b[0m\n",
    line: "Set-Content: Access to the path 'C:\\Users\\dev\\notes.txt' is denied.",
    notes: [],
  },
  'a Git for Windows tool': {
    stderr: "cp: cannot create regular file 'C:/Users/dev/x.txt': Permission denied\n",
    line: "cp: cannot create regular file 'C:/Users/dev/x.txt': Permission denied",
    notes: [],
  },
  'git, with a final full stop': {
    stderr: 'error: unable to create file out/a.txt: Permission denied.\n',
    line: 'error: unable to create file out/a.txt: Permission denied.',
    notes: [],
  },
  Python: {
    stderr: ['Traceback (most recent call last):', "PermissionError: [Errno 13] Permission denied: 'C:\\Users\\dev\\x.txt'"].join('\n'),
    line: "PermissionError: [Errno 13] Permission denied: 'C:\\Users\\dev\\x.txt'",
    notes: [],
  },
  Node: {
    stderr: ['node:internal/child_process:420', '', 'Error: spawn EPERM', "  errno: -4048, code: 'EPERM'"].join('\n'),
    line: 'Error: spawn EPERM',
    notes: [],
  },
  'a Perl script': {
    stderr: 'Permission denied at /home/dev/tool.pl line 42.\n',
    line: 'Permission denied at /home/dev/tool.pl line 42.',
    notes: [],
  },
}

const READ_ONLY_FS_SAMPLES: Record<string, Sample> = {
  'a refused write': {
    stderr: "touch: cannot touch '/home/dev/x': Read-only file system\n",
    line: "touch: cannot touch '/home/dev/x': Read-only file system",
    notes: [],
  },
  'a signature with a gap, any case': {
    stderr: 'tool: WRITE REFUSED for /etc/hosts OUTSIDE THE BOX\nfork blocked\nbox rule 7\n',
    line: 'tool: WRITE REFUSED for /etc/hosts OUTSIDE THE BOX',
    notes: ['piped-child-processes-fail', 'made-up-note'],
  },
}

describe.each([
  { backend: WINDOWS_NATIVE_BACKEND, samples: WINDOWS_SAMPLES, foreign: READ_ONLY_FS_SAMPLES },
  { backend: READ_ONLY_FS_BACKEND, samples: READ_ONLY_FS_SAMPLES, foreign: WINDOWS_SAMPLES },
])('classifySandboxDenial with $backend.id', ({ backend, samples, foreign }) => {
  const level = backend.levels[0]!

  it.each(Object.entries(samples))('recognises %s', (_name, sample) => {
    expect(classifySandboxDenial({ exitCode: 1, stderr: sample.stderr, level }, backend)).toEqual({
      denied: true,
      level,
      line: sample.line,
      notes: sample.notes,
    })
  })

  it("does not recognise another backend's messages", () => {
    for (const sample of Object.values(foreign)) {
      expect(classifySandboxDenial({ exitCode: 1, stderr: sample.stderr, level }, backend)).toEqual({ denied: false })
    }
  })

  it('never reports a zero exit or a missing exit code', () => {
    for (const sample of Object.values(samples)) {
      for (const exitCode of [0, null, undefined]) {
        expect(classifySandboxDenial({ exitCode, stderr: sample.stderr, level }, backend)).toEqual({ denied: false })
      }
    }
  })

  it('never reports a call that ran unconfined', () => {
    for (const sample of Object.values(samples)) {
      expect(classifySandboxDenial({ exitCode: 1, stderr: sample.stderr, level: 'none' }, backend)).toEqual({
        denied: false,
      })
    }
  })

  it('does not report an unrelated failure', () => {
    const unrelated = ['error TS2304: Cannot find name "x".', 'npm ERR! code ELIFECYCLE', 'exit status 2', ''].join('\n')
    expect(classifySandboxDenial({ exitCode: 1, stderr: unrelated, level }, backend)).toEqual({ denied: false })
    expect(classifySandboxDenial({ exitCode: 2, stderr: '', level }, backend)).toEqual({ denied: false })
  })

  it('shortens a very long line', () => {
    const stderr = `${Object.values(samples)[0]!.line} ${'x'.repeat(500)}`
    const found = classifySandboxDenial({ exitCode: 5, stderr, level }, backend)
    expect(found.denied && found.line.length).toBe(301)
  })

  it('strips terminal control sequences beyond colour codes', () => {
    const base = Object.values(samples)[0]!.line
    const stderr = `\u001b]0;a title\u0007\u001b[?25l${base}\u001b[?25h\n`
    expect(classifySandboxDenial({ exitCode: 1, stderr, level }, backend)).toMatchObject({
      denied: true,
      line: base,
    })
  })

  it('never strips a control sequence across a line break', () => {
    const base = Object.values(samples)[0]!.line
    const stderr = `\u001b]0;an unterminated title\n${base}\n`
    expect(classifySandboxDenial({ exitCode: 1, stderr, level }, backend)).toMatchObject({
      denied: true,
      line: base,
    })
  })

  it('does not cut a surrogate pair in half', () => {
    const base = Object.values(samples)[0]!.line
    const filler = `${base} ${'x'.repeat(299 - base.length - 1)}`
    const stderr = `${filler}\u{1F600}tail`
    const found = classifySandboxDenial({ exitCode: 1, stderr, level }, backend)
    if (!found.denied) throw new Error('expected a denial')
    expect(found.line).toBe(`${filler}…`)
  })
})

describe('classifySandboxDenial and a signature held to the line end', () => {
  const level = 'workspace-write'

  it('does not take an ssh sign-in refusal for a denial', () => {
    const signIn = ['git@github.com: Permission denied (publickey).', 'fatal: Could not read from remote repository.'].join('\n')
    expect(classifySandboxDenial({ exitCode: 128, stderr: signIn, level }, WINDOWS_NATIVE_BACKEND)).toEqual({ denied: false })
    const retry = 'Permission denied, please try again.\n'
    expect(classifySandboxDenial({ exitCode: 255, stderr: retry, level }, WINDOWS_NATIVE_BACKEND)).toEqual({ denied: false })
  })
})

describe('classifySandboxDenial hints', () => {
  it('takes a hint only from the matched error, up to the next matching line', () => {
    const stderr = ['Read-only file system', 'Read-only file system again', 'fork blocked'].join('\n')
    const found = classifySandboxDenial({ exitCode: 1, stderr, level: 'workspace-write' }, READ_ONLY_FS_BACKEND)
    expect(found).toMatchObject({ denied: true, line: 'Read-only file system', notes: [] })
  })

  it('reads the continuation lines of the matched error for a hint', () => {
    const withHint = {
      ...WINDOWS_NATIVE_BACKEND,
      denialHints: [{ signature: 'UnauthorizedAccessException', note: 'made-up-note' }],
    }
    const found = classifySandboxDenial(
      { exitCode: 1, stderr: WINDOWS_SAMPLES['Windows PowerShell']!.stderr, level: 'workspace-write' },
      withHint,
    )
    expect(found).toMatchObject({ denied: true, line: WINDOWS_SAMPLES['Windows PowerShell']!.line, notes: ['made-up-note'] })
  })

  it('carries a hint the Windows description would add, without knowing the platform', () => {
    const withHint = {
      ...WINDOWS_NATIVE_BACKEND,
      denialHints: [{ signature: 'spawn EPERM', note: 'piped-child-processes-fail' }],
    }
    const found = classifySandboxDenial(
      { exitCode: 1, stderr: WINDOWS_SAMPLES.Node!.stderr, level: 'workspace-write' },
      withHint,
    )
    expect(found).toMatchObject({ denied: true, notes: ['piped-child-processes-fail'] })
  })
})

type Denied = Extract<SandboxDenial, { denied: true }>

describe('a denial that names a path under the workspace root', () => {
  const ROOT = 'C:\\work\\proj'
  const denied = (stderr: string, workspaceRoot: string | undefined = ROOT, backend = WINDOWS_NATIVE_BACKEND) =>
    classifySandboxDenial({ exitCode: 1, stderr, level: 'workspace-write', workspaceRoot }, backend)

  it('is marked, whichever separator and letter case the error uses', () => {
    expect(denied('Set-Content : Access to the path C:\\work\\proj\\src\\a.txt is denied.')).toMatchObject({
      denied: true,
      insideWorkspace: true,
    })
    expect(denied("Access to the path 'c:/WORK/proj/a.txt' is denied.")).toMatchObject({ insideWorkspace: true })
  })

  it('is not marked for a path elsewhere, a sibling folder, the root itself or an unknown root', () => {
    for (const stderr of [
      'Access to the path C:\\other\\a.txt is denied.',
      'Access to the path C:\\work\\proj-two\\a.txt is denied.',
      'Access to the path C:\\work\\proj is denied.',
    ]) {
      expect(denied(stderr)).toMatchObject({ denied: true })
      expect(denied(stderr)).not.toHaveProperty('insideWorkspace')
    }
    expect(denied('Access to the path C:\\work\\proj\\a.txt is denied.', '')).not.toHaveProperty('insideWorkspace')
  })

  it('is not marked by the path of the failing script in the lines after the matched one', () => {
    const stderr = ["Set-Content : Access to the path 'C:\\other\\a.txt' is denied.", 'At C:\\work\\proj\\build.ps1:3 char:1'].join('\n')
    expect(denied(stderr)).not.toHaveProperty('insideWorkspace')
  })

  it('is not marked on a backend that prepares nothing lasting', () => {
    const instant = { ...WINDOWS_NATIVE_BACKEND, preparation: 'instant' as const }
    expect(denied('Access to the path C:\\work\\proj\\a.txt is denied.', ROOT, instant)).not.toHaveProperty(
      'insideWorkspace',
    )
  })

  it('adds to the note that a moved-in file may be the cause and that revoking and preparing again repairs it', () => {
    const found = denied('Access to the path C:\\work\\proj\\a.txt is denied.')
    if (!found.denied) throw new Error('expected a denial')
    const note = sandboxDenialNote(found)
    expect(note).toContain('moved into the workspace after it was prepared')
    expect(note).toContain('revoking the project')
    expect(note).toContain('tell the user')
    const { insideWorkspace: _marked, ...elsewhere } = found
    expect(sandboxDenialNote(elsewhere)).not.toContain('moved into the workspace')
  })
})

describe('sandboxDenialNote', () => {
  const plain: Denied = { denied: true, level: 'workspace-write', line: 'Read-only file system', notes: [] }

  it('names the level, quotes the line and gives the two ways forward', () => {
    const note = sandboxDenialNote(plain)
    expect(note).toContain('inside the sandbox at the workspace-write level')
    expect(note).toContain('Stopped: Read-only file system')
    expect(note).toContain("only under the workspace root and in the session's private temporary directory")
    expect(note).toContain('Do not try another way of making the same change')
    expect(note).toContain('do the work within those locations')
    expect(note).toContain(`\`${UNCONFINED_ARG}\` set to true`)
    expect(note).toContain(`\`${UNCONFINED_REASON_ARG}\``)
    expect(note).toContain('That asks the user')
  })

  it('states the read-only boundary for the reserved level', () => {
    const note = sandboxDenialNote({ ...plain, level: 'read-only' })
    expect(note).toContain('may not create, change or delete any file')
    expect(note).not.toContain('workspace root')
  })

  it('adds the words of each hint, and a placeholder for an unknown one', () => {
    const note = sandboxDenialNote({ ...plain, notes: ['piped-child-processes-fail', 'made-up-note'] })
    expect(note).toContain('inherited or ignored streams works')
    expect(note).toContain('(made-up-note)')
  })

  it('names no platform, shell or programming interface in its shared wording', () => {
    const note = sandboxDenialNote({ ...plain, notes: ['piped-child-processes-fail'] })
    const shared = note.replace('Stopped: Read-only file system', '')
    expect(shared).not.toMatch(/windows|linux|mac|powershell|bash|\bcmd\b|node|win32|token|acl|EPERM/i)
  })
})

describe('readUnconfinedRequest', () => {
  const reason = 'The build writes its cache to the user profile.'
  const confined = { enabled: true, decision: { kind: 'run', level: 'workspace-write' } } as const
  const unconfined = { enabled: true, decision: { kind: 'run', level: 'none' } } as const
  const refused = { enabled: true, decision: { kind: 'refuse', reason: 'backend-unavailable' } } as const

  it('reads an ordinary call as no request', () => {
    expect(readUnconfinedRequest({ command: 'ls' }, confined)).toEqual({ kind: 'absent' })
    expect(readUnconfinedRequest({ [UNCONFINED_ARG]: false }, confined)).toEqual({ kind: 'absent' })
    for (const flag of [undefined, null, false]) {
      expect(readUnconfinedRequest({ [UNCONFINED_ARG]: flag, [UNCONFINED_REASON_ARG]: ' \n' }, confined)).toEqual({
        kind: 'absent',
      })
    }
  })

  it('ignores the arguments with the setting off', () => {
    expect(
      readUnconfinedRequest({ [UNCONFINED_ARG]: true, [UNCONFINED_REASON_ARG]: reason }, { ...confined, enabled: false }),
    ).toEqual({ kind: 'absent' })
    expect(readUnconfinedRequest({ [UNCONFINED_ARG]: 'yes' }, { ...confined, enabled: false })).toEqual({
      kind: 'absent',
    })
  })

  it('asks for a well-formed request on a confined or refused call, the reason on one line', () => {
    expect(readUnconfinedRequest({ [UNCONFINED_ARG]: true, [UNCONFINED_REASON_ARG]: reason }, confined)).toEqual({
      kind: 'ask',
      reason,
    })
    expect(
      readUnconfinedRequest({ [UNCONFINED_ARG]: true, [UNCONFINED_REASON_ARG]: '  The build\r\n\twrites  it.\n' }, refused),
    ).toEqual({ kind: 'ask', reason: 'The build writes it.' })
  })

  it('asks nothing for a request on a call that runs unconfined anyway', () => {
    expect(readUnconfinedRequest({ [UNCONFINED_ARG]: true, [UNCONFINED_REASON_ARG]: reason }, unconfined)).toEqual({
      kind: 'noop',
    })
  })

  it('refuses the flag without a reason', () => {
    for (const blank of [undefined, null, '', '  \n\t ']) {
      const request = readUnconfinedRequest({ [UNCONFINED_ARG]: true, [UNCONFINED_REASON_ARG]: blank }, confined)
      expect(request.kind).toBe('invalid')
      expect(request.kind === 'invalid' && request.message).toContain('without a reason')
      expect(request.kind === 'invalid' && request.message).toContain('The command did not run.')
    }
  })

  it('refuses a reason without the flag', () => {
    for (const flag of [undefined, null, false]) {
      const request = readUnconfinedRequest({ [UNCONFINED_ARG]: flag, [UNCONFINED_REASON_ARG]: reason }, confined)
      expect(request.kind === 'invalid' && request.message).toContain(`without \`${UNCONFINED_ARG}\` set to true`)
    }
  })

  it('refuses arguments of the wrong type, and a malformed request on an unconfined call', () => {
    expect(readUnconfinedRequest({ [UNCONFINED_ARG]: 'true', [UNCONFINED_REASON_ARG]: reason }, confined).kind).toBe(
      'invalid',
    )
    expect(readUnconfinedRequest({ [UNCONFINED_ARG]: true, [UNCONFINED_REASON_ARG]: 42 }, confined).kind).toBe('invalid')
    expect(readUnconfinedRequest({ [UNCONFINED_ARG]: true }, unconfined).kind).toBe('invalid')
  })
})
