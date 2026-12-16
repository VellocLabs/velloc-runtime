/**
 * A hovered, focused, highlighted, open or selected item is filled from the
 * highlight tokens, never straight from a surface token: a theme's surfaces
 * keep no fixed order of lightness, so a surface fill can match the popover
 * it sits on or read as a patch of another colour on the bar (F-25).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')
const SKIPPED = [`__tests__${sep}`, `a2ui${sep}studio${sep}vendor${sep}`]
const STATE_SURFACE_FILL =
  /(?<![a-z-])(?:hover|focus|focus-visible|group-hover|data-\[(?:highlighted|state=open|selected=true|picked|dragging=true)\]):bg-(?:accent|muted)(?![a-z-])/
/** A chip or selected entry on its own surface fill shifts that fill under
 *  hover; it carries the surface already, so it is no ghost item. */
const OWN_SURFACE = /(?:^|[\s"'`])bg-(?:accent|muted)(?:\/\d+)?(?=[\s"'`]|$)/
/** A string literal and the token before it: `&&`, `||`, `?` or `:` mark a conditional class. */
const LITERAL = /(&&|\|\||\?|:)?\s*(['"`])((?:(?!\2)[^\\\n]|\\.)*)\2/g
const BARE_SURFACE = /(?:^|\s)bg-(?:accent|muted)(?:\/\d+)?(?=\s|$)/
/** An opacity modifier would also thin a theme's control fill, which carries its own share. */
const MODIFIED_HIGHLIGHT = /(?<![a-z-])bg-highlight(?:-strong)?(?:-\d+)?\/\d+/
/** A control on its own opaque surface whose hover is a plain highlight: under a theme it drops to a wash. */
const PLAIN_HOVER_ON_OWN_SURFACE =
  /(?:^|[\s"'`])bg-(?:background|card|popover|base-surface)(?=[\s"'`]).*hover:bg-highlight|hover:bg-highlight.*(?:^|[\s"'`])bg-(?:background|card|popover|base-surface)(?=[\s"'`])/

/** The argument text of every `cn(...)` call in `source`. */
function cnCalls(source: string): { text: string; line: number }[] {
  const calls: { text: string; line: number }[] = []
  for (const match of source.matchAll(/(?<![\w.])cn\(/g)) {
    const start = match.index + match[0].length
    let depth = 1
    let end = start
    while (end < source.length && depth > 0) {
      if (source[end] === '(') depth++
      else if (source[end] === ')') depth--
      end++
    }
    calls.push({ text: source.slice(start, end - 1), line: source.slice(0, match.index).split('\n').length })
  }
  return calls
}

/** A `cn()` whose unconditional classes hover with `bg-highlight` while a conditional
 *  class sets a bare surface fill with no hover of its own: the hover replaces it. */
function hidesSelectedFillOnHover(args: string): boolean {
  const literals = [...args.matchAll(LITERAL)].map(m => ({ conditional: m[1] !== undefined, classes: m[3] }))
  const ghostHover = literals.some(l => !l.conditional && /(?:^|\s)hover:bg-highlight/.test(l.classes))
  const bareSelected = literals.some(l => l.conditional && BARE_SURFACE.test(l.classes) && !/(?:^|\s)hover:bg-/.test(l.classes))
  return ghostHover && bareSelected
}

function sourceFiles(): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[]).filter(
    path => /\.tsx?$/.test(path) && !SKIPPED.some(skip => path.includes(skip)),
  )
}

describe('item highlight fills', () => {
  it('no component fills a hovered, highlighted, open or selected item from a surface token', () => {
    const offenders = sourceFiles()
      .flatMap(path =>
        readFileSync(join(SRC, path), 'utf8')
          .split('\n')
          .flatMap((line, index) => (STATE_SURFACE_FILL.test(line) && !OWN_SURFACE.test(line) ? [`${relative(SRC, join(SRC, path))}:${index + 1}`] : [])),
      )
    expect(offenders).toEqual([])
  })

  it('no highlight fill carries an opacity modifier', () => {
    const offenders = sourceFiles().flatMap(path =>
      readFileSync(join(SRC, path), 'utf8')
        .split('\n')
        .flatMap((line, index) => (MODIFIED_HIGHLIGHT.test(line) ? [`${relative(SRC, join(SRC, path))}:${index + 1}`] : [])),
    )
    expect(offenders).toEqual([])
  })

  it('a control on its own background hovers with the surface highlight', () => {
    const offenders = sourceFiles().flatMap(path =>
      readFileSync(join(SRC, path), 'utf8')
        .split('\n')
        .flatMap((line, index) =>
          PLAIN_HOVER_ON_OWN_SURFACE.test(line) ? [`${relative(SRC, join(SRC, path))}:${index + 1}`] : [],
        ),
    )
    expect(offenders).toEqual([])
  })

  it('tells a modified or plain-over-surface highlight from the tier and surface forms', () => {
    expect(MODIFIED_HIGHLIGHT.test('hover:bg-highlight/40')).toBe(true)
    expect(MODIFIED_HIGHLIGHT.test('data-[picked]:bg-highlight-strong/40')).toBe(true)
    expect(MODIFIED_HIGHLIGHT.test('hover:bg-highlight-40 data-[picked]:bg-highlight-strong-40')).toBe(false)
    expect(PLAIN_HOVER_ON_OWN_SURFACE.test('"border bg-background hover:bg-highlight-40"')).toBe(true)
    expect(PLAIN_HOVER_ON_OWN_SURFACE.test('"border bg-background hover:surface-highlight-40"')).toBe(false)
    expect(PLAIN_HOVER_ON_OWN_SURFACE.test('"dark:bg-background dark:hover:surface-highlight"')).toBe(false)
    expect(PLAIN_HOVER_ON_OWN_SURFACE.test('"rounded-xl bg-card p-3 hover:bg-highlight-40"')).toBe(true)
    expect(PLAIN_HOVER_ON_OWN_SURFACE.test('"rounded-xl bg-card p-3 hover:surface-highlight-40"')).toBe(false)
    expect(PLAIN_HOVER_ON_OWN_SURFACE.test('"bg-background/80 hover:bg-highlight"')).toBe(false)
  })

  it('a selected item on a surface fill keeps that fill under hover', () => {
    const offenders = sourceFiles().flatMap(path =>
      cnCalls(readFileSync(join(SRC, path), 'utf8'))
        .filter(call => hidesSelectedFillOnHover(call.text))
        .map(call => `${relative(SRC, join(SRC, path))}:${call.line}`),
    )
    expect(offenders).toEqual([])
  })

  it('tells a hover that replaces a selected fill from one that keeps it', () => {
    expect(hidesSelectedFillOnHover("'rounded-md hover:bg-highlight', selected && 'bg-muted font-medium'")).toBe(true)
    expect(hidesSelectedFillOnHover("'rounded-md hover:bg-highlight/60', checked && \"bg-accent\"")).toBe(true)
    expect(hidesSelectedFillOnHover("'rounded-md hover:bg-highlight', selected && 'bg-muted hover:bg-muted'")).toBe(false)
    expect(hidesSelectedFillOnHover("'rounded-md', active ? 'bg-muted' : 'hover:bg-highlight/50'")).toBe(false)
    expect(hidesSelectedFillOnHover("'rounded-md hover:bg-highlight', open && 'bg-accent-foreground'")).toBe(false)
  })

  it("follows a theme's control fills and is the text colour without one", () => {
    const css = readFileSync(join(SRC, 'styles/globals.css'), 'utf8')
    const hover = 'var(--control-hover, color-mix(in oklab, var(--foreground) var(--control-hover-share, 8%), transparent))'
    const pressed = 'var(--control-pressed, color-mix(in oklab, var(--foreground) var(--control-pressed-share, 11%), transparent))'
    expect(css).toContain(`--color-highlight: ${hover};`)
    expect(css).toContain(`--color-highlight-strong: ${pressed};`)
    expect(css).toContain(`--color-highlight-40: ${hover};`)
  })
})
