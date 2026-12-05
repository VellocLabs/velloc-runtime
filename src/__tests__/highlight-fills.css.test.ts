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

/** Every `background-color` value the stylesheet emits for exactly this class. */
function fillsOf(utility: string): string[] {
  return [...ruleOf(utility).matchAll(/background-color:\s*([^;]+);/g)].map(m => m[1])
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

const TIERS: ReadonlyArray<[string, string, number]> = [
  ['highlight-30', 'hover', 30],
  ['highlight-40', 'hover', 40],
  ['highlight-50', 'hover', 50],
  ['highlight-60', 'hover', 60],
  ['highlight-strong-40', 'pressed', 40],
  ['highlight-strong-50', 'pressed', 50],
]

describe('highlight tiers', () => {
  const tokens = themeTokens()

  it.each(TIERS)('%s (%s fill) is the accent at %i%% without a theme', (tier, _fill, share) => {
    expect(resolve(tokens[`--color-${tier}`], { '--accent': 'ACCENT' })).toBe(
      `color-mix(in oklab, ACCENT ${share}%, transparent)`,
    )
  })

  it.each(TIERS)("%s is the theme's full control fill under a theme", (tier, fill) => {
    const themed = { '--accent': 'ACCENT', '--control-hover': 'HOVER', '--control-pressed': 'PRESSED' }
    expect(resolve(tokens[`--color-${tier}`], themed)).toBe(fill === 'hover' ? 'HOVER' : 'PRESSED')
  })

  it.each(TIERS)('hover:bg-%s emits the same fill as bg-accent at its share, behind the control fill', (tier, fill, share) => {
    const control = fill === 'hover' ? '--control-hover' : '--control-pressed'
    const accent = fillsOf(`hover:bg-accent/${share}`)
    expect(accent.length).toBeGreaterThan(0)
    expect(fillsOf(`hover:bg-${tier}`)).toEqual(accent.map(value => `var(${control}, ${value})`))
  })

  it('a control on its own surface takes the highlight fill without control fills, and keeps its surface under them', () => {
    const base = ruleOf('hover:surface-highlight')
    const share40 = ruleOf('hover:surface-highlight-40')
    expect(base).toMatch(/&:where\(:not\(\[data-mod-control-fills\] \*\)\)\s*\{\s*background-color: var\(--control-hover, var\(--accent\)\);/)
    // The share tier's color-mix carries a full-accent fallback under @supports.
    const tier40 = 'var(--control-hover, color-mix(in oklab, var(--accent) 40%, transparent))'
    expect(share40).toContain(`background-color: ${tier40};`)
    expect(share40).toContain(`background-image: linear-gradient(${tier40}, ${tier40});`)
    const out = base + share40
    // Under control fills the control's own background-color is left standing.
    const themed = out.match(/:where\(\[data-mod-control-fills\]\) &\s*\{[^}]*\}/g) ?? []
    expect(themed.length).toBe(2)
    for (const rule of themed) expect(rule).not.toContain('background-color')
    // Resolved on the element, not from :root, so a theme's own scheme reaches it.
    expect(out).not.toContain('--color-highlight')
  })
})
