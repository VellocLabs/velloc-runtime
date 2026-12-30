// @vitest-environment happy-dom
/** Who gets the line and the cards under an empty session's composer (F-17): somebody at the very beginning. */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { isFirstSession, noteSessionListRead, useIsFirstSession } from '../browser/webview/firstSessions'
import { EMPTY_WORKSPACE_STATE, withRecentFolder } from '../utils/workspaceState'
import { WorkspaceStore, resetWorkspaceStoreForTests } from '../browser/webview/workspaceStore'

const DAY = 86_400_000
const NOW = 100 * DAY
const nothing = { projects: [], recentFolders: [], lastFolderByType: {} }
const knows = (path: string, at: number) => ({
  projects: [{ path, addedAt: at }],
  recentFolders: [{ path, name: 'api', lastUsedAt: at, firstUsedAt: at }],
  lastFolderByType: { code: path },
})
const code = (sessionId: string, patch: object = {}) => ({ sessionId, templateType: 'code', createdAt: NOW, messageCount: 0, ...patch })
const isFirst = (id: string, sessions: Parameters<typeof isFirstSession>[1], workspace: Parameters<typeof isFirstSession>[2] = nothing) =>
  isFirstSession(id, sessions, workspace, true)

describe('the first session', () => {
  it('is a brand new person\u2019s, of any type', () => {
    expect(isFirst('a', [code('a')])).toBe(true)
    expect(isFirst('a', [code('a', { templateType: 'chat' })])).toBe(true)
  })

  it('stays one when its folder was just chosen, in it or right before it, also after a restart', () => {
    const bound = [code('a', { projectRoot: 'C:\\work\\api' })]
    expect(isFirst('a', bound, knows('C:\\work\\api', NOW + 5_000))).toBe(true)
    expect(isFirst('a', bound, knows('C:\\work\\api', NOW - 800))).toBe(true)
    expect(isFirst('a', bound, knows('C:\\work\\api', NOW + 3 * DAY))).toBe(true)
  })

  it('is over once a Code session holds a message', () => {
    const used = code('a', { projectRoot: '/work/api', messageCount: 2 })
    expect(isFirst('a', [used], knows('/work/api', NOW))).toBe(false)
    expect(isFirst('b', [used, code('b')], knows('/work/api', NOW))).toBe(false)
  })

  it('is nobody\u2019s who has old sessions: an old project counts for a Code session, any message for another type', () => {
    const old = { sessionId: 'old', templateType: 'agent', createdAt: NOW - 40 * DAY, messageCount: 9 }
    expect(isFirst('a', [{ ...old, projectRoot: '/work/api' }, code('a')])).toBe(false)
    expect(isFirst('a', [old, code('a', { templateType: 'chat' })])).toBe(false)
    expect(isFirst('a', [old, code('a')]), 'the first Code session of somebody who only chatted').toBe(true)
  })

  it('is not one after all sessions were deleted, while a project is known', () => {
    expect(isFirst('a', [code('a')], knows('/work/api', NOW - DAY))).toBe(false)
    // Its folder is used again by the new session: that it was known before is what counts.
    const reused = withRecentFolder({ ...EMPTY_WORKSPACE_STATE, ...knows('/work/api', NOW - DAY), projects: [] }, '/work/api', NOW)
    expect(reused.recentFolders[0]!.lastUsedAt).toBe(NOW)
    expect(isFirst('a', [code('a', { projectRoot: '/work/api' })], reused)).toBe(false)
    expect(isFirst('a', [code('a')], { ...nothing, lastFolderByType: { code: '/work/api' } })).toBe(false)
  })

  it('does not take a type\u2019s own workspace for a project', () => {
    const own = '/home/me/.velloc/workspace/chat'
    expect(isFirst('a', [code('a', { templateType: 'chat', projectRoot: own })], { ...nothing, lastFolderByType: { chat: own } })).toBe(true)
  })

  it('is not told before everything stored is read, unless a message settles it', () => {
    expect(isFirstSession('a', [code('a')], nothing, undefined)).toBeNull()
    expect(isFirstSession('a', [code('a'), code('b', { messageCount: 1 })], nothing, undefined)).toBe(false)
    expect(isFirstSession('a', [code('a')], nothing, false), 'the stored sessions could not be read').toBe(false)
    expect(isFirst('a', []), 'a session that is not listed, such as a side chat').toBe(false)
  })
})

describe('useIsFirstSession', () => {
  afterEach(() => {
    cleanup()
    noteSessionListRead(undefined)
    resetWorkspaceStoreForTests(null)
  })

  it('answers once both the sessions and the workspace were read', () => {
    const store = new WorkspaceStore(() => undefined)
    resetWorkspaceStoreForTests(store)
    const sessions = [code('a')]
    const { result } = renderHook(() => useIsFirstSession('a', sessions))
    expect(result.current).toBeNull()
    act(() => noteSessionListRead(true))
    expect(result.current).toBeNull()
    act(() => (store as unknown as { replace: (state: unknown) => void }).replace({}))
    expect(result.current).toBe(true)
  })
})
