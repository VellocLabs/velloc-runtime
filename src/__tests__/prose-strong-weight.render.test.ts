// @vitest-environment happy-dom
import { createElement as h, type FC } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'

import { sharedMarkdownComponents } from '../components/assistant-ui/markdown-components'

afterEach(() => cleanup())

const strong = sharedMarkdownComponents.strong as unknown as FC<{ children?: unknown }>
const th = sharedMarkdownComponents.th as unknown as FC<{ children?: unknown }>

describe('prose emphasis weight', () => {
  it('renders markdown bold as semibold, not the browser bolder', () => {
    const { container } = render(h(strong, {}, 'bold'))
    const element = container.querySelector('strong')
    expect(element?.className).toContain('font-semibold')
    expect(element?.className).not.toContain('font-bold')
  })

  it('renders table headers as semibold', () => {
    const { container } = render(h(th, {}, 'head'))
    const element = container.querySelector('th')
    expect(element?.className).toContain('font-semibold')
    expect(element?.className).not.toContain('font-bold')
  })
})
