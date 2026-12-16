/**
 * The https page of a github.com repository from a git remote URL, or
 * `undefined` when the remote is not on github.com. Accepts the https, ssh
 * (`ssh://git@github.com/o/r.git`) and scp-like (`git@github.com:o/r.git`)
 * forms; credentials in the URL are dropped.
 */
export function githubRepoUrl(remote: string | undefined): string | undefined {
  if (!remote) return undefined
  const text = remote.trim()
  const match =
    /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(text) ??
    /^(?:[^@/\s]+@)?github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(text)
  if (!match) return undefined
  const [, owner, repo] = match
  const safe = /^[A-Za-z0-9._-]+$/
  if (!safe.test(owner) || !safe.test(repo) || repo === '.' || repo === '..') return undefined
  return `https://github.com/${owner}/${repo}`
}
