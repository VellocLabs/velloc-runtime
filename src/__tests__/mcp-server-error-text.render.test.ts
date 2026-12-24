// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import {
  MCP_NOT_CONNECTED,
  mcpConnectTimeoutText,
  mcpNoLaunchConfigText,
  mcpNotConnectedText,
  readMcpServerError,
} from '../mcp/serverErrorText'
import { mcpServerErrorDisplayText, toolErrorDisplayText } from '../components/assistant-ui/tool-error-text'
import { McpServerDetailDialog } from '../components/assistant-ui/mcp-server-detail-dialog'
import { I18nProvider } from '../browser/webview/i18n'
import { createTranslate } from '../browser/webview/i18n/translate'

afterEach(() => cleanup())

const STAGES = [
  ['asking the host for its working directory', 'mcp.connectTimedOutFolder'],
  ['loading the MCP client', 'mcp.connectTimedOutClient'],
  ['starting the server and initializing', 'mcp.connectTimedOutStart'],
  [undefined, 'mcp.connectTimedOut'],
] as const

describe('the MCP server error text', () => {
  const t = createTranslate('en')

  it.each(STAGES)('a connect timeout (%s) reads back and shows its catalog entry', (stage, key) => {
    const text = mcpConnectTimeoutText('files', 30_000, stage)
    expect(readMcpServerError(text)).toEqual({
      kind: 'connect-timeout', server: 'files', seconds: 30, ...(stage ? { stage } : {}), rest: '',
    })
    expect(mcpServerErrorDisplayText(t, text)).toBe(t(key, { server: 'files', seconds: 30 }))
  })

  it('what the server wrote stays behind the translated text', () => {
    const text = `${mcpConnectTimeoutText('files', 30_000, 'starting the server and initializing')} (stderr: boom)`
    expect(mcpServerErrorDisplayText(t, text))
      .toBe(`${t('mcp.connectTimedOutStart', { server: 'files', seconds: 30 })} (stderr: boom)`)
  })

  it('a missing launch config and a server that is not connected show their entries, also in a tool card', () => {
    expect(mcpServerErrorDisplayText(t, mcpNoLaunchConfigText('a "b"'))).toBe(t('mcp.noLaunchConfig', { server: 'a "b"' }))
    const shown = t('mcp.notConnected', { server: 'files' })
    expect(toolErrorDisplayText(t, `Tool execution error: ${mcpNotConnectedText('files', 'needs-auth')}`)).toBe(shown)
    expect(toolErrorDisplayText(t, `Tool execution error: ${MCP_NOT_CONNECTED}: "files"`)).toBe(shown)
    expect(toolErrorDisplayText(t, `Tool execution error: ${MCP_NOT_CONNECTED}: "files" (${MCP_NOT_CONNECTED}: exit 1)`))
      .toBe(`${shown} (exit 1)`)
  })

  it('any other error, or one that only quotes the text, shows as it came', () => {
    for (const text of ['HTTP 500: boom', `log: ${mcpNoLaunchConfigText('files')}`, '']) {
      expect(readMcpServerError(text)).toBeNull()
      expect(mcpServerErrorDisplayText(t, text)).toBe(text)
    }
  })

  it('the server detail shows a failed connect in the person\'s language', () => {
    const error = mcpConnectTimeoutText('files', 30_000, 'starting the server and initializing')
    const dialog = createElement(McpServerDetailDialog, {
      open: true, onOpenChange: () => {}, server: { name: 'files', status: 'failed', error },
    })
    render(createElement(I18nProvider, { locale: 'de' as const }, dialog))
    const shown = screen.getByTestId('mcp-server-detail-error').textContent
    expect(shown).toContain(createTranslate('de')('mcp.connectTimedOutStart', { server: 'files', seconds: 30 }))
    expect(shown).not.toContain('connection timed out')
  })
})
