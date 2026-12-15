// @vitest-environment happy-dom
/**
 * A lone shell call is drawn as one collapsed line; the write guard's
 * refused writes show on that line, as on a plan row (F-45 G26).
 */
import { createElement, type FC } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react'
import { ToolCallLine } from '../../components/assistant-ui/tool-call-line'

function harness(message: ThreadMessageLike): FC {
  const AssistantMessage: FC = () =>
    createElement(ToolCallLine, { index: 0, children: createElement('div', null, 'card') })
  const UserMessage: FC = () => null
  return () => {
    const runtime = useExternalStoreRuntime<ThreadMessageLike>({
      messages: [message],
      convertMessage: (m) => m,
      isRunning: false,
      onNew: async () => {},
    })
    return createElement(
      AssistantRuntimeProvider,
      { runtime },
      createElement(
        ThreadPrimitive.Root,
        null,
        createElement(
          ThreadPrimitive.Viewport,
          null,
          createElement(ThreadPrimitive.Messages, { components: { AssistantMessage, UserMessage } }),
        ),
      ),
    )
  }
}

function call(toolName: string, result: unknown): ThreadMessageLike {
  return {
    role: 'assistant',
    content: [{ type: 'tool-call', toolCallId: 'c1', toolName, args: { command: 'npm install' }, result }],
  }
}

afterEach(() => cleanup())

describe('a lone shell call line', () => {
  it('says how many writes were blocked while collapsed', () => {
    render(createElement(harness(call('PowerShell', { shell_id: 'b1234abcd', status: 'completed', writes_blocked: 3 }))))
    const notice = document.querySelector('[data-slot="tool-call-line-notice"]')
    expect(notice?.textContent).toBe('3 writes blocked')
    expect(notice?.closest('[data-slot="tool-call-line-trigger-label"]')).not.toBeNull()
  })

  it('leaves the count to the call\'s own card once the line is opened', () => {
    render(createElement(harness(call('PowerShell', { shell_id: 'b5678abcd', status: 'completed', writes_blocked: 2 }))))
    expect(document.querySelector('[data-slot="tool-call-line-notice"]')).not.toBeNull()
    const trigger = document.querySelector('[data-slot="tool-call-line-trigger-label"]')!.closest('button')!
    fireEvent.click(trigger)
    expect(document.querySelector('[data-slot="tool-call-line-notice"]')).toBeNull()
    fireEvent.click(trigger)
    expect(document.querySelector('[data-slot="tool-call-line-notice"]')?.textContent).toBe('2 writes blocked')
  })

  it('says it for one write in the singular', () => {
    render(createElement(harness(call('Bash', { shell_id: 'b1234abcd', status: 'completed', writes_blocked: 1 }))))
    expect(document.querySelector('[data-slot="tool-call-line-notice"]')?.textContent).toBe('1 write blocked')
  })

  it('shows nothing for a shell call that refused nothing', () => {
    render(createElement(harness(call('PowerShell', { shell_id: 'b1234abcd', status: 'completed' }))))
    expect(document.querySelector('[data-slot="tool-call-line-trigger-label"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="tool-call-line-notice"]')).toBeNull()
  })

  it('shows nothing for a tool that is not a shell', () => {
    render(createElement(harness(call('Read', { writes_blocked: 2 }))))
    expect(document.querySelector('[data-slot="tool-call-line-notice"]')).toBeNull()
  })
})
