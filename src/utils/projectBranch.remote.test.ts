import { describe, expect, it, vi } from 'vitest'
import { readProjectRemoteUrl } from './projectBranch'

describe('readProjectRemoteUrl', () => {
  it('asks git for origin in the project folder', async () => {
    const callTool = vi.fn(async () => 'git@github.com:acme/widgets.git\n')
    await expect(readProjectRemoteUrl(callTool, '/work/alpha', 's1')).resolves.toEqual({ url: 'git@github.com:acme/widgets.git', responded: true })
    expect(callTool).toHaveBeenCalledWith({
      name: 'Bash',
      args: { command: 'git config --get remote.origin.url', cwd: '/work/alpha' },
      executionContext: { sessionId: 's1' },
    })
  })

  it('falls back to the next shell when one is missing', async () => {
    const callTool = vi.fn()
      .mockRejectedValueOnce(new Error('no Bash'))
      .mockResolvedValueOnce('https://github.com/acme/widgets.git')
    await expect(readProjectRemoteUrl(callTool, '/work/alpha')).resolves.toEqual({ url: 'https://github.com/acme/widgets.git', responded: true })
    expect(callTool.mock.calls[1]?.[0]).toMatchObject({ name: 'PowerShell' })
  })

  it.each(['(no output)', 'main', 'fatal: not a git repository'])('reports no remote for %j', async output => {
    await expect(readProjectRemoteUrl(vi.fn(async () => output), '/work/alpha')).resolves.toEqual({ responded: true })
  })

  it('reports that no shell answered', async () => {
    const callTool = vi.fn(async () => { throw new Error('no shell') })
    await expect(readProjectRemoteUrl(callTool, '/work/alpha')).resolves.toEqual({ responded: false })
  })
})
