// @vitest-environment happy-dom
/**
 * A pane seated in the whole window, the bar line and a hotkey press as a thread draws them (F-25): the full
 * pane covers the session's area until the person leaves it, the bar line carries no plugin name, and a key
 * on a site that holds the focus presses the Button whose hotkey it names.
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ModPanes } from '../components/assistant-ui/mod-render'
import { ModFullPane } from '../components/assistant-ui/mod-full-pane'
import { modHotkeyOf } from '../components/assistant-ui/mod-hotkey'
import { ModBarLine } from '../components/assistant-ui/mod-ui'
import { EMPTY_MOD_UI, ModUiContext, type ModUiContextValue, type ModUiPaneRow } from '../components/assistant-ui/mod-ui-context'

afterEach(() => cleanup())

function withUi(value: Partial<ModUiContextValue>, child: React.ReactElement) {
  return createElement(ModUiContext.Provider, { value: { ...EMPTY_MOD_UI, ...value } }, child)
}

const board = (extra: Partial<ModUiPaneRow> = {}): ModUiPaneRow => ({
  plugin: 'p',
  id: 'board',
  title: 'Board',
  isShown: true,
  isFocused: false,
  closeOnEscape: false,
  wantsFull: true,
  ...extra,
})

describe('ModFullPane', () => {
  it("draws a full pane over the session with placement 'full'; Escape and the back mark leave it", async () => {
    const render$ = vi.fn(async () => ({ kind: 'tree' as const, tree: { type: 'Text', children: ['the board'] }, plugin: 'p' }))
    const setPaneFull = vi.fn(async () => {})
    render(withUi({ panes: [board({ isFull: true })], hooked: [{ plugin: 'p' }], render: render$, setPaneFull }, createElement(ModFullPane, { isAsking: false })))
    expect(screen.getByTestId('mod-full-pane-p-board').textContent).toContain('Board')
    await waitFor(() => expect(screen.getByTestId('mod-pane-p-board').textContent).toContain('the board'))
    expect(render$).toHaveBeenCalledWith(expect.objectContaining({ component: 'Pane', requestId: 'board', props: expect.objectContaining({ placement: 'full' }) }))
    // It takes the keys.
    expect(document.activeElement).toBe(screen.getByTestId('mod-pane-p-board'))
    fireEvent.keyDown(screen.getByTestId('mod-pane-p-board'), { key: 'Escape' })
    expect(setPaneFull).toHaveBeenLastCalledWith('p', 'board', false)
    fireEvent.click(screen.getByTestId('mod-full-pane-leave-p-board'))
    expect(setPaneFull).toHaveBeenCalledTimes(2)
  })

  it('anything asking the person (an engine question, a mod ask) leaves it and draws nothing full', () => {
    const setPaneFull = vi.fn(async () => {})
    render(withUi({ panes: [board({ isFull: true })], setPaneFull }, createElement(ModFullPane, { isAsking: true })))
    expect(screen.queryByTestId('mod-full-pane-p-board')).toBeNull()
    expect(setPaneFull).toHaveBeenCalledWith('p', 'board', false)
    setPaneFull.mockClear()
    cleanup()
    const ask = { requestId: 'a1', plugin: 'q', question: 'Which?', options: [{ label: 'One' }], multiSelect: false }
    render(withUi({ panes: [board({ isFull: true })], setPaneFull, asks: [ask] }, createElement(ModFullPane, { isAsking: false })))
    expect(screen.queryByTestId('mod-full-pane-p-board')).toBeNull()
    expect(setPaneFull).toHaveBeenCalledWith('p', 'board', false)
  })

  it('a full pane no seat places is still drawn full, never hidden from every seat', () => {
    render(withUi({ panes: [board({ isFull: true, isPlaced: false })], setPaneFull: vi.fn(async () => {}) }, createElement(ModFullPane, { isAsking: false })))
    expect(screen.getByTestId('mod-full-pane-p-board')).toBeTruthy()
  })

  it('back in its inline seat it is drawn there, with the way back into the whole window', () => {
    const setPaneFull = vi.fn(async () => {})
    const { rerender } = render(withUi({ panes: [board({ isFull: true })], setPaneFull }, createElement(ModPanes)))
    // Full, it is drawn in the whole window alone.
    expect(screen.queryByTestId('mod-pane-p-board')).toBeNull()
    rerender(withUi({ panes: [board()], setPaneFull }, createElement(ModPanes)))
    expect(screen.getByTestId('mod-pane-p-board')).toBeTruthy()
    fireEvent.click(screen.getByTestId('mod-pane-enter-full-p-board'))
    expect(setPaneFull).toHaveBeenCalledWith('p', 'board', true)
    rerender(withUi({ panes: [board({ wantsFull: undefined })], setPaneFull }, createElement(ModPanes)))
    expect(screen.queryByTestId('mod-pane-enter-full-p-board')).toBeNull()
  })
})

describe('ModBarLine', () => {
  it('draws the bar text alone, and nothing for a blank or absent line', () => {
    const { rerender } = render(withUi({ bar: '3 checks failed' }, createElement(ModBarLine)))
    expect(screen.getByTestId('mod-bar-line').textContent).toBe('3 checks failed')
    rerender(withUi({ bar: '  ' }, createElement(ModBarLine)))
    expect(screen.queryByTestId('mod-bar-line')).toBeNull()
    rerender(withUi({}, createElement(ModBarLine)))
    expect(screen.queryByTestId('mod-bar-line')).toBeNull()
  })
})

describe('a hotkey press', () => {
  const press = (handle: number, plugin = 'p') => ({ plugin, handle })
  const tree = (buttons: Array<{ key: string; hotkey: string; plugin?: string }>) => ({
    type: 'Box',
    children: buttons.map((b, i) => ({ type: 'Button', props: { key: b.key, label: b.key, hotkey: b.hotkey }, press: press(i + 1, b.plugin) })),
  })

  it('names a digit, a lowercase letter (Shift+w is w) or a punctuation mark as typed; modifiers name none', () => {
    const key = (k: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) =>
      modHotkeyOf({ key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods })
    expect([key('1'), key('w'), key('W'), key('/'), key('?')]).toEqual(['1', 'w', 'w', '/', '?'])
    expect([key('Enter'), key(' '), key('/', { ctrlKey: true }), key('é')]).toEqual([null, null, null, null])
  })

  const paneDrawing = (t: unknown, uiInput: ModUiContextValue['uiInput']) =>
    withUi(
      { panes: [board()], uiInput, hooked: [{ plugin: 'p' }], render: async () => ({ kind: 'tree' as const, tree: t, plugin: 'p' }) },
      createElement(ModPanes),
    )

  it('a punctuation key on the pane that holds the focus presses its Button; typing in an Input does not', async () => {
    const uiInput = vi.fn(async () => ({ ok: true }))
    render(paneDrawing(tree([{ key: 'find', hotkey: '/' }]), uiInput))
    await waitFor(() => expect(screen.getByTestId('mod-button-find')).toBeTruthy())
    fireEvent.keyDown(screen.getByTestId('mod-pane-p-board'), { key: '/' })
    expect(uiInput).toHaveBeenCalledWith(expect.objectContaining({ kind: 'press', element: 'find', requestId: 'board', handle: 1 }))
    uiInput.mockClear()
    const input = document.createElement('input')
    screen.getByTestId('mod-pane-p-board').appendChild(input)
    fireEvent.keyDown(input, { key: '/' })
    expect(uiInput).not.toHaveBeenCalled()
  })

  it('two plugins on one hotkey press neither', async () => {
    const uiInput = vi.fn(async () => ({ ok: true }))
    render(paneDrawing(tree([{ key: 'one', hotkey: '?' }, { key: 'two', hotkey: '?', plugin: 'q' }]), uiInput))
    await waitFor(() => expect(screen.getByTestId('mod-button-two')).toBeTruthy())
    fireEvent.keyDown(screen.getByTestId('mod-pane-p-board'), { key: '?' })
    expect(uiInput).not.toHaveBeenCalled()
  })
})
