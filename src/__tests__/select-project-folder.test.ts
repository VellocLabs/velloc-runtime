// @vitest-environment happy-dom
/** Moving a session to a folder: when the folder becomes a recent one (F-9). */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createShellHandleSelectProjectFolder } from '../browser/webview/shellThreadActions'
import { getWorkspaceStore, WorkspaceStore, resetWorkspaceStoreForTests } from '../browser/webview/workspaceStore'

beforeEach(() => resetWorkspaceStoreForTests(new WorkspaceStore(() => undefined)))
afterEach(() => resetWorkspaceStoreForTests())

const recent = () => getWorkspaceStore().getState().recentFolders.map(folder => folder.path)

it('a move makes the folder recent, unless it is asked not to or is refused', async () => {
  const rebind = vi.fn(async () => true)
  const save = vi.fn(async () => {})
  const select = createShellHandleSelectProjectFolder(rebind, () => 'agent', save)
  expect(await select('s1', '/work/a')).toBe(true)
  expect(recent()).toEqual(['/work/a'])
  expect(await select('s1', '/work/b', { notRecent: true })).toBe(true)
  expect(recent()).toEqual(['/work/a'])
  expect(save).toHaveBeenLastCalledWith('s1', { projectRoot: '/work/b' })
  rebind.mockResolvedValueOnce(false)
  expect(await select('s1', '/work/c')).toBe(false)
  expect(recent()).toEqual(['/work/a'])
})
