import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(join(__dirname, '..', 'components/assistant-ui/markdown-components.tsx'), 'utf8')

describe('prose emphasis weight', () => {
  it('renders markdown bold as semibold, not the browser bolder', () => {
    expect(src).toContain('<strong className={cn("aui-md-strong font-semibold", className)} {...props} />')
  })

  it('renders table headers as semibold', () => {
    expect(src).toContain('"aui-md-th bg-muted px-2 py-1 text-left font-semibold ')
  })
})
