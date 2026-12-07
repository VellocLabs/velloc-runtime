import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  vetFileRead,
  vetFileWrite,
  liesUnderRoot,
  grantedRoots,
  proposeAllowRules,
  fileAskSuggestions,
  type FilePermissionContext,
} from '../permissions/filesystemPermission'

const CWD = 'D:/work/proj'
const base = (over: Partial<FilePermissionContext> = {}): FilePermissionContext => ({
  cwd: CWD,
  projectRoot: CWD,
  ...over,
})

describe('vetFileWrite', () => {
  it('deny rule → deny (highest precedence)', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      ruleLists: { allow: [], deny: ['Write(src/**)'], ask: [] },
    }))
    expect(result.behavior).toBe('deny')
  })

  it('plan file carve-out → allow (before safety check)', async () => {
    const result = await vetFileWrite('Write', { file_path: '.velloc/plans/sess.md' }, base({
      planFilePath: '.velloc/plans/sess.md',
    }))
    expect(result.behavior).toBe('allow')
  })

  it('memory dir carve-out → allow', async () => {
    const result = await vetFileWrite('Write', { file_path: 'D:/home/.velloc/projects/p/memory/x.md' }, base({
      memoryDir: 'D:/home/.velloc/projects/p/memory',
    }))
    expect(result.behavior).toBe('allow')
  })

  it('dangerous dir (.git) → ask (safety check)', async () => {
    const result = await vetFileWrite('Write', { file_path: '.git/config' }, base())
    expect(result.behavior).toBe('ask')
  })

  it('.velloc internal state (plans) → allow, .velloc config (agents) → ask', async () => {
    expect((await vetFileWrite('Write', { file_path: '.velloc/plans/x.md' }, base())).behavior).toBe('allow')
    expect((await vetFileWrite('Write', { file_path: '.velloc/agents/x.md' }, base())).behavior).toBe('ask')
  })

  it('dangerous file (.bashrc) → ask', async () => {
    const result = await vetFileWrite('Write', { file_path: '.bashrc' }, base())
    expect(result.behavior).toBe('ask')
  })

  it('suspicious Windows pattern → ask', async () => {
    const result = await vetFileWrite('Write', { file_path: 'GIT~1/config' }, base())
    expect(result.behavior).toBe('ask')
  })

  it('ask rule → ask (survives bypass)', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      ruleLists: { allow: [], deny: [], ask: ['Write(src/**)'] },
    }))
    expect(result.behavior).toBe('ask')
  })

  it('acceptEdits + working dir → allow', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      mode: 'acceptEdits',
    }))
    expect(result.behavior).toBe('allow')
  })

  it('acceptEdits + outside working dir → ask (not auto-allowed)', async () => {
    const result = await vetFileWrite('Write', { file_path: 'D:/other/x.ts' }, base({
      mode: 'acceptEdits',
    }))
    expect(result.behavior).toBe('ask')
  })

  it('allow rule → allow', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      ruleLists: { allow: ['Write(src/**)'], deny: [], ask: [] },
    }))
    expect(result.behavior).toBe('allow')
  })

  it('default (no rules, default mode, in working dir) → ask, a working-directory reason', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base())
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toMatchObject({ type: 'workingDir' })
  })

  it('acceptEdits in working dir → allow; outside it still asks', async () => {
    expect((await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({ mode: 'acceptEdits' }))).behavior).toBe('allow')
    expect((await vetFileWrite('Write', { file_path: 'E:/elsewhere/a.ts' }, base({ mode: 'acceptEdits' }))).behavior).toBe('ask')
  })

  it('an ask rule is checked before the internal carve-out', async () => {
    const memoryDir = 'D:/home/.velloc/projects/p/memory'
    const free = await vetFileWrite('Write', { file_path: `${memoryDir}/x.md` }, base({ memoryDir }))
    expect(free.behavior).toBe('allow')
    const asked = await vetFileWrite('Write', { file_path: `${memoryDir}/x.md` }, base({
      memoryDir,
      ruleLists: { allow: [], deny: [], ask: [`Write(${memoryDir}/**)`] },
    }))
    expect(asked.behavior).toBe('ask')
  })

  it('the internal carve-out leaves out a sensitive file name', async () => {
    const memoryDir = 'D:/home/.velloc/projects/p/memory'
    const result = await vetFileWrite('Write', { file_path: `${memoryDir}/.bashrc` }, base({ memoryDir, mode: 'acceptEdits' }))
    expect(result.behavior).toBe('ask')
  })

  it('by-source deny rules are checked', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      denyRuleBook: { projectSettings: ['Write(src/**)'] },
    }))
    expect(result.behavior).toBe('deny')
  })
})

describe('vetFileRead', () => {
  it('UNC path → ask', async () => {
    const result = await vetFileRead('Read', { file_path: '\\\\server\\share\\x' }, base())
    expect(result.behavior).toBe('ask')
  })

  it('suspicious Windows pattern → ask', async () => {
    const result = await vetFileRead('Read', { file_path: 'SETTIN~1.JSON' }, base())
    expect(result.behavior).toBe('ask')
  })

  it('read deny rule → deny', async () => {
    const result = await vetFileRead('Read', { file_path: 'secrets/key.txt' }, base({
      ruleLists: { allow: [], deny: ['Read(secrets/**)'], ask: [] },
    }))
    expect(result.behavior).toBe('deny')
  })

  it('read ask rule → ask', async () => {
    const result = await vetFileRead('Read', { file_path: 'private/x' }, base({
      ruleLists: { allow: [], deny: [], ask: ['Read(private/**)'] },
    }))
    expect(result.behavior).toBe('ask')
  })

  it('edit-implies-read: Edit allow rule → read allowed', async () => {
    const result = await vetFileRead('Read', { file_path: 'src/a.ts' }, base({
      ruleLists: { allow: ['Edit(src/**)'], deny: [], ask: [] },
    }))
    expect(result.behavior).toBe('allow')
  })

  it('working dir → allow (reads always allowed in working dir)', async () => {
    const result = await vetFileRead('Read', { file_path: 'src/a.ts' }, base())
    expect(result.behavior).toBe('allow')
  })

  it('memory dir → allow', async () => {
    const result = await vetFileRead('Read', { file_path: 'D:/home/.velloc/projects/p/memory/x.md' }, base({
      memoryDir: 'D:/home/.velloc/projects/p/memory',
    }))
    expect(result.behavior).toBe('allow')
  })

  it('read allow rule → allow', async () => {
    const result = await vetFileRead('Read', { file_path: 'D:/data/x.csv' }, base({
      ruleLists: { allow: ['Read(D:/data/**)'], deny: [], ask: [] },
    }))
    expect(result.behavior).toBe('allow')
  })

  it('outside working dir with no rules → ask, a working-directory reason', async () => {
    const result = await vetFileRead('Read', { file_path: 'D:/totally/elsewhere/x' }, base())
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toMatchObject({ type: 'workingDir' })
  })

  it('the folder of a loaded skill is readable without an ask; a read deny rule still wins', async () => {
    const skillDirs = ['E:/plugins/kit/skills/review']
    expect((await vetFileRead('Read', { file_path: 'E:/plugins/kit/skills/review/notes.md' }, base({ skillDirs }))).behavior).toBe('allow')
    expect((await vetFileRead('Read', { file_path: 'E:/plugins/kit/skills/other/notes.md' }, base({ skillDirs }))).behavior).toBe('ask')
    expect((await vetFileRead('Read', { file_path: 'E:/plugins/kit/skills/review/notes.md' }, base({
      skillDirs,
      ruleLists: { allow: [], deny: ['Read(E:/plugins/**)'], ask: [] },
    }))).behavior).toBe('deny')
  })

  it('Glob/Grep check the folder they search: an absolute pattern its folder, else path', async () => {
    expect((await vetFileRead('Glob', { pattern: 'D:/elsewhere/**/*.ts' }, base())).behavior).toBe('ask')
    expect((await vetFileRead('Grep', { pattern: 'x', path: 'D:/elsewhere' }, base())).behavior).toBe('ask')
    expect((await vetFileRead('Glob', { pattern: 'src/**/*.ts' }, base())).behavior).toBe('allow')
    expect((await vetFileRead('Grep', { pattern: 'x' }, base())).behavior).toBe('allow')
    // The folder grant ("Allow reading this folder") covers a search of the folder itself.
    const granted = base({ ruleLists: { allow: ['Read(D:/elsewhere/**)'], deny: [], ask: [] } })
    expect((await vetFileRead('Grep', { pattern: 'x', path: 'D:/elsewhere' }, granted)).behavior).toBe('allow')
  })

  it('no file_path → allow (Glob/Grep with no explicit path)', async () => {
    const result = await vetFileRead('Glob', {}, base())
    expect(result.behavior).toBe('allow')
  })
})

describe('root resolution', () => {
  const HOME = 'D:/home/user'

  it('~/ pattern resolves against homeDir', async () => {
    const result = await vetFileWrite('Write', { file_path: `${HOME}/docs/x.txt` }, base({
      homeDir: HOME,
      denyRuleBook: { userSettings: ['Write(~/docs/**)'] },
    }))
    expect(result.behavior).toBe('deny')
  })

  it('~/ pattern does not match paths outside homeDir', async () => {
    const result = await vetFileWrite('Write', { file_path: 'D:/other/docs/x.txt' }, base({
      homeDir: HOME,
      denyRuleBook: { userSettings: ['Write(~/docs/**)'] },
    }))
    expect(result.behavior).toBe('ask')
  })

  it('/abs pattern resolves against projectRoot', async () => {
    const result = await vetFileWrite('Write', { file_path: `${CWD}/src/a.ts` }, base({
      denyRuleBook: { projectSettings: ['Write(/src/**)'] },
    }))
    expect(result.behavior).toBe('deny')
  })

  it('// pattern resolves against filesystem root', async () => {
    const result = await vetFileRead('Read', { file_path: 'D:/etc/passwd' }, base({
      denyRuleBook: { userSettings: ['Read(D:/etc/**)'] },
    }))
    expect(result.behavior).toBe('deny')
  })

  it('rootless pattern (./x or x) matches anywhere', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      denyRuleBook: { userSettings: ['Write(./src/**)'] },
    }))
    expect(result.behavior).toBe('deny')
  })
})

describe('per-source attribution', () => {
  it('deny rule reports its source', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      denyRuleBook: { projectSettings: ['Write(src/**)'] },
    }))
    expect(result.behavior).toBe('deny')
    expect(result.verdictReason).toEqual({
      type: 'rule',
      rule: 'Write(src/**)',
      source: 'projectSettings',
    })
  })

  it('allow rule reports its source', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      allowRuleBook: { userSettings: ['Write(src/**)'] },
    }))
    expect(result.behavior).toBe('allow')
    expect(result.verdictReason).toEqual({
      type: 'rule',
      rule: 'Write(src/**)',
      source: 'userSettings',
    })
  })

  it('higher-precedence source wins when multiple sources match', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      denyRuleBook: {
        userSettings: ['Write(src/**)'],
        localSettings: ['Write(src/**)'],
      },
    }))
    expect(result.behavior).toBe('deny')
    expect(result.verdictReason?.type).toBe('rule')
    if (result.verdictReason?.type === 'rule') {
      expect(result.verdictReason.source).toBe('userSettings')
    }
  })

  it('a rule the managed layer also holds is attributed to the managed layer', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      denyRuleBook: {
        userSettings: ['Write(src/**)'],
        policySettings: ['Write(src/**)'],
      },
    }))
    expect(result.verdictReason).toEqual({ type: 'rule', rule: 'Write(src/**)', source: 'policySettings' })
  })

  it('ruleLists fallback reports source as unknown', async () => {
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({
      ruleLists: { allow: [], deny: ['Write(src/**)'], ask: [] },
    }))
    expect(result.behavior).toBe('deny')
    expect(result.verdictReason).toEqual({
      type: 'rule',
      rule: 'Write(src/**)',
      source: 'unknown',
    })
  })
})

describe('working-directory model', () => {
  it('grantedRoots returns projectRoot + cwd + additional dirs', () => {
    const ctx = base({
      extraWorkspaceRoots: new Map([
        ['D:/extra1', { path: 'D:/extra1', source: 'user' }],
        ['D:/extra2', { path: 'D:/extra2', source: 'user' }],
      ]),
    })
    const dirs = grantedRoots(ctx)
    expect(dirs).toContain(CWD)
    expect(dirs).toContain('D:/extra1')
    expect(dirs).toContain('D:/extra2')
  })

  it('liesUnderRoot is case-insensitive', () => {
    expect(liesUnderRoot('D:/Work/Proj/src/a.ts', 'd:/work/proj', CWD)).toBe(true)
    expect(liesUnderRoot('D:/WORK/PROJ/src/a.ts', 'D:/work/proj', CWD)).toBe(true)
  })

  it('liesUnderRoot rejects path traversal (..)', () => {
    expect(liesUnderRoot('D:/work/proj/../outside.ts', 'D:/work/proj', CWD)).toBe(false)
    expect(liesUnderRoot('D:/work/proj/src/../../outside.ts', 'D:/work/proj', CWD)).toBe(false)
  })

  it('liesUnderRoot allows nested paths without traversal', () => {
    expect(liesUnderRoot('D:/work/proj/src/a.ts', 'D:/work/proj', CWD)).toBe(true)
    expect(liesUnderRoot('D:/work/proj/src/deep/nested/b.ts', 'D:/work/proj', CWD)).toBe(true)
  })

  it('liesUnderRoot exact match is inside', () => {
    expect(liesUnderRoot('D:/work/proj', 'D:/work/proj', CWD)).toBe(true)
  })

  it('liesUnderRoot rejects paths outside the base', () => {
    expect(liesUnderRoot('D:/other/x.ts', 'D:/work/proj', CWD)).toBe(false)
    expect(liesUnderRoot('D:/work/proj2/x.ts', 'D:/work/proj', CWD)).toBe(false)
  })
})

describe('read carve-outs', () => {
  const CONFIG_HOME = 'D:/home/.velloc'
  const ctx = base({ configHome: CONFIG_HOME, homeDir: 'D:/home' })

  it('plan file is readable', async () => {
    const result = await vetFileRead('Read', { file_path: '.velloc/plans/sess.md' }, base({
      planFilePath: '.velloc/plans/sess.md',
    }))
    expect(result.behavior).toBe('allow')
  })

  it('memory dir is readable', async () => {
    const result = await vetFileRead('Read', { file_path: 'D:/home/.velloc/projects/p/memory/x.md' }, base({
      memoryDir: 'D:/home/.velloc/projects/p/memory',
    }))
    expect(result.behavior).toBe('allow')
  })

  it('project storage dir (transcripts, tool-details, tasks) is readable', async () => {
    const result = await vetFileRead('Read', { file_path: `${CONFIG_HOME}/projects/p/sess/transcript.jsonl` }, ctx)
    expect(result.behavior).toBe('allow')
  })

  it('teams dir is readable', async () => {
    const result = await vetFileRead('Read', { file_path: `${CONFIG_HOME}/teams/team1/tasks.jsonl` }, ctx)
    expect(result.behavior).toBe('allow')
  })

  it('skills dirs (user + project) are readable', async () => {
    expect((await vetFileRead('Read', { file_path: 'D:/home/.velloc/skills/my-skill/SKILL.md' }, ctx)).behavior).toBe('allow')
    expect((await vetFileRead('Read', { file_path: '.velloc/skills/proj-skill/SKILL.md' }, ctx)).behavior).toBe('allow')
  })

  it('.velloc internal-state subdirs are readable', async () => {
    expect((await vetFileRead('Read', { file_path: '.velloc/plans/x.md' }, ctx)).behavior).toBe('allow')
    expect((await vetFileRead('Read', { file_path: '.velloc/sessions/sess/x.json' }, ctx)).behavior).toBe('allow')
  })
})

describe('scratchpad carve-out', () => {
  const SCRATCH = 'D:/home/.velloc/projects/p/sess-fs/scratch'

  it('writes to the scratchpad dir are allowed without prompt', async () => {
    const result = await vetFileWrite('Write', { file_path: `${SCRATCH}/draft.md` }, base({
      freeWriteDir: SCRATCH,
    }))
    expect(result.behavior).toBe('allow')
  })

  it('nested scratchpad paths are allowed', async () => {
    const result = await vetFileWrite('Write', { file_path: `${SCRATCH}/sub/dir/temp.json` }, base({
      freeWriteDir: SCRATCH,
    }))
    expect(result.behavior).toBe('allow')
  })

  it('a path NOT under the configured scratchpad is NOT carved out', async () => {
    const result = await vetFileWrite('Write', { file_path: 'D:/elsewhere/scratch/draft.md' }, base({
      freeWriteDir: SCRATCH,
    }))
    expect(result.behavior).toBe('ask')
  })

  it('reads from the scratchpad are allowed', async () => {
    const result = await vetFileRead('Read', { file_path: `${SCRATCH}/draft.md` }, base({
      freeWriteDir: SCRATCH,
    }))
    expect(result.behavior).toBe('allow')
  })

  it('a scratchpad under the 8.3 short temp form is carved out after links resolve', async () => {
    const { fs } = linkFs({ 'C:/Users/RUNNER~1': 'C:/Users/runneradmin' })
    const scratch = 'C:/Users/RUNNER~1/AppData/Local/Temp/velloc/s/123456789012/scratchpad'
    const result = await vetFileWrite('Write', { file_path: `${scratch}/main.txt` }, base({ freeWriteDir: scratch, fs }))
    expect(result.behavior).toBe('allow')
  })

  it('a link inside the scratchpad that resolves out of it is not carved out', async () => {
    const { fs } = linkFs({ [`${SCRATCH}/link`]: 'D:/outside' })
    const result = await vetFileWrite('Write', { file_path: `${SCRATCH}/link/x.txt` }, base({ freeWriteDir: SCRATCH, fs }))
    expect(result.behavior).toBe('ask')
  })

  it('a link replacing the scratchpad directory itself is not carved out', async () => {
    const { fs } = linkFs({ [SCRATCH]: 'D:/outside' })
    const result = await vetFileWrite('Write', { file_path: `${SCRATCH}/draft.md` }, base({ freeWriteDir: SCRATCH, fs }))
    expect(result.behavior).toBe('ask')
  })

  it('a link from the workspace into the scratchpad is not carved out', async () => {
    const { fs } = linkFs({ 'D:/work/proj/tmp': SCRATCH })
    const result = await vetFileWrite('Write', { file_path: 'D:/work/proj/tmp/x.txt' }, base({ freeWriteDir: SCRATCH, fs }))
    expect(result.behavior).toBe('ask')
  })

  it('a scratchpad file named in the long form is carved out', async () => {
    const { fs } = linkFs({ 'C:/Users/RUNNER~1': 'C:/Users/runneradmin' })
    const scratch = 'C:/Users/RUNNER~1/AppData/Local/Temp/velloc/s/123456789012/scratchpad'
    const long = 'C:/Users/runneradmin/AppData/Local/Temp/velloc/s/123456789012/scratchpad/main.txt'
    const result = await vetFileWrite('Write', { file_path: long }, base({ freeWriteDir: scratch, fs }))
    expect(result.behavior).toBe('allow')
  })
})

describe('per-task workspace carve-out', () => {
  const TASK_WS = 'D:/home/.velloc/projects/p/sess-fs/tasks/task-1/workspace'

  it('writes to a task workspace dir are allowed without prompt', async () => {
    const result = await vetFileWrite('Write', { file_path: `${TASK_WS}/output.txt` }, base({
      taskWorkspaceDirs: [TASK_WS],
    }))
    expect(result.behavior).toBe('allow')
  })

  it('multiple task workspaces are all writable', async () => {
    const ws2 = 'D:/home/.velloc/projects/p/sess-fs/tasks/task-2/workspace'
    const result = await vetFileWrite('Write', { file_path: `${ws2}/x.json` }, base({
      taskWorkspaceDirs: [TASK_WS, ws2],
    }))
    expect(result.behavior).toBe('allow')
  })

  it('a path NOT under any configured task workspace is NOT carved out', async () => {
    const result = await vetFileWrite('Write', { file_path: 'D:/elsewhere/ws/x' }, base({
      taskWorkspaceDirs: [TASK_WS],
    }))
    expect(result.behavior).toBe('ask')
  })

  it('reads from a task workspace are allowed', async () => {
    const result = await vetFileRead('Read', { file_path: `${TASK_WS}/output.txt` }, base({
      taskWorkspaceDirs: [TASK_WS],
    }))
    expect(result.behavior).toBe('allow')
  })
})

describe('session skill-scope bypass (write step 1.6)', () => {
  it('session-scoped .velloc/skills/** allow rule bypasses safety check', async () => {
    const result = await vetFileWrite('Write', { file_path: '.velloc/skills/my-skill/SKILL.md' }, base({
      allowRuleBook: { session: ['Edit(.velloc/skills/my-skill/**)'] },
    }))
    expect(result.behavior).toBe('allow')
  })

  it('user/project rules do NOT bypass (only session rules)', async () => {
    const result = await vetFileWrite('Write', { file_path: '.velloc/skills/my-skill/SKILL.md' }, base({
      allowRuleBook: { userSettings: ['Edit(.velloc/skills/my-skill/**)'] },
    }))
    expect(result.behavior).toBe('ask')
  })

  it('rule with .. is rejected', async () => {
    const result = await vetFileWrite('Write', { file_path: '.velloc/skills/my-skill/SKILL.md' }, base({
      allowRuleBook: { session: ['Edit(.velloc/skills/../**))'] },
    }))
    expect(result.behavior).toBe('ask')
  })

  it('rule without /** suffix is rejected', async () => {
    const result = await vetFileWrite('Write', { file_path: '.velloc/skills/my-skill/SKILL.md' }, base({
      allowRuleBook: { session: ['Edit(.velloc/skills/my-skill)'] },
    }))
    expect(result.behavior).toBe('ask')
  })
})

describe('classifierApprovable', () => {
  it('sensitive-file safety asks are classifierApprovable=true', async () => {
    const result = await vetFileWrite('Write', { file_path: '.git/config' }, base())
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toEqual({
      type: 'safetyCheck',
      reason: 'sensitive-path',
      classifierApprovable: true,
    })
  })

  it('suspicious Windows pattern asks are classifierApprovable=false', async () => {
    const result = await vetFileWrite('Write', { file_path: 'GIT~1/config' }, base())
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toEqual({
      type: 'safetyCheck',
      reason: 'suspicious-path',
      classifierApprovable: false,
    })
  })
})

describe('proposeAllowRules', () => {
  it('read outside working dir → addDirectories suggestion', () => {
    const suggestions = proposeAllowRules('D:/other/x.ts', 'read', base())
    expect(suggestions).toEqual([{ type: 'addDirectories', directories: ['D:/other'] }])
  })

  it('write outside working dir in default mode → setMode + addDirectories', () => {
    const suggestions = proposeAllowRules('D:/other/x.ts', 'write', base({ mode: 'default' }))
    expect(suggestions).toEqual([
      { type: 'setMode', mode: 'acceptEdits' },
      { type: 'addDirectories', directories: ['D:/other'] },
    ])
  })

  it('write inside working dir in default mode → setMode only', () => {
    const suggestions = proposeAllowRules('src/a.ts', 'write', base({ mode: 'default' }))
    expect(suggestions).toEqual([{ type: 'setMode', mode: 'acceptEdits' }])
  })

  it('write in bypassPermissions mode → no setMode suggestion (avoid downgrade)', () => {
    const suggestions = proposeAllowRules('D:/other/x.ts', 'write', base({ mode: 'bypassPermissions' }))
    expect(suggestions).toEqual([{ type: 'addDirectories', directories: ['D:/other'] }])
  })

  it('read inside working dir in plan mode → setMode suggestion', () => {
    const suggestions = proposeAllowRules('src/a.ts', 'read', base({ mode: 'plan' }))
    expect(suggestions).toEqual([{ type: 'setMode', mode: 'acceptEdits' }])
  })
})

describe('fileAskSuggestions', () => {
  const setMode = { type: 'setMode', mode: 'acceptEdits' }
  it('offers acceptEdits for the default ask of a write inside the working directory', () => {
    expect(fileAskSuggestions('src/a.ts', 'write', 'workingDir', base({ mode: 'default' }))).toContainEqual(setMode)
  })

  it('offers no acceptEdits where it would not settle the ask', () => {
    const ctx = base({ mode: 'default' })
    expect(fileAskSuggestions('D:/other/x.ts', 'write', 'workingDir', ctx)).not.toContainEqual(setMode)
    expect(fileAskSuggestions('.bashrc', 'write', 'safetyCheck', ctx)).not.toContainEqual(setMode)
    expect(fileAskSuggestions('src/a.ts', 'write', 'rule', ctx)).not.toContainEqual(setMode)
    expect(fileAskSuggestions('src/a.ts', 'read', 'rule', ctx)).not.toContainEqual(setMode)
    expect(fileAskSuggestions('D:/other/x.ts', 'write', 'workingDir', ctx)).toContainEqual({
      type: 'addDirectories',
      directories: ['D:/other'],
    })
  })
})

/**
 * A fake host fs. `realpath` follows `links` (prefix → target) only when asked
 * with `resolveLinks`, as the host does for Windows junctions; without it the
 * path comes back unchanged. Links match case-insensitively, like NTFS. Every
 * call is counted per path; the host fails for each path in `throwsFor`.
 */
function linkFs(links: Record<string, string>, throwsFor: string[] = []) {
  const norm = (p: string) => p.replace(/\\/g, '/')
  const calls = new Map<string, number>()
  const options: Array<{ resolveLinks?: boolean } | undefined> = []
  const under = (p: string, prefix: string) =>
    p.toLowerCase() === prefix.toLowerCase() || p.toLowerCase().startsWith(`${prefix.toLowerCase()}/`)
  const fs = {
    realpath: async (raw: string, opts?: { resolveLinks?: boolean }) => {
      const p = norm(raw)
      calls.set(p, (calls.get(p) ?? 0) + 1)
      options.push(opts)
      if (throwsFor.includes(p)) throw new Error('Failed to resolve links')
      if (!opts?.resolveLinks) return p
      for (const [link, target] of Object.entries(links)) {
        if (under(p, link)) return target + p.slice(link.length)
      }
      return p
    },
  } as unknown as NonNullable<FilePermissionContext['fs']>
  return { fs, calls, options }
}

describe('symlink resolution', () => {
  // A link inside the workspace whose target lies OUTSIDE it — the classic escape.
  const escaping = () => linkFs({ 'D:/work/proj/link': 'D:/outside/secret.txt' }).fs
  // A link inside the workspace whose target stays inside.
  const internal = () => linkFs({ 'D:/work/proj/link': 'D:/work/proj/real.txt' }).fs

  it('a write via a symlink escaping the workspace is NOT auto-allowed (acceptEdits)', async () => {
    const result = await vetFileWrite(
      'Write',
      { file_path: 'link' },
      base({ mode: 'acceptEdits', fs: escaping() }),
    )
    expect(result.behavior).toBe('ask')
  })

  it('a write via a symlink staying inside the workspace IS auto-allowed (acceptEdits)', async () => {
    const result = await vetFileWrite(
      'Write',
      { file_path: 'link' },
      base({ mode: 'acceptEdits', fs: internal() }),
    )
    expect(result.behavior).toBe('allow')
  })

  it('a deny rule on the symlink TARGET (resolved path) still denies', async () => {
    const result = await vetFileWrite(
      'Write',
      { file_path: 'link' },
      base({
        ruleLists: { allow: [], deny: ['Write(D:/outside/**)'], ask: [] },
        fs: escaping(),
      }),
    )
    expect(result.behavior).toBe('deny')
  })

  it('a read via a symlink escaping the workspace falls through to the read default', async () => {
    const result = await vetFileRead('Read', { file_path: 'link' }, base({ fs: escaping() }))
    expect(result.behavior).toBe('ask')
  })

  it('a read deny rule on the symlink TARGET still denies', async () => {
    const result = await vetFileRead(
      'Read',
      { file_path: 'link' },
      base({
        ruleLists: { allow: [], deny: ['Read(D:/outside/**)'], ask: [] },
        fs: escaping(),
      }),
    )
    expect(result.behavior).toBe('deny')
  })

  it('without a resolver only the lexical path is checked; a resolver that fails refuses the write', async () => {
    const lexical = await vetFileWrite('Write', { file_path: 'link' }, base({ mode: 'acceptEdits' }))
    expect(lexical.behavior).toBe('allow')
    const failing = linkFs({}, ['D:/work/proj/link']).fs
    const refused = await vetFileWrite('Write', { file_path: 'link' }, base({ mode: 'acceptEdits', fs: failing }))
    expect(refused.behavior).toBe('deny')
  })
})

describe('path containment with links resolved', () => {
  it('asks the host with resolveLinks', async () => {
    const { fs, options } = linkFs({})
    await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({ fs }))
    expect(options.length).toBeGreaterThan(0)
    expect(options.every(o => o?.resolveLinks === true)).toBe(true)
  })

  it('a workspace root that sits behind a junction still contains its files', async () => {
    const root = 'D:/wt/proj'
    const { fs } = linkFs({ [root]: 'D:/real/proj' })
    const ctx = () => base({ cwd: root, projectRoot: root, fs })
    expect((await vetFileWrite('Write', { file_path: 'src/a.ts' }, ctx())).verdictReason).toMatchObject({ type: 'workingDir' })
    expect((await vetFileWrite('Write', { file_path: 'src/a.ts' }, { ...ctx(), mode: 'acceptEdits' })).behavior).toBe('allow')
    expect((await vetFileRead('Read', { file_path: 'src/a.ts' }, ctx())).behavior).toBe('allow')
  })

  it('an in-root path whose link resolves outside is not inside the workspace', async () => {
    const { fs } = linkFs({ 'D:/work/proj/link': 'D:/outside' })
    const result = await vetFileWrite('Write', { file_path: 'D:/work/proj/link/a.ts' }, base({ fs }))
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'outside-workspace' })
    const accept = await vetFileWrite('Write', { file_path: 'link/a.ts' }, base({ fs, mode: 'acceptEdits' }))
    expect(accept.behavior).toBe('ask')
  })

  it('a new file below an escaping link is outside (the host resolves through the deepest existing ancestor)', async () => {
    const { fs } = linkFs({ 'D:/work/proj/link': 'D:/outside' })
    const result = await vetFileWrite('Write', { file_path: 'link/new/dir/file.txt' }, base({ fs, mode: 'acceptEdits' }))
    expect(result.behavior).toBe('ask')
  })

  it('a path the host cannot resolve: the write is refused, the read keeps the lexical check', async () => {
    const { fs } = linkFs({}, ['D:/work/proj/src/a.ts'])
    const write = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({ fs }))
    expect(write.behavior).toBe('deny')
    const bypass = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({ fs, mode: 'bypassPermissions' }))
    expect(bypass.behavior).toBe('deny')
    expect((await vetFileRead('Read', { file_path: 'src/a.ts' }, base({ fs }))).behavior).toBe('allow')
    const denied = await vetFileRead('Read', { file_path: 'src/a.ts' }, base({
      fs,
      ruleLists: { allow: [], deny: ['Read(src/**)'], ask: [] },
    }))
    expect(denied.behavior).toBe('deny')
  })

  it('a root the host cannot resolve stands for itself', async () => {
    const { fs } = linkFs({}, ['D:/work/proj'])
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({ fs, mode: 'acceptEdits' }))
    expect(result.behavior).toBe('allow')
  })

  it('a case-only difference between the root and the resolved path allows', async () => {
    const { fs } = linkFs({ 'd:/work/proj': 'D:/Work/Proj' })
    const ctx = base({ cwd: 'd:/work/proj', projectRoot: 'd:/work/proj', fs, mode: 'acceptEdits' })
    expect((await vetFileWrite('Write', { file_path: 'src/a.ts' }, ctx)).behavior).toBe('allow')
  })

  it('resolves each path at most once per check, and the roots once per context', async () => {
    const { fs, calls } = linkFs({ 'D:/work/proj': 'D:/real/proj' })
    const ctx = base({
      fs,
      extraWorkspaceRoots: new Map([['D:/extra', { path: 'D:/extra', source: 'session' }]]),
      ruleLists: { allow: ['Write(D:/nowhere/**)'], deny: ['Write(D:/never/**)'], ask: ['Write(D:/none/**)'] },
    })
    await vetFileWrite('Write', { file_path: 'src/a.ts' }, ctx)
    expect([...calls.values()].every(n => n === 1)).toBe(true)
    // projectRoot and cwd are the same root: one question about it.
    expect(calls.get('D:/work/proj')).toBe(1)
    expect(calls.get('D:/work/proj/src/a.ts')).toBe(1)
    await vetFileRead('Read', { file_path: 'src/b.ts' }, ctx)
    expect(calls.get('D:/work/proj')).toBe(1)
    expect(calls.get('D:/extra')).toBe(1)
  })
})

describe('write safety: sandbox detection and NTFS data streams', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('a bound project whose path merely contains "shared-workspace" keeps the boundary', async () => {
    const root = 'D:/work/my-shared-workspace-app'
    const r = await vetFileWrite('Write', { file_path: 'D:/elsewhere/x.txt' }, {
      cwd: root,
      projectRoot: root,
    })
    expect(r.behavior).toBe('ask')
    expect(r.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'outside-workspace' })
  })

  it('the real sandbox (a shared-workspace path segment) skips the safety boundary', async () => {
    const root = 'C:/Users/u/.velloc/shared-workspace/agent'
    const r = await vetFileWrite('Write', { file_path: 'D:/elsewhere/x.txt' }, {
      cwd: root,
      projectRoot: root,
    })
    // Still an ask (the path is outside the working dir) but not a safety hit.
    expect(r.verdictReason).toMatchObject({ type: 'workingDir' })
  })

  it('an alternate data stream path asks on a Windows host', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
    const r = await vetFileWrite('Write', { file_path: 'notes.txt:hidden' }, base())
    expect(r.behavior).toBe('ask')
  })

  it('a colon is an ordinary filename character off Windows', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })
    const r = await vetFileWrite('Write', { file_path: 'notes:v2.txt' }, base({ mode: 'acceptEdits' }))
    expect(r.behavior).toBe('allow')
  })

  it('a drive-letter colon is not a stream on a Windows host', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
    const r = await vetFileWrite('Write', { file_path: 'D:/work/proj/a.ts' }, base({ mode: 'acceptEdits' }))
    expect(r.behavior).toBe('allow')
  })
})

describe('link escape (safety ask)', () => {
  const SANDBOX = 'C:/Users/u/.velloc/shared-workspace/agent'
  const sandbox = (over: Partial<FilePermissionContext> = {}): FilePermissionContext => ({
    cwd: SANDBOX,
    projectRoot: SANDBOX,
    ...over,
  })

  it('a write below a link leading out of a sandbox session asks as a safety ask', async () => {
    const { fs } = linkFs({ [`${SANDBOX}/link`]: 'D:/outside' })
    const result = await vetFileWrite('Write', { file_path: 'link/a.ts' }, sandbox({ fs }))
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'outside-workspace' })
    expect(result.message).toContain('below a link')
    expect(result.message).toContain('D:/outside/a.ts')
  })

  it('stays a safety ask in bypassPermissions', async () => {
    const { fs } = linkFs({ 'D:/work/proj/link': 'D:/outside' })
    const result = await vetFileWrite('Write', { file_path: 'link/a.ts' }, base({ fs, mode: 'bypassPermissions' }))
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toMatchObject({ type: 'safetyCheck' })
  })

  it('says when the file itself is the link', async () => {
    const { fs } = linkFs({ 'D:/work/proj/notes.md': 'D:/outside/notes.md' })
    const result = await vetFileWrite('Write', { file_path: 'notes.md' }, base({ fs }))
    expect(result.behavior).toBe('ask')
    expect(result.message).toContain('is a link')
  })

  it('a link whose target is inside the workspace allows; one into the scratchpad is no link escape', async () => {
    const session = 'C:/Users/u/.velloc/projects/p/s1'
    const { fs } = linkFs({ 'D:/work/proj/in': 'D:/work/proj/real', [`${SANDBOX}/tmp`]: `${session}/scratch` })
    expect((await vetFileWrite('Write', { file_path: 'in/a.ts' }, base({ fs, mode: 'acceptEdits' }))).behavior).toBe('allow')
    const toScratch = await vetFileWrite('Write', { file_path: 'tmp/a.txt' }, sandbox({
      fs,
      freeWriteDir: `${session}/scratch`,
      sessionDir: session,
      mode: 'bypassPermissions',
    }))
    expect(toScratch.verdictReason).toMatchObject({ type: 'workingDir' })
  })

  it('granting the folder as named ("Allow this folder") puts the next write inside the workspace', async () => {
    const { fs } = linkFs({ 'D:/work/proj/link': 'D:/outside' })
    const ctx = base({ fs, extraWorkspaceRoots: new Map([['D:/work/proj/link', { path: 'D:/work/proj/link', source: 'session' }]]) })
    expect((await vetFileWrite('Write', { file_path: 'link/a.ts' }, ctx)).verdictReason).toMatchObject({ type: 'workingDir' })
    expect((await vetFileWrite('Write', { file_path: 'link/a.ts' }, { ...ctx, mode: 'acceptEdits' })).behavior).toBe('allow')
  })
})

describe('runtime-private files', () => {
  const HOME = 'C:/Users/u/.velloc'
  const SESSION = `${HOME}/projects/D--work-proj/s1`
  const ctx = (over: Partial<FilePermissionContext> = {}): FilePermissionContext => base({
    homeDir: 'C:/Users/u',
    configHome: HOME,
    sessionId: 's1',
    sessionDir: SESSION,
    freeWriteDir: `${SESSION}/scratch`,
    taskWorkspaceDirs: [`${SESSION}/tasks/t1/workspace`],
    memoryDir: `${HOME}/projects/D--work-proj/memory`,
    ...over,
  })

  it.each([
    `${HOME}/projects/sessions.sqlite`,
    `${HOME}/projects/D--work-proj/s2/transcript.jsonl`,
    `${SESSION}/meta.json`,
    `${HOME}/mcp-oauth.json`,
    `${HOME}/enabled-plugins.json`,
    `${HOME}/workspace-state.json`,
    `${HOME}/plugins/x/plugin.json`,
    `${HOME}/mods/m/index.js`,
    `${HOME}/teams/t/inbox.json`,
    `${HOME}`,
  ])('refuses a write to %s, also in bypassPermissions', async path => {
    expect((await vetFileWrite('Write', { file_path: path }, ctx())).behavior).toBe('deny')
    expect((await vetFileWrite('Write', { file_path: path }, ctx({ mode: 'bypassPermissions' }))).behavior).toBe('deny')
  })

  it.each([
    `${HOME}/projects/D--work-proj/memory/note.md`,
    `${SESSION}/scratch/a.txt`,
    `${SESSION}/tasks/t1/workspace/a.txt`,
    `${HOME}/worktrees/w/a.ts`,
  ])('allows a write to %s', async path => {
    expect((await vetFileWrite('Write', { file_path: path }, ctx())).behavior).toBe('allow')
  })

  it("this session's dev mods folder keeps the protected-path ask; another session's is refused", async () => {
    const own = await vetFileWrite('Write', { file_path: `${HOME}/dev-mods/s1/my-mod/plugin.json` }, ctx())
    expect(own.behavior).toBe('ask')
    expect(own.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'sensitive-path' })
    expect((await vetFileWrite('Write', { file_path: `${HOME}/dev-mods/s2/my-mod/plugin.json` }, ctx())).behavior).toBe('deny')
    expect((await vetFileWrite('Write', { file_path: `${HOME}/dev-mods/x.json` }, ctx())).behavior).toBe('deny')
  })

  it('does not refuse the shared workspace or the skills directory', async () => {
    expect((await vetFileWrite('Write', { file_path: `${HOME}/shared-workspace/agent/a.txt` }, ctx())).behavior).not.toBe('deny')
    expect((await vetFileWrite('Write', { file_path: `${HOME}/skills/s/SKILL.md` }, ctx())).behavior).toBe('ask')
  })

  it.each(['settings.json', 'settings.local.json', 'mcp.json'])('%s keeps the protected-path ask', async name => {
    const result = await vetFileWrite('Write', { file_path: `${HOME}/${name}` }, ctx())
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'sensitive-path' })
  })

  it('a link into the session storage is refused for a write and not for a read', async () => {
    const { fs } = linkFs({ 'D:/work/proj/hist': `${HOME}/projects/D--work-proj` })
    const write = await vetFileWrite('Write', { file_path: 'hist/s2/transcript.jsonl' }, ctx({ fs, mode: 'bypassPermissions' }))
    expect(write.behavior).toBe('deny')
    const read = await vetFileRead('Read', { file_path: 'hist/s2/transcript.jsonl' }, ctx({ fs }))
    expect(read.behavior).not.toBe('deny')
  })

  it('refuses nothing when the configuration directory is unknown', async () => {
    const result = await vetFileWrite('Write', { file_path: `${HOME}/plugins/x/plugin.json` }, ctx({ configHome: undefined }))
    expect(result.behavior).toBe('ask')
  })
})

describe('session storage carve-out is this session only', () => {
  const STORE = 'D:/work/proj/.velloc/projects/D--work-proj'
  const ctx = base({ sessionId: 's1', sessionDir: `${STORE}/s1` })

  it("this session's own directory is writable; another session's asks as a protected path", async () => {
    expect((await vetFileWrite('Write', { file_path: `${STORE}/s1/notes.json` }, ctx)).behavior).toBe('allow')
    const other = await vetFileWrite('Write', { file_path: `${STORE}/s2/notes.json` }, ctx)
    expect(other.behavior).toBe('ask')
    expect(other.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'sensitive-path' })
    const sessions = await vetFileWrite('Write', { file_path: '.velloc/sessions/s2/x.json' }, ctx)
    expect(sessions.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'sensitive-path' })
  })

  it('without a session directory no session storage is a carve-out', async () => {
    const result = await vetFileWrite('Write', { file_path: `${STORE}/s1/notes.json` }, base())
    expect(result.behavior).toBe('ask')
  })
})

describe('sensitive names and network paths on writes (5-6-6)', () => {
  it('each added sensitive name asks as a protected path, even inside the workspace in acceptEdits', async () => {
    for (const p of [
      '.npmrc', '.envrc', '.zshenv', '.git-credentials', 'bunfig.toml', '.netrc', 'authorized_keys',
      '.husky/pre-commit', '.cargo/config.toml', '.devcontainer/devcontainer.json',
      '.yarn/plugins/x.cjs', '.mvn/jvm.config', '.config/git/config',
    ]) {
      const result = await vetFileWrite('Write', { file_path: p }, base({ mode: 'acceptEdits' }))
      expect(result.verdictReason, p).toMatchObject({ type: 'safetyCheck', reason: 'sensitive-path', classifierApprovable: true })
    }
  })

  it('a write to a network path asks as a hard safety prompt', async () => {
    for (const p of ['\\\\server\\share\\x', '//server/share/x']) {
      const result = await vetFileWrite('Write', { file_path: p }, base({ mode: 'bypassPermissions' }))
      expect(result.verdictReason, p).toMatchObject({ type: 'safetyCheck', reason: 'suspicious-path', classifierApprovable: false })
    }
  })

  it('a write through a link that resolves to a share asks', async () => {
    const { fs } = linkFs({ 'D:/work/proj/net': '//server/share' })
    const result = await vetFileWrite('Write', { file_path: 'net/x.txt' }, base({ fs }))
    expect(result.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'suspicious-path' })
  })

  it('a workspace on a mapped drive, which resolves to its share, writes without an ask in Accept edits', async () => {
    const { fs } = linkFs({ 'Z:/proj': '//server/share/proj' })
    const result = await vetFileWrite('Write', { file_path: 'src/a.ts' }, base({ cwd: 'Z:/proj', projectRoot: 'Z:/proj', fs, mode: 'acceptEdits' }))
    expect(result.behavior).toBe('allow')
  })

  it('a read of a network path asks through the same check', async () => {
    const result = await vetFileRead('Read', { file_path: '//server/share/x' }, base())
    expect(result).toMatchObject({ behavior: 'ask', verdictReason: { type: 'safetyCheck' } })
  })
})

describe('bypassPermissions on writes: which safety asks stay (F-13)', () => {
  const bypass = (over: Partial<FilePermissionContext> = {}) => base({ mode: 'bypassPermissions', ...over })

  it.each(['.npmrc', '.bashrc', '.git/hooks/x', '.husky/pre-commit', '.velloc/agents/x.md'])(
    'a sensitive name or folder (%s) is no safety ask, so the caller lets it run',
    async path => {
      const result = await vetFileWrite('Write', { file_path: path }, bypass())
      expect(result.verdictReason?.type, path).not.toBe('safetyCheck')
      // The same write still asks as a safety ask in every other mode.
      for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk']) {
        const other = await vetFileWrite('Write', { file_path: path }, base({ mode }))
        expect(other.verdictReason, `${path} ${mode}`).toMatchObject({ type: 'safetyCheck', reason: 'sensitive-path' })
      }
    },
  )

  it('a sensitive name inside the scratchpad is no safety ask', async () => {
    const freeWriteDir = 'E:/temp/s/1/scratchpad'
    const result = await vetFileWrite('Write', { file_path: `${freeWriteDir}/.npmrc` }, bypass({ freeWriteDir }))
    expect(result.verdictReason?.type).not.toBe('safetyCheck')
    const asked = await vetFileWrite('Write', { file_path: `${freeWriteDir}/.npmrc` }, base({ freeWriteDir, mode: 'acceptEdits' }))
    expect(asked.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'sensitive-path' })
  })

  it('a write outside the bound project is no safety ask', async () => {
    const result = await vetFileWrite('Write', { file_path: 'D:/other/out.txt' }, bypass())
    expect(result.verdictReason?.type).not.toBe('safetyCheck')
    for (const mode of ['default', 'acceptEdits', 'plan', 'dontAsk']) {
      const other = await vetFileWrite('Write', { file_path: 'D:/other/out.txt' }, base({ mode }))
      expect(other.verdictReason, mode).toMatchObject({ type: 'safetyCheck', reason: 'outside-workspace' })
    }
  })

  it('a suspicious path stays a safety ask, also when another form of it is only sensitive', async () => {
    expect((await vetFileWrite('Write', { file_path: 'GIT~1/config' }, bypass())).verdictReason)
      .toMatchObject({ type: 'safetyCheck', reason: 'suspicious-path' })
    const { fs } = linkFs({ 'D:/work/proj/.npmrc': 'D:/work/proj/PROGRA~1/x' })
    expect((await vetFileWrite('Write', { file_path: '.npmrc' }, bypass({ fs }))).verdictReason)
      .toMatchObject({ type: 'safetyCheck', reason: 'suspicious-path' })
  })

  it('a sensitive name reached through a link out of the workspace still asks', async () => {
    const { fs } = linkFs({ 'D:/work/proj/.git': 'D:/outside/git' })
    const result = await vetFileWrite('Write', { file_path: '.git/config' }, bypass({ fs }))
    expect(result.behavior).toBe('ask')
    expect(result.verdictReason).toMatchObject({ type: 'safetyCheck', reason: 'outside-workspace' })
  })

  it('deny and ask rules still decide a sensitive write', async () => {
    const denied = await vetFileWrite('Write', { file_path: '.npmrc' }, bypass({ ruleLists: { allow: [], deny: ['Write(.npmrc)'], ask: [] } }))
    expect(denied.behavior).toBe('deny')
    const asked = await vetFileWrite('Write', { file_path: '.npmrc' }, bypass({ ruleLists: { allow: [], deny: [], ask: ['Write(.npmrc)'] } }))
    expect(asked.verdictReason).toMatchObject({ type: 'rule' })
  })
})
