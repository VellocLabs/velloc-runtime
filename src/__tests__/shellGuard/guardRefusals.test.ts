/**
 * A guarded shell call's refused writes (F-45 G25, G26): the host's facts
 * read defensively, the note the model gets after the command's output, and
 * the count and paths that ride the tool result for the card only.
 */
import { describe, expect, it } from 'vitest'
import { extractToolResultBlocks } from '../../browser/webview/assistantUiAdapterParts'
import { formatShellSummary } from '../../browser/worker/shellFormatting'
import { __serializeMessagesForBridgeForTest } from '../../engine/turn/bridgeSerialization'
import type { QueryRuntimeDeps } from '../../runtime/interfaces/QueryRuntimeDeps'
import type { Message, ModelReplyRow, UserRow } from '../../runtime/RuntimeTypes'
import {
  appendGuardRefusalNote,
  guardRefusalNote,
  guardRefusals,
  readShellGuardFacts,
  withGuardRefusalNote,
} from '../../shellGuard/guardRefusals'
import { toolOutcomeMessage } from '../../toolkit/run/toolResultShaping'
import {
  extractShellWritesBlocked,
  getToolCallDetailsFromMessage,
  mergeToolCallDetails,
  readShellGuardRefusals,
  sanitizeMessageForPersistence,
  withShellWritesBlocked,
} from '../../utils/toolCallDetails'

const paths = (n: number) => Array.from({ length: n }, (_, i) => `C:\\Users\\me\\outside\\f${i}.txt`)

describe('readShellGuardFacts', () => {
  it('reads the host facts as sent', () => {
    expect(
      readShellGuardFacts({ applied: true, reason: '', refused: ['C:\\a'], refusedCount: 3 }),
    ).toEqual({ applied: true, reason: '', refused: ['C:\\a'], refusedCount: 3 })
  })

  it('gives null for no facts, and fills what a malformed record leaves out', () => {
    expect(readShellGuardFacts(undefined)).toBeNull()
    expect(readShellGuardFacts('refused')).toBeNull()
    expect(readShellGuardFacts([])).toBeNull()
    expect(readShellGuardFacts({})).toEqual({ applied: false, reason: '', refused: [], refusedCount: 0 })
    expect(
      readShellGuardFacts({ applied: 'yes', reason: 7, refused: ['C:\\a', '', 3, null], refusedCount: -2 }),
    ).toEqual({ applied: false, reason: '', refused: ['C:\\a'], refusedCount: 1 })
  })

  it('keeps 20 paths and never counts fewer writes than paths', () => {
    const facts = readShellGuardFacts({ applied: true, reason: '', refused: paths(25), refusedCount: 2 })!
    expect(facts.refused).toEqual(paths(20))
    expect(facts.refusedCount).toBe(20)
    expect(readShellGuardFacts({ refused: [], refusedCount: 4.7 })!.refusedCount).toBe(4)
    expect(readShellGuardFacts({ refused: [], refusedCount: Number.NaN })!.refusedCount).toBe(0)
  })
})

describe('guardRefusals', () => {
  it('is null when nothing was refused, whatever else the facts say', () => {
    expect(guardRefusals(null)).toBeNull()
    expect(guardRefusals({ applied: true, reason: '', refused: [], refusedCount: 0 })).toBeNull()
    expect(guardRefusals({ applied: false, reason: 'dll-missing', refused: [], refusedCount: 0 })).toBeNull()
  })

  it('counts every refused write and lists the paths', () => {
    expect(
      guardRefusals({ applied: true, reason: 'child-inject-failed', refused: ['C:\\a', 'C:\\b'], refusedCount: 5 }),
    ).toEqual({ count: 5, paths: ['C:\\a', 'C:\\b'] })
  })
})

describe('the note the model gets (G25)', () => {
  it('names the count, every path and that writes inside were made', () => {
    const note = guardRefusalNote({ count: 3, paths: ['C:\\Users\\me\\.gitconfig', 'D:\\other\\out.log'] })
    const lines = note.split('\n')
    expect(lines[0]).toMatch(/^\[write guard\] /)
    expect(lines[0]).toContain('refused 3 writes outside the folders it may write')
    expect(lines[1]).toBe('C:\\Users\\me\\.gitconfig')
    expect(lines[2]).toBe('D:\\other\\out.log')
    expect(note).toContain('Writes inside the allowed folders were made')
    expect(note).not.toMatch(/\+\d+ more/)
  })

  it('says "1 write" for one', () => {
    expect(guardRefusalNote({ count: 1, paths: ['C:\\a'] })).toContain('refused 1 write outside')
  })

  it('adds "+M more" only when the host list is full', () => {
    expect(guardRefusalNote({ count: 30, paths: paths(20) }).split('\n')).toContain('+10 more')
    expect(guardRefusalNote({ count: 20, paths: paths(20) })).not.toMatch(/more$/m)
    expect(guardRefusalNote({ count: 9, paths: paths(4) })).not.toMatch(/\+\d+ more/)
  })

  it('tells the model to escalate with unconfined, or to tell the user where the tool cannot', () => {
    expect(guardRefusalNote({ count: 1, paths: ['C:\\a'] }, false)).not.toMatch(/unconfined/)
    expect(guardRefusalNote({ count: 1, paths: ['C:\\a'] }, false)).toMatch(/tell the user which path/)
    expect(guardRefusalNote({ count: 2, paths: ['C:\\a'] })).toMatch(/`unconfined` set to true and `unconfined_reason`/)
  })
})

describe('the note after a result', () => {
  const refusals = { count: 2, paths: ['C:\\a'] }

  it('follows a string result, and stands alone after an empty one', () => {
    expect(appendGuardRefusalNote('done\nexit code 1', refusals)).toBe(`done\nexit code 1\n\n${guardRefusalNote(refusals)}`)
    expect(appendGuardRefusalNote('', refusals)).toBe(guardRefusalNote(refusals))
    expect(appendGuardRefusalNote('done', null)).toBe('done')
  })

  it('follows the output of an object result, its other fields kept', () => {
    expect(withGuardRefusalNote({ output: 'built', exit_code: 2, task_id: 'b1' }, refusals)).toEqual({
      output: `built\n\n${guardRefusalNote(refusals)}`,
      exit_code: 2,
      task_id: 'b1',
    })
    expect(withGuardRefusalNote({ status: 'running' }, refusals)).toEqual({ status: 'running' })
    expect(withGuardRefusalNote('x', null)).toBe('x')
  })

  it('ends a finished child summary whatever its exit code', () => {
    const base = { found: true, running: false, stdout: 'tests failed\n', stderr: '', stdoutTruncated: false, stderrTruncated: false }
    const guard = { applied: true, reason: '', refused: ['C:\\a'], refusedCount: 1 }
    const failed = formatShellSummary({ ...base, exitCode: 1, guard })
    expect(failed).toBe(`tests failed\n\nCommand exited with code 1.\n\n${guardRefusalNote({ count: 1, paths: ['C:\\a'] })}`)
    expect(formatShellSummary({ ...base, exitCode: 0, guard })).toMatch(/\[write guard\] /)
    expect(formatShellSummary({ ...base, exitCode: 0 })).toBe('tests failed\n')
    expect(formatShellSummary({ ...base, exitCode: 0, guard: { ...guard, refused: [], refusedCount: 0 } })).toBe(
      'tests failed\n',
    )
  })
})

describe('the card facts on the tool result (G26)', () => {
  const DEPS = { uuid: () => 'row-1' } as unknown as QueryRuntimeDeps
  const REPLY = { uuid: 'reply-1' } as unknown as ModelReplyRow
  const refusals = { count: 4, paths: ['C:\\a', 'C:\\b'] }

  const row = (withRefusals: boolean): Message =>
    toolOutcomeMessage({
      content: 'out\n\n[write guard] ...',
      callRef: 'call-1',
      modelReply: REPLY,
      deps: DEPS,
      toolName: 'PowerShell',
      toolArgs: { command: 'npm i' },
      toolResultData: 'out\n\n[write guard] ...',
      ...(withRefusals ? { guardRefusals: refusals } : {}),
    })
  const partOf = (message: Message) => (message as UserRow).message.content[0] as Record<string, unknown>

  it('puts the count on the result part and the paths on the detail record', () => {
    const live = row(true)
    expect(partOf(live).writesBlocked).toBe(4)
    expect(getToolCallDetailsFromMessage(live)[0]!.guardRefusals).toEqual(refusals)
    const plain = row(false)
    expect(partOf(plain)).not.toHaveProperty('writesBlocked')
    expect(getToolCallDetailsFromMessage(plain)[0]).not.toHaveProperty('guardRefusals')
  })

  it('keeps the count in the persisted transcript and the card reads it', () => {
    const persisted = sanitizeMessageForPersistence(row(true))
    expect(partOf(persisted).writesBlocked).toBe(4)
    const [block] = extractToolResultBlocks(persisted as UserRow)
    expect(block!.writesBlocked).toBe(4)
    const preview = withShellWritesBlocked(null, block!.writesBlocked ?? null)
    expect(extractShellWritesBlocked(preview)).toBe(4)
    expect(extractShellWritesBlocked(withShellWritesBlocked({ shell_id: 'b1', status: 'completed' }, 4))).toBe(4)
    expect(withShellWritesBlocked({ shell_id: 'b1' }, null)).toEqual({ shell_id: 'b1' })
    expect(withShellWritesBlocked(null, null)).toBeUndefined()
    expect(extractToolResultBlocks(sanitizeMessageForPersistence(row(false)) as UserRow)[0]).not.toHaveProperty(
      'writesBlocked',
    )
  })

  it('never sends the count to the model', () => {
    const [out] = __serializeMessagesForBridgeForTest([row(true) as never], [])
    expect(JSON.stringify(out)).not.toContain('writesBlocked')
  })

  it('reads a stored detail record defensively and keeps it across merges', () => {
    expect(readShellGuardRefusals({ count: 2, paths: ['C:\\a', 5] })).toEqual({ count: 2, paths: ['C:\\a'] })
    expect(readShellGuardRefusals({ count: 1, paths: paths(25) })).toEqual({ count: 20, paths: paths(20) })
    expect(readShellGuardRefusals({ count: 0, paths: [] })).toBeUndefined()
    expect(readShellGuardRefusals({ count: 2 })).toBeUndefined()
    const current = { toolCallId: 'call-1', toolName: 'PowerShell', guardRefusals: refusals }
    expect(mergeToolCallDetails(current, { toolCallId: 'call-1', toolName: 'PowerShell', result: 'x' }).guardRefusals).toEqual(
      refusals,
    )
  })
})
