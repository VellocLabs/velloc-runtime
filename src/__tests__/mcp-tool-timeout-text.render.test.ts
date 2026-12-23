// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import type { ToolCallMessagePartStatus } from '@assistant-ui/react'

import { mcpToolTimeoutText, readMcpToolTimeout } from '../mcp/toolTimeoutText'
import { toolErrorDisplayText, toolResultDisplayValue } from '../components/assistant-ui/tool-error-text'
import { ToolCallDetailBody } from '../components/assistant-ui/tool-call-detail-body'
import { ToolCallDetailProvider } from '../components/assistant-ui/tool-call-detail-context'
import { I18nProvider } from '../browser/webview/i18n'
import { createTranslate } from '../browser/webview/i18n/translate'

afterEach(() => cleanup())

const timedOut = mcpToolTimeoutText({ server: 'files', tool: 'echo', seconds: 600 })

describe('the MCP tool timeout text', () => {
  it('reads back what it writes, after the prefix the tool runner adds; other text is not it', () => {
    expect(timedOut).toBe('MCP server "files" did not answer tool "echo": no reply or progress for 600 s.')
    expect(readMcpToolTimeout(`Tool execution error: ${timedOut}`)).toEqual({ server: 'files', tool: 'echo', seconds: 600 })
    expect(readMcpToolTimeout(mcpToolTimeoutText({ server: 'a "b"', tool: 't', seconds: 0.04 })))
      .toEqual({ server: 'a "b"', tool: 't', seconds: 0.04 })
    expect(readMcpToolTimeout('MCP server "files" connection timed out after 30000ms')).toBeNull()
    expect(readMcpToolTimeout('')).toBeNull()
  })

  it('the person reads the catalog entry; any other error shows as it came', () => {
    const t = createTranslate('en')
    expect(toolErrorDisplayText(t, `Tool execution error: ${timedOut}`))
      .toBe('MCP server "files" did not answer the echo tool for 600 s (no reply or progress), so the call was ended.')
    expect(toolErrorDisplayText(t, 'Tool execution error: boom')).toBe('Tool execution error: boom')
  })

  it('the display value maps only an error result held as text', () => {
    const t = createTranslate('en')
    const failed = `Tool execution error: ${timedOut}`
    expect(toolResultDisplayValue(t, failed, true)).toContain('did not answer the echo tool')
    expect(toolResultDisplayValue(t, failed, false)).toBe(failed)
    expect(toolResultDisplayValue(t, failed, undefined)).toBe(failed)
    const structured = { text: failed }
    expect(toolResultDisplayValue(t, structured, true)).toBe(structured)
  })

  it('the tool card shows a failed call\'s result in the person\'s language', async () => {
    const failed = `Tool execution error: ${timedOut}`
    const status = { type: 'complete' } as ToolCallMessagePartStatus
    const body = createElement(ToolCallDetailBody, {
      toolCallId: 'c1',
      toolName: 'mcp__files__echo',
      args: undefined,
      result: undefined,
      status,
      isError: true,
      open: true,
    })
    const loadToolCallDetail = vi.fn(async () => ({
      toolCallId: 'c1',
      toolName: 'mcp__files__echo',
      args: { text: 'hi' },
      result: failed,
    }))
    const provider = createElement(ToolCallDetailProvider, {
      loadToolCallDetail: loadToolCallDetail as never,
      children: body,
    })
    render(createElement(I18nProvider, { locale: 'de' as const }, provider))
    await waitFor(() =>
      expect(document.body.textContent).toContain('Der MCP-Server „files“ hat 600 s lang nicht auf das Tool echo reagiert'),
    )
    expect(loadToolCallDetail).toHaveBeenCalledWith('c1')
    expect(document.body.textContent).not.toContain('did not answer tool')
  })
})
