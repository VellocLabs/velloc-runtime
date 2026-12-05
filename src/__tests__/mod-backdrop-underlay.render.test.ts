// @vitest-environment happy-dom
/**
 * A scene's backdrop and the underlay on the page (F-25): a click where
 * nothing of the app covers the backdrop is told to the runtime with its
 * place; the underlay's layers are drawn first on top and take no input; a
 * still copy too long to draw is left out.
 */
import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EMPTY_MOD_UI, ModUiContext, type ModUiContextValue } from '../components/assistant-ui/mod-ui-context'
import { ModBackdrop } from '../components/assistant-ui/mod-theme'
import { ModUnderlay } from '../components/assistant-ui/mod-underlay'
import { backdropClickPlace, overBareBackdrop } from '../components/assistant-ui/mod-backdrop-pointer'
import { STILL_SVG_MAX_CHARS, stillSvgOf } from '../components/assistant-ui/mod-svg-image'
import { PendingQuestionsContext, createPendingQuestionsStore } from '../browser/webview/pendingQuestionsStore'
import { PermissionAskContext, type PermissionAskEntry } from '../components/assistant-ui/permission-ask-context'
import type { ModsUiTheme } from '../browser/runtimeProtocol'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const THEME: ModsUiTheme = { plugin: 'tide', requestId: 'backdrop', backdrop: { scene: 'lagoon', glass: false } }
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="4" height="4"/></svg>'

/** A scene behind a conversation that holds a gap, words, a control, two filled panels and a clear box. */
function scene(uiPointer: ModUiContextValue['uiPointer']) {
  const value: ModUiContextValue = {
    ...EMPTY_MOD_UI,
    theme: THEME,
    hooked: [{ plugin: 'tide', component: 'Backdrop' }],
    render: async () => ({ kind: 'tree', plugin: 'tide', tree: { type: 'Svg', props: { source: SVG, alt: 'a tide' }, children: [] } }),
    ...(uiPointer ? { uiPointer } : {}),
  }
  return createElement(
    ModUiContext.Provider,
    { value },
    createElement(
      'div',
      { 'data-testid': 'carrier' },
      createElement(ModBackdrop),
      createElement('div', { 'data-testid': 'gap' }),
      createElement('p', { 'data-testid': 'words' }, 'hello'),
      createElement('button', { 'data-testid': 'control' }, createElement('span', { 'data-testid': 'in-control' })),
      createElement('div', { 'data-testid': 'panel', style: { backgroundColor: 'rgb(10, 20, 30)' } }, createElement('div', { 'data-testid': 'in-panel' })),
      createElement('div', { 'data-testid': 'clear', style: { backgroundColor: 'rgba(0, 0, 0, 0)' } }),
      createElement('div', { 'data-testid': 'green', style: { backgroundColor: 'rgb(10, 200, 0)' } }),
    ),
  )
}

function sized(element: HTMLElement, width: number, height: number): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: width, bottom: height, x: 0, y: 0, width, height, toJSON: () => ({}) })
}

describe('a click on a scene', () => {
  it('on the bare backdrop is told with its place in steps of 1/64; on words, a control or a filled panel it is not', async () => {
    const clicks: Array<{ x: number; y: number }> = []
    render(scene(async place => void clicks.push(place)))
    await waitFor(() => expect(screen.getByTestId('mod-backdrop').getAttribute('data-mod-drawn')).toBe('tree'))
    sized(screen.getByTestId('mod-backdrop'), 640, 320)
    fireEvent.click(screen.getByTestId('gap'), { clientX: 160, clientY: 240 })
    expect(clicks).toEqual([{ x: 0.25, y: 0.75 }])
    fireEvent.click(screen.getByTestId('carrier'), { clientX: 101, clientY: 0 })
    expect(clicks[1]).toEqual({ x: 10 / 64, y: 0 })
    fireEvent.click(screen.getByTestId('clear'), { clientX: 640, clientY: 320 })
    expect(clicks[2]).toEqual({ x: 1, y: 1 })
    for (const covered of ['words', 'control', 'in-control', 'panel', 'in-panel', 'green']) {
      fireEvent.click(screen.getByTestId(covered), { clientX: 160, clientY: 240 })
    }
    expect(clicks).toHaveLength(3)
    // The backdrop itself takes no press.
    expect(screen.getByTestId('mod-backdrop').hasAttribute('inert')).toBe(true)
  })

  it('counts only the main button, a click that selected no text, and a place on the backdrop', async () => {
    const clicks: unknown[] = []
    render(scene(async place => void clicks.push(place)))
    await waitFor(() => expect(screen.getByTestId('mod-backdrop').getAttribute('data-mod-drawn')).toBe('tree'))
    const backdrop = screen.getByTestId('mod-backdrop')
    const gap = screen.getByTestId('gap')
    const carrier = screen.getByTestId('carrier')
    sized(backdrop, 640, 320)
    const click = { button: 0, defaultPrevented: false, target: gap, clientX: 320, clientY: 160 }
    expect(backdropClickPlace(click, backdrop, carrier)).toEqual({ x: 0.5, y: 0.5 })
    expect(backdropClickPlace({ ...click, button: 2 }, backdrop, carrier)).toBeUndefined()
    expect(backdropClickPlace({ ...click, defaultPrevented: true }, backdrop, carrier)).toBeUndefined()
    expect(backdropClickPlace({ ...click, clientX: 700 }, backdrop, carrier)).toBeUndefined()
    expect(backdropClickPlace({ ...click, target: document.body }, backdrop, carrier)).toBeUndefined()
    // A Shader pointer's `over` is this same test, with no press involved.
    expect(overBareBackdrop(gap, carrier)).toBe(true)
    expect(overBareBackdrop(screen.getByTestId('carrier'), carrier)).toBe(true)
    expect(overBareBackdrop(screen.getByTestId('clear'), carrier)).toBe(true)
    expect(overBareBackdrop(screen.getByTestId('words'), carrier)).toBe(false)
    expect(overBareBackdrop(screen.getByTestId('panel'), carrier)).toBe(false)
    expect(overBareBackdrop(document.body, carrier)).toBe(false)
    vi.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection)
    expect(backdropClickPlace(click, backdrop, carrier)).toBeUndefined()
    fireEvent.click(gap, { clientX: 320, clientY: 160 })
    expect(clicks).toEqual([])
  })

  it('is told to nobody where the connection cannot, and over a still ground', async () => {
    render(scene(undefined))
    await waitFor(() => expect(screen.getByTestId('mod-backdrop').getAttribute('data-mod-drawn')).toBe('tree'))
    sized(screen.getByTestId('mod-backdrop'), 640, 320)
    expect(() => fireEvent.click(screen.getByTestId('gap'), { clientX: 160, clientY: 240 })).not.toThrow()
    cleanup()
    const clicks: unknown[] = []
    const value: ModUiContextValue = {
      ...EMPTY_MOD_UI,
      theme: { plugin: 'look', requestId: 'theme', backdrop: { color: '#102030' } },
      uiPointer: async place => void clicks.push(place),
    }
    render(createElement(ModUiContext.Provider, { value }, createElement('div', { 'data-testid': 'carrier' }, createElement(ModBackdrop), createElement('div', { 'data-testid': 'gap' }))))
    sized(screen.getByTestId('mod-backdrop'), 640, 320)
    fireEvent.click(screen.getByTestId('gap'), { clientX: 160, clientY: 240 })
    expect(clicks).toEqual([])
  })
})

describe('a still copy', () => {
  it('too long to draw once written out again is left out, and a scene shows nothing of it', async () => {
    const long = `<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0${'h1'.repeat((STILL_SVG_MAX_CHARS - 80) / 2)}"/></svg>`
    expect(long.length).toBeLessThanOrEqual(STILL_SVG_MAX_CHARS)
    expect(stillSvgOf(long)).toBe('')
    expect(stillSvgOf(SVG)).toContain('animation:none')
    const value: ModUiContextValue = {
      ...EMPTY_MOD_UI,
      theme: THEME,
      hooked: [{ plugin: 'tide', component: 'Backdrop' }],
      render: async () => ({ kind: 'tree', plugin: 'tide', tree: { type: 'Svg', props: { source: long, alt: 'a tide' }, children: [] } }),
    }
    // A working session holds the scene still.
    render(createElement(ModUiContext.Provider, { value }, createElement(ModBackdrop, { isWorking: true })))
    await waitFor(() => expect(screen.getByTestId('mod-backdrop').getAttribute('data-mod-drawn')).toBe('tree'))
    expect(screen.getByTestId('mod-backdrop').querySelector('img')).toBeNull()
  })
})

const LAYERS = [
  { plugin: 'snow', tree: { type: 'Text', children: ['snow falls'] } },
  { plugin: 'rain', tree: { type: 'Text', children: ['rain falls'] } },
]

function underlay(asked: unknown[], store = createPendingQuestionsStore(), pending: PermissionAskEntry | null = null) {
  const value: ModUiContextValue = {
    ...EMPTY_MOD_UI,
    hooked: [{ plugin: 'rain', component: 'Underlay' }],
    render: async input => {
      asked.push(input)
      return { kind: 'tree', tree: { type: 'Box', props: {}, children: LAYERS.map(each => each.tree) }, sections: LAYERS, plugins: ['snow', 'rain'] }
    },
  }
  return createElement(
    PermissionAskContext.Provider,
    { value: { pending } },
    createElement(
      PendingQuestionsContext.Provider,
      { value: store },
      createElement(ModUiContext.Provider, { value }, createElement(ModUnderlay, { isWorking: true })),
    ),
  )
}

describe('the underlay', () => {
  it('asks the Underlay site with its box in cells and draws each layer, the first on top, taking no input', async () => {
    const asked: unknown[] = []
    render(underlay(asked))
    await waitFor(() => expect(screen.getByTestId('mod-underlay').getAttribute('data-mod-drawn')).toBe('tree'))
    const root = screen.getByTestId('mod-underlay')
    expect(asked[0]).toMatchObject({ component: 'Underlay', requestId: 'underlay', props: { isWorking: true, view: {} } })
    const props = (asked[0] as { props: { columns: unknown; rows: unknown } }).props
    expect(Number.isInteger(props.columns) && Number.isInteger(props.rows)).toBe(true)
    const layers = [...root.querySelectorAll<HTMLElement>('[data-slot="mod-underlay-layer"]')]
    expect(layers.map(each => each.getAttribute('data-plugin'))).toEqual(['snow', 'rain'])
    expect(layers.map(each => each.textContent)).toEqual(['snow falls', 'rain falls'])
    expect(Number(layers[0]!.style.zIndex)).toBeGreaterThan(Number(layers[1]!.style.zIndex))
    expect(root.hasAttribute('inert')).toBe(true)
    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(root.classList).toContain('pointer-events-none')
    expect(root.hidden).toBe(false)
  })

  it('is hidden while a question waits for the person, and back when it is answered', async () => {
    const store = createPendingQuestionsStore()
    render(underlay([], store))
    await waitFor(() => expect(screen.getByTestId('mod-underlay').getAttribute('data-mod-drawn')).toBe('tree'))
    act(() => store.increment())
    expect(screen.getByTestId('mod-underlay').hidden).toBe(true)
    act(() => store.decrement())
    expect(screen.getByTestId('mod-underlay').hidden).toBe(false)
  })

  it('is hidden while a permission ask waits for the person, and back when it is answered', async () => {
    const store = createPendingQuestionsStore()
    const ask = { toolCallId: 't1', request: {} } as unknown as PermissionAskEntry
    const view = render(underlay([], store, ask))
    await waitFor(() => expect(screen.getByTestId('mod-underlay').getAttribute('data-mod-drawn')).toBe('tree'))
    expect(screen.getByTestId('mod-underlay').hidden).toBe(true)
    view.rerender(underlay([], store, null))
    expect(screen.getByTestId('mod-underlay').hidden).toBe(false)
  })

  it('is not asked for with no hook on it, or for a person who asks for less motion', () => {
    const asked: unknown[] = []
    render(createElement(ModUiContext.Provider, { value: { ...EMPTY_MOD_UI, hooked: [{ plugin: 'p', component: 'Pane' }] } }, createElement(ModUnderlay)))
    expect(screen.queryByTestId('mod-underlay')).toBeNull()
    cleanup()
    vi.spyOn(window, 'matchMedia').mockImplementation(
      query => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList,
    )
    render(underlay(asked))
    expect(screen.queryByTestId('mod-underlay')).toBeNull()
    expect(asked).toEqual([])
  })
})
