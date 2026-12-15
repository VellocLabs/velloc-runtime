/**
 * The shell tool card under the write guard (F-45 G26): "N writes blocked"
 * on the collapsed card, from the slim result preview, and the refused paths
 * when it is opened. Nothing shows for a call that refused nothing.
 */
import { describe, expect, it } from 'vitest'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { ToolFallback } from '../../components/assistant-ui/tool-fallback'
import { ShellWritesBlocked } from '../../components/assistant-ui/shell-writes-blocked'

type Props = {
  toolCallId: string
  toolName: string
  args?: unknown
  result?: unknown
  status?: { type: string }
}
const Tool = ToolFallback as unknown as ComponentType<Props>
const render = (props: Props) => renderToStaticMarkup(createElement(Tool, props))
const NOTICE = 'data-slot="tool-fallback-trigger-notice"'

describe('the collapsed shell card', () => {
  it('says how many writes were blocked', () => {
    const html = render({
      toolCallId: 'tc-guard-1',
      toolName: 'PowerShell',
      args: { command: 'npm install' },
      result: { writes_blocked: 3 },
      status: { type: 'complete' },
    })
    expect(html).toContain('data-state="closed"')
    expect(html).toContain(NOTICE)
    expect(html).toContain('3 writes blocked')
  })

  it('says "1 write blocked" for one, beside a completed shell preview', () => {
    const html = render({
      toolCallId: 'tc-guard-2',
      toolName: 'Bash',
      args: { command: 'make' },
      result: { shell_id: 'b1234abcd', status: 'completed', writes_blocked: 1 },
      status: { type: 'complete' },
    })
    expect(html).toContain('1 write blocked')
  })

  it('shows nothing when nothing was blocked, or on another tool', () => {
    for (const props of [
      { toolCallId: 'tc-guard-3', toolName: 'Bash', args: { command: 'ls' }, result: { shell_id: 'b1234abcd', status: 'completed' } },
      { toolCallId: 'tc-guard-4', toolName: 'Grep', args: { pattern: 'x' }, result: { writes_blocked: 2 } },
    ]) {
      expect(render({ ...props, status: { type: 'complete' } })).not.toContain(NOTICE)
    }
  })
})

describe('the opened list of blocked writes', () => {
  const list = (count: number, paths: string[]) =>
    renderToStaticMarkup(createElement(ShellWritesBlocked, { refusals: { count, paths } }))

  it('lists every refused path', () => {
    const html = list(4, ['C:\\Users\\me\\.npmrc', 'D:\\shared\\lock'])
    expect(html).toContain('Blocked writes:')
    expect(html).toContain('C:\\Users\\me\\.npmrc')
    expect(html).toContain('D:\\shared\\lock')
    expect(html).not.toContain('more write')
  })

  it('counts the rest only when the host list is full', () => {
    const paths = Array.from({ length: 20 }, (_, i) => `C:\\out\\f${i}`)
    expect(list(26, paths)).toContain('+6 more writes')
    expect(list(21, paths)).toContain('+1 more write<')
    expect(list(20, paths)).not.toContain('more write')
  })
})
