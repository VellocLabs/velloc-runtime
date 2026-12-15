// @vitest-environment happy-dom
/**
 * A shell call drawn as a row of the tool plan (two calls or more) shows the
 * write guard's refused writes as the single card does (F-45 G26): "N writes
 * blocked" on the row, and the paths when the row is opened.
 */
import { createElement, type FC } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react'
import {
  ToolPlanStream,
  __resetToolPlanStreamNarrationForTests,
} from '../../components/assistant-ui/tool-plan-stream'
import { ToolCallDetailProvider } from '../../components/assistant-ui/tool-call-detail-context'

const PATHS = ['C:\\Users\\me\\.npmrc', 'D:\\shared\\lock']

function harness(message: ThreadMessageLike): FC {
  const AssistantMessage: FC = () =>
    createElement(ToolPlanStream, { startIndex: 0, endIndex: 1, callTotal: 2 })
  const UserMessage: FC = () => null
  const Inner: FC = () => {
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
  return () =>
    createElement(ToolCallDetailProvider, {
      loadToolCallDetail: async (toolCallId: string) =>
        toolCallId === 'sh'
          ? { toolCallId, toolName: 'PowerShell', args: { command: 'npm install' }, result: 'added 3 packages', guardRefusals: { count: 2, paths: PATHS } }
          : null,
      children: createElement(Inner),
    })
}

function shellCall(result: unknown): ThreadMessageLike {
  return {
    role: 'assistant',
    content: [
      { type: 'tool-call', toolCallId: 'sh', toolName: 'PowerShell', args: { command: 'npm install' }, result },
      { type: 'tool-call', toolCallId: 'r', toolName: 'Read', args: { file_path: '/repo/a.ts' }, result: 'ok' },
    ],
  }
}

function openPlan(): Element {
  document
    .querySelectorAll<HTMLElement>('[data-slot="tool-plan-stream-trigger"][data-state="closed"]')
    .forEach((el) => fireEvent.click(el))
  return document.querySelector('[data-slot="tool-plan-stream-root"]')!
}

afterEach(() => {
  cleanup()
  __resetToolPlanStreamNarrationForTests()
})

describe('a shell row of the tool plan', () => {
  it('says how many writes were blocked, and lists them when opened', async () => {
    render(createElement(harness(shellCall({ writes_blocked: 2 }))))
    const root = openPlan()
    const notice = root.querySelector('[data-slot="plan-tool-row-notice"]')
    expect(notice?.textContent).toBe('2 writes blocked')
    const trigger = Array.from(
      root.querySelectorAll<HTMLElement>('[data-slot="plan-list-item-trigger"]'),
    ).find((el) => (el.textContent ?? '').includes('writes blocked'))
    fireEvent.click(trigger!)
    await waitFor(() => {
      const list = root.querySelector('[data-slot="shell-writes-blocked"]')
      expect(list?.textContent).toContain('Blocked writes:')
      expect(list?.textContent).toContain(PATHS[0])
      expect(list?.textContent).toContain(PATHS[1])
    })
  })

  it('shows nothing for a shell call that refused nothing', () => {
    render(createElement(harness(shellCall({ shell_id: 'b1234abcd', status: 'completed' }))))
    const root = openPlan()
    expect(root.querySelector('[data-slot="plan-tool-row-notice"]')).toBeNull()
  })
})
