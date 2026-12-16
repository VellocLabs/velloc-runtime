import { describe, expect, it } from 'vitest'
import { githubRepoUrl } from './githubRepoUrl'

describe('githubRepoUrl', () => {
  it.each([
    ['https://github.com/acme/widgets.git', 'https://github.com/acme/widgets'],
    ['https://github.com/acme/widgets', 'https://github.com/acme/widgets'],
    ['https://user:token@github.com/acme/widgets.git', 'https://github.com/acme/widgets'],
    ['git@github.com:acme/widgets.git', 'https://github.com/acme/widgets'],
    ['ssh://git@github.com/acme/widgets.git', 'https://github.com/acme/widgets'],
    ['  git@GitHub.com:acme/my.repo  ', 'https://github.com/acme/my.repo'],
  ])('maps %s', (remote, expected) => {
    expect(githubRepoUrl(remote)).toBe(expected)
  })

  it.each([
    undefined,
    '',
    'https://gitlab.com/acme/widgets.git',
    'https://github.com.evil.example/acme/widgets',
    'git@github.com:acme',
    'D:/repos/widgets',
  ])('rejects %s', remote => {
    expect(githubRepoUrl(remote)).toBeUndefined()
  })
})
