// Whether every commit of a range is credited to a person (G-3): exits 1 and
// names each commit whose author, committer or co-author is an unattended
// mailbox (`noreply@...`) or a GitHub App (`...[bot]@users.noreply.github.com`),
// or whose message links a tool's session. GitHub's own committer and
// `<id>+<login>@users.noreply.github.com` are fine.
// Usage: node scripts/check_commit_identity.mjs <git range>
import { execFileSync } from 'node:child_process'

import { isMainModule } from './lib/isMainModule.mjs'

const UNATTENDED = /^no-?reply@|\[bot\]@users\.noreply\.github\.com$/i
// What GitHub writes as the committer of a merge or an edit made on its site.
const GITHUB_COMMITTER = 'noreply@github.com'

/** What is wrong with one commit, a line per problem; empty when nothing is. */
export function identityProblems({ authorEmail, committerEmail, message }) {
  const problems = []
  if (UNATTENDED.test(authorEmail)) problems.push(`author is ${authorEmail}`)
  if (UNATTENDED.test(committerEmail) && committerEmail.toLowerCase() !== GITHUB_COMMITTER) {
    problems.push(`committer is ${committerEmail}`)
  }
  for (const line of message.split(/\r?\n/)) {
    const coAuthor = /^\s*co-authored-by:.*<([^>]*)>/i.exec(line)
    if (coAuthor && UNATTENDED.test(coAuthor[1].trim())) problems.push(`co-author is ${coAuthor[1].trim()}`)
    if (/^\s*[\w-]+-session:\s*https?:\/\//i.test(line)) problems.push('message links a session')
  }
  return problems
}

/** The commits of `range` in the repository at `cwd`, newest first. */
export function readCommits(range, cwd = process.cwd()) {
  const out = execFileSync('git', ['log', '-z', '--format=%H%n%ae%n%ce%n%B', '--end-of-options', range, '--'], {
    cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
  })
  return out.split('\0').filter(Boolean).map(record => {
    const [sha, authorEmail, committerEmail, ...body] = record.split('\n')
    return { sha, authorEmail, committerEmail, message: body.join('\n') }
  })
}

function main() {
  const range = process.argv[2]
  if (!range) {
    console.error('usage: check_commit_identity.mjs <git range>')
    process.exit(2)
  }
  const commits = readCommits(range)
  let bad = 0
  for (const commit of commits) {
    const problems = identityProblems(commit)
    if (problems.length === 0) continue
    bad++
    console.error(`${commit.sha.slice(0, 9)}: ${problems.join('; ')}`)
  }
  console.log(`${commits.length} commits checked, ${bad} to fix`)
  if (bad > 0) {
    console.error('Set user.name and user.email to your own, drop the lines named above, and rewrite these commits.')
    process.exit(1)
  }
}

if (isMainModule(import.meta.url)) main()
