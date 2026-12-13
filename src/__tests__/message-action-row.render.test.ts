// @vitest-environment happy-dom
/**
 * The action line under each transcript row (F-22): its actions, their order, and what each one
 * calls. The line is part of the row's flow, so the row reserves its height.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement as h, type FC } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react'

import { TRANSCRIPT_MESSAGE_COMPONENTS } from '../components/assistant-ui/thread'
import {
  MessageActionsContext,
  type MessageActionsContextValue,
} from '../components/assistant-ui/message-actions-context'
import { ChapterMarksProvider, type ChapterMarksValue } from '../components/assistant-ui/chapter-marks'
import { TooltipProvider } from '../components/ui/tooltip'
import { AGE_TICK_MS } from '../utils/humanize/ageClock'

vi.mock('../browser/webview/i18n', () => ({
  useT: () => (key: string) => key,
  useLocale: () => 'en',
}))

afterEach(() => cleanup())

const MESSAGES: ThreadMessageLike[] = [
  { id: 'u1', role: 'user', content: 'run the tests', createdAt: new Date() },
  { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'All green.' }], createdAt: new Date() },
  { id: 'u2', role: 'user', content: [{ type: 'image', image: 'data:image/png;base64,AA==' }], createdAt: new Date() },
]

function chapters(overrides: Partial<ChapterMarksValue> = {}): ChapterMarksValue {
  return {
    marks: [],
    mark: vi.fn(async () => {}),
    unmark: vi.fn(async () => {}),
    targetFor: (rowId: string) => ({ entryKey: `entry-${rowId}` }) as never,
    entryKeyOf: (rowId: string) => `entry-${rowId}`,
    anchorsOf: () => [],
    reveal: async () => true,
    revealStart: async () => true,
    ...overrides,
  }
}

const Harness: FC<{
  index: number
  actions: MessageActionsContextValue
  marks?: ChapterMarksValue
  running?: boolean
  messages?: ThreadMessageLike[]
}> = ({ index, actions, marks, running = false, messages = MESSAGES }) => {
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages,
    isRunning: running,
    convertMessage: m => m,
    onNew: async () => {},
  })
  return h(
    TooltipProvider,
    null,
    h(
      AssistantRuntimeProvider,
      { runtime },
      h(
        MessageActionsContext.Provider,
        { value: actions },
        h(
          ChapterMarksProvider,
          { value: marks ?? null },
          h(ThreadPrimitive.Root, null,
            h(ThreadPrimitive.MessageByIndex, { index, components: TRANSCRIPT_MESSAGE_COMPONENTS } as never),
          ),
        ),
      ),
    ),
  )
}

const line = (container: HTMLElement) => container.querySelector('[data-testid="message-action-row"]') as HTMLElement
const button = (container: HTMLElement, label: string) =>
  Array.from(line(container).querySelectorAll('button')).find(b => b.textContent === label)!
const labels = (container: HTMLElement) =>
  Array.from(line(container).querySelectorAll('button')).map(b => b.textContent)

describe('message action line', () => {
  it('a user row lists time, fork, rewind, edit, copy, right-aligned, in the row flow', () => {
    const { container } = render(h(Harness, {
      index: 0,
      actions: { onForkFromMessage: vi.fn(), onRewindToMessage: vi.fn(), onEditFromMessage: vi.fn() },
    }))
    const row = line(container)
    expect(row.className).toContain('justify-end')
    // Same grid column as the bubble, so its right edge lines up with the bubble's.
    expect(row.className.split(/\s+/)).toContain('col-start-2')
    // The bubble hugs its own width, so a wider line never pulls the inject × off its corner.
    const wrapper = container.querySelector('.aui-user-message-content-wrapper')!
    expect(wrapper.className.split(/\s+/)).toEqual(expect.arrayContaining(['col-start-2', 'justify-self-end']))
    expect(row.className).not.toContain('absolute')
    expect(row.firstElementChild?.className).toContain('aui-message-timestamp')
    expect(labels(container)).toEqual(['action.fork', 'action.rewind', 'action.edit', 'action.copy'])
  })

  it('an assistant row lists copy, fork, chapter, side chat, then time', () => {
    const { container } = render(h(Harness, {
      index: 1,
      actions: { resolveForkAfterResponse: () => 'cut', onForkAfterResponse: vi.fn(), onStartSideChat: vi.fn() },
      marks: chapters(),
    }))
    expect(line(container).className).toContain('justify-start')
    expect(labels(container)).toEqual(['action.copy', 'action.fork', 'chapters.mark', 'action.askSideChat'])
    expect(line(container).lastElementChild?.className).toContain('aui-message-timestamp')
  })

  it('idle icons and time use the solid action color, derived from the theme text tokens', () => {
    const { container } = render(h(Harness, { index: 1, actions: {} }))
    const classes = line(container).className.split(/\s+/)
    expect(classes).toContain('text-message-action')
    expect(classes.some(c => c.startsWith('text-muted-foreground'))).toBe(false)
    // Defined in the inline theme from the live text tokens, so a host or mod palette carries over.
    const css = readFileSync(join(__dirname, '../styles/globals.css'), 'utf8')
    const mapping = /--color-message-action:\s*([^;]+);/.exec(css)?.[1] ?? ''
    expect(mapping).toMatch(/var\(--muted-foreground\)/)
    expect(mapping).toMatch(/var\(--foreground\)/)
    expect(css).not.toMatch(/^\s*--message-action:/m)
  })

  it('while the thread runs, rewind and edit are dimmed and do not ask', () => {
    const onRewindToMessage = vi.fn()
    const { container } = render(h(Harness, {
      index: 0,
      running: true,
      actions: { onForkFromMessage: vi.fn(), onRewindToMessage, onEditFromMessage: vi.fn() },
    }))
    for (const name of ['action.rewind', 'action.edit']) {
      const blocked = button(container, name)
      expect(blocked.getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(blocked)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button(container, 'action.fork').getAttribute('aria-disabled')).toBeNull()
  })

  it('the time label reads now, then minutes as the clock ticks', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      vi.setSystemTime(new Date(2026, 5, 4, 12, 0, 50))
      const messages: ThreadMessageLike[] = [
        { id: 'u1', role: 'user', content: 'hello', createdAt: new Date(2026, 5, 4, 12, 0, 0) },
      ]
      const { container } = render(h(Harness, { index: 0, actions: {}, messages }))
      const clock = () => container.querySelector('.aui-message-timestamp')!.textContent
      expect(clock()).toBe('thread.messageAge.now')
      act(() => { vi.advanceTimersByTime(AGE_TICK_MS) })
      expect(clock()).toBe('settings.time.minuteAgo')
      cleanup()
    } finally {
      vi.useRealTimers()
    }
  })

  it('hovering the time label shows the date and minute', async () => {
    const messages: ThreadMessageLike[] = [
      { id: 'u1', role: 'user', content: 'hello', createdAt: new Date(2026, 5, 4, 9, 47, 30) },
    ]
    const { container } = render(h(Harness, { index: 0, actions: {}, messages }))
    fireEvent.focus(container.querySelector('.aui-message-timestamp')!)
    const tip = (await screen.findByRole('tooltip')).textContent ?? ''
    expect(tip).toContain('2026')
    expect(tip).toContain('9:47')
    expect(tip, 'no seconds').not.toContain('9:47:30')
  })

  it("fork's tooltip adds the description line", async () => {
    const { container } = render(h(Harness, {
      index: 0,
      actions: { onForkFromMessage: vi.fn(), onRewindToMessage: vi.fn() },
    }))
    fireEvent.focus(button(container, 'action.fork'))
    const tip = (await screen.findByRole('tooltip')).textContent ?? ''
    expect(tip).toContain('action.fork')
    expect(tip).toContain('action.forkDescription')
  })

  it("a blocked rewind's tooltip gives the reason instead of the label", async () => {
    const { container } = render(h(Harness, {
      index: 0,
      running: true,
      actions: { onRewindToMessage: vi.fn() },
    }))
    fireEvent.focus(button(container, 'action.rewind'))
    const tip = (await screen.findByRole('tooltip')).textContent ?? ''
    expect(tip).toBe('action.rewindBusy')
  })

  it("an assistant row's fork forks after the reply at the resolved cut", () => {
    const onForkAfterResponse = vi.fn()
    const { container } = render(h(Harness, {
      index: 1,
      actions: { resolveForkAfterResponse: id => `cut-${id}`, onForkAfterResponse },
    }))
    fireEvent.click(button(container, 'action.fork'))
    expect(onForkAfterResponse).toHaveBeenCalledWith('cut-a1')
  })

  it("an assistant row's fork waits, disabled with the reason, until the turn is stored", () => {
    let stored: string | null = null
    const onForkAfterResponse = vi.fn()
    const { container } = render(h(Harness, {
      index: 1,
      actions: { resolveForkAfterResponse: () => stored, onForkAfterResponse },
    }))
    const fork = screen.getByTestId('message-fork-after')
    expect(fork.getAttribute('aria-disabled')).toBe('true')
    expect(fork.textContent).toBe('messageMenu.forkNotSaved')
    fireEvent.click(fork)
    expect(onForkAfterResponse).not.toHaveBeenCalled()
    stored = 'cut-a1'
    fireEvent.pointerEnter(fork)
    expect(fork.getAttribute('aria-disabled')).toBeNull()
    expect(fork.textContent).toBe('action.fork')
    fireEvent.click(fork)
    expect(onForkAfterResponse).toHaveBeenCalledWith('cut-a1')
    expect(container).toBeTruthy()
  })

  it('the chapter button marks the row, and unmarks it once marked', () => {
    const marks = chapters()
    const { container, unmount } = render(h(Harness, { index: 1, actions: {}, marks }))
    fireEvent.click(screen.getByTestId('message-pin'))
    expect(marks.mark).toHaveBeenCalledWith({ entryKey: 'entry-a1' })
    unmount()
    const marked = chapters({ marks: [{ id: 'm1', entryKey: 'entry-a1' }] as never })
    const again = render(h(Harness, { index: 1, actions: {}, marks: marked }))
    const pin = again.getByTestId('message-pin')
    expect(pin.textContent).toBe('chapters.unmark')
    expect(pin.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(pin)
    expect(marked.unmark).toHaveBeenCalledWith('m1')
    expect(container).toBeTruthy()
  })

  it('ask in a side chat cuts at the reply and quotes its text', () => {
    const onStartSideChat = vi.fn()
    render(h(Harness, { index: 1, actions: { onStartSideChat } }))
    fireEvent.click(screen.getByTestId('message-side-chat'))
    expect(onStartSideChat).toHaveBeenCalledWith('a1', 'All green.')
  })

  it('edit asks first, then rewinds to just before the prompt', async () => {
    const onEditFromMessage = vi.fn()
    const onRewindToMessage = vi.fn()
    const { container } = render(h(Harness, { index: 0, actions: { onEditFromMessage, onRewindToMessage } }))
    fireEvent.click(button(container, 'action.edit'))
    expect(onEditFromMessage).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByTestId('confirm-edit')) })
    expect(onEditFromMessage).toHaveBeenCalledWith('u1')
    expect(onRewindToMessage).not.toHaveBeenCalled()
  })

  it('a streaming reply keeps its line empty', () => {
    const { container } = render(h(Harness, {
      index: 1,
      running: true,
      messages: MESSAGES.slice(0, 2),
      actions: { resolveForkAfterResponse: () => 'cut', onForkAfterResponse: vi.fn(), onStartSideChat: vi.fn() },
      marks: chapters(),
    }))
    expect(line(container)).not.toBeNull()
    expect(line(container).childElementCount).toBe(0)
  })

  it('a prompt with no text offers no Edit', () => {
    const { container } = render(h(Harness, {
      index: 2,
      actions: { onForkFromMessage: vi.fn(), onRewindToMessage: vi.fn(), onEditFromMessage: vi.fn() },
    }))
    expect(labels(container)).toEqual(['action.fork', 'action.rewind'])
  })

  it('a read-only thread offers only time and copy on a prompt', () => {
    const { container } = render(h(Harness, { index: 0, actions: {} }))
    expect(labels(container)).toEqual(['action.copy'])
  })
})
