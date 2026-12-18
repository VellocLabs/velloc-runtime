// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement as h } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'

import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../components/ui/tooltip'

afterEach(() => cleanup())

const css = readFileSync(join(__dirname, '../styles/globals.css'), 'utf8')

function themeBlock(selector: string): string {
  const start = css.indexOf(`\n${selector} {`)
  expect(start).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('\n}', start))
}

/**
 * Tooltips are the inverse of the theme's surface: background from the
 * theme's foreground, text from its background, secondary text a mix of the
 * two. Muted text inside a tooltip takes the tooltip's secondary colour.
 */
describe('tooltip colours follow the theme', () => {
  it('paints tooltip content with the tooltip tokens', () => {
    render(
      h(TooltipProvider, null,
        h(Tooltip, { open: true },
          h(TooltipTrigger, null, 'trigger'),
          h(TooltipContent, null, 'tip'))),
    )
    const content = document.querySelector('[data-slot="tooltip-content"]')
    expect(content).not.toBeNull()
    const classes = content!.className.split(/\s+/)
    expect(classes).toContain('bg-tooltip')
    expect(classes).toContain('text-tooltip-foreground')
    expect(classes).toContain('[--muted-foreground:var(--tooltip-muted-foreground)]')
    expect(classes).not.toContain('bg-primary')
  })

  it.each(['.light', '.dark'])('derives the tooltip tokens in %s from that theme', (selector) => {
    const block = themeBlock(selector)
    expect(block).toContain('--tooltip: var(--foreground);')
    expect(block).toContain('--tooltip-foreground: var(--background);')
    expect(block).toMatch(/--tooltip-muted-foreground: color-mix\(in oklab, var\(--tooltip-foreground\) \d+%, var\(--tooltip\)\);/)
  })

  it('exposes the tooltip tokens as colour utilities', () => {
    for (const name of ['tooltip', 'tooltip-foreground', 'tooltip-muted-foreground']) {
      expect(css).toContain(`--color-${name}: var(--${name});`)
    }
  })
})
