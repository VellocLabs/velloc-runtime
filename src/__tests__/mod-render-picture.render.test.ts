// @vitest-environment happy-dom
/**
 * A mod's picture, card Button, sideways scroller and line limit on the page (F-25).
 */
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ModRenderTree } from '../components/assistant-ui/mod-render'
import { textStyle } from '../components/assistant-ui/mod-node-style'
import { EMPTY_MOD_UI, ModUiContext } from '../components/assistant-ui/mod-ui-context'

afterEach(() => cleanup())

const site = { component: 'Pane' as const, requestId: 'job', plugin: 'p' }
const draw = (tree: unknown, uiInput = vi.fn()) =>
  render(createElement(ModUiContext.Provider, { value: { ...EMPTY_MOD_UI, uiInput } }, createElement(ModRenderTree, { tree, site })))
const PNG = Buffer.from('89504e470d0a1a0a0000000d494844520000000200000002', 'hex').toString('base64')
const image = (source: unknown) => ({ type: 'Image', props: { source, columns: 4, rows: 2, alt: 'a dot' } })

describe('Image', () => {
  it('draws a png in its box of cells, and its alt once the browser fails to decode it', () => {
    const { container } = draw(image({ png: PNG }))
    const img = screen.getByAltText('a dot') as HTMLImageElement
    expect(img.src).toBe(`data:image/png;base64,${PNG}`)
    expect(img.parentElement!.style.width).toBe('4ch')
    fireEvent.error(img)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('a dot')
  })

  it('draws the alt for a source the page has no bytes of', () => {
    expect(draw(image({ file: '/a.png', format: 'png' })).container.textContent).toBe('a dot')
    cleanup()
    expect(draw(image(null)).container.textContent).toBe('a dot')
  })
})

describe('a card Button', () => {
  it('draws its parts and is one press', () => {
    const uiInput = vi.fn()
    draw(
      {
        type: 'Button',
        props: { key: 'open' },
        press: { plugin: 'p', handle: 7 },
        children: [{ type: 'Box', children: [image({ png: PNG }), { type: 'Text', children: ['Open it'] }] }],
      },
      uiInput,
    )
    fireEvent.click(screen.getByText('Open it'))
    expect(uiInput).toHaveBeenCalledWith(expect.objectContaining({ kind: 'press', element: 'open', handle: 7 }))
    expect(screen.getByRole('button').contains(screen.getByAltText('a dot'))).toBe(true)
  })
})

describe('text layout', () => {
  it('a sideways scroller keeps each line whole; a Box with a width of its own ends that', () => {
    const { container } = draw({
      type: 'Box',
      props: { overflowX: 'scroll', key: 'table' },
      children: [
        { type: 'Text', props: { maxLines: 1 }, children: ['wide'] },
        { type: 'Box', props: { width: 10 }, children: [{ type: 'Text', props: { maxLines: 1 }, children: ['held'] }] },
      ],
    })
    expect((container.querySelector('[data-mod-key="table"]') as HTMLElement).style.overflowX).toBe('auto')
    expect(screen.getByText('wide').style.whiteSpace).toBe('pre')
    expect(screen.getByText('held').style.whiteSpace).toBe('pre-wrap')
  })

  it('a sideways scroller with a height of its own scrolls down too', () => {
    const { container } = draw({
      type: 'Box',
      children: [
        { type: 'Box', props: { key: 'free', overflowX: 'scroll' } },
        { type: 'Box', props: { key: 'held', overflowX: 'scroll', height: 3 } },
        { type: 'Box', props: { key: 'cut', overflow: 'hidden', overflowX: 'scroll', height: 3 } },
      ],
    })
    const down = (key: string) => (container.querySelector(`[data-mod-key="${key}"]`) as HTMLElement).style.overflowY
    expect([down('free'), down('held'), down('cut')]).toEqual(['hidden', 'auto', 'hidden'])
  })

  it('maxLines clamps, except where the wrap keeps one row already', () => {
    expect(textStyle({ maxLines: 3 })).toMatchObject({ WebkitLineClamp: 3, overflow: 'hidden' })
    expect(textStyle({ maxLines: 3, wrap: 'middle' })).toMatchObject({ whiteSpace: 'nowrap', textOverflow: 'ellipsis' })
    expect(textStyle({ maxLines: 3, wrap: 'clip' }).textOverflow).toBe('clip')
    expect(textStyle({ maxLines: 3 }, true).WebkitLineClamp).toBeUndefined()
  })

  it('a blurred Box carries its blur for the style sheet', () => {
    const { container } = draw({ type: 'Box', props: { key: 'glow', position: 'absolute', blur: 1.5 } })
    const box = container.querySelector('[data-mod-key="glow"]') as HTMLElement
    expect(box.className).toBe('mod-blur')
    expect(box.style.getPropertyValue('--mod-blur')).toBe('1.5ch')
  })
})
