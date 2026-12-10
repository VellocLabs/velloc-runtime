import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../styles/globals.css'), 'utf8')

/** The declaration block of the first rule whose selector list is exactly
 *  `selectors` (whitespace-insensitive). */
function ruleBody(selectors: string[]): string | null {
  const re = /([^{}]+)\{([^{}]*)\}/g
  for (let m = re.exec(css); m; m = re.exec(css)) {
    const list = m[1]
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (list.length === selectors.length && selectors.every((s) => list.includes(s))) {
      return m[2]
    }
  }
  return null
}

describe('CJK prose leading', () => {
  it('opens prose to 1.6x its size for a chinese, japanese or korean UI', () => {
    const body = ruleBody([':root:lang(zh)', ':root:lang(ja)', ':root:lang(ko)'])
    expect(body).not.toBeNull()
    expect(body!.replace(/\s+/g, ' ')).toContain(
      '--nx-prose-leading: calc(var(--nx-prose-size) * 1.6)',
    )
  })

  it('leaves every other token, and every other language, on the step values', () => {
    const body = ruleBody([':root:lang(zh)', ':root:lang(ja)', ':root:lang(ko)'])!
    const props = [...body.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])
    expect(props).toEqual(['--nx-prose-leading'])
    expect(ruleBody([':root', ':root[data-text-size="2"]'])).toMatch(
      /--nx-step-prose-size:\s*15px;[\s\S]*--nx-step-prose-leading:\s*21px;/,
    )
  })

  it('comes after the base token so the language rule wins in source order too', () => {
    const base = css.indexOf('--nx-prose-leading: calc(var(--nx-step-prose-leading)')
    const cjk = css.indexOf(':root:lang(zh)')
    expect(base).toBeGreaterThan(-1)
    expect(cjk).toBeGreaterThan(base)
  })
})

describe('markdown headings', () => {
  it('draw on the small scale in every language', () => {
    const src = readFileSync(
      join(__dirname, '../components/assistant-ui/markdown-components.tsx'),
      'utf8',
    )
    const cls = (h: string) => src.match(new RegExp(`"aui-md-${h} [^"]*"`))?.[0] ?? ''
    for (const h of ['h1', 'h2']) {
      expect(cls(h)).toContain('text-[calc(1em+2px)]')
      expect(cls(h)).toContain('leading-[calc(var(--nx-prose-leading)+3px)]')
    }
    for (const h of ['h3', 'h4', 'h5', 'h6']) {
      expect(cls(h)).toContain('text-[1em]')
      expect(cls(h)).toContain('leading-[var(--nx-prose-leading)]')
    }
    expect(css).not.toMatch(/:lang\([a-z]+\) \.aui-md-h/)
  })
})
