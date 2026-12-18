import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Layout spacing of the strip under the composer (folder chip, model, context
// ring). jsdom has no layout, so the spacing is read from the class lists:
// footer gap + strip top margin, and footer bottom padding + strip bottom
// margin, must each come to 9px at both breakpoints; with the 29px buttons
// the strip takes 47px under the composer.
const source = readFileSync(
  resolve(__dirname, '../components/assistant-ui/thread.tsx'),
  'utf8',
)

function classesOf(marker: string): string[] {
  const at = source.indexOf(marker)
  expect(at).toBeGreaterThan(-1)
  const open = source.lastIndexOf('<', at)
  const tag = source.slice(open, source.indexOf('>', at))
  const m = /className="([^"]+)"/.exec(tag)
  expect(m).not.toBeNull()
  return m![1]!.split(/\s+/)
}

const SPACING = 4
const BUTTON_HEIGHT = 29
// `value` is what follows the utility prefix, e.g. "1.5", "-[5px]".
function px(value: string | undefined): number {
  if (value === undefined) return 0
  const neg = value.startsWith('-')
  const raw = neg ? value.slice(1) : value
  const arbitrary = /^\[(\d+(?:\.\d+)?)px\]$/.exec(raw)
  const n = arbitrary ? Number(arbitrary[1]) : Number(raw) * SPACING
  return neg ? -n : n
}
// Only the base and `md` widths are summed; a second utility for the same
// prefix would leave the winner to the stylesheet, so it is refused.
function pick(list: string[], prefix: string, md: boolean): string | undefined {
  const matches = (c: string) =>
    c.slice(c.lastIndexOf(':') + 1).replace(/^-/, '').startsWith(prefix)
  const base = list.filter((c) => !c.includes(':') && matches(c))
  const wide = list.filter((c) => c.startsWith('md:') && matches(c))
  expect(base.length).toBeLessThanOrEqual(1)
  expect(wide.length).toBeLessThanOrEqual(1)
  const chosen = md && wide[0] ? wide[0].slice(3) : base[0]
  return chosen?.replace(new RegExp(`^(-?)${prefix}`), '$1')
}

describe('composer bottom strip', () => {
  const footer = classesOf('aui-thread-viewport-footer sticky')
  const strip = classesOf('data-slot="composer-bottom-strip"')

  for (const md of [false, true]) {
    it(`sits 9px below the composer and 9px above the window edge (${md ? 'md' : 'narrow'})`, () => {
      const gap = px(pick(footer, 'gap-', md))
      const padBottom = px(pick(footer, 'pb-', md))
      const top = px(pick(strip, 'mt-', md))
      const bottom = px(pick(strip, 'mb-', md))
      expect(gap + top).toBe(9)
      expect(padBottom + bottom).toBe(9)
      expect(gap + top + BUTTON_HEIGHT + padBottom + bottom).toBe(47)
    })
  }

  it('insets its ends to where the composer corners meet the bottom edge', () => {
    expect(strip).toContain('pl-[calc(var(--composer-radius)-8px)]')
    expect(strip).toContain('pr-[calc(var(--composer-radius)-5px)]')
    const chip = readFileSync(
      resolve(__dirname, '../components/assistant-ui/project-folder-chip.tsx'),
      'utf8',
    )
    expect(chip).toMatch(/aui-project-folder-chip [^"]* px-2 /)
    const row = /className="aui-project-folder-row ([^"]+)"/.exec(chip)
    expect(row).not.toBeNull()
    expect(row![1]!.split(/\s+/).filter((c) => /^-?(m|p)[lrx]?-/.test(c))).toEqual([])
    const ring = readFileSync(
      resolve(__dirname, '../browser/webview/TokenUsageIndicator.tsx'),
      'utf8',
    )
    expect(ring).toContain("showCache ? 'pl-2.5 pr-[5px]'")
  })

  it('gives every button on the strip the same height, corners and hover tint', () => {
    const files = [
      '../components/assistant-ui/project-folder-chip.tsx',
      '../browser/webview/ComposerEffortPicker.tsx',
      '../browser/webview/ProviderUsageIndicator.tsx',
      '../browser/webview/TokenUsageIndicator.tsx',
    ].map((f) => readFileSync(resolve(__dirname, f), 'utf8'))
    const marks = [
      /aui-project-folder-chip flex h-\[29px\] [^"]*rounded-lg [^"]*hover:bg-highlight /,
      /aui-project-branch-chip flex h-\[29px\] [^"]*rounded-lg [^"]*hover:bg-highlight /,
      /"flex h-\[29px\] items-center rounded-lg px-2 [^"]*hover:bg-highlight /,
      /'flex h-\[29px\] cursor-pointer select-none items-center gap-1\.5 rounded-lg px-2 /,
      /'group flex h-\[29px\] [^']*rounded-lg /,
    ]
    const all = files.join('\n')
    for (const m of marks) expect(all).toMatch(m)
    expect(files[2]).not.toContain('bg-highlight-strong')
  })
})
