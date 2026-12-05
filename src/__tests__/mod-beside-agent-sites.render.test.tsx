// @vitest-environment happy-dom
/**
 * The cells beside the prompt and a background agent's row on the page (F-25):
 * the gutter draws each plugin's cell in its own slot and asks only when
 * hooked; the Background tasks card draws a hook's tree as an agent's words,
 * leaves a hidden row out, and keeps its own where the answer is the engine's.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { ModBesidePrompt } from '../components/assistant-ui/mod-beside-prompt'
import { SessionTasksList } from '../components/assistant-ui/session-tasks-card'
import { BackgroundTasksContext } from '../components/assistant-ui/background-tasks-context'
import { EMPTY_MOD_UI, ModUiContext, type ModUiContextValue, type ModUiRenderResult } from '../components/assistant-ui/mod-ui-context'
import type { NexusTaskSummaryRow } from '../browser/bridge/protocol/ui'

afterEach(() => cleanup())

function withUi(value: Partial<ModUiContextValue>, child: React.ReactElement) {
  return createElement(ModUiContext.Provider, { value: { ...EMPTY_MOD_UI, ...value } }, child)
}

const cellTree = (text: string) => ({ type: 'Text', children: [text] })

describe('ModBesidePrompt', () => {
  it('unhooked, draws nothing and asks nothing; a hook on another site does not hook it', () => {
    const renderSite = vi.fn()
    const { container } = render(withUi({ render: renderSite, hooked: [{ plugin: 'p', component: 'Pane' }] }, createElement(ModBesidePrompt)))
    expect(container.querySelector('[data-slot="mod-beside-prompt"]')).toBeNull()
    expect(renderSite).not.toHaveBeenCalled()
  })

  it("draws each plugin's cell in its own slot, asked with the gutter's props", async () => {
    const renderSite = vi.fn(async (): Promise<ModUiRenderResult> => ({
      kind: 'tree',
      tree: { type: 'Box', children: [cellTree('[a]'), cellTree('[b]')] },
      sections: [
        { plugin: 'meter', tree: cellTree('[a]') },
        { plugin: 'dot', tree: cellTree('[b]') },
      ],
      plugins: ['meter', 'dot'],
    }))
    const { container } = render(
      withUi({ render: renderSite, hooked: [{ plugin: 'meter', component: 'BesidePrompt' }] }, createElement(ModBesidePrompt, { isWorking: true })),
    )
    await waitFor(() => expect(container.querySelectorAll('[data-slot="mod-beside-prompt-cell"]')).toHaveLength(2))
    const cells = [...container.querySelectorAll('[data-slot="mod-beside-prompt-cell"]')]
    expect(cells.map(each => [each.getAttribute('data-plugin'), each.textContent])).toEqual([
      ['meter', '[a]'],
      ['dot', '[b]'],
    ])
    expect(renderSite).toHaveBeenCalledWith(
      expect.objectContaining({
        component: 'BesidePrompt',
        requestId: 'beside',
        props: expect.objectContaining({ maxColumns: expect.any(Number), floatRows: expect.any(Number), floatColumns: expect.any(Number), isWorking: true, view: {} }),
      }),
    )
    // Display only: kept from assistive technology and the person's input.
    const gutter = container.querySelector('[data-slot="mod-beside-prompt"]')!
    expect(gutter.getAttribute('aria-hidden')).toBe('true')
  })

  it("an engine answer draws no cell", async () => {
    const renderSite = vi.fn(async (): Promise<ModUiRenderResult> => ({ kind: 'engine' }))
    const { container } = render(withUi({ render: renderSite, hooked: [{ plugin: 'p' }] }, createElement(ModBesidePrompt)))
    await waitFor(() => expect(container.querySelector('[data-mod-drawn="engine"]')).toBeTruthy())
    expect(container.querySelectorAll('[data-slot="mod-beside-prompt-cell"]')).toHaveLength(0)
  })
})

function row(sessionId: string, extra: Partial<NexusTaskSummaryRow> = {}): NexusTaskSummaryRow {
  return { sessionId, spawnerSessionId: 'P', status: 'running', description: `task ${sessionId}`, ...extra }
}

function drawCard(ui: Partial<ModUiContextValue>, taskRows: NexusTaskSummaryRow[]) {
  return render(
    withUi(ui, createElement(BackgroundTasksContext.Provider, { value: { taskRows, stopTask: () => {} } }, createElement(SessionTasksList))),
  )
}

const labels = () => screen.queryAllByTestId('session-card-task-label').map(el => el.textContent ?? '')

describe('AgentRow on the Background tasks card', () => {
  const hooked = [{ plugin: 'rows', component: 'AgentRow' }]

  it("unhooked, the card draws its own words and asks nothing", () => {
    const renderSite = vi.fn()
    drawCard({ render: renderSite }, [row('subagent-a1')])
    expect(labels()).toEqual(['task subagent-a1'])
    expect(renderSite).not.toHaveBeenCalled()
  })

  it("a hook's tree stands for an agent's words, one line, a Button left out; a shell's row is never asked", async () => {
    const renderSite = vi.fn(async (): Promise<ModUiRenderResult> => ({
      kind: 'tree',
      plugin: 'rows',
      tree: {
        type: 'Box',
        children: [
          { type: 'Text', props: { color: 'cyan' }, children: ['busy: '] },
          { type: 'engine', ref: 0 },
          { type: 'Button', props: { key: 'k', label: 'Stop' }, press: { plugin: 'rows', handle: 1 } },
          { type: 'Link', props: { href: 'https://example.com/run' }, children: [' log'] },
        ],
      },
    }))
    drawCard({ render: renderSite, hooked }, [row('subagent-a1'), row('shell-1', { type: 'local_bash', command: 'npm test', description: 'npm test' })])
    await waitFor(() => expect(document.querySelector('[data-slot="mod-agent-row"]')).toBeTruthy())
    expect(labels()).toEqual(['busy: task subagent-a1 log', 'npm test'])
    expect(renderSite).toHaveBeenCalledTimes(1)
    expect(renderSite).toHaveBeenCalledWith(expect.objectContaining({ component: 'AgentRow', requestId: 'subagent-a1' }))
    expect(screen.getAllByTestId('session-card-task-open')[0]!.getAttribute('title')).toBe('busy: task subagent-a1 log')
    // Stopping the agent stays the card's.
    expect(screen.getAllByTestId('session-card-task-stop')).toHaveLength(2)
  })

  it('a hidden row is left out; a label rewrite changes the words; the engine answer keeps the card\'s', async () => {
    const answers: Record<string, ModUiRenderResult> = {
      'subagent-hide': { kind: 'tree', tree: cellTree('gone'), rewrite: { isHidden: true } },
      'subagent-blank': { kind: 'engine', rewrite: { body: '' } },
      'subagent-label': { kind: 'engine', rewrite: { label: 'reading files' } },
      'subagent-own': { kind: 'engine' },
    }
    const renderSite = vi.fn(async ({ requestId }: { requestId: string }): Promise<ModUiRenderResult> => answers[requestId]!)
    drawCard({ render: renderSite as never, hooked }, Object.keys(answers).map(id => row(id)))
    await waitFor(() => expect(labels()).toEqual(['reading files', 'task subagent-own']))
  })

  it('a hidden row takes none of the five places nor a Show more', async () => {
    const renderSite = vi.fn(async ({ requestId }: { requestId: string }): Promise<ModUiRenderResult> =>
      requestId === 'subagent-a1'
        ? { kind: 'tree', tree: cellTree('gone'), rewrite: { isHidden: true } }
        : { kind: 'engine' })
    drawCard({ render: renderSite as never, hooked }, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map(id => row(`subagent-${id}`)))
    await waitFor(() => expect(labels()).toEqual([
      'task subagent-a2', 'task subagent-a3', 'task subagent-a4', 'task subagent-a5', 'task subagent-a6',
    ]))
    expect(screen.queryByTestId('session-card-tasks-more')).toBeNull()
  })

  it('a row a hook stops drawing comes back with the card\'s words', async () => {
    const renderSite = vi.fn(async ({ props }: { props: { seen: string } }): Promise<ModUiRenderResult> =>
      props.seen.includes('hide me')
        ? { kind: 'tree', tree: cellTree('gone'), rewrite: { isHidden: true } }
        : { kind: 'engine' })
    const ui = { render: renderSite as never, hooked }
    const view = drawCard(ui, [row('subagent-back', { description: 'hide me' })])
    await waitFor(() => expect(labels()).toEqual([]))
    view.rerender(withUi(ui, createElement(BackgroundTasksContext.Provider,
      { value: { taskRows: [row('subagent-back', { description: 'show me' })], stopTask: () => {} } },
      createElement(SessionTasksList))))
    await waitFor(() => expect(labels()).toEqual(['show me']))
  })
})
