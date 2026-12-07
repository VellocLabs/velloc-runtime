import { describe, expect, it } from 'vitest'
import {
  convertTranscriptToThreadMessages,
  type ConvertedTranscript,
} from '../browser/webview/assistantUiAdapter'
import { LAZY_DETAIL_FINISHED_SENTINEL } from '../browser/webview/assistantUiAdapterParts'
import { createSkillInvocationMessage } from '../skillLibrary/skillInvocationMessage'
import type { ChromiumCommandMetadata } from '../runtime/CommandTypes'
import type { Message } from '../runtime/RuntimeTypes'

type Row = Record<string, unknown>

/** A session as the worker persists it: rows that reference rows persisted later. */
function session(): Row[] {
  const rows: Row[] = []
  let line = 1
  const push = (row: Row) => rows.push({ ...row, transcriptLine: line++ })
  push({ type: 'user', uuid: 'u-1', message: { role: 'user', content: 'list the files' } })
  push({ type: 'assistant', uuid: 'a-1', message: { role: 'assistant', content: [
    { type: 'text', text: 'Looking.' },
    { type: 'tool-call', toolCallId: 'c-1', toolName: 'Bash', args: { command: 'ls' } },
    { type: 'tool-call', toolCallId: 'c-2', toolName: 'Read', args: { file_path: 'a.txt' } },
  ] } })
  push({ type: 'user', uuid: 'r-1', message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c-1', result: 'a.txt' }] } })
  push({ type: 'user', uuid: 'r-2', message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c-2', result: '{"ok":true}' }] } })
  push({ type: 'assistant', uuid: 'a-2', message: { role: 'assistant', content: [
    { type: 'tool-call', toolName: 'Bash', args: { command: 'pwd' } },
  ] } })
  push({ type: 'assistant', uuid: 'a-skill', message: { role: 'assistant', content: [
    { type: 'tool-call', toolCallId: 'c-skill', toolName: 'Skill', args: { skill: 'writing-plans' } },
  ] } })
  push({ type: 'user', uuid: 'r-skill', message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c-skill', result: 'Loaded skill' }] } })
  const body = createSkillInvocationMessage(
    { name: 'writing-plans', description: 'Write plans', path: '/skills/writing-plans/SKILL.md', userCallable: true } as ChromiumCommandMetadata,
    undefined,
    '# Write plans',
    'skill-body',
  ) as unknown as Row
  body.sourceToolAssistantUUID = 'a-skill'
  push(body)
  push({ type: 'user', uuid: 'u-2', message: { role: 'user', content: 'now the todo list' } })
  push({ type: 'assistant', uuid: 'a-3', message: { role: 'assistant', content: [
    { type: 'tool-call', toolCallId: 'c-3', toolName: 'TodoWrite', args: { todos: [{ content: 'one', status: 'pending', activeForm: 'one' }] } },
  ] } })
  push({ type: 'user', uuid: 'r-3', message: { role: 'user', content: [{ type: 'tool-result', toolCallId: 'c-3', result: 'ok' }] } })
  push({
    type: 'assistant',
    uuid: 'a-error',
    isApiErrorMessage: true,
    error: 'server_error',
    errorDetails: 'HTTP 500',
    message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 500' }] },
  })
  push({ type: 'user', uuid: 'u-3', message: { role: 'user', content: 'try again' } })
  push({ type: 'assistant', uuid: 'a-4', message: { role: 'assistant', content: [
    { type: 'tool-call', toolCallId: 'c-4', toolName: 'Bash', args: { command: 'sleep 9' } },
  ] } })
  return rows
}

describe('converting a transcript that grew by appended rows', () => {
  it('gives the same rows as a full conversion at every length', () => {
    const rows = session()
    const halted = new Set<string>()
    let previous: ConvertedTranscript | undefined
    for (let length = 1; length <= rows.length; length++) {
      const transcript = rows.slice(0, length) as unknown as Message[]
      const incremental = convertTranscriptToThreadMessages(transcript, halted, undefined, previous)
      const full = convertTranscriptToThreadMessages(transcript, halted)
      expect(incremental.messages, `length ${length}`).toEqual(full.messages)
      expect(incremental.nextId, `length ${length}`).toBe(full.nextId)
      previous = incremental
    }
  })

  it('appends in bursts, keeps untouched rows, and falls back when the history changed', () => {
    const rows = session()
    const first = convertTranscriptToThreadMessages(rows.slice(0, 4) as unknown as Message[])
    const second = convertTranscriptToThreadMessages(rows.slice(0, 9) as unknown as Message[], undefined, undefined, first)
    expect(second.messages).toEqual(convertTranscriptToThreadMessages(rows.slice(0, 9) as unknown as Message[]).messages)
    // The opening prompt is the same object; nothing appended touches it.
    expect(second.messages[0]).toBe(first.messages[0])

    const third = convertTranscriptToThreadMessages(rows as unknown as Message[], undefined, undefined, second)
    expect(third.messages).toEqual(convertTranscriptToThreadMessages(rows as unknown as Message[]).messages)

    // A rewritten history (a compaction, a rewind) is not an append.
    const rewritten = [rows[0], { ...rows[1]!, uuid: 'a-1b' }, ...rows.slice(2)] as unknown as Message[]
    const after = convertTranscriptToThreadMessages(rewritten, undefined, undefined, third)
    expect(after.messages).toEqual(convertTranscriptToThreadMessages(rewritten).messages)
  })

  it('converts only the appended rows and the earlier rows they resolve', () => {
    const rows: Row[] = [{ type: 'user', uuid: 'u-0', transcriptLine: 0, message: { role: 'user', content: 'go' } }]
    for (let i = 0; i < 2000; i++) {
      rows.push({ type: 'assistant', uuid: `a-${i}`, transcriptLine: 2 * i + 1, message: { role: 'assistant', content: [
        { type: 'tool-call', toolCallId: `c-${i}`, toolName: 'Bash', args: { command: `echo ${i}` } },
      ] } })
      rows.push({ type: 'user', uuid: `r-${i}`, transcriptLine: 2 * i + 2, message: { role: 'user', content: [
        { type: 'tool-result', toolCallId: `c-${i}`, result: `out ${i}` },
      ] } })
    }
    const before = convertTranscriptToThreadMessages(rows.slice(0, -1) as unknown as Message[])
    const after = convertTranscriptToThreadMessages(rows as unknown as Message[], undefined, undefined, before)

    expect(after.messages.at(-1)).toMatchObject({ content: [{ toolCallId: 'c-1999', result: LAZY_DETAIL_FINISHED_SENTINEL }] })
    // A converted row is a new object; every row but the resolved one is the earlier object.
    expect(after.messages).toHaveLength(before.messages.length)
    const copied = after.messages.filter((row, at) => row !== before.messages[at])
    expect(copied).toEqual([after.messages.at(-1)])
  })
})
