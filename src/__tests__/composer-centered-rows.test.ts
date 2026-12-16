import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  new URL('../components/assistant-ui/composer.tsx', import.meta.url),
  'utf8',
)

describe('composer input height', () => {
  it('starts at two rows when centered and one row otherwise', () => {
    expect(source).toContain('rows={centered ? 2 : 1}')
  })

  it('holds a two-row minimum height when centered', () => {
    expect(source).toContain('data-[centered=true]:min-h-12.5 ')
  })
})
