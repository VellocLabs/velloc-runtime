import { describe, expect, it } from 'vitest'
import { buildFilePermissionContext } from '../toolkit/run/toolPermissionGate'
import { getConversationSessionDirectoryPath, projectHomeFor } from '../utils/conversationStoragePaths'
import type { ToolCallContext } from '../toolkit/toolCallContext'

const ruleSet = { mode: 'default', ruleLists: { allow: [], deny: [], ask: [] } } as unknown as Parameters<
  typeof buildFilePermissionContext
>[1]

function contextWith(options: Record<string, unknown>): ToolCallContext {
  return { options: { cwd: 'D:/work/proj', ...options } } as unknown as ToolCallContext
}

describe('buildFilePermissionContext: the session directory', () => {
  it('is the session storage directory of a bound project', () => {
    const ctx = buildFilePermissionContext(
      contextWith({ homeDir: 'C:/Users/u', projectRoot: 'D:/work/proj', sessionId: 's1' }),
      ruleSet,
    )
    const expected = getConversationSessionDirectoryPath(projectHomeFor('C:/Users/u', 'D:/work/proj'), 's1')
    expect(ctx.sessionDir).toBe(expected)
    expect(ctx.sessionDir?.replace(/\\/g, '/')).toMatch(/^C:\/Users\/u\/\.velloc\/projects\/[^/]+\/s1$/)
  })

  it('follows an explicit storage base', () => {
    const ctx = buildFilePermissionContext(
      contextWith({ sessionStorageBase: 'D:/store', sessionId: 's2' }),
      ruleSet,
    )
    expect(ctx.sessionDir?.replace(/\\/g, '/')).toBe('D:/store/s2')
  })

  it('is absent without a storage base or a session id', () => {
    expect(buildFilePermissionContext(contextWith({ sessionId: 's3' }), ruleSet).sessionDir).toBeUndefined()
    expect(
      buildFilePermissionContext(contextWith({ homeDir: 'C:/Users/u', projectRoot: 'D:/work/proj', sessionId: '' }), ruleSet).sessionDir,
    ).toBeUndefined()
  })
})
