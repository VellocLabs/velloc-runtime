import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

// @ts-expect-error plain .mjs script without declarations
import { identityProblems } from '../../scripts/check_commit_identity.mjs'

const SCRIPT = fileURLToPath(new URL('../../scripts/check_commit_identity.mjs', import.meta.url))
const PERSON = '1+someone@users.noreply.github.com'
const fine = { authorEmail: PERSON, committerEmail: PERSON, message: 'Fix a thing\n' }

describe('identityProblems', () => {
  it('accepts a person, a person as co-author, and a merge made on GitHub', () => {
    expect(identityProblems(fine)).toEqual([])
    expect(identityProblems({ ...fine, committerEmail: 'noreply@github.com' })).toEqual([])
    expect(identityProblems({ ...fine, message: `Fix\n\nCo-authored-by: Some One <${PERSON}>\n` })).toEqual([])
  })

  it('refuses an unattended mailbox as author, committer or co-author', () => {
    expect(identityProblems({ ...fine, authorEmail: 'noreply@tool.example' })).toEqual(['author is noreply@tool.example'])
    expect(identityProblems({ ...fine, committerEmail: 'no-reply@tool.example' })).toEqual(['committer is no-reply@tool.example'])
    expect(identityProblems({ ...fine, message: 'Fix\n\nCo-Authored-By: Tool 1.0 <noreply@tool.example>\r\n' }))
      .toEqual(['co-author is noreply@tool.example'])
    expect(identityProblems({ ...fine, authorEmail: '1+tool[bot]@users.noreply.github.com' })).toHaveLength(1)
    // GitHub's mailbox is only ever a committer.
    expect(identityProblems({ ...fine, authorEmail: 'noreply@github.com' })).toHaveLength(1)
  })

  it('refuses a session link and leaves ordinary words alone', () => {
    expect(identityProblems({ ...fine, message: 'Fix\n\nTool-Session: https://tool.example/s/1\n' })).toEqual(['message links a session'])
    expect(identityProblems({ ...fine, message: 'Keep the per-session: list sorted\n' })).toEqual([])
  })
})

describe('the command', () => {
  let dir = ''
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('checks only the commits of the range', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-identity-'))
    // The variables win over user.email, so the test sets them itself.
    const git = (args: string[], email = PERSON) => execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: email,
      },
    }).trim()
    const commit = (email: string, message: string) => {
      git(['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=.none', 'commit', '-q', '--allow-empty', '-m', message], email)
      return git(['rev-parse', 'HEAD'])
    }
    const run = (range: string) => spawnSync(process.execPath, [SCRIPT, range], { cwd: dir, encoding: 'utf8' })
    git(['init', '-q'])
    const old = commit('noreply@tool.example', 'Before the range')
    const good = commit(PERSON, 'A person')
    const bad = commit('noreply@tool.example', 'A tool')

    expect(run(`${old}..${good}`).status).toBe(0)
    const refused = run(`${old}..${bad}`)
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain(bad.slice(0, 9))
    expect(refused.stderr).not.toContain(old.slice(0, 9))
    expect(run('no-such-ref..HEAD').status).not.toBe(0)
  }, 30_000)
})
