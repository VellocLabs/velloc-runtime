// @vitest-environment happy-dom
/** The reasoning trigger's shimmer overlay repeats the visible label in the active locale. */
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { I18nProvider } from '../browser/webview/i18n'
import { Collapsible } from '../components/ui/collapsible'
import { ReasoningTrigger } from '../components/assistant-ui/reasoning'

afterEach(cleanup)

function renderTrigger(locale: 'en' | 'zh') {
  return render(
    createElement(I18nProvider, { locale },
      createElement(Collapsible, null, createElement(ReasoningTrigger, { active: true, duration: 3 }))),
  )
}

describe('reasoning trigger shimmer', () => {
  it.each(['en', 'zh'] as const)('overlays the same text as the label in %s', locale => {
    const view = renderTrigger(locale)
    const wrapper = view.container.querySelector('[data-slot="reasoning-trigger-label"]')!
    const shimmer = wrapper.querySelector('[data-slot="reasoning-trigger-shimmer"]')!
    const label = wrapper.firstElementChild!
    expect(label).not.toBe(shimmer)
    expect(shimmer.textContent).toBe(label.textContent)
    expect(label.textContent).toMatch(/\(3s\)$/)
  })
})
