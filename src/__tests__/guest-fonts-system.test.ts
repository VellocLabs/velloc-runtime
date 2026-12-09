import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/** The desktop guest uses system fonts only, as Chrome's own UI does: nothing bundled, nothing fetched. */
describe('guest fonts are system fonts', () => {
  const root = join(__dirname, '..', '..')
  const html = readFileSync(join(root, 'index.html'), 'utf8')
  const entry = readFileSync(join(root, 'src', 'glic', 'main.tsx'), 'utf8')
  const globals = readFileSync(join(root, 'src', 'styles', 'globals.css'), 'utf8')

  it('index.html references no external font origin and no preconnect', () => {
    expect(html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/)
    expect(html).not.toMatch(/rel="preconnect"/)
  })

  it('index.html font stacks name no bundled family', () => {
    expect(html).not.toMatch(/Geist/)
    expect(html).toMatch(/--font-geist-sans: system-ui, 'Segoe UI', sans-serif;/)
    expect(html).toMatch(/--font-geist-mono: ui-monospace, monospace;/)
  })

  it('the desktop entry and globals load no font package', () => {
    expect(entry).not.toMatch(/@fontsource/)
    expect(globals).not.toMatch(/@fontsource/)
  })
})
