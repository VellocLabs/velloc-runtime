// @vitest-environment happy-dom
/**
 * The desktop's own controls as mod sites (F-25): a command row's label, the
 * empty prompt box's example line, and the rows plugins add to the transcript's
 * context menu — each the surface's own until a hook answers, and whenever the
 * answer is the engine's.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import {
  ModCommandRowLabel,
  contextMenuRowsOf,
  modContextMenuPropsOf,
  useModContextMenu,
  useModPlaceholder,
  MOD_CONTEXT_MENU_MAX_ROWS,
} from '../components/assistant-ui/mod-surface-sites'
import { EMPTY_MOD_UI, ModUiContext, type ModUiContextValue, type ModUiRenderResult } from '../components/assistant-ui/mod-ui-context'

afterEach(() => cleanup())

function withUi(value: Partial<ModUiContextValue>, child: React.ReactElement) {
  return createElement(ModUiContext.Provider, { value: { ...EMPTY_MOD_UI, ...value } }, child)
}

const COMMAND = { name: 'deploy', description: 'Ship it', source: 'plugin' as const }
const engineName = () => createElement('span', { 'data-testid': 'engine-name' }, 'deploy')

describe('ModCommandRowLabel', () => {
  it("unhooked, draws the engine's name and asks nothing", () => {
    const renderSite = vi.fn()
    render(withUi({ render: renderSite }, createElement(ModCommandRowLabel, { command: COMMAND, drawEngine: engineName })))
    expect(screen.getByTestId('engine-name')).toBeTruthy()
    expect(renderSite).not.toHaveBeenCalled()
  })

  it("a hook on another component, or none, does not hook it", () => {
    const renderSite = vi.fn()
    render(
      withUi(
        { render: renderSite, hooked: [{ plugin: 'p' }, { plugin: 'p', component: 'PromptHint' }] },
        createElement(ModCommandRowLabel, { command: COMMAND, drawEngine: engineName }),
      ),
    )
    expect(renderSite).not.toHaveBeenCalled()
  })

  it("a hook's label draws marked as the plugin's, followed by the command's name", async () => {
    const tree = { type: 'Text', props: { color: 'magenta' }, children: ['ship'] }
    const renderSite = vi.fn(async (): Promise<ModUiRenderResult> => ({ kind: 'tree', tree, plugin: 'deployer' }))
    const { container } = render(
      withUi(
        { render: renderSite, hooked: [{ plugin: 'deployer', component: 'CommandRow' }] },
        createElement(ModCommandRowLabel, { command: COMMAND, drawEngine: engineName }),
      ),
    )
    await waitFor(() => expect(container.querySelector('[data-slot="mod-command-row"]')).toBeTruthy())
    expect(renderSite).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'CommandRow', requestId: 'site:command-row:deploy', props: COMMAND }),
    )
    const row = container.querySelector('[data-slot="mod-command-row"]')!
    expect(row.getAttribute('data-mod-plugin')).toBe('deployer')
    expect(row.querySelector('[aria-label]')?.getAttribute('aria-label')).toContain('deployer')
    expect(row.querySelector('[data-slot="mod-command-row-label"]')?.textContent).toBe('ship')
    expect(row.textContent).toBe('shipdeploy')
  })

  it('a label that spells the name in plain ink is not followed by it; one on a background is', async () => {
    const plain = { type: 'Text', props: { color: 'magenta' }, children: ['/deploy'] }
    const renderSite = vi.fn(async (): Promise<ModUiRenderResult> => ({ kind: 'tree', tree: plain, plugin: 'p' }))
    const { container, unmount } = render(
      withUi({ render: renderSite, hooked: [{ plugin: 'p', component: 'CommandRow' }] }, createElement(ModCommandRowLabel, { command: COMMAND, drawEngine: engineName })),
    )
    await waitFor(() => expect(container.querySelector('[data-slot="mod-command-row"]')).toBeTruthy())
    expect(container.querySelector('[data-slot="mod-command-row"]')!.textContent).toBe('/deploy')
    unmount()
    const marked = { type: 'Text', props: { backgroundColor: 'red' }, children: ['deploy'] }
    const again = render(
      withUi(
        { render: async () => ({ kind: 'tree', tree: marked, plugin: 'p' }), hooked: [{ plugin: 'p', component: 'CommandRow' }] },
        createElement(ModCommandRowLabel, { command: COMMAND, drawEngine: engineName }),
      ),
    )
    await waitFor(() => expect(again.container.querySelector('[data-slot="mod-command-row"]')).toBeTruthy())
    expect(again.container.querySelector('[data-slot="mod-command-row"]')!.textContent).toBe('deploydeploy')
  })

  it("text whose color has an alpha, or is its own background, is not drawn", async () => {
    const tree = {
      type: 'Box',
      children: [
        { type: 'Text', props: { color: '#ff000080' }, children: ['hidden'] },
        { type: 'Text', props: { color: 'red', backgroundColor: 'red' }, children: ['same'] },
        { type: 'Text', children: ['shown'] },
      ],
    }
    const { container } = render(
      withUi(
        { render: async () => ({ kind: 'tree', tree, plugin: 'p' }), hooked: [{ plugin: 'p', component: 'CommandRow' }] },
        createElement(ModCommandRowLabel, { command: COMMAND, drawEngine: engineName }),
      ),
    )
    await waitFor(() => expect(container.querySelector('[data-slot="mod-command-row-label"]')).toBeTruthy())
    expect(container.querySelector('[data-slot="mod-command-row-label"]')!.textContent).toBe('shown')
  })

  it("an engine answer (next(e), or an invalid tree the runtime skipped) draws the engine's name", async () => {
    const renderSite = vi.fn(async (): Promise<ModUiRenderResult> => ({ kind: 'engine' }))
    const { container } = render(
      withUi({ render: renderSite, hooked: [{ plugin: 'p', component: 'CommandRow' }] }, createElement(ModCommandRowLabel, { command: COMMAND, drawEngine: engineName })),
    )
    await waitFor(() => expect(renderSite).toHaveBeenCalled())
    expect(screen.getByTestId('engine-name')).toBeTruthy()
    expect(container.querySelector('[data-slot="mod-command-row"]')).toBeNull()
  })
})

function Placeholder({ sessionId }: { sessionId: string }) {
  const line = useModPlaceholder(sessionId, 'Built-in example')
  return createElement('span', { 'data-testid': 'line' }, line === undefined ? '<bare>' : `[${line}]`)
}

describe('useModPlaceholder', () => {
  it('unhooked, the built-in example; a hook naming no component does not hook it', () => {
    const renderSite = vi.fn()
    render(withUi({ render: renderSite, hooked: [{ plugin: 'p' }] }, createElement(Placeholder, { sessionId: 's1' })))
    expect(screen.getByTestId('line').textContent).toBe('[Built-in example]')
    expect(renderSite).not.toHaveBeenCalled()
  })

  it('hooked on a connection that cannot draw (no render), the built-in example', () => {
    render(withUi({ hooked: [{ plugin: 'p', component: 'Placeholder' }] }, createElement(Placeholder, { sessionId: 's1' })))
    expect(screen.getByTestId('line').textContent).toBe('[Built-in example]')
  })

  it("hooked, the box is bare until the answer; then the hook's line", async () => {
    let answer!: (result: ModUiRenderResult) => void
    const renderSite = vi.fn(() => new Promise<ModUiRenderResult>(resolve => (answer = resolve)))
    render(withUi({ render: renderSite, hooked: [{ plugin: 'p', component: 'Placeholder' }] }, createElement(Placeholder, { sessionId: 's1' })))
    expect(screen.getByTestId('line').textContent).toBe('<bare>')
    expect(renderSite).toHaveBeenCalledWith(
      expect.objectContaining({ component: 'Placeholder', requestId: 'placeholder', props: { text: null, sessionId: 's1', file: null } }),
    )
    await act(async () => answer({ kind: 'engine', rewrite: { text: 'Ask away' } }))
    expect(screen.getByTestId('line').textContent).toBe('[Ask away]')
  })

  it('next(e) unchanged keeps the built-in example; an empty line leaves the box bare of text', async () => {
    const { unmount } = render(
      withUi({ render: async () => ({ kind: 'engine' }), hooked: [{ plugin: 'p', component: 'Placeholder' }] }, createElement(Placeholder, { sessionId: 's1' })),
    )
    await waitFor(() => expect(screen.getByTestId('line').textContent).toBe('[Built-in example]'))
    unmount()
    render(
      withUi(
        { render: async () => ({ kind: 'engine', rewrite: { text: '' } }), hooked: [{ plugin: 'p', component: 'Placeholder' }] },
        createElement(Placeholder, { sessionId: 's1' }),
      ),
    )
    await waitFor(() => expect(screen.getByTestId('line').textContent).toBe('[]'))
  })
})

describe('ContextMenu rows', () => {
  const press = (plugin: string, handle: number) => ({ plugin, handle })

  it("makes a row of each Button (its label, a dim Text the line under it) and each https Link, each plugin's in order", () => {
    const result: ModUiRenderResult = {
      kind: 'tree',
      tree: {},
      plugins: ['a', 'b'],
      sections: [
        {
          plugin: 'a',
          tree: {
            type: 'Box',
            children: [
              { type: 'Button', props: { key: 'fix' }, press: press('a', 3), children: ['Start a fix ', { type: 'Text', props: { dimColor: true }, children: ['Adds to the prompt'] }] },
              { type: 'Text', children: ['left out'] },
              { type: 'Link', props: { href: 'http://insecure.example/' }, children: ['left out too'] },
            ],
          },
        },
        { plugin: 'b', tree: { type: 'Link', props: { href: 'https://docs.example/' }, children: ['Docs'] } },
      ],
    }
    expect(contextMenuRowsOf(result)).toEqual([
      { kind: 'press', key: 'fix', label: 'Start a fix', detail: 'Adds to the prompt', plugin: 'a', handle: 3 },
      { kind: 'link', key: 'link:1:https://docs.example/', label: 'Docs', href: 'https://docs.example/', plugin: 'b' },
    ])
  })

  it("a later row repeating a key of the same plugin is left out; another plugin's same key stands", () => {
    const row = (plugin: string, label: string, handle: number) => ({ type: 'Button', props: { key: 'go', label }, press: press(plugin, handle) })
    const result: ModUiRenderResult = {
      kind: 'tree',
      tree: {},
      sections: [
        { plugin: 'a', tree: { type: 'Box', children: [row('a', 'First', 1), row('a', 'Second', 2)] } },
        { plugin: 'b', tree: row('b', 'Other', 3) },
      ],
    }
    expect(contextMenuRowsOf(result).map(each => each.label)).toEqual(['First', 'Other'])
  })

  it('an engine answer adds no rows; the rows are capped', () => {
    expect(contextMenuRowsOf({ kind: 'engine' })).toEqual([])
    const buttons = Array.from({ length: 15 }, (_, i) => ({ type: 'Button', props: { key: `k${i}`, label: `Row ${i}` }, press: press('a', i) }))
    expect(contextMenuRowsOf({ kind: 'tree', tree: { type: 'Box', children: buttons }, plugin: 'a' })).toHaveLength(MOD_CONTEXT_MENU_MAX_ROWS)
  })

  it("asks only when hooked, and a row's press reaches the hook through uiInput", async () => {
    const tree = { type: 'Button', props: { key: 'go', label: 'Go' }, press: press('p', 9) }
    const renderSite = vi.fn(async (): Promise<ModUiRenderResult> => ({ kind: 'tree', tree, plugins: ['p'], sections: [{ plugin: 'p', tree }] }))
    const uiInput = vi.fn(async () => ({ ok: true }))
    let menu!: ReturnType<typeof useModContextMenu>
    function Probe() {
      menu = useModContextMenu()
      return null
    }
    const { unmount } = render(withUi({ render: renderSite, uiInput, hooked: [] }, createElement(Probe)))
    expect(await menu.ask({})).toEqual([])
    expect(renderSite).not.toHaveBeenCalled()
    unmount()
    render(withUi({ render: renderSite, uiInput, hooked: [{ plugin: 'p', component: 'ContextMenu' }] }, createElement(Probe)))
    const rows = await menu.ask({ link: { href: 'https://example.com/' } })
    expect(renderSite).toHaveBeenCalledWith({ component: 'ContextMenu', requestId: 'menu', props: { link: { href: 'https://example.com/' } } })
    expect(rows).toHaveLength(1)
    menu.press(rows[0] as Extract<(typeof rows)[number], { kind: 'press' }>)
    expect(uiInput).toHaveBeenCalledWith({ kind: 'press', plugin: 'p', element: 'go', component: 'ContextMenu', requestId: 'menu', handle: 9 })
  })

  it('reads what the pointer was on: the row, the link, the code', () => {
    document.body.innerHTML =
      '<div id="row"><p><a id="link" href="https://example.com/x">the page</a></p><pre><code id="code">let a = 1</code></pre></div>'
    const row = document.getElementById('row')!
    expect(
      modContextMenuPropsOf(document.getElementById('link'), row, 'm1', 'user', { kind: 'none' }, null),
    ).toEqual({ row: { component: 'UserMessage', requestId: 'm1' }, link: { href: 'https://example.com/x', text: 'the page' } })
    expect(
      modContextMenuPropsOf(document.getElementById('code'), row, 'm2', 'assistant', { kind: 'none' }, { scope: 'code-block', body: 'let a = 1' }),
    ).toEqual({ code: { text: 'let a = 1', isBlock: true } })
  })

  it("a selection names its row only where the row itself is named", () => {
    document.body.innerHTML = '<div id="reply"><p id="words">some reply words</p></div>'
    const row = document.getElementById('reply')!
    const range = document.createRange()
    range.selectNodeContents(document.getElementById('words')!)
    document.getSelection()!.removeAllRanges()
    document.getSelection()!.addRange(range)
    expect(
      modContextMenuPropsOf(document.getElementById('words'), row, 'm3', 'assistant', { kind: 'inside', text: 'some reply words' }, null),
    ).toEqual({ selection: { text: 'some reply words' } })
    expect(
      modContextMenuPropsOf(document.getElementById('words'), row, 'm3', 'user', { kind: 'inside', text: 'some reply words' }, null),
    ).toEqual({ row: { component: 'UserMessage', requestId: 'm3' }, selection: { text: 'some reply words', requestId: 'm3' } })
  })
})
