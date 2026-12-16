// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { compile } from '@tailwindcss/node'
import { beforeAll, describe, expect, it } from 'vitest'

const stylesDir = join(__dirname, '..', 'styles')
const css = readFileSync(join(stylesDir, 'globals.css'), 'utf8')

let compiler: Awaited<ReturnType<typeof compile>>
beforeAll(async () => {
  compiler = await compile(css, { base: stylesDir, onDependency: () => {} })
})

/** The rule the stylesheet emits for this class. The compiler keeps every
 *  candidate it has built, so the rule is cut out of the whole output. */
function ruleOf(utility: string): string {
  const out = compiler.build([utility])
  const selector = `.${utility.replace(/[:/.[\]]/g, m => `\\${m}`)} {`
  const start = out.indexOf(selector)
  if (start < 0) return ''
  let depth = 0
  for (let i = start + selector.length - 1; i < out.length; i++) {
    if (out[i] === '{') depth++
    else if (out[i] === '}' && --depth === 0) return out.slice(start, i + 1)
  }
  return ''
}

/** Resolves `var(--name, fallback)` against `vars`, innermost first. */
function resolve(value: string, vars: Record<string, string>): string {
  let out = value
  for (let guard = 0; guard < 20 && out.includes('var('); guard++) {
    out = out.replace(/var\((--[\w-]+)(?:,\s*((?:[^()]|\([^()]*\))*))?\)/g, (_m, name: string, fallback?: string) =>
      vars[name] ?? (fallback !== undefined ? fallback.trim() : `<unset ${name}>`),
    )
  }
  return out
}

function themeTokens(): Record<string, string> {
  const tokens: Record<string, string> = {}
  const block = css.match(/@theme inline \{([\s\S]*?)\n\}/)?.[1] ?? ''
  for (const m of block.matchAll(/(--color-[\w-]+):\s*([^;]+);/g)) tokens[m[1]] = m[2].trim()
  return tokens
}

const TIERS: ReadonlyArray<[string, 'hover' | 'pressed']> = [
  ['control-hover', 'hover'],
  ['highlight', 'hover'],
  ['highlight-30', 'hover'],
  ['highlight-40', 'hover'],
  ['highlight-50', 'hover'],
  ['highlight-60', 'hover'],
  ['control-pressed', 'pressed'],
  ['highlight-strong', 'pressed'],
  ['highlight-strong-40', 'pressed'],
  ['highlight-strong-50', 'pressed'],
]

describe('one hover fill and one pressed fill', () => {
  const tokens = themeTokens()

  it.each(TIERS)('%s is the text colour at the %s share without a theme', (tier, fill) => {
    expect(resolve(tokens[`--color-${tier}`], { '--foreground': 'FG', [`--control-${fill}-share`]: 'S' })).toBe(
      'color-mix(in oklab, FG S, transparent)',
    )
  })

  it.each(TIERS)("%s is the theme's %s fill under a theme", (tier, fill) => {
    const themed = { '--foreground': 'FG', '--control-hover': 'HOVER', '--control-pressed': 'PRESSED' }
    expect(resolve(tokens[`--color-${tier}`], themed)).toBe(fill === 'hover' ? 'HOVER' : 'PRESSED')
  })

  it('sidebar rows take the control fills in every scheme unless a theme sets their own', () => {
    for (const [name, fill] of [['hover', 'hover'], ['selected', 'pressed']] as const) {
      const token = tokens[`--color-sidebar-row-${name}`]
      expect(resolve(token, { '--foreground': 'FG', [`--control-${fill}-share`]: 'S' })).toBe('color-mix(in oklab, FG S, transparent)')
      expect(resolve(token, { '--foreground': 'FG', [`--sidebar-row-${name}`]: 'ROW' })).toBe('ROW')
    }
    expect(css).not.toMatch(/^\s*--sidebar-row-(hover|selected):/m)
  })

  it('a control on its own surface lays the hover fill over that surface', () => {
    const fill = 'var(--control-hover, color-mix(in oklab, var(--foreground) var(--control-hover-share, 8%), transparent))'
    for (const u of ['hover:surface-highlight', 'hover:surface-highlight-40']) {
      const rule = ruleOf(u)
      expect(rule).toContain(`background-image: linear-gradient(${fill}, ${fill});`)
      expect(rule).not.toContain('background-color')
      expect(rule).not.toContain('--color-highlight')
    }
  })
})

describe('ghost control fills', () => {
  const tokens = themeTokens()

  it.each([
    ['control-hover', '--control-hover', '--control-hover-share', '8%'],
    ['control-pressed', '--control-pressed', '--control-pressed-share', '11%'],
  ])('%s is the text colour at its share without a theme, and the theme fill under one', (name, themeVar, shareVar, share) => {
    const token = tokens[`--color-${name}`]
    expect(resolve(token, { '--foreground': 'FG', [shareVar]: 'S' })).toBe('color-mix(in oklab, FG S, transparent)')
    expect(resolve(token, { '--foreground': 'FG' })).toBe(`color-mix(in oklab, FG ${share}, transparent)`)
    expect(resolve(token, { '--foreground': 'FG', [themeVar]: 'THEME' })).toBe('THEME')
  })

  it('each scheme sets a pressed share above its hover share', () => {
    const shares = [...css.matchAll(/--control-(hover|pressed)-share:\s*(\d+)%/g)].map(m => [m[1], Number(m[2])] as const)
    expect(shares.length).toBe(4)
    for (let i = 0; i < shares.length; i += 2) {
      expect(shares[i][0]).toBe('hover')
      expect(shares[i + 1][1]).toBeGreaterThan(shares[i][1])
    }
  })
})
