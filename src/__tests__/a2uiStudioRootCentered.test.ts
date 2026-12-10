// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { exportA2UICatalog } from '@copilotkit/react-core/v2/generative-ui'
import { studioUI } from '../browser/webview/a2ui/studio/studioCatalog'
import { createStudioExpressCompiler } from '../toolkit/builtin/a2ui/express/studioExpress'
import { StudioSurfaceHost } from '../browser/webview/a2ui/studio/StudioSurfaceHost'

const compiler = createStudioExpressCompiler(exportA2UICatalog(studioUI as never) as Record<string, unknown>)
const PAGE = 'surface("page")\nroot = Column([inner, hi], maxWidth="600px")\ninner = Column([t2], maxWidth="300px")\nhi = Text("hello")\nt2 = Text("nested")\n'

const surfaceCss = readFileSync(join(__dirname, '..', 'browser', 'webview', 'a2ui', 'a2ui-surface.css'), 'utf8')

function centredSelector(): string {
  const rule = surfaceCss.split('}').find(block => block.includes('margin-inline: auto'))
  expect(rule, 'the centring rule is in a2ui-surface.css').toBeDefined()
  return rule!.slice(0, rule!.indexOf('{')).replace(/\/\*[\s\S]*?\*\//g, '').trim()
}

function operations(): unknown[] {
  const result = compiler.compile(PAGE)
  if (!result.ok) throw new Error(result.message)
  return result.messages as unknown[]
}

async function drawInPane(): Promise<HTMLElement> {
  const pane = document.createElement('div')
  pane.dataset.slot = 'a2ui-surface'
  document.body.appendChild(pane)
  render(createElement(StudioSurfaceHost, { surfaceId: 'page', operations: operations() }), { container: pane })
  await waitFor(() => expect(pane.textContent).toContain('nested'))
  return pane
}

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('the root of a studio app page is centred in the pane (F-1)', () => {
  it('selects the root element only, not a nested column', async () => {
    const pane = await drawInPane()
    const hits = Array.from(pane.querySelectorAll<HTMLElement>(centredSelector()))
    expect(hits).toHaveLength(1)
    expect(hits[0]!.style.maxWidth).toBe('600px')
  })

  it('selects a root the accessibility wrapper holds, not the wrapper', () => {
    const pane = document.createElement('div')
    pane.dataset.slot = 'a2ui-surface'
    pane.innerHTML =
      '<div data-generative-ui-root><div data-a2ui-accessibility>' +
      '<div id="wrapped-root" style="max-width: 320px"></div></div></div>'
    document.body.appendChild(pane)
    const hits = Array.from(pane.querySelectorAll<HTMLElement>(centredSelector()))
    expect(hits).toHaveLength(1)
    expect(hits[0]!.id).toBe('wrapped-root')
  })
})
