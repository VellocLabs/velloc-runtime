/**
 * Render trees with a picture, a card Button, a sideways scroller or a blur
 * (F-25): what `validateRenderTree` takes and refuses, and what a client that
 * is no desktop window is sent.
 */
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { drawnFor } from '../browser/runtimeHub/modsCapability'
import { cellTreeProblem } from '../mods/besidePromptCells'
import { PICTURE_MAX_BYTES, drawablePicture, pngSize } from '../mods/modPicture'
import { validateRenderTree } from '../mods/modRenderValidate'
import { holdsBlur } from '../mods/sceneLimits'
import { underlayTreeProblem } from '../mods/underlayLayers'

const press = { plugin: 'p', handle: 1 }
const el = (type: string, props?: Record<string, unknown>, children?: unknown[]) => ({
  type,
  ...(props ? { props } : {}),
  ...(children ? { children } : {}),
})
const reasonOf = (tree: unknown): string | null => {
  const checked = validateRenderTree(tree)
  return checked.ok ? null : checked.reason
}
const png = (width: number, height: number): string => {
  const head = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(head)
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return Buffer.concat([head, deflateSync(Buffer.alloc(8))]).toString('base64')
}
const rgba = Buffer.alloc(16).toString('base64')
const image = (props: Record<string, unknown> = {}) =>
  el('Image', { source: { rgba, width: 2, height: 2 }, columns: 4, rows: 2, alt: 'a dot', ...props })

describe('Image', () => {
  it('takes each kind of source', () => {
    for (const source of [
      { png: png(2, 2) },
      { rgba, width: 2, height: 2 },
      { file: '/tmp/a.png', format: 'png' },
      { file: '/tmp/a.raw', format: 'rgb', width: 2, height: 2 },
      { shm: 'a', format: 'rgba', width: 2, height: 2 },
    ]) {
      expect(reasonOf(image({ source }))).toBeNull()
    }
  })

  it('refuses a missing alt, a size out of range, bad base64, pixels of another size, and children', () => {
    expect(reasonOf(image({ alt: undefined }))).toBe('Image has no alt')
    expect(reasonOf(image({ columns: 0 }))).toContain("Image's columns")
    expect(reasonOf(image({ rows: 256 }))).toContain("Image's rows")
    expect(reasonOf(image({ source: { png: 'not base64' } }))).toContain('is not base64')
    expect(reasonOf(image({ source: { rgba, width: 3, height: 2 } }))).toContain('width × height × 4')
    expect(reasonOf(image({ source: { rgba, png: rgba, width: 2, height: 2 } }))).toContain('one of')
    expect(reasonOf(image({ source: undefined }))).toBe('Image has no source')
    expect(reasonOf({ ...image(), children: ['x'] })).toBe('Image takes no children')
  })

  it("bounds the bytes of a tree's Images together", () => {
    const half = { png: Buffer.alloc(PICTURE_MAX_BYTES / 2 + 3).toString('base64') }
    expect(reasonOf(image({ source: half }))).toBeNull()
    expect(reasonOf(el('Box', {}, [image({ source: half }), image({ source: half })]))).toContain('together')
    expect(reasonOf(image({ source: { png: 'A'.repeat(PICTURE_MAX_BYTES * 2) } }))).toContain('is over')
  })

  it('draws a png or pixels up to 4096 a side, and nothing from a named source or bytes that are no png', () => {
    expect(pngSize(png(640, 480))).toEqual({ width: 640, height: 480 })
    expect(drawablePicture({ png: png(4096, 1) })?.kind).toBe('png')
    expect(drawablePicture({ png: png(4097, 1) })).toBeNull()
    expect(drawablePicture({ png: rgba })).toBeNull()
    expect(drawablePicture({ rgba, width: 2, height: 2 })?.kind).toBe('rgba')
    expect(drawablePicture({ file: '/a.png', format: 'png' })).toBeNull()
  })

  it('reaches a desktop window whole, and any other client without its bytes', () => {
    const tree = el('Box', {}, ['hi', image()])
    const drawn = { kind: 'tree' as const, tree, sections: [{ plugin: 'p', tree }] }
    const conn = (transport: string) => ({ transport, scope: { mode: 'full', sessions: 'all' } }) as never
    expect(drawnFor(drawn, conn('ipc'))).toBe(drawn)
    const sent = drawnFor(drawn, conn('websocket')) as typeof drawn
    expect(JSON.stringify(sent)).not.toContain(rgba)
    expect((sent.tree.children![1] as ReturnType<typeof image>).props).toMatchObject({ alt: 'a dot', source: null })
    expect(tree.children![1]).toEqual(image())
  })
})

describe('a card Button', () => {
  const card = (children: unknown[], props: Record<string, unknown> = {}) => ({ type: 'Button', props: { key: 'k', ...props }, press, children })

  it('holds Boxes, Images and still Svgs at any depth, named by its texts and alts', () => {
    expect(reasonOf(card([el('Box', { flexDirection: 'column' }, [image(), el('Box', {}, [el('Text', {}, ['Open'])])])]))).toBeNull()
    expect(reasonOf(card([image()]))).toBeNull()
    expect(reasonOf(card([image({ alt: ' ' })]))).toContain('no text or alt')
    expect(reasonOf(card([image({ alt: ' ' })], { label: 'Open' }))).toBeNull()
  })

  it('refuses what a person could press, and Boxes that scroll, float, blur or change on hover', () => {
    const inBox = (props: Record<string, unknown>) => reasonOf(card([el('Box', {}, ['x', el('Box', props)])]))
    expect(inBox({ overflowX: 'scroll' })).toContain('scrolls')
    expect(inBox({ position: 'absolute' })).toContain('absolute')
    expect(inBox({ top: 1 })).toContain('offset')
    expect(inBox({ marginLeft: -1 })).toContain('negative')
    expect(inBox({ hover: { display: 'none' } })).toContain('hover')
    expect(inBox({ hover: { backgroundColor: 'red' } })).toBeNull()
    expect(reasonOf(card([el('Box', {}, [card(['x'])])]))).toContain('holds a Button')
    expect(reasonOf(card([el('Text', {}, [el('Box')])], { label: 'L' }))).toContain('a Text in a Button holds a Box')
    expect(reasonOf(card([el('Text', {}, [el('Text', {}, ['x'])])]))).toBeNull()
  })
})

describe('Box and Text props', () => {
  it('takes overflowX, overflowY, mono and maxLines, and refuses other values', () => {
    expect(reasonOf(el('Box', { overflowX: 'scroll', mono: true }, [el('Text', { maxLines: 2 }, ['x'])]))).toBeNull()
    expect(reasonOf(el('Box', { overflowY: 'scroll' }))).toBeNull()
    expect(reasonOf(el('Box', { overflowX: 'auto' }))).toContain('overflowX')
    expect(reasonOf(el('Box', { overflowY: 'hidden' }))).toContain('overflowY')
    expect(reasonOf(el('Box', { mono: 'yes' }))).toContain('mono')
    for (const maxLines of [0, 1.5, '2']) expect(reasonOf(el('Text', { maxLines }))).toContain('maxLines')
  })

  it('takes a blur on a floating Box of fills and texts, and refuses it elsewhere', () => {
    const glow = (props: Record<string, unknown> = {}, children?: unknown[]) => el('Box', { position: 'absolute', blur: 1.2, ...props }, children)
    expect(reasonOf(glow({}, [el('Text', {}, ['x'])]))).toBeNull()
    expect(reasonOf(el('Box', { blur: 1 }, [el('Box', { position: 'absolute' })]))).toBeNull()
    expect(reasonOf(el('Box', { blur: 1 }, ['x']))).toContain('position: "absolute"')
    expect(reasonOf(glow({ blur: 5 }))).toContain('from 0 to 4')
    expect(reasonOf(glow({}, [glow()]))).toContain('holds another')
    expect(reasonOf(glow({}, [image()]))).toContain('holds a Image')
    expect(reasonOf(el('Box', {}, Array.from({ length: 5 }, () => glow())))).toContain('more than 4')
    expect(reasonOf(el('Box', {}, [glow(), { type: 'engine', ref: 0 }]))).toContain("engine's own")
    expect(cellTreeProblem(glow())).toContain('blur')
    expect(underlayTreeProblem(glow())).toContain('blur')
    expect(holdsBlur(el('Box', {}, ['x', glow()]))).toBe(true)
    expect(holdsBlur(el('Box', {}, ['x']))).toBe(false)
  })
})
