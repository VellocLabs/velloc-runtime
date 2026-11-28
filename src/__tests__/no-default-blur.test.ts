/**
 * The app's own look draws no backdrop blur; only a mod theme's glass blurs,
 * under `[data-mod-glass]` (F-25).
 * Known gap: the script matcher reads one line and needs a literal `blur(`,
 * so a blur through a constant or variable (`backdropFilter: GLASS`) or on a
 * wrapped line is not seen. The CSS matcher flags any filter but `none`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')
const SKIPPED = [`__tests__${sep}`, `a2ui${sep}studio${sep}vendor${sep}`]

function sourceFiles(pattern: RegExp): string[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .filter(path => pattern.test(path) && !SKIPPED.some(skip => path.includes(skip)))
    .map(path => join(SRC, path))
}

const BLUR_CLASS = /(?<![\w-])backdrop-blur(?![\w]|-none(?![\w-]))|\[(?:-webkit-)?backdrop-filter:(?!none\])/
const INLINE_FILTER =
  /(?:backdropFilter|WebkitBackdropFilter|['"`]-?(?:webkit-)?backdrop-filter['"`])\s*(?::|,|=(?![=>]))/g
const CSS_FILTER = /backdrop-filter\s*:(?!\s*none\s*(?:;|!|$))/

function valueAt(line: string, start: number): string {
  let depth = 0
  let quote = ''
  for (let i = start; i < line.length; i++) {
    const c = line[i]!
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === "'" || c === '"' || c === '`') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) {
      if (--depth < 0) return line.slice(start, i)
    } else if ((c === ',' || c === ';') && depth === 0) return line.slice(start, i)
  }
  return line.slice(start)
}

function setsInlineBlur(line: string): boolean {
  return [...line.matchAll(INLINE_FILTER)].some(m => /\bblur\(/.test(valueAt(line, m.index + m[0].length)))
}

function blursInScript(line: string): boolean {
  return !/^\s*(\*|\/\/|\/\*|\{\/\*)/.test(line) && (BLUR_CLASS.test(line) || setsInlineBlur(line))
}

function topLevelSelectors(selector: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < selector.length; i++) {
    if (selector[i] === '(') depth++
    else if (selector[i] === ')') depth--
    else if (selector[i] === ',' && depth === 0) {
      parts.push(selector.slice(start, i))
      start = i + 1
    }
  }
  parts.push(selector.slice(start))
  return parts.map(part => part.trim()).filter(Boolean)
}

function cssRules(css: string): Array<{ selector: string; body: string }> {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector!.trim(),
    body: body!,
  }))
}

const INSIDE_MOD_GLASS =
  /^(?:[a-z][\w-]*)?\[data-mod-glass\](?:\[[^\]]*\]|[.#][\w-]+|::?[\w-]+(?:\([^)]*\))?)*(?:\s+|\s*>\s*)[^\s~+>]/

function underModGlass(selector: string): boolean {
  return topLevelSelectors(selector).every(part => INSIDE_MOD_GLASS.test(part))
}

function blurRules(css: string): Array<{ selector: string; body: string }> {
  return cssRules(css).filter(({ body }) => CSS_FILTER.test(body))
}

function defaultBlurRules(css: string): string[] {
  return blurRules(css)
    .filter(({ selector }) => !underModGlass(selector))
    .map(({ selector }) => selector)
}

describe('the default-blur matchers', () => {
  it('see every way a script blurs a backdrop', () => {
    for (const line of [
      'className="fixed inset-0 bg-black/50 backdrop-blur-sm"',
      'className="sticky top-0 backdrop-blur"',
      "cn('hover:backdrop-blur-md', x)",
      '`backdrop-blur-[2px] z-10`',
      '"supports-[backdrop-filter]:backdrop-blur"',
      "  backdropFilter: 'blur(8px)',",
      "  WebkitBackdropFilter: 'blur(4px)',",
      "el.style.setProperty('backdrop-filter', 'blur(2px)')",
      "panel.style.backdropFilter = 'blur(8px)'",
      "  backdropFilter: open ? 'blur(8px)' : 'none',",
      'className="fixed inset-0 [backdrop-filter:blur(4px)]"',
      "  backdropFilter: 'drop-shadow(0 0 1px rgba(0,0,0,.4)) blur(6px)',",
      "  backdropFilter: pick(a, b) ? 'blur(8px)' : 'none',",
    ])
      expect(blursInScript(line), line).toBe(true)
    for (const line of [
      " * `backdrop-blur`: a doc comment",
      '// backdrop-blur-sm in a comment',
      "  backdropFilter: 'none',",
      "panel.style.backdropFilter = 'none'",
      "if (el.style.backdropFilter === 'blur(8px)') {",
      'className="md:backdrop-blur-none"',
      'className="[backdrop-filter:none]"',
      'const { backdropFilter, opacity } = el.style',
      '  backdropFilter: string;',
      'items.map(backdropFilter => backdropFilter.trim())',
      "  backdropFilter: '',",
      '  backdropFilter: undefined,',
      "  backdropFilter: 'none', filter: 'blur(2px)',",
      "animate(el, { backdropFilter: 'none' }, { filter: 'blur(4px)' })",
      "const { backdropFilter = 'none', filter = 'blur(2px)' } = s",
      "  { backdropFilter: 'none', [k]: 'blur(2px)' }",
      'className="fixed inset-0 bg-black/50"',
    ])
      expect(blursInScript(line), line).toBe(false)
  })

  it('see a CSS backdrop blur that any selector of a rule reaches outside a mod glass', () => {
    expect(defaultBlurRules('.a { backdrop-filter: blur(4px) }')).toEqual(['.a'])
    expect(defaultBlurRules('.a { -webkit-backdrop-filter: blur(4px) }')).toEqual(['.a'])
    expect(defaultBlurRules('[data-mod-glass] .a, .b { backdrop-filter: blur(4px) }')).toHaveLength(1)
    expect(defaultBlurRules('.a:not([data-mod-glass] *) { backdrop-filter: blur(4px) }')).toHaveLength(1)
    expect(defaultBlurRules('.a [data-mod-glass] { backdrop-filter: blur(4px) }')).toHaveLength(1)
    expect(defaultBlurRules('[data-mod-glass] ~ .a { backdrop-filter: blur(4px) }')).toHaveLength(1)
    expect(defaultBlurRules('[data-mod-glass] + .a { backdrop-filter: blur(4px) }')).toHaveLength(1)
    expect(defaultBlurRules('main[data-mod-glass] .a { backdrop-filter: blur(4px) }')).toEqual([])
    expect(defaultBlurRules('[data-mod-glass] > .a { backdrop-filter: blur(4px) }')).toEqual([])
    expect(defaultBlurRules('@media (min-width: 1px) { .a { backdrop-filter: blur(4px) } }')).toEqual(['.a'])
    expect(defaultBlurRules('[data-mod-glass] :is(.a, .b) { backdrop-filter: blur(4px) }')).toEqual([])
    expect(defaultBlurRules('[data-mod-glass]:hover .a { backdrop-filter: blur(4px) }')).toEqual([])
    expect(defaultBlurRules('[data-mod-glass].dark .a { backdrop-filter: blur(4px) }')).toEqual([])
    expect(defaultBlurRules('mod-panel[data-mod-glass] > .a { backdrop-filter: blur(4px) }')).toEqual([])
    expect(defaultBlurRules('[data-mod-glass]:hover ~ .a { backdrop-filter: blur(4px) }')).toHaveLength(1)
    expect(defaultBlurRules('[data-mod-glass].dark + .a { backdrop-filter: blur(4px) }')).toHaveLength(1)
    expect(defaultBlurRules('.a { backdrop-filter: none }')).toEqual([])
  })
})

describe("the app's own look", () => {
  it('blurs no backdrop from a component or script', () => {
    const files = sourceFiles(/\.tsx?$/)
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap(file =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) => (blursInScript(line) ? [`${relative(SRC, file)}:${index + 1}`] : [])),
    )
    expect(offenders).toEqual([])
  })

  it('blurs a backdrop in CSS only under a mod glass', () => {
    const rules = sourceFiles(/\.css$/).flatMap(file =>
      blurRules(readFileSync(file, 'utf8')).map(rule => ({ ...rule, file: relative(SRC, file) })),
    )
    expect(rules.filter(({ selector }) => underModGlass(selector)).length).toBeGreaterThan(0)
    const offenders = rules.filter(({ selector }) => !underModGlass(selector)).map(({ file, selector }) => `${file}: ${selector}`)
    expect(offenders).toEqual([])
  })
})
