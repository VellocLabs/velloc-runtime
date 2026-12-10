import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const css = read('styles/globals.css')

describe('sidebar typography', () => {
  it('defines row and label sizes one px over body and caption, with the offset inside the text-size scale', () => {
    expect(css).toContain('--text-sidebar-row: calc(var(--nx-body-size) + 1px * var(--nx-type-scale, 1));')
    expect(css).toContain('--text-sidebar-row--line-height: var(--nx-body-leading);')
    expect(css).toContain('--text-sidebar-label: calc(var(--nx-caption-size) + 1px * var(--nx-type-scale, 1));')
    expect(css).toContain('--text-sidebar-label--line-height: calc(var(--nx-caption-leading) - 1px * var(--nx-type-scale, 1));')
  })

  it('session, project and rename rows use the row size; project rows are medium weight', () => {
    const rows = read('browser/webview/SessionRows.tsx')
    expect(rows).toContain('rounded-md px-3 text-start text-sidebar-row transition-[background-color,padding] after:absolute')
    expect(rows).toContain('pr-3 text-start text-sidebar-row text-muted-foreground hover:bg-sidebar-row-hover')
    expect(rows).toContain('bg-background px-3 text-sidebar-row leading-tight')
    expect(rows).toContain('px-3 text-start text-sidebar-label text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground')
    expect(read('browser/webview/Sidebar.tsx')).toContain('bg-muted px-3 text-start text-sidebar-row transition-colors')
    expect(read('browser/webview/ProjectSection.tsx')).toMatch(/text-sidebar-row font-medium/)
  })

  it('section labels are small, regular weight, sentence case', () => {
    for (const rel of ['browser/webview/Sidebar.tsx', 'browser/webview/ProjectSection.tsx']) {
      const src = read(rel)
      expect(src, rel).toContain(
        'pt-4 text-start text-sidebar-label font-normal text-muted-foreground transition-colors hover:text-foreground',
      )
      expect(src, rel).not.toMatch(/uppercase tracking-wider/)
    }
  })
})
